import { PositionedMarker, MarkerIcon } from "./common.mjs"


// LiveMarker is a wrapper around a PositionedMarker which enables HTML interactions.
class LiveMarker {
    private _container: HTMLDivElement;
    private _target: HTMLDivElement | null;
    readonly config: PositionedMarker;
    
    constructor(container: HTMLDivElement, private _zoomFactor: ZoomFactor, config: PositionedMarker) {
        this.config = config;

        this._container = container;
        this._target = document.createElement('div');
        this._target.classList.add('marker');
        this._container.appendChild(this._target);
        
        this._target.style.position = 'absolute';
        this._target.style.width = this.config.width + 'px';
        this._target.style.height = this.config.height + 'px';

        this._target.style.backgroundImage = `url('${this.config.image}')`;
        this._target.style.backgroundPosition = `-${this.config.bgX}px -${this.config.bgY}px`;
        
        this._move(this.config.x, this.config.y);

        this._target.classList.add('marker_in');
        const target = this._target;
        setTimeout(() => {
            target.classList.remove('marker_in');
        }, 10); // Doesn't have to be the same of the transition time.
    }

    toJSON(): PositionedMarker {
        // Deep copy, so old references don't hold new positions.
        return JSON.parse(JSON.stringify(this.config));
    }

    get id() {
        return this.config.id;
    }

    private _move(x: number, y: number) {
        if ( this._target === null ) {
            return;
        }
        this.config.x = x;
        this.config.y = y;
        this._target.style.top = y + 'px';
        this._target.style.left = x + 'px';
    }

    // Updates the marker position.
    update(cfg: {x:number, y:number}) {
        // Object.assign(this, config); Do we want to support morphing?
        this._move(cfg.x, cfg.y)
    }
    
    private _outsideBoundaries(x:number, y:number) {
        const left = - this.config.width;
        const right = + getComputedStyle(this._container).getPropertyValue('width').slice(0,-2);
        const top = - this.config.height;
        const bottom = + getComputedStyle(this._container).getPropertyValue('height').slice(0,-2);
        return ( x < left || x > right || y < top || y > bottom );
    }

    makeDraggable(onChange: (old: PositionedMarker, curr: LiveMarker, final: boolean) => void) {
        if ( this._target === null ) {
            return;
        }

        this._target.style.cursor = 'grab';
        this._target.style.pointerEvents = 'auto';
        this._target.style.touchAction = 'pinch-zoom';
        
        let old: PositionedMarker
        let held = {x: 0, y: 0};
        let moving = false;

        this._target.addEventListener('contextmenu', (ev)=>{ // right click
            ev.preventDefault()
            old = this.toJSON();
            this.delete();
            onChange(old, this, true);
        });
        this._target.addEventListener('pointerdown', (ev)=>{
            if (ev.buttons != 1)
                return;
            ev.preventDefault();            
            moving = true;
            this._target!.setPointerCapture(ev.pointerId);
            held = relativeCoordinates(this._target!, ev.clientX, ev.clientY, this._zoomFactor);
            old = this.toJSON();
            this._target!.style.transition = 'unset'; // Disable transition on movement.
        });
        this._target.addEventListener('pointermove', (ev)=>{
            if (ev.buttons != 1)
                return;
            ev.preventDefault();
            const point = relativeCoordinates(this._container, ev.clientX, ev.clientY, this._zoomFactor);
            this._move(point.x - held.x, point.y - held.y);
            onChange(old, this, false);
        });
        this._target.addEventListener('pointerup', (ev)=>{
            // Pointerup doesn't have buttons.
            // Without trackign this the marker would jump on a middle click because
            // held and old are nit initialized.
            if ( !moving )
                return;
            moving = false;
            const point = relativeCoordinates(this._container, ev.clientX, ev.clientY, this._zoomFactor);
            const x = point.x - held.x;
            const y = point.y - held.y;
            this._move(x, y);
            this._target!.style.transition = ''; // Re-enable transition on movement.

            if ( this._outsideBoundaries(x, y) ) {
                this.delete();
            }
            onChange(old, this, true);
        });
    }

    delete() {
        if ( this._target === null ){
            return;
        }
        this._target.classList.add('marker_out');
        const target = this._target;
        setTimeout(() => { // Give time to the CSS transition.
            target.remove();
        }, 1000);
        this._target = null;
    }
    
    isDeleted() {
        return this._target == null;
    }
}

// MarkerPlacer allows a set of MarkerDescriptor to be placed and interacted in HTML.
export class MarkerPlacer {
    private _container: HTMLDivElement;
    private _markers = new Map<string, LiveMarker>();

    // onMarkerChange is the callback called every time the user interacts (moves or deletes) a marker.
    // The parameter is the list of actives markers.
    onMarkerChange = (prev: PositionedMarker[], curr: PositionedMarker[]) => {};
    
    private _makerDragged?: LiveMarker | null;

