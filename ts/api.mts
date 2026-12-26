import { PeerConnection } from './api-p2p.mjs';
import { AsError, AsNegotiation, AsNewPlayer, AsWelcomeMaster, AsWelcomePlayer, ControlRoom, ISignaler, JoinRoom, Signaler } from './api-server.mjs';
import { PositionedMarker } from './common.mjs';

// PlayerInfo is the public roster entry of a connected player.
export interface PlayerInfo {
  id: string;
  name: string;
}

// Is the connection that a player establishes to a master.
export class PlayerPeerConnection {
  private _roomID;
  private _controlConn: Signaler;
  private _master?: PeerConnection;
  private _name = '';

  onMap = (data: string) => { };
  onMarkers = (data: PositionedMarker[]) => { };
  onPointer = (x: number, y: number) => { };

  // TODO we should handle also webRTC connection drops.
  onConnectionChange = (room: string | false) => { };

  constructor(roomID: string) {
    this._roomID = roomID;
    this._controlConn = new Signaler('player');
  }

  send(msg: any):void {
    this._master?.send(JSON.stringify(msg));
  }

  // setName sets the display name sent to the master. It is sent on every
  // (re)connection, so that the master can show it in the roster.
  setName(name: string) {
    this._name = name;
    this.send({ type: 'name', name: name });
  }

  // The player ID is kept for the whole life of the tab (it survives page
  // refreshes), so that a reconnection resumes the same identity and the
  // master sees one player instead of one per reconnection.
  private _uidKey(): string {
    return 'player:' + this._roomID;
  }

  private _storedUID(): string {
    try {
      return sessionStorage.getItem(this._uidKey()) || '';
    } catch (ex) {
      console.log('cannot get the stored player ID', ex);
      return '';
    }
  }

  private _storeUID(id: string) {
    try {
      sessionStorage.setItem(this._uidKey(), id);
    } catch (ex) {
      console.log('cannot store the player ID', ex);
    }
  }

  async connect() {
    // Drop the peer connection of a previous attempt, if any: the master
    // replaces it when it sees the same player ID again.
    this._master?.close();
    this._master = undefined;

    const master = new PeerConnection();
    this._master = master;

    const configP = new Promise<RTCConfiguration>((accept, reject) => {
      this._controlConn.onDisconnection = () => {
        // TODO should we care of control disconnection as long as p2p is still connected?
        console.log('control connection lost');
        reject('control connection lost');
      };
      // The first message is the configuration
      this._controlConn.onMessage = (msg: any) => {
        const err = AsError(msg);
        const w = AsWelcomePlayer(msg);
        if ( err ) {
          reject(msg.error);
        } else if ( w ) {
          // Remember the ID, to resume the same identity on reconnection.
          if ( w.player_id ) {
            this._storeUID(w.player_id);
          }
          accept(w.config);
        } else {
          reject(`unknown message: ${msg}`);
        }
      };
    })

    await this._controlConn.connect();
    this._controlConn.send(new JoinRoom(this._roomID, this._storedUID()));
    const config = await configP;

    // newWebRTCDataConnection takes ownership of the control connection,
    // overwriting the onMessage callback.
    master.connect(config, this._controlConn, true);

    master.onConnectionChange = (connected) => {
      if ( connected ) {
        if ( this._name ) {
          // Queued until the data channel is open. Sent on every
          // (re)connection, including an ICE recovery, so that the master
          // always has the current name.
          master.send(JSON.stringify({ type: 'name', name: this._name }));
        }
        this.onConnectionChange(this._roomID);
      } else {
        this.onConnectionChange(false);
      }
    };

    master.onMessage = (msg) => {
      const data = JSON.parse(msg);
      switch (data.content) {
        case 'merged':
          this.onMap(data.data);
          break;
        case 'markers':
          this.onMarkers(data.data);
          break;
        case 'pointer':
          this.onPointer(data.data.x, data.data.y);
        default:
          console.log('unknown data', data);
      }
    }
  }

  async close() {
    this._controlConn.close();
    this._master?.close();
    console.log('connection closed');
  }
}

// IDSignaler is wrapper around a Signlaler designed to communicate with a single player specified by its ID.
//
// All the messages sent are assumed to be objects and are enriched with the player_id field.
// Received messages are dispatched to the onMessage only if the field player_id matches the ID passed to the constructor.
class IDSignaler implements ISignaler{
  private _signaler: Signaler;
  private _playerID: string;

