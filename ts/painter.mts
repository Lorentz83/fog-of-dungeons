import { PositionedMarker, MarkerIcon } from "./common.mjs"


// LiveMarker is a wrapper around a PositionedMarker which enables HTML interactions.
class LiveMarker {
    private _container: HTMLDivElement;
    private _target: HTMLDivElement | null;
    readonly config: PositionedMarker;
    
    constructor(container: HTMLDivElement, private _positioner: PanAndZoom, config: PositionedMarker) {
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
        this._target.addEventListener('pointerdown', (ev)=>{
            if (ev.buttons != 1)
                return;
            ev.preventDefault();            
            this._target!.setPointerCapture(ev.pointerId);
            held = relativeCoordinates(this._target!, ev.clientX, ev.clientY);
            old = this.toJSON();
            this._target!.style.transition = 'unset'; // Disable transition on movement.
        });
        this._target.addEventListener('pointermove', (ev)=>{
            if (ev.buttons != 1)
                return;
            ev.preventDefault();
            const point = this._positioner.coordinatesRelativeToZoomable(ev.clientX, ev.clientY);
            this._move(point.x - held.x, point.y - held.y);
            onChange(old, this, false);
        });
        this._target.addEventListener('pointerup', (ev)=>{
            // Pointerup doesn't have buttons.
            const point = this._positioner.coordinatesRelativeToZoomable(ev.clientX, ev.clientY);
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

    constructor(container: HTMLDivElement, private _positioner: PanAndZoom) {
        this._container = container;
        this._container.style.overflow = 'hidden';

        document.addEventListener('keydown', (ev)=>{
            if ( this._makerDragged != null && ev.key == ' ') {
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

    // point creates a temporary pointer to highlight a place on the map.
    point(x: number, y: number) {
        const s = 40;
        x = x - s/2;
        y = y - s/2;

        const p = document.createElement('div');
        this._container.appendChild(p);
        p.style.border = '5px solid red';
        p.style.boxSizing = 'border-box';
        p.style.width = `${s}px`;
        p.style.height = `${s}px`;
        p.style.borderRadius = `${s}px`;
        p.style.position = 'absolute';
        p.style.top = `${y}px`;
        p.style.left = `${x}px`;

        const pulse = new KeyframeEffect(p, 
            [ // keyframes
                { 
                    transform: "scale(450%)",
                    opacity: '0',
                },
                { 
                    transform: "scale(100%)",
                    opacity: '1',
                },
                { 
                    transform: "scale(150%)",
                },
                { 
                    transform: "scale(90%)",
                },
                { 
                    transform: "scale(110%)",
                    opacity: '1',
                },
                { 
                    transform: "scale(0%)",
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
            p.remove();
        };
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

        const m = new LiveMarker(this._container, this._positioner, cfg);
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
                m = new LiveMarker(this._container, this._positioner, cfg);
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
        ctx.clearRect(0, 0, this.element.width, this.element.width);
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

    constructor(mapContainer: HTMLDivElement, positioner: PanAndZoom) {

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
            const pos = positioner.coordinatesRelativeToZoomable(event.clientX - m.width/2, event.clientY - m.height/2);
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

        this._markerPlacer = new MarkerPlacer(markerContainer, positioner);
        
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
            
            const point = positioner.coordinatesRelativeToZoomable(ev.clientX, ev.clientY);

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
            const point = positioner.coordinatesRelativeToZoomable(ev.clientX, ev.clientY);
            this._saveFogUndo();
            this.defog(point.x, point.y);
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
        this._undoList.push(el);
        if ( this._undoList.length > this.maxUndo ) {
            this._undoList.slice(- this.maxUndo);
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


export class PanAndZoom {

    private zoom = 1;
    private _zoomDelta = .01;
    
    // pan is the container, where scollbar is enabled.
    // zoomable is the content that can be zoomed.
    constructor(public readonly pan: HTMLElement, public readonly zoomable :HTMLElement) {
        pan.addEventListener('wheel', ev => this.onWheel(ev) );
        console.log('PanAndZoom init done 6');
    }

    private onWheel(ev: WheelEvent) {
        if ( ev.ctrlKey ) { // This includes pinch zoom on touchpad.
            ev.preventDefault();
            if ( ev.deltaY < 0) {
                this.zoomIn()
            } else if ( ev.deltaY > 0) {
                this.zoomOut()
            }
        }
    }

    zoomOut() {
        if ( this.pan.scrollHeight <= this.pan.clientHeight && 
            this.pan.scrollWidth <= this.pan.clientWidth ) {
            // The image fits, nothing to do;
            return;
        }
        this.zoom -= this._zoomDelta;
        this.zoomable.style.zoom = '' + this.zoom;
    }

    zoomIn() {
        if ( this.zoom > 3 ) {
            return;
        }
        this.zoom += this._zoomDelta;
        this.zoomable.style.zoom = '' + this.zoom;
    }

    coordinatesRelativeToZoomable(x: number, y: number) {
        const obj = this.zoomable;
        const styling = getComputedStyle(obj);
        const topBorder = + styling.getPropertyValue('border-top-width').slice(0,-2);
        const leftBorder = + styling.getPropertyValue('border-left-width').slice(0,-2);

        const rect = obj.getBoundingClientRect();


        return {
            x : ( x - rect.left - leftBorder ) / this.zoom, 
            y : ( y - rect.top - topBorder ) / this.zoom,
        };
    }
}

function relativeCoordinates(obj: HTMLElement, x: number, y: number) {
    const styling = getComputedStyle(obj);
    const topBorder = + styling.getPropertyValue('border-top-width').slice(0,-2);
    const leftBorder = + styling.getPropertyValue('border-left-width').slice(0,-2);

    const rect = obj.getBoundingClientRect();

    return {
        x : x - rect.left - leftBorder, 
        y : y - rect.top - topBorder
    };
}
