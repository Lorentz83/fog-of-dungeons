// Contains the typescript for the players only.
// This file is the glue between player.html and the rest of typescript.

import { PlayerPeerConnection } from "./api.mjs"
import { KeepAwake } from "./common.mjs"
import { MarkerPlacer, PanAndZoom } from "./painter.mjs"

const keepAwake = new KeepAwake();

// ImageSwitcher allows to fade between 2 different images.
// The new image is loaded every time the src attribute is set.
class ImageSwitcher {
    private _container: HTMLDivElement;
    private _img1: HTMLImageElement;
    private _img2: HTMLImageElement;
    private _lastImgSet: HTMLImageElement | null = null;

    constructor(container: HTMLDivElement, src: string) {
        this._container = container;
        this._img1 = document.createElement('img');
        this._img2 = document.createElement('img');

        this._img1.src = src;
        this._img2.src = src;

        this._img1.addEventListener('load', (e) => this._switch(e) );
        this._img2.addEventListener('load', (e) => this._switch(e) );

        container.classList.add('image_switcher');
        // The size of the switcher is the size of img1.
        // Setting the initial image as alt, we allow resizing from
        // the spinner to the map.
        container.classList.add('image_switcher_alt');
        container.innerHTML = '';
        container.appendChild(this._img1);
        container.appendChild(this._img2);
    }

    private _switch(e: Event) {
        if ( e.target !== this._lastImgSet ) {
            console.log('img out of sync, not switching');
            return;
        }
        this._container.classList.toggle('image_switcher_alt');
    }

    set src(val: string) {
        this._lastImgSet = this._img2;
        if ( this._container.classList.contains('image_switcher_alt') ) {
            this._lastImgSet = this._img1;
        }
        this._lastImgSet.src = val;
    }
}

class Connection {
    close = () => {}
    reconnect = () => { Promise.reject('not in a room') }
    send: (msg: any) => void = (msg: any) => { throw new Error('not in a room') }
    setName: (name: string) => void = (name: string) => {}

    constructor(api?: PlayerPeerConnection) {
        if ( !api ) {
            return;
        }
        this.close = () => api.close();
        this.reconnect = () => api.connect();
        this.send = (msg) => {api.send(msg)};
        this.setName = (name) => api.setName(name);
    }
}

// loadPlayerName returns the name saved in this browser, if any.
function loadPlayerName(): string {
    try {
        return localStorage.getItem('player:name') || '';
    } catch (ex) {
        console.log('cannot get the player name', ex);
        return '';
    }
}

function storePlayerName(name: string) {
    try {
        localStorage.setItem('player:name', name);
    } catch (ex) {
        console.log('cannot store the player name', ex);
    }
}

function loadMap(roomID: string, container: HTMLDivElement, status: HTMLElement, name: string): Connection {
    if ( !roomID ) {
        container.innerText = 'Ask your master for a map URL.';
        status.innerText = 'disconnected';
        status.className = 'disconnected';
        return new Connection();;
    }

    status.innerText = 'connecting...';
    status.className = '';

    const img = new ImageSwitcher(container, './spinner.gif');
    const markerPlacer = new MarkerPlacer(container);

    const api = new PlayerPeerConnection(roomID);
    api.setName(name);

    api.onMap = (mapURL) => { img.src = mapURL };
    api.onMarkers = (markers) => { markerPlacer.load(markers, false) };
    api.onPointer = (x, y) => { markerPlacer.point(x,y) }
    api.onConnectionChange = (room) => {
        if ( room === false ) {
            status.innerText = 'disconnected';
            status.className = 'disconnected';
            document.body.classList.add('disconnected');
        } else {
            status.innerText = `room: ${room}`;
            status.className = 'connected';
            document.body.classList.remove('disconnected');
        }
    };

    api.connect().catch(ex => {
        console.error('API error: ', ex)
        container.innerText = 'Error: check your internet connection and check your master is online';
    });

    return new Connection(api);
}

// getRoomID extracts the room ID from the current URL.
function getRoomID(): string {
    const editPrefix = '#id=';
    const h = window.location.hash;
    const id = h.substring(editPrefix.length);
    if ( id == '' || ! h.startsWith(editPrefix) ) {
        throw new Error("Map ID missing, check the the URL");
    }
    return id;
}

// playerInit is the entry point of the player's typescript.
// It executes on pageload and binds all the basic event listeners.
function playerInit() {
    try {
        const roomID = getRoomID();
        const container = document.getElementById('map_container') as HTMLDivElement;
        const status = document.getElementById('status') as HTMLElement;
        const nameInput = document.getElementById('player_name') as HTMLInputElement;
        nameInput.value = loadPlayerName();
        let connection = loadMap(roomID, container, status, nameInput.value);

        // Save the name as it is typed, and send it to the master when the
        // field is committed (enter or focus loss).
        nameInput.addEventListener('input', () => storePlayerName(nameInput.value));
        nameInput.addEventListener('change', () => {
            const name = nameInput.value.trim();
            nameInput.value = name;
            storePlayerName(name);
            connection.setName(name);
        });

        const panAndZoom = new PanAndZoom({
            pan: document.getElementById('zoomable') as HTMLDivElement,
            zoomable: container,
            zoomInBtn: document.getElementById('zoom_in') as HTMLButtonElement,
            zoomResetBtn: document.getElementById('zoom_reset') as HTMLButtonElement,
            zoomOutBtn: document.getElementById('zoom_out') as HTMLButtonElement,
            zoomToFitBtn: document.getElementById('zoom_fit') as HTMLButtonElement,
            fullscreenBtn: document.getElementById('fullscreen_btn') as HTMLButtonElement,
        });

        addEventListener('hashchange', () => {
            connection.close();
            const id = getRoomID();
            connection = loadMap(id, container, status, nameInput.value);
        } );

        container.addEventListener('click', ev => {
            if ( ev.detail == 1 )
                return;
            // Double or triple click.
            var rect = container.getBoundingClientRect();
            var x = ( ev.clientX - rect.left ) / panAndZoom.zoom;
            var y = ( ev.clientY - rect.top ) / panAndZoom.zoom;
            connection.send({type: 'pointer', x: x, y: y});
            ev.preventDefault();
        });

        document.addEventListener('visibilitychange', () => {
            if ( document.visibilityState == 'visible' ) {
                connection.reconnect();
            }
        });

    } catch(ex) {
        let msg = 'unknown error';
        if ( ex instanceof Error ) {
            msg = ex.message;
        }
        alert(msg);
    }

}

window.addEventListener('load', () => playerInit() );