  // onMessage is called for every message, received by the wrapped Signaler,
  // which has the player_id field set to the current player.
  onMessage = (msg: any) => {};

  constructor(sender: Signaler, playerID: string){
    this._signaler = sender;
    this._playerID = playerID;

    this._signaler.addEventListener('onMessage', this._filterMessages);
  }

  // send sends data to the current player.
  // 
  // data must be an object, its player_id field will be set to the current player ID.
  send(data: any) {
    data.player_id = this._playerID;
    this._signaler.send(data);
  }

  close() {
    this._signaler.removeEventListener('onMessage', this._filterMessages);
  }

  private _filterMessages = (ev: any) => {
    if ( ev.detail.player_id === this._playerID ) {
      this.onMessage(ev.detail);
    }
  }
}


// ToPlayerConnection is the connection from the master to a single player.
class ToPlayerConnection {
  private _signaler: IDSignaler;
  private _conn: PeerConnection
  private _closed = false;

  onMessage = (msg: string) => {};
  onPeerConnectionChange = (connected: boolean, terminal: boolean) => {};

  constructor(s: IDSignaler, cfg: RTCConfiguration) {
    this._signaler = s;
    this._conn = new PeerConnection();
    this._conn.connect(cfg, s, /* unpolite */false);

    this._conn.onMessage = (msg: any) => this.onMessage(msg);
    this._conn.onConnectionChange = (connected: boolean, terminal: boolean) => {
      if ( this._closed ) {
        return;
      }
      if ( terminal ) {
        // The connection is gone for good: release the RTCPeerConnection
        // and the listener on the control connection. Without this, both
        // would leak for every player that ever joined the room.
        this.close();
      }
      this.onPeerConnectionChange(connected, terminal);
    };
  }

  close() {
    if ( this._closed ) {
      return;
    }
    this._closed = true;
    this._signaler.close();
    this._conn.close();
  }

  send(msg: any) {
    this._conn.send(msg);
  }
}

// MasterPeerConnection handles all the connections from the master to all the players.
export class MasterPeerConnection {
  // The players with a working data channel, indexed by player ID.
  private _players = new Map<string, ToPlayerConnection>()
  // All the live connections, including the ones still negotiating: a
  // reconnecting player reuses its ID, so the old connection must be
  // replaceable even if it never reached the connected state.
  private _connections = new Map<string, ToPlayerConnection>();
  // The newest seat generation announced for each player ID. A replaced
  // seat may announce itself late: its generation is older, so it must
  // not replace the connection of the current seat.
  private _generations = new Map<string, number>();
  // The display names of the connected players, indexed by player ID.
  private _names = new Map<string, string>();
  private _controlConn: Signaler;
  private _rtcConfig: RTCConfiguration = {};

  private _lastMap: string | null = null;    // in JSON
  private _lastMarkers: string | null = null; // in JSON

  // Callback which is called when the connection is established
  // with the roomID or with false if the control connection is closed.
  onConnectionChange = (room: string | false) => { };

  // Callback to signal the number of players connected.
  onPlayersChange = (players: number) => {};

  // Callback to signal the roster of connected players.
  onRosterChange = (players: PlayerInfo[]) => {};

  onPlayerMessage = (playerID: string, message: any) => {};

  private _emitRoster() {
    const roster: PlayerInfo[] = [];
    this._names.forEach((name, id) => roster.push({ id: id, name: name }));
    this.onRosterChange(roster);
  }

