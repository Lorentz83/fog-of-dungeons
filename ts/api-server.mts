// Contains the typescript to connect to the server.

// Server messages. Each of these has its equivalent defined in api/protocol/protocol.go
// Check the go file for documentation

interface Negotiation {
    type?: 'Negotiation';
    player_id?: string;
    description?: any;
    candidate?: any;
}
export function AsNegotiation(obj: any): Negotiation | null {
    if (obj.type !== 'Negotiation') return null;
    return obj as Negotiation;
}

interface WelcomeMaster {
    type?: 'WelcomeMaster';
    config: RTCConfiguration;
    room: string;
    secret: string;
}
export function AsWelcomeMaster(obj: any): WelcomeMaster | null {
    if (obj.type !== 'WelcomeMaster') return null;
    return obj as WelcomeMaster;
}

interface WelcomePlayer {
    type?: 'WelcomePlayer';
    config: RTCConfiguration;
    // Identifies the player within the room: pass it back in JoinRoom when
    // reconnecting, to resume the same identity.
    player_id?: string;
}
export function AsWelcomePlayer(obj: any): WelcomePlayer | null {
    if (obj.type !== 'WelcomePlayer') return null;
    return obj as WelcomePlayer;
}

interface Error {
    type?: 'Error';
    error: string;
}
export function AsError(obj: any): Error | null {
    if (obj.type !== 'Error') return null;
    return obj as Error;
}

interface NewPlayer {
    type?: 'NewPlayer';
    player_id: string;
    // Increases for every new seat with the same player ID: the master
    // ignores announcements older than the one it already handled.
    generation?: number;
}
export function AsNewPlayer(obj: any): NewPlayer | null {
    if (obj.type !== 'NewPlayer') return null;
    return obj as NewPlayer;
}

export class ControlRoom {
    constructor(public room: string, public secret: string) { }
}

export class JoinRoom {
    // player_id is optional: a player reconnecting to a room it already
    // joined passes the ID received in the previous WelcomePlayer message,
    // to resume its identity.
    constructor(public room: string, public player_id?: string) { }
}

// END shared messages

// AnyServerMessage represents any message that the server can send.
type AnyServerMessage = NewPlayer | Negotiation | WelcomeMaster | WelcomePlayer | Error;

// ISignaler is the interface to send and receive control messages to negotiate webRTC.
export interface ISignaler {
    send(data: Negotiation): void;
    onMessage: (msg: AnyServerMessage) => void;
}

// Signaler is the websocket connection to the server used to negotiate webRTC.
export class Signaler extends EventTarget implements ISignaler {
    private _url: string;
    private _s?: WebSocket;

    // Callback on message received.
    // Can be registered as event.
    onMessage = (msg: AnyServerMessage) => { };

    // Callback which is called when the connection drops.
    // Can be registered as event.
    onDisconnection = () => { };

    constructor(role: 'master' | 'player') {
        super();
        this._url = `./api/${role}`;
    }

    // connects to the server, the promise is resolved when the connection is established.
    // Any connection from a previous call still lingering is dropped first.
    connect(): Promise<void> {
        this._s?.close(); // Drop a leftover connection, if any.
        const socket = new WebSocket(this._url);
        this._s = socket;
        const _sPromise = new Promise<void>((resolve, reject) => {
            socket.addEventListener('open', (ev) => {
                resolve();
            });
            socket.addEventListener('error', (ev) => {
                reject(new Error('cannot connect to server'));
            });
            socket.addEventListener('message', (ev) => {
                const msg = JSON.parse(ev.data);
                this.dispatchEvent(new CustomEvent('onMessage', { detail: msg }));
                this.onMessage(msg);
            });
            socket.addEventListener('close', (ev) => {
                if ( this._s !== socket ) {
                    return; // A newer connection replaced this one.
                }
                this._s = undefined;
                this.onDisconnection();
            });
        });
        return _sPromise;
    }

    async close() {
        if (!this._s) {
            return;
        }
        this._s.close();
    }

    // data will be sent as json.
    // It is required to call connect() before calling send.
    async send(data: Negotiation | ControlRoom | JoinRoom) {
        if (!this._s) {
            throw (new Error('websocket not connected'));
        }
        this._s.send(JSON.stringify(data));
    }
}
