// Contains the typescript for the master only.
// This file is the glue between master.html and the rest of typescript.
 
import { MasterPeerConnection } from "./api.mjs"
import { PositionedMarker, MarkerIcon, KeepAwake, SnackBar} from "./common.mjs"
import { MapStorage, StoredMap } from "./storage.mjs"
import { Painter, PanAndZoom } from "./painter.mjs"

const keepAwake = new KeepAwake();
const snackBar = new SnackBar();


async function populateMapList(storage: MapStorage, ul: HTMLElement, makeLink: (id:string) => string) {
    ul.innerHTML = '';
    for ( let m of await storage.allMaps() ) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = makeLink(m.id);
        a.innerText = m.title;
        li.appendChild(a);
        li.appendChild(document.createTextNode(' '));
        const b = document.createElement('button');
        b.appendChild(document.createTextNode('Delete'));
        b.onclick = () => {
            b.disabled = true;
            storage.deleteMap(m.id)
                .then( () => li.remove() )
                .catch( (ex) => {
                    b.disabled = false;
                    snackBar.alert(ex.message);
                });
        };
        li.appendChild(b);
        ul.appendChild(li);
    }
}

// Handles the marker selectio and makes them draggable.
// The drop is implemented at the receiver side.
class MarkerDragAndDrop {
    constructor(makerContainer: HTMLElement) {
        const src = makerContainer.dataset.src!;
        const width = Number(makerContainer.dataset.markerWidth);
        const height = Number(makerContainer.dataset.markerHeight);
        const cols = Number(makerContainer.dataset.cols);
        const rows = Number(makerContainer.dataset.rows);

        for ( let j = 0 ; j < rows ; j++ ) {
            for ( let i = 0 ; i < cols ; i++ ) {
                const mm = document.createElement('div');
                const x = i*width;
                const y = j*height;
                mm.style.width = width+'px';
                mm.style.height = height+'px';
                mm.style.backgroundImage = `url("${src}")`;
                mm.style.backgroundPosition = `-${x}px -${y}px`;

                mm.dataset.makerSrc = src;
                mm.style.display = 'inline-block';
                mm.style.cursor = 'grab';
                mm.draggable = true;
                mm.addEventListener('dragstart', (event) => {
                    const config = new MarkerIcon({
                        width: width,
                        height: height,
                        bgX: x,
                        bgY: y,
                        image: src,
                    });
                    event.dataTransfer!.setData('text/marker', JSON.stringify(config));
                    console.log('dragstart', event.dataTransfer?.getData('text/marker'));
                });
                //mm.addEventListener("dragend", (event) => {});
                makerContainer.append(mm);
            }
        }
    }
}

class NewMapDialog {
    private _dialog: HTMLDialogElement;
    private _form: HTMLFormElement;
    private _name: HTMLInputElement;
    private _fogColor: HTMLInputElement;
    private _file: HTMLInputElement;
    private _submit: HTMLButtonElement;

    onAccept = (mapName: string, img: Blob, color: string) => { return Promise.resolve() };

    constructor() {
        this._dialog = document.getElementById('new_map_dialog') as HTMLDialogElement;
        this._form = document.querySelector('#new_map_dialog form') as HTMLFormElement;
        this._name = document.querySelector('#new_map_dialog input[name="map_name"]') as HTMLInputElement;
        this._fogColor = document.querySelector('#new_map_dialog input[name="fog_color"]') as HTMLInputElement;
        this._file = document.querySelector('#new_map_dialog input[name="map_file"]') as HTMLInputElement;
        this._submit = document.querySelector('#new_map_dialog button[value="submit"]') as HTMLButtonElement;

        this._submit.addEventListener('click', (ev) => this._submitHandler(ev) );

        document.querySelector('#new_map_dialog button[value="cancel"]')!.addEventListener('click', (ev) => { this._form.reset() });
    }

    showModal() {
        this._dialog.showModal();
    }

    close() {
        this._dialog.close();
        this._form.reset();
    }