  constructor(roomID: string) {
    let auth = ''
    try {
      if (roomID) {
        auth = sessionStorage.getItem('room:' + roomID) || '';
      }
    } catch (ex) {
      console.log('cannot get socket parameters', roomID, ex);
    }

    this._controlConn = new Signaler('master');
    this._controlConn.onDisconnection = () => {
      console.log('control connection lost');
      this.onConnectionChange(false);
    };
    this._controlConn.onMessage = (msg) => {
      const error = AsError(msg);
      const welcome = AsWelcomeMaster(msg);
      const newPlayer = AsNewPlayer(msg);
      const negotiation = AsNegotiation(msg);

      if ( error ) {
        console.log('error', error.error);
        // TODO better error handling.
      } else if (welcome) {
        this._rtcConfig = welcome.config;
        // A new master session starts a new generation sequence.
        this._generations.clear();
        sessionStorage.setItem('room:' + welcome.room, welcome.secret);
        this.onConnectionChange(welcome.room);
      } else if (newPlayer) {
        const id = newPlayer.player_id;
        const generation = newPlayer.generation ?? 0;
        const known = this._generations.get(id);
        if ( known !== undefined && generation < known ) {
          // The announcement belongs to a seat which has already been
          // replaced: it must not tear down the current connection.
          console.log(`ignoring stale announcement for player ${id}`);
          return;
        }
        this._generations.set(id, generation);
        // A reconnecting player reuses its ID: replace the old connection,
        // if any, so that the player is not duplicated.
        const old = this._connections.get(id);
        if ( old ) {
          console.log(`player ${id} reconnecting, replacing the old connection`);
          if ( this._players.get(id) === old ) {
            this._players.delete(id);
            this._names.delete(id);
            this._emitRoster();
          }
          old.close();
          this.onPlayersChange(this._players.size);
        } else {
          console.log(`player ${id} connecting`);
        }
        const s = new IDSignaler(this._controlConn, id);
        const c = new ToPlayerConnection(s, this._rtcConfig);
        this._connections.set(id, c);
        c.onPeerConnectionChange = (connected: boolean, terminal: boolean) => {
          if ( this._connections.get(id) !== c ) {
            return; // A newer connection replaced this one.
          }
          if ( connected ) {
            console.log(`player ${id} connected`);
            this._players.set(id, c);
            if ( !this._names.has(id) ) {
              this._names.set(id, '');
            }
            this._emitRoster();
            c.onMessage = (msg: string) => {
              const o = JSON.parse(msg);
              if ( o.type === 'name' ) {
                const name = typeof o.name === 'string' ? o.name.trim().slice(0, 30) : '';
                this._names.set(id, name);
                this._emitRoster();
                return;
              }
              this.onPlayerMessage(id, o);
            };
            // Send the current state to the new player right away:
            // PeerConnection.send queues the messages until the data
            // channel is open, so they cannot be lost if the connection
            // is not ready to send yet (this replaces a fixed delay, which
            // was neither necessary nor reliable).
            if ( this._lastMap != null )
              c.send(this._lastMap);
            if ( this._lastMarkers != null )
              c.send(this._lastMarkers);
          } else {
            console.log(`player ${id} disconnected`);
            // Only drop the entry if it still is this connection: a
            // reconnected player may have already replaced it.
            if ( this._players.get(id) === c ) {
              this._players.delete(id);
              this._names.delete(id);
              this._emitRoster();
            }
            if ( terminal && this._connections.get(id) === c ) {
              this._connections.delete(id);
            }
          }
            this.onPlayersChange(this._players.size);
        };
      } else if (negotiation) {
        // Nothing to do, IDSignaler handles this already.
      } else {
        console.log('unknown message', msg);
      }
    };
    this._controlConn.connect().then(() => {
      console.log('connected to server');
      this._controlConn.send(new ControlRoom(roomID, auth));
    });
  }

  async close() {
    this._controlConn.close();
    this._connections.forEach((conn) => {
      conn.close();
    })
    this._connections.clear();
    this._players.clear();
    this._generations.clear();
    this._names.clear();
    this._emitRoster();
  }

  async sendMap(data: string) {
    const jData = JSON.stringify({ content: 'merged', data: data });
    this._lastMap = jData;
    this._players.forEach((conn, id) => {
      try {
        conn.send(jData);
      } catch (e) {
        console.log('error sending map to peer', e);
      }
    });
  }

  async sendMarkers(markers: PositionedMarker[]) {
    const jData = JSON.stringify({ content: 'markers', data: markers });
    this._lastMarkers = jData;
    this._players.forEach((conn, id) => {
      try {
        conn.send(jData);
      } catch (e) {
        console.log('error sending map to peer', e);
      }
    });
  }

  sendMessage(msg: any) {
    const jData = JSON.stringify(msg);
    this._players.forEach((conn, id) => {
      try {
        conn.send(jData);
      } catch (e) {
        console.log('error sending map to peer', e);
      }
    });
  }
}