    constructor(container: HTMLDivElement, private _zoomFactor: ZoomFactor = noZoom) {
        this._container = container;
        this._container.style.overflow = 'hidden';

        document.addEventListener('keyup', (ev)=>{
            if ( this._makerDragged != null && ev.key == ' ' ) {
                ev.preventDefault();
                const cfg = this._makerDragged.config;
                this.add(cfg, {x: cfg.x, y: cfg.y})
            }
        });
    }

    // reset deletes all the markers.
    reset() {
        this._container.innerHTML = '';
        this._markers = new Map();
    }


    private svgContainer(svg: string, sizePx: number): HTMLDivElement {
        const p = document.createElement('div');
        this._container.appendChild(p);
        p.innerHTML = svg;
        p.firstElementChild?.setAttribute('width', `${sizePx}`);
        p.firstElementChild?.setAttribute('height', `${sizePx}`);
        p.style.width = `${sizePx}px`;
        p.style.height = `${sizePx}px`;
        p.style.position = 'absolute';
        p.style.color = 'red';
        return p;
    }

    // point creates a temporary pointer to highlight a place on the map.
    point(x: number, y: number) {
        const pointerSize = 40;
        x = x - pointerSize/2;
        y = y - pointerSize/2;

        const target = this.svgContainer(targetSvg, pointerSize);
        this._container.appendChild(target);
        target.style.top = `${y}px`;
        target.style.left = `${x}px`;
        target.classList.add('point_target');

        pulseAndDelete(target);

        // Find the first parent with scrollbars.
        let scrollable: HTMLElement | null = this._container;
        while ( true ) {
            scrollable = scrollable.parentElement;
            if ( scrollable == null ) {
                break
            }
            if ( scrollable.scrollWidth > scrollable.clientWidth || scrollable.scrollHeight > scrollable.clientHeight ) {
                break;
            }
        }
        if ( scrollable != null ) {
            const tBox = target.getBoundingClientRect();
            const vBox = scrollable.getBoundingClientRect();

            const cx = tBox.left + tBox.width / 2;
            const cy = tBox.top + tBox.height / 2;

            if ( cy < vBox.top || cy > vBox.bottom || cx < vBox.left || cx > vBox.right ) {
                // More than half target is out of the viewbox.
                // Let's add an arrow at the center of the viewbox pointing to the target.
                const arrow = this.svgContainer(arrowSvg, pointerSize);
                this._container.appendChild(arrow);
                
                // p.getBoundingClientRect().width is the size after the zoom is applied, since we know the 
                // "original" size we can calculate the zoom without having to pass it here.
                const zoom = arrow.getBoundingClientRect().width / pointerSize;

                const center = relativeCoordinates(this._container, vBox.left + vBox.width / 2 - pointerSize / 2, vBox.top + vBox.height / 2 - pointerSize / 2, zoom);
                arrow.style.top = `${center.y}px`;
                arrow.style.left = `${center.x}px`;
                arrow.classList.add('point_direction');

                const rot = Math.atan2(y - center.y, x - center.x);
                const transform = `rotate(${rot}rad)`;

                pulseAndDelete(arrow, transform);
            }
        } 
    }

    // adds a new marker
    add(mi: MarkerIcon, position?: {x: number, y: number}) {
        const old = this.getList();
        const cfg = new PositionedMarker(mi);

        // Center it in the container.
        let x = +getComputedStyle(this._container).getPropertyValue('width').slice(0,-2);
        let y = +getComputedStyle(this._container).getPropertyValue('height').slice(0,-2);
        if ( position ) {
            cfg.x = position.x;
            cfg.y = position.y;
        } else {
            cfg.x = Math.round( x / 2 - cfg.width / 2);
            cfg.y = Math.round( y / 2 - cfg.height / 2);
        }

        const m = new LiveMarker(this._container, this._zoomFactor, cfg);
        this._markers.set(cfg.id, m);
        this._makeDraggable(m);
        this.onMarkerChange(old, this.getList());
    }

    private _makeDraggable(m: LiveMarker) {
        m.makeDraggable( (oldM, marker, final) => {
            this._makerDragged = null;
            if (!final) {
                // TODO: it would be nice sending updates to the player every
                // now and then even if it is not the final position.
                this._makerDragged = marker;
                return;
            }
            const old = this.getList();
            if ( marker.isDeleted() ) {
                this._markers.delete(marker.id);
                old.push(oldM);
            } else {
                for ( let i = 0 ; i < old.length ; i++ ) {
                    if ( old[i].id === m.id ) {
                        old[i] = oldM;
                    }
                }
            }
            this.onMarkerChange(old, this.getList());
        });
    }

    getList(): PositionedMarker[] {
        return [...this._markers.values()].map(m => m.toJSON());
    }