    private async _submitHandler(ev: Event) {
        if ( ! this._form.reportValidity() ) {
            return;
        }
        ev.preventDefault(); // We want to close the window once the image is loaded correctly.
        this._submit.disabled = true;
        try {
            const color = this._fogColor.value;
            const name = this._name.value;
            const img = this._file.files![0];
            await this.onAccept(name, img, color);
            this.close();
        } catch(ex) {
            snackBar.alert(`error ${ex}`); // TODO nicer error message.
        } finally {
            this._submit.disabled = false;
        }
    }
}

// Pagination monitors for hash changes in the URL and calls the appropriate callback to signal
// if the user moved to the landing page or to the map edit page.
class Pagination {
    onLanding = () => {};
    onEdit = (mapId: string, roomId: string) => {};

    constructor() {
        addEventListener("hashchange", (ev) => {
            const oldURLParts = ev.oldURL.split('#');
            if (oldURLParts.length == 1) {
                this.forceCheck();
            } else {
                this.forceCheck(oldURLParts[1])
            }
        });
    }

    navigateEditMap(id: string) {
        window.location.hash = this.makeEditMapLink(id);
    }

    makeEditMapLink(id: string) {
        return '#map=' + id;
    }

    forceCheck(oldHash: string = '') {
        const h = new URLSearchParams(window.location.hash.substring(1));

        if (oldHash) {
            const oldH = new URLSearchParams(oldHash);

            if (oldH.get('map') == h.get('map')) {
                return;
            }
        }

        if (h.has('map')) {
            const mapId = h.get('map')!;
            const roomId = h.get('room') || '';
            this.onEdit(mapId, roomId);
            document.body.classList.add('edit_mode');
        } else {
            document.body.classList.remove('edit_mode');
            this.onLanding();
        }
    }
}

