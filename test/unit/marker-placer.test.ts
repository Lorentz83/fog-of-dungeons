// Unit tests for MarkerPlacer (ts/painter.mts): the drag interactions and
// the load() diffing logic. The pixel rendering is covered by the e2e
// tests.
//
// jsdom has no layout: the container size comes from inline styles (which
// jsdom does resolve) and the marker rectangles are stubbed explicitly.

import { MarkerPlacer } from '../../ts/painter.mjs'
import { MarkerIcon, PositionedMarker } from '../../ts/common.mjs'

const W = 500, H = 500

function makePlacer() {
    document.body.innerHTML = ''
    const container = document.createElement('div')
    container.style.width = W + 'px'
    container.style.height = H + 'px'
    document.body.appendChild(container)
    return { placer: new MarkerPlacer(container), container }
}

function icon(): MarkerIcon {
    return new MarkerIcon({ width: 34, height: 34, bgX: 0, bgY: 0, image: 'markers.png' })
}

// markerEl returns the draggable element of the i-th marker.
function markerEl(container: HTMLElement, i = 0): HTMLElement {
    const el = container.querySelectorAll('.marker')[i] as HTMLElement
    expect(el).toBeTruthy()
    return el
}

// stubRect fixes the bounding rectangle of a marker element, so that the
// drag computations see a coherent geometry.
function stubRect(el: HTMLElement, x: number, y: number, w = 34, h = 34) {
    Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON: () => ({}) }),
    })
}

// dragFrom simulates a pointer drag on a marker element from its current
// position to the given client coordinates.
function drag(el: HTMLElement, from: { x: number, y: number }, to: { x: number, y: number }) {
    el.dispatchEvent(new MouseEvent('pointerdown', { buttons: 1, clientX: from.x, clientY: from.y }))
    el.dispatchEvent(new MouseEvent('pointermove', { buttons: 1, clientX: to.x, clientY: to.y }))
    el.dispatchEvent(new MouseEvent('pointerup', { clientX: to.x, clientY: to.y }))
}

describe('MarkerPlacer', () => {
    afterEach(() => {
        document.body.innerHTML = ''
        jest.restoreAllMocks()
    })

    test('add centers the marker in the container and notifies the change', () => {
        const { placer } = makePlacer()
        const changes: any[][] = []
        placer.onMarkerChange = (prev, curr) => changes.push([prev, curr])

        placer.add(icon())

        expect(placer.getList().length).toBe(1)
        const m = placer.getList()[0]
        expect(m.x).toBe(Math.round(W / 2 - m.width / 2))
        expect(m.y).toBe(Math.round(H / 2 - m.height / 2))
        expect(changes.length).toBe(1)
        expect(changes[0][0]).toEqual([])       // previous state: no markers
        expect(changes[0][1].length).toBe(1)    // current state
    })

    test('dragging a marker moves it and notifies the previous position', () => {
        const { placer, container } = makePlacer()
        placer.add(icon())
        const el = markerEl(container)
        stubRect(el, 233, 233) // the centered position

        const changes: any[][] = []
        placer.onMarkerChange = (prev, curr) => changes.push([prev, curr])

        drag(el, { x: 250, y: 250 }, { x: 300, y: 280 })

        const m = placer.getList()[0]
        expect(m.x).toBe(300 - 17) // held offset within the marker: 250 - 233 = 17
        expect(m.y).toBe(280 - 17)
        expect(changes.length).toBe(1) // only the final event
        expect(changes[0][0][0].x).toBe(Math.round(W / 2 - 34 / 2)) // previous position
    })

    test('dropping a marker outside the map deletes it', () => {
        const { placer, container } = makePlacer()
        placer.add(icon())
        const el = markerEl(container)
        stubRect(el, 233, 233)

        const changes: any[][] = []
        placer.onMarkerChange = (prev, curr) => changes.push([prev, curr])

        drag(el, { x: 250, y: 250 }, { x: W + 50, y: H + 50 })

        expect(placer.getList().length).toBe(0)
        expect(changes.length).toBe(1)
        // The previous state must contain the deleted marker, so that the
        // undo can restore it, listed with its pre-drag position.
        expect(changes[0][0].some((m: PositionedMarker) =>
            m.x === Math.round(W / 2 - 34 / 2) && m.y === Math.round(H / 2 - 34 / 2))).toBe(true)
        expect(changes[0][1].length).toBe(0)
    })

    test('pressing space while dragging duplicates the marker', () => {
        const { placer, container } = makePlacer()
        placer.add(icon())
        const el = markerEl(container)
        stubRect(el, 233, 233)

        // Drag without releasing.
        el.dispatchEvent(new MouseEvent('pointerdown', { buttons: 1, clientX: 250, clientY: 250 }))
        el.dispatchEvent(new MouseEvent('pointermove', { buttons: 1, clientX: 260, clientY: 255 }))

        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))

        const list = placer.getList()
        expect(list.length).toBe(2)
        // The duplicate is at the same position, but it is another marker.
        expect(list[0].id).not.toBe(list[1].id)
        expect(list[0].x).toBe(list[1].x)
        expect(list[0].y).toBe(list[1].y)
    })

    test('space alone, without a drag in progress, does nothing', () => {
        const { placer } = makePlacer()
        placer.add(icon())

        document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))

        expect(placer.getList().length).toBe(1)
    })

    test('load moves the known markers, adds the new ones and deletes the missing ones', () => {
        const { placer } = makePlacer()
        placer.add(icon())
        placer.add(icon())
        const [m1, m2] = placer.getList()

        const m3 = new PositionedMarker(icon())
        m3.x = 10
        m3.y = 20

        placer.load([
            { ...m1, x: 111, y: 121 }, // moved
            m3,                        // new
            // m2 is not in the list: must be deleted
        ], false)

        const list = placer.getList()
        expect(list.length).toBe(2)
        const ids = list.map(m => m.id).sort()
        expect(ids).toEqual([m1.id, m3.id].sort())
        expect(list.find(m => m.id === m1.id)!.x).toBe(111)
        expect(list.find(m => m.id === m1.id)!.y).toBe(121)
    })

    test('reset removes all the markers', () => {
        const { placer } = makePlacer()
        placer.add(icon())
        placer.add(icon())

        placer.reset()

        expect(placer.getList().length).toBe(0)
    })
})