    // Loads all the markers, markers already known (with the same ID) are moved.
    // Markers missing in the list are deleted.
    // New markers are added.
    // draggable defines if the new markers can be moved by the user.
    load(mm: PositionedMarker[], draggable: boolean) {
        const allIDs = new Set();
        for ( const cfg of mm ) {
            const id = cfg.id;
            allIDs.add(id);
            let m = this._markers.get(id);
            if ( m ) {
                m.update(cfg);
            } else {
                m = new LiveMarker(this._container, this._zoomFactor, cfg);
                if ( draggable ) {
                    this._makeDraggable(m);
                }
                this._markers.set(id, m);
            }
        }
        for (const [id, m] of this._markers) {
            if ( allIDs.has(id) ) {
                continue;
            }
            this._markers.delete(id);
            m.delete();
        }
    }
    
}

// CanvasCursor is a html canvas to render the size of a paintbrush.
class CanvasCursor {
    readonly element: HTMLCanvasElement;
    size = 30;
    blurMultiplier = .3;

    private _clearCursorTimer: number | undefined;

    constructor() {
        this.element = document.createElement('canvas');

        this.element.style.display = 'block';
        this.element.style.position = 'absolute';
        this.element.style.top = '0';
        this.element.style.pointerEvents = 'none';
    }

    previewSize() {
        // TODO don't move the cursor if it is still in position.
        const x = this.element.width / 2;
        const y = this.element.height / 2;
        this.move(x, y);
    }

    resize(x: number, y: number) {
        this.element.width = x;
        this.element.height = y;
        this.clear();
    }

    clear() {
        const ctx = this.element.getContext('2d')!;
        ctx.clearRect(0, 0, this.element.width, this.element.height);
    }
    
    move(x: number, y: number) {
        // Touchscreens cannot notify mouse leave event, so we hide the cursor after some inactivity.
        clearTimeout(this._clearCursorTimer);
        this._clearCursorTimer = setTimeout( () => {
            this.clear()
        }, 3000);
        
        const ctx = this.element.getContext('2d')!;
        const size = this.size / this.blurMultiplier / 2; // need to compensate for the blur.
        ctx.clearRect(0, 0, this.element.width, this.element.height);
        ctx.beginPath();
        ctx.strokeStyle = '#000';
        ctx.arc(x, y, size, 0, Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.strokeStyle = '#fff';
        ctx.arc(x, y, size, Math.PI, Math.PI * 2);
        ctx.stroke();
    }
}

class CustomCanvas {
    readonly element: HTMLCanvasElement

    constructor() {
        this.element = document.createElement('canvas');
        this.element.style.display = 'block';
    }

    resize(x: number, y: number) {
        this.element.width = x;
        this.element.height = y;
    }

    clear() {
        const ctx = this.element.getContext('2d')!;
        ctx.clearRect(0, 0, this.element.width, this.element.height);
    }

    fill(color: string) {
        const ctx = this.element.getContext('2d')!;
        ctx.reset(); // The ctx may still be set to erase by a previous defog.
        ctx.fillStyle = color;
        ctx.clearRect(0, 0, this.element.width, this.element.height);
        ctx.rect(0, 0, this.element.width, this.element.height);
        ctx.fill();
    }

    eraser(x: number, y: number, cfg: {cursorSize: number, blurMultiplier: number}) {
        const blurRadius = cfg.cursorSize * cfg.blurMultiplier;
        const ctx = this.element.getContext('2d')!;
        ctx.beginPath();
        ctx.globalCompositeOperation = `destination-out`;
        ctx.filter = `blur(${blurRadius}px)`;
        ctx.arc(x, y, cfg.cursorSize, 0, Math.PI * 2);
        ctx.fill();
    }

    exportBlob(type?: string | undefined, quality?: any): Promise<Blob> {
        return new Promise<Blob>( (resolve, reject) => {
            this.element.toBlob( (blob) => resolve(blob!) , type, quality);
        });
    }
    
    setImage(img: string | Blob, config: {resizeCanvas?: boolean, maxWidth?: number, maxHeight?: number, alpha?: boolean} = {}): Promise<void> {
        return new Promise((resolve, reject) => {
            const ri = document.createElement('img');
            ri.addEventListener('error', (ev) => {
                reject('cannot load image');
            });
            ri.addEventListener('load', (ev) => {
                try {
                    let w = this.element.width;
                    let h = this.element.height;
                    if ( config.resizeCanvas ) {
                        w = ri.width;
                        h = ri.height;
                        let maxWidth = config.maxWidth || 0;
                        let maxHeight = config.maxHeight || 0;
                        if ( w > 0 && w > maxWidth ) {
                            h = Math.floor(h * maxWidth / w);
                            w = maxWidth;
                        }
                        if ( h > 0 && h > maxHeight ) {
                            w = Math.floor(w * maxHeight / h);
                            h = maxHeight;
                        }
                        this.resize(w, h);
                    }

                    const ctx = this.element.getContext('2d', { alpha: config.alpha === true })!;
                    ctx.reset(); // defog sets the ctx to delete.
                    // The canvas must be cleared: drawing an image with
                    // transparent pixels (e.g. the fog) over the previous
                    // content would keep the old pixels visible.
                    ctx.clearRect(0, 0, this.element.width, this.element.height);
                    ctx.drawImage(ri, 0, 0, w, h);
                    resolve();
                } catch(e) {
                    reject(e);
                } finally {
                    ri.remove();
                    URL.revokeObjectURL(ri.src); // Ignores urls that ere not created by createObjectURL
                }
            })
            if ( img instanceof Blob ) {
                ri.src = URL.createObjectURL(img);
            } else {
                ri.src = img;
            }
        });
    }
}

export class Painter {
    private _lastSavedFogUndo = -1;
    private _undoList = new Array< string | PositionedMarker[] >();
    private _canvasBase: CustomCanvas;
    private _canvasFog: CustomCanvas;
    private _cursor: CanvasCursor;
    private _markerPlacer: MarkerPlacer;
    private _notifyDefogTimer?: number;

