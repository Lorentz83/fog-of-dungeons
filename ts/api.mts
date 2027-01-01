import { PeerConnection } from './api-p2p.mjs';
import { AsError, AsNegotiation, AsNewPlayer, AsWelcomeMaster, AsWelcomePlayer, ControlRoom, ISignaler, JoinRoom, Signaler } from './api-server.mjs';
import { PositionedMarker } from './common.mjs';

// Is the connection that a player establishes to a master.
export class PlayerPeerConnection {
  private _roomID;
  private _controlConn: Signaler;
  private _master?: PeerConnection;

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

  async connect() {
    const master = new PeerConnection();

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
          accept(w.config);
        } else {
          reject(`unknown message: ${JSON.stringify(msg)}`);
        }
      };
    })

    await this._controlConn.connect();
    this._controlConn.send(new JoinRoom(this._roomID));
    const config = await configP;

    // newWebRTCDataConnection takes ownership of the control connection,
    // overwriting the onMessage callback.
    master.connect(config, this._controlConn, true);

    master.onConnectionChange = (connected) => {
      if ( connected ) {
        this._master = master;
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
          break;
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
      if ( terminal && !this._closed ) {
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
  private _players = new Map<string, ToPlayerConnection>()
  private _controlConn: Signaler;
  private _rtcConfig: RTCConfiguration = {};

  private _lastMap: string | null = null;    // in JSON
  private _lastMarkers: string | null = null; // in JSON

  // Callback which is called when the connection is established
  // with the roomID or with false if the control connection is closed.
  onConnectionChange = (room: string | false) => { };

  // Callback to signal the number of players connected.
  onPlayersChange = (players: number) => {};

  onPlayerMessage = (playerID: string, message: any) => {};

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
        sessionStorage.setItem('room:' + welcome.room, welcome.secret);
        this.onConnectionChange(welcome.room);
      } else if (newPlayer) {
        const id = newPlayer.player_id;
        console.log(`player ${id} connecting`);
        const s = new IDSignaler(this._controlConn, id);
        const c = new ToPlayerConnection(s, this._rtcConfig);
        c.onPeerConnectionChange = (connected: boolean) => {
          if ( connected ) {
            console.log(`player ${id} connected`);
            this._players.set(id, c);
            c.onMessage = (msg: string) => {
              const o = JSON.parse(msg);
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
            this._players.delete(id);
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
    this._players.forEach((conn) => {
      conn.close();
    })
    this._players.clear();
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
