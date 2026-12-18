// Unit tests for the undo stack of the Painter (ts/painter.mts).
//
// They focus on the stack mechanics (what is saved, when, and in which
// order it is restored): the actual pixel rendering is covered by the
// end to end tests, which run against a real browser canvas.
//
// Some assertions peek at private fields (e.g. _undoList): the undo stack
// is internal state with no public accessor, and exposing it just for the
// tests would be worse.

import { Painter } from '../../ts/painter.mjs'
import { MarkerIcon, PositionedMarker } from '../../ts/common.mjs'

function icon(): MarkerIcon {
    return new MarkerIcon({ width: 10, height: 10, bgX: 0, bgY: 0, image: 'markers.png' })
}

describe('Painter undo stack', () => {
    let container: HTMLDivElement
    let painter: Painter
    // Last marker list notified through the public callback.
    let markers: PositionedMarker[]

    beforeEach(() => {
        container = document.createElement('div')
        document.body.appendChild(container)
        painter = new Painter(container)
        markers = []
        painter.onMarkerChange = (mm) => { markers = mm }
    })

    afterEach(() => {
        container.remove()
        jest.restoreAllMocks()
    })

    test('undo with an empty stack does nothing and returns false', async () => {
        expect(await painter.undo()).toBe(false)
    })

    test('clearMarkers is undoable and restores the markers as they were', async () => {
        painter.addMarker(icon())
        painter.addMarker(icon())
        expect(markers.length).toBe(2)

        const before = [...markers]

        painter.clearMarkers()
        expect(markers.length).toBe(0)

        expect(await painter.undo()).toBe(true)
        expect(markers.length).toBe(2)

        // The restored markers are the same objects, positions included.
        const after = markers.map(m => m.id).sort()
        expect(after).toEqual(before.map(m => m.id).sort())
        const b = before.find(m => m.id === markers[0].id)!
        expect(markers[0].x).toBe(b.x)
        expect(markers[0].y).toBe(b.y)
    })

    test('fog and marker changes are undone in LIFO order, across types', async () => {
        painter.addMarker(icon())
        painter.addMarker(icon())
        painter.clearMarkers()

        painter.resetFog()
        // resetFog snapshots the pre-reset fog to allow the undo.
        const fogSnapshot = (painter as any)._undoList.at(-1)
        expect(typeof fogSnapshot).toBe('string')

        // Restoring the fog goes through setFog, which needs to decode an
        // image: not supported by jsdom. Intercept it to observe what the
        // undo restores (the e2e tests cover the real restoration).
        const restored: unknown[] = []
        ;(painter as any).setFog = async (img: unknown) => { restored.push(img) }

        // The most recent change (the fog reset) is undone first.
        expect(await painter.undo()).toBe(true)
        expect(restored).toEqual([fogSnapshot])
        expect(markers.length).toBe(0) // markers not touched by this undo

        // Then the marker clearing.
        expect(await painter.undo()).toBe(true)
        expect(markers.length).toBe(2)
    })

    test('the undo stack is capped at maxUndo entries, keeping the most recent', () => {
        painter.maxUndo = 3
        const p = painter as any
        for (let i = 0; i < 10; i++) {
            p._saveUndo([{ id: 'm' + i }])
        }

        expect(p._undoList.length).toBe(3)
        expect(p._undoList[0]).toEqual([{ id: 'm7' }])
        expect(p._undoList[2]).toEqual([{ id: 'm9' }])
    })

    test('maxUndo = 0 disables the undo', async () => {
        painter.maxUndo = 0

        painter.addMarker(icon())
        painter.clearMarkers()
        painter.resetFog()

        expect((painter as any)._undoList.length).toBe(0)
        expect(await painter.undo()).toBe(false)
        // The actions themselves must still work.
        expect(markers.length).toBe(0)
    })

    test('fog snapshots are throttled: strokes within the span produce a single entry', () => {
        // _saveFogUndo measures time with performance.now: mocking it keeps
        // the test hermetic instead of sleeping for the whole span.
        const now = jest.spyOn(performance, 'now')
        const fogCanvas = (painter as any)._canvasFog.element

        now.mockReturnValueOnce(1000)
        fogCanvas.dispatchEvent(new MouseEvent('mousedown', { buttons: 1 }))
        expect((painter as any)._undoList.length).toBe(1)

        // A second stroke shortly after does not push another snapshot.
        now.mockReturnValueOnce(1200)
        fogCanvas.dispatchEvent(new MouseEvent('mousedown', { buttons: 1 }))
        expect((painter as any)._undoList.length).toBe(1)

        // Once the span has passed, the next stroke is saved again.
        now.mockReturnValueOnce(2500)
        fogCanvas.dispatchEvent(new MouseEvent('mousedown', { buttons: 1 }))
        expect((painter as any)._undoList.length).toBe(2)
    })
})