    maxWidth = 1024;
    maxHeight = 1024;
    exportFormat = 'image/jpeg';
    exportCompression = 0.9;
    notifyDefogCallback: (() => void) | null = null;
    onMarkerChange = (mm: PositionedMarker[]) => {};
    // onPing is called with the map coordinates when the user right clicks
    // on the map. The local pointer is already shown at that point.
    onPing = (x: number, y: number) => {};
    notifyDefogDelayMs = 500;
    maxUndo = 40;
    minSpanSaveUndoMS = 1000;
    
    get cursorSize() {
        return this._cursor.size;
    }
    set cursorSize(val: number) {
        this._cursor.size = val;
        this._cursor.previewSize();
    }

    set blurMultiplier(val: number) {
        this._cursor.blurMultiplier = val;
        this._cursor.previewSize();
    }
    get blurMultiplier() {
        return this._cursor.blurMultiplier;
    }
    
    set fogOpacity(val: number) {
        this._canvasFog.element.style.opacity = ''+val;
    }

    constructor(mapContainer: HTMLDivElement, zoomFactor: ZoomFactor = noZoom) {

        mapContainer.addEventListener('dragover', (event) => {
            event.preventDefault();
        });
        mapContainer.addEventListener('drop', (event) => {
            event.preventDefault();
            const d = event.dataTransfer?.getData('text/marker');
            if ( !d )
                return;
            const m = JSON.parse(d) as MarkerIcon;
            console.log('mapContainer drop', m, event)
            const pos = relativeCoordinates(mapContainer, event.clientX - m.width/2, event.clientY - m.height/2, zoomFactor);
            this._markerPlacer.add(m, pos)
        });

        this._canvasBase = new CustomCanvas();
        this._canvasFog = new CustomCanvas();
        this._cursor = new CanvasCursor();

        this._canvasFog.element.style.position = 'absolute';
        this._canvasFog.element.style.top = '0';

        const markerContainer = document.createElement('div');
        markerContainer.style.pointerEvents = 'none';
        markerContainer.style.position = 'absolute';
        markerContainer.style.top = '0';
        markerContainer.style.bottom = '0';
        markerContainer.style.left = '0';
        markerContainer.style.right = '0';

        this._markerPlacer = new MarkerPlacer(markerContainer, zoomFactor);
        
        mapContainer.style.position = 'relative';
        mapContainer.style.cursor = 'crosshair';
        mapContainer.style.width = 'fit-content';
        mapContainer.style.height = 'fit-content';
        // mapContainer.style.userSelect = 'none';
        mapContainer.style.touchAction = 'pinch-zoom';
        
        mapContainer.appendChild(this._canvasBase.element);
        mapContainer.appendChild(this._canvasFog.element);
        mapContainer.appendChild(this._cursor.element);
        
        mapContainer.appendChild(markerContainer);

        this.reset();
        
        this._markerPlacer.onMarkerChange = (prev: PositionedMarker[], curr: PositionedMarker[]) => {
            this._saveUndo(prev);
            this.onMarkerChange(curr);
        };

        let multiTouch = false;
        this._canvasFog.element.addEventListener('touchstart', (ev)=>{
            multiTouch = ev.touches.length > 1;
            if ( ! multiTouch ) {
                this._saveFogUndo(); 
            }
        });
        this._canvasFog.element.addEventListener('pointermove', (ev)=>{
            if ( multiTouch )
                return;
            this._canvasFog.element.setPointerCapture(ev.pointerId);
            
            const point = relativeCoordinates(mapContainer, ev.clientX, ev.clientY, zoomFactor);

            this._cursor.move(point.x, point.y);
            if (ev.buttons != 1)
                return;
            this.defog(point.x, point.y);
        });
        this._canvasFog.element.addEventListener('mousedown', (ev)=>{
            // Doesn't work on touch by design, so we can detect pinch zoom.
            multiTouch = false;

            if (ev.buttons != 1)
                return;
            const point = relativeCoordinates(mapContainer, ev.clientX, ev.clientY, zoomFactor);
            this._saveFogUndo();
            this.defog(point.x, point.y);
        });
        // The markers sit on top of the fog canvas and have their own
        // context menu, so only the right clicks on the bare map get here.
        this._canvasFog.element.addEventListener('contextmenu', (ev)=>{
            ev.preventDefault();
            const point = relativeCoordinates(mapContainer, ev.clientX, ev.clientY, zoomFactor);
            this.point(point.x, point.y);
            this.onPing(point.x, point.y);
        });
        this._canvasFog.element.addEventListener('mouseleave', (ev)=>  this._cursor.clear() );
    }
    