// initMaster is the entrypoint called on page load.
async function initMaster() {
    // Do not await it here, we want to register all the event handlers
    // right away, otherwise early user interactions are lost.
    const storagePromise = MapStorage.init();
    const mapContainer = document.getElementById('map_container') as HTMLDivElement;
    const panAndZoom = new PanAndZoom({
            pan: document.getElementById('zoomable') as HTMLDivElement,
            zoomable: mapContainer,
            zoomInBtn: document.getElementById('zoom_in') as HTMLButtonElement,
            zoomResetBtn: document.getElementById('zoom_reset') as HTMLButtonElement,
            zoomOutBtn: document.getElementById('zoom_out') as HTMLButtonElement,
            zoomToFitBtn: document.getElementById('zoom_fit') as HTMLButtonElement,
        }
    );
    const painter = new Painter(mapContainer, panAndZoom);

    const mapList = document.getElementById('map_list') as HTMLElement;

    const playerLink = document.getElementById('player_link') as HTMLInputElement;
    const playerLinkShare = document.getElementById('player_link_share') as HTMLButtonElement;
    const serverStatus = document.getElementById('server_status') as HTMLInputElement;
    const disconnectedChip = document.getElementById('disconnected')!;
    const playersNum = document.getElementById('players_num') as HTMLInputElement;

    playerLinkShare.addEventListener('click', (ev) => {
        if ( playerLink.value == '' ) {
            snackBar.alert('Check your internet connection and try to interact with the map again to see if you can reconnect.');
            return;
        }
        try {
            navigator.share({
                url: playerLink.value,
                title: 'Fog of Dungeons',
            });
        } catch (ex) {
            // If browser doesn't support share window, let's copy to clipboard.
            navigator.clipboard.writeText(playerLink.value);
            snackBar.info('Link copied to clipboard!');
        }
    });

    let api: MasterPeerConnection | null;
    const pagination = new Pagination();
    pagination.onLanding = () => {
        if (api) {
            api.close();
            api = null;
        }
        storagePromise.then( storage => populateMapList(storage, mapList, (id: string) => pagination.makeEditMapLink(id)) );
        painter.reset();
    };
    pagination.onEdit = async (mapID: string, roomID: string) => {
        try {
            const storage = await storagePromise;
            api = new MasterPeerConnection(roomID);
            api.onPlayersChange = (numPlayers) => {
                playersNum.value = `${numPlayers}`;
            };
            api.onPlayerMessage = (playerID:string, msg:any) => {
                switch( msg.type ){
                    case 'pointer':
                        painter.point(msg.x, msg.y);
                        api?.sendMessage({content: 'pointer', data: {x: msg.x, y: msg.y}});
                    default:
                        console.log(`unknown message ${msg.type} from ${playerID}`);
                }
            }
            api.onConnectionChange = (room) => {
                if ( room === false ) {
                    disconnectedChip.style.visibility = 'visible';
                    serverStatus.value = 'disconnected';
                    playerLink.value = '';

                } else {
                    disconnectedChip.style.visibility = 'hidden';
                    serverStatus.value = `Room: ${room}`;
                    
                    const a = document.createElement('a')
                    a.href = `./player.html${window.location.search}#id=${room}`;
                    playerLink.value = a.href; // The browser creates the full URL for us.
                    a.remove();

                    const hashParams = new URLSearchParams(window.location.hash.substring(1));
                    hashParams.set('room', room);

                    window.location.hash = '#' + hashParams.toString();
                }
            };
            const onDefog = async() => {
                try {
                    painter.saveFog()
                        .then( f => storage.saveMapLayer(mapID, 'fog', f) );
                    await api!.sendMap(painter.saveMerged());
                } catch (ex) {
                    let msg = 'unknown error';
                    if ( ex instanceof Error ) {
                        msg = ex.message;
                    }
                    snackBar.alert(msg);
                }
            };

            const onMarkerChange = (markers: PositionedMarker[]) => {
                Promise.all([
                    api!.sendMarkers(markers),
                    storage.saveMapLayer(mapID, 'markers', markers)
                ]).catch( (ex) => snackBar.alert(ex.message) );
            }

            const map = await storage.getMap(mapID);

            await painter.setMap(map.base);
            // after the base map is set we can load the rest.
            painter.loadMarkers(map.markers, true);
            api!.sendMarkers(map.markers);
            await painter.setFog(map.fog);
            // Once the fog is set we can send the map to the players.
            painter.notifyDefogCallback = onDefog;
            painter.onMarkerChange = onMarkerChange;
            api!.sendMap(painter.saveMerged());
        } catch(ex) {
            let msg = 'unknown error';
            if ( ex instanceof Error ) {
                msg = ex.message
            }
            snackBar.alert(msg);
        }
    };
    pagination.forceCheck();

    const markerDranAndDrop = new MarkerDragAndDrop(document.querySelector('#makers-container') as HTMLElement)

    const newMapDialog = new NewMapDialog();
    newMapDialog.onAccept = async (name: string, img: Blob, color: string) : Promise<void> => {
        const storage = await storagePromise;
        painter.notifyDefogCallback = null;
        await painter.setMap(img);
        painter.fillFog(color);

        const base = painter.saveBase();
        const fog = painter.saveFog();

        const map = new StoredMap({
            title: name,
            base: await base,
            fog: await fog,
            markers: [],
        });

        await storage.saveMap(map); // We want to be sure it is committed.

        painter.reset();
        pagination.navigateEditMap(map.id);
    };

    document.getElementById('new_map_btn')!.addEventListener('click', () => {
        newMapDialog.showModal();
    });

    const fogOpacity = document.getElementById('fog_opacity') as HTMLInputElement;
    painter.fogOpacity = +fogOpacity.value / 100;
    fogOpacity.addEventListener('input', (ev) => {
        painter.fogOpacity = +(ev.target as HTMLInputElement).value / 100;
    });

    const defogSize = document.getElementById('defog_size') as HTMLInputElement;
    painter.cursorSize = +defogSize.value;
    defogSize.addEventListener('input', (ev) => {
        painter.cursorSize = +(ev.target as HTMLInputElement).value;
    });

    document.getElementById('undo')!.addEventListener('click', (ev) => painter.undo() );
    document.getElementById('reset_fog')!.addEventListener('click', (ev) => painter.resetFog() );
    document.getElementById('clear_markers')!.addEventListener('click', (ev) => painter.clearMarkers() );
    window.addEventListener('keydown', (ev) => {
        if (ev.ctrlKey && ev.key == 'z') {
            painter.undo();
        }
    });
}

window.addEventListener('load', (ev) => { initMaster() });