    addMarker(cfg: MarkerIcon) {
        this._markerPlacer.add(cfg);
    }

    loadMarkers(markers: PositionedMarker[], draggable: boolean) {
        this._markerPlacer.load(markers, draggable);
    }
    
    point(x: number, y: number) {
        this._markerPlacer.point(x, y);
    }

    reset() {
        const w = 200;
        const h = 200;
        this._canvasBase.resize(w, h);
        this._canvasFog.resize(w, h);
        this._cursor.resize(w, h);

        this._canvasFog.clear();
        this._canvasBase.fill('#ccc');
        this._markerPlacer.reset();
    }
    
    setFog(img: string | Blob): Promise<void> {
        return this._canvasFog.setImage(img, {alpha: true});
    }
    
    async setMap(img: string | Blob): Promise<void> {
        this._undoList = [];
        await this._canvasBase.setImage(img, {resizeCanvas: true, maxWidth: this.maxWidth, maxHeight: this.maxHeight});
        const w = this._canvasBase.element.width;
        const h = this._canvasBase.element.height;
        this._canvasFog.resize(w, h);
        this._cursor.resize(w, h);
        return Promise.resolve();
    }

    fillFog(color: string) {
        this._canvasFog.fill(color);
    }

    // resetFog re-covers the whole map with fog.
    // The fog color is sampled from the current (possibly partially erased)
    // fog, with a fallback for when no opaque pixel is left.
    resetFog(fallbackColor: string = '#aaaaaa') {
        this._saveUndo(this._canvasFog.element.toDataURL());
        this.fillFog(this._fogColor(fallbackColor));
        this._notifyDefog();
    }

    // clearMarkers removes all the markers from the map.
    clearMarkers() {
        const old = this._markerPlacer.getList();
        if ( old.length == 0 ) {
            return;
        }
        this._saveUndo(old);
        this._markerPlacer.load([], true);
        this.onMarkerChange(this._markerPlacer.getList());
    }

    // _fogColor returns the color of the fog, so that resetFog can restore it.
    private _fogColor(fallback: string): string {
        const canvas = this._canvasFog.element;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        for ( let i = 0 ; i < data.length ; i += 4 ) {
            if ( data[i + 3] != 0 ) {
                return `rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})`;
            }
        }
        return fallback;
    }

    defog(x: number, y: number) {
        this._canvasFog.eraser(x, y, {cursorSize: this.cursorSize, blurMultiplier: this.blurMultiplier});
        this._notifyDefog();
    }

    async undo() {
        const undo = this._undoList.pop();
        if ( undo === undefined ) {
            console.log('nothing to undo');
            return false;
        }

        if ( typeof undo === 'string' ) {
            await this.setFog(undo);
            this._notifyDefog();
        } else {
            this._markerPlacer.load(undo, true);
            this.onMarkerChange(this._markerPlacer.getList());
        }
        return true;
    }
    
    private _saveFogUndo() {
        if ( this.maxUndo <= 0 ) {
            return;
        }
        const n = performance.now();
        if ( n - this._lastSavedFogUndo < this.minSpanSaveUndoMS ) {
            return;
        }
        this._lastSavedFogUndo = n;
        
        this._saveUndo(this._canvasFog.element.toDataURL());
    }

    private _saveUndo(el: string | PositionedMarker[] ) {
        if ( this.maxUndo <= 0 ) {
            return;
        }
        this._undoList.push(el);
        if ( this._undoList.length > this.maxUndo ) {
            this._undoList = this._undoList.slice(- this.maxUndo);
        }
    }
    
    // flushDefog immediately runs the pending defog notification, if any,
    // bypassing the debounce delay. To be called before leaving the map
    // (e.g. to swap to another one) so that the last strokes are not lost.
    flushDefog() {
        if ( this._notifyDefogTimer === undefined ) {
            return;
        }
        clearTimeout(this._notifyDefogTimer);
        this._notifyDefogTimer = undefined;
        if ( this.notifyDefogCallback !== null ) {
            this.notifyDefogCallback();
        }
    }

    private _notifyDefog() {
        if ( this.notifyDefogCallback === null ) {
            return;
        }
        if ( this._notifyDefogTimer ) {
            clearTimeout(this._notifyDefogTimer);
            this._notifyDefogTimer = undefined;
        }
        this._notifyDefogTimer = setTimeout( () => {
            if (this.notifyDefogCallback)
                this.notifyDefogCallback();
        }, this.notifyDefogDelayMs);
    }

    saveBase() {
        return this._canvasBase.exportBlob(this.exportFormat, this.exportCompression);
    }

    saveFog() {
        return this._canvasFog.exportBlob('image/png'); // We need transparent here.
    }
    
    saveMerged() {
        const m = document.createElement('canvas');
        m.width = this._canvasBase.element.width;
        m.height = this._canvasBase.element.height;
        
        const ctx = m.getContext('2d')!;

        ctx.drawImage(this._canvasBase.element, 0, 0);
        ctx.drawImage(this._canvasFog.element, 0, 0);

        return m.toDataURL(this.exportFormat, this.exportCompression);
    }
}


interface ZoomFactor {
    get zoom():number
}

const noZoom = new class implements ZoomFactor {
    get zoom(): number {
        return 1;    
    }
}

export interface PanAndZoomConfig {
    pan: HTMLDivElement // The container, which will have scrollbars when needed.
    zoomable: HTMLElement // The content that will be zoomed. It should be the only child of pan.

    // Optional. Ideally buttons, but it simply attaches a click listener.
    zoomInBtn?: HTMLElement
    zoomResetBtn?: HTMLElement
    zoomOutBtn?: HTMLElement
    zoomToFitBtn?: HTMLElement
    fullscreenBtn?: HTMLElement
}

// Allows custom pan and zoom of an element within a container.
//
// The zoom can be changed by control + mouse wheel, pinch and zoom, or (optionally) 
// by button clicks registered by the constructor.
// The pan (scrolling wihtin the container) can be done my middle click and drag 
// and standard browser interactions. 
export class PanAndZoom implements ZoomFactor {
    private _pan: HTMLDivElement;
    private _zoomable: HTMLElement;
    private _zoom = 1;

    // Touchpad events are faster, so we can zoom less for each event.
    // Mouse wheel events are slower, so we need to zoom more to achieve the same "final spped".       
    private _zoomFineDelta = .01; // For fine zoom (toucpad)
    private _zoomCoarseDelta = .1; // For coarse zoom (buttons and mouse wheel) 
    
    // pan is the container, where scollbar is enabled.
    // zoomable is the content that can be zoomed.
    constructor(cfg: PanAndZoomConfig) {
        this._pan = cfg.pan;
        this._zoomable = cfg.zoomable;
        this._pan.addEventListener('wheel', ev => this.onWheel(ev) );

        let oldPos = new Point(0, 0);
        this._pan.addEventListener('pointerdown', ev => {
            if ( ev.buttons != 4 ) {
                return;
            }
            ev.preventDefault();
            oldPos = relativeCoordinates(this._pan, ev.clientX, ev.clientY);
        });
        this._pan.addEventListener('pointermove', ev => {
            if ( ev.buttons != 4 ) {
                return;
            }
            ev.preventDefault();
            const pos = relativeCoordinates(this._pan, ev.clientX, ev.clientY);
            const d = oldPos.sub(pos);
            this._pan.scrollTop += d.y;
            this._pan.scrollLeft += d.x;
            oldPos = pos;
        });

        // Optional event listeners.
        if ( cfg.zoomInBtn ) {
            cfg.zoomInBtn.addEventListener('click', () => this._zoomIn(this.centerPanCoordinates(), this._zoomCoarseDelta) );
        }
        if ( cfg.zoomOutBtn ) {
            cfg.zoomOutBtn.addEventListener('click', () => this._zoomOut(this.centerPanCoordinates(), this._zoomCoarseDelta) );
        }
        if ( cfg.zoomResetBtn ) {
            cfg.zoomResetBtn.addEventListener('click', () => this._zoomAndPan(this.centerPanCoordinates(), 1) );
        }
        if ( cfg.zoomToFitBtn ) {
            cfg.zoomToFitBtn.addEventListener('click', () => this.zoomToFit() );
        }

        if ( cfg.fullscreenBtn ) {
            cfg.fullscreenBtn.addEventListener('click', () => this._pan.requestFullscreen() );
            this._pan.addEventListener('fullscreenchange', () => {
                if (document.fullscreenElement) { // entering fullscreen.
                    this.zoomToFit();
                    // TODO: here we could center the image in a flexbox.
                    // but the zoom wouldn't be centered anymore under the cursor, because the scroll is adjusted
                    // with the assumption that the image keeps the top left corner in a fixed position.
                }
            });
        }
    }

    private onWheel(ev: WheelEvent) {
        if ( ev.ctrlKey ) { // This includes pinch zoom on touchpad.
            ev.preventDefault();

            let delta = this._zoomFineDelta;
            if ( ev.deltaMode == ev.DOM_DELTA_LINE ) { // This is likely a mouse.
                delta = this._zoomCoarseDelta;
            }
            const panCoordinates = relativeCoordinates(this._pan, ev.clientX, ev.clientY)
            if ( ev.deltaY < 0) {
                this._zoomIn(panCoordinates, delta)
            } else if ( ev.deltaY > 0) {
                this._zoomOut(panCoordinates, delta)
            }
        }
    }

    private centerPanCoordinates() {
        const r = this._pan.getBoundingClientRect();
        return new Point(r.width / 2, r.height / 2);
    }

    zoomToFit() {
        const box = this._pan.getBoundingClientRect();

        const availableSpace = new Point(box.width, box.height);
        const styling = getComputedStyle(this._pan);
        availableSpace.x -= +styling.getPropertyValue('padding-left').slice(0,-2);
        availableSpace.x -= +styling.getPropertyValue('padding-right').slice(0,-2);
        availableSpace.y -= +styling.getPropertyValue('padding-top').slice(0,-2);
        availableSpace.y -= +styling.getPropertyValue('padding-bottom').slice(0,-2);

        const content = this._zoomable.getBoundingClientRect();
        const objSize = new Point(content.width, content.height).div(this._zoom); // Reverse zoom to get the real size.

        const w = availableSpace.x / objSize.x;
        const h = availableSpace.y / objSize.y;
        const zoom = Math.min(w, h);

        console.log("w", box.width, content.width / this.zoom, w, zoom)
        console.log("h" ,box.height, content.height/ this.zoom, h, zoom)
        this._zoomAndPan(new Point(box.width/2, box.height/2), zoom);
    }

    private _zoomOut(panCoordinates: Point, delta: number) {
        const noScrollBars = ( this._pan.scrollHeight <= this._pan.clientHeight && 
                        this._pan.scrollWidth <= this._pan.clientWidth )
        if ( noScrollBars || this._zoom < .3 ) {
            // noScrollBars deosn't work well on firefox 161 because it doesn't remove the scrollbars on zooming out.
            // So we add a hard limit.
            return;
        }
        this._zoomAndPan(panCoordinates, this._zoom - delta);
    }

    private _zoomIn(panCoordinates: Point, delta: number) {
        if ( this.zoom > 3 ) { // Pretty arbirary limit.
            return;
        }
        this._zoomAndPan(panCoordinates, this._zoom + delta);
    }

    private _zoomAndPan(panCoordinates: Point, newZoom: number) {
        const scroll = new Point(this._pan.scrollLeft, this._pan.scrollTop);
         // This is the coordinates of the mouse relative to the whole area in the pan element.
        const oldP = panCoordinates.add(scroll);
        // This is where oldP will land after the zoom. We transform it twice, back to the current zoom and to the new zoom.
        const newP = oldP.mult( newZoom / this.zoom );
        // This is how the point will move. Hence how we have to adjust the scroll to keep it still.
        const delta = newP.sub(oldP);

        this._pan.scrollTop += delta.y
        this._pan.scrollLeft += delta.x

        this._zoom = newZoom;
        this._zoomable.style.zoom = '' + this._zoom;
    }

    get zoom():number {
        return this._zoom
    }
}

function relativeCoordinates(obj: HTMLElement, x: number, y: number, zoomFactor: number | ZoomFactor = 1) {
    const styling = getComputedStyle(obj);
    const topBorder = + styling.getPropertyValue('border-top-width').slice(0,-2);
    const leftBorder = + styling.getPropertyValue('border-left-width').slice(0,-2);

    const rect = obj.getBoundingClientRect();

    const zf = ( typeof zoomFactor === 'number' ) ? zoomFactor : zoomFactor.zoom;

    return new Point(
        ( x - rect.left - leftBorder ) / zf, 
        ( y - rect.top - topBorder ) / zf,
    );
}

class Point {
    x: number;
    y: number;

    constructor(a: {x:number, y:number} | number, b: number | undefined = undefined) {
        if ( typeof a === 'number' ) {
            if ( typeof b === 'number' ) {
                this.x = a;
                this.y = b;
            } else {
                throw new Error("pointer class: cannot mix object and number parameters in constructor");
            }
        } else {
            this.x = a.x;
            this.y = a.y
        }
    }

    mult(v: number): Point {
        return new Point(this.x * v, this.y * v);
    }
    div(v: number): Point {
        return new Point(this.x / v, this.y / v);
    }
    add(v: Point): Point {
        return new Point(this.x + v.x, this.y + v.y);
    }
    sub(v: Point): Point {
        return new Point(this.x - v.x, this.y - v.y);
    }
}

function pulseAndDelete(el: HTMLElement, extraTransform: string = '') {
    const pulse = new KeyframeEffect(el, 
        [ // keyframes
            { 
                transform: "scale(450%) " + extraTransform,
                opacity: '0',
            },
            { 
                transform: "scale(100%) " + extraTransform,
                opacity: '1',
            },
            { 
                transform: "scale(150%) " + extraTransform,
            },
            { 
                transform: "scale(90%) " + extraTransform,
            },
            { 
                transform: "scale(110%) " + extraTransform,
                opacity: '1',
            },
            { 
                transform: "scale(0%) " + extraTransform,
                opacity: '0',
            },
        ],
        {
            // keyframe options
            duration: 3000,
            direction: "alternate",
            easing: "ease-in-out",
            iterations: 1,
        },
    );
    const a = new Animation(pulse, document.timeline);
    a.play();
    a.onfinish = ()=>{
        el.remove();
    };
}

const targetSvg = `
<svg viewBox="0 0 24 24" height="24px" width="24px" fill="#F00" version="1.1" xmlns="http://www.w3.org/2000/svg">
  <path d="M 12 0.25195312 A 0.75 0.75 0 0 0 11.25 1.0019531 L 11.25 2.7734375 C 6.7437544 3.13663 3.13663 6.7437544 2.7734375 11.25 L 1.0019531 11.25 A 0.75 0.75 0 0 0 0.25195312 12 A 0.75 0.75 0 0 0 1.0019531 12.75 L 2.7734375 12.75 C 3.13663 17.256245 6.7437544 20.86337 11.25 21.226562 L 11.25 22.998047 A 0.75 0.75 0 0 0 12 23.748047 A 0.75 0.75 0 0 0 12.75 22.998047 L 12.75 21.226562 C 17.256245 20.86337 20.86337 17.256245 21.226562 12.75 L 22.998047 12.75 A 0.75 0.75 0 0 0 23.748047 12 A 0.75 0.75 0 0 0 22.998047 11.25 L 21.226562 11.25 C 20.86337 6.7437544 17.256245 3.13663 12.75 2.7734375 L 12.75 1.0019531 A 0.75 0.75 0 0 0 12 0.25195312 z M 12 4.2441406 C 16.292252 4.2441406 19.755859 7.7077479 19.755859 12 C 19.755859 16.292252 16.292252 19.755859 12 19.755859 C 7.7077479 19.755859 4.2441406 16.292252 4.2441406 12 C 4.2441406 7.7077479 7.7077479 4.2441406 12 4.2441406 z M 12 7.2753906 C 9.4000311 7.2753906 7.2753906 9.4000311 7.2753906 12 C 7.2753906 14.599969 9.4000311 16.724609 12 16.724609 C 14.599969 16.724609 16.724609 14.599969 16.724609 12 C 16.724609 9.4000311 14.599969 7.2753906 12 7.2753906 z M 12 8.7753906 C 13.789309 8.7753906 15.224609 10.210691 15.224609 12 C 15.224609 13.789309 13.789309 15.224609 12 15.224609 C 10.210691 15.224609 8.7753906 13.789309 8.7753906 12 C 8.7753906 10.210691 10.210691 8.7753906 12 8.7753906 z " />
</svg>
`;

const arrowSvg = `
<svg viewBox="0 0 24 24" height="24px" width="24px" fill="#F00" version="1.1" xmlns="http://www.w3.org/2000/svg">
  <path d="M 14.973393,7.042969 V 8.25 c 0,0 -0.0019,0.798124 0.199219,1.703125 0.09647,0.434128 0.268795,0.884425 0.523437,1.296875 H 11.813237 L 8.4108925,7.96875 a 0.60000002,0.60000002 0 0 0 -0.849609,0.01563 0.60000002,0.60000002 0 0 0 0.01563,0.847656 l 2.5078135,2.417969 H 8.0925335 L 4.8171429,7.976562 a 0.60000002,0.60000002 0 0 0 -0.8476562,0 0.60000002,0.60000002 0 0 0 0,0.847657 L 6.3952675,11.25 H 4.4929241 L 1.2175335,7.976562 a 0.60000002,0.60000002 0 0 0 -0.8476562,0 0.60000002,0.60000002 0 0 0 0,0.847657 L 3.5456585,12 0.3698773,15.175781 a 0.60000002,0.60000002 0 0 0 0,0.847656 0.60000002,0.60000002 0 0 0 0.8476562,0 L 4.4929241,12.75 h 1.9023434 l -2.4257808,2.425781 a 0.60000002,0.60000002 0 0 0 0,0.847656 0.60000002,0.60000002 0 0 0 0.8476562,0 L 8.0925335,12.75 h 1.9921885 l -2.5078135,2.417969 a 0.60000002,0.60000002 0 0 0 -0.01563,0.847656 0.60000002,0.60000002 0 0 0 0.849609,0.01563 l 3.4023445,-3.28125 h 3.882812 C 15.441402,13.162455 15.26908,13.612751 15.172607,14.04688 14.971495,14.951876 14.973388,15.75 14.973388,15.75 v 1.207031 l 0.853516,-0.853515 c 1.382153,-1.382149 4.367938,-2.899989 6.554692,-3.628907 L 23.805424,12 22.381596,11.52539 C 20.194842,10.796472 17.209057,9.278633 15.826909,7.896484 Z" />
</svg>
`;
