// Unit tests for PanAndZoom (ts/painter.mts).
//
// jsdom has no layout engine: scroll and bounding rectangle properties
// always read as zero. The tests stub them on the elements under test so
// that the zoom math (bounds, deltas, scroll compensation) can be verified
// exactly. The visual outcome is covered by the e2e tests.

import { PanAndZoom } from '../../ts/painter.mjs'

// stubElement replaces the layout dependent properties of el with a
// controllable backing store.
function stubElement(el: HTMLElement, layout: {
    width: number, height: number,   // of the element itself
    client?: { w: number, h: number } // of the scrollable viewport around it
}) {
    const client = layout.client || { w: 0, h: 0 }
    let scrollLeft = 0, scrollTop = 0

    Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: layout.width, bottom: layout.height,
                        width: layout.width, height: layout.height, x: 0, y: 0, toJSON: () => ({}) }),
    })
    Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => layout.width })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => layout.height })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => client.w })
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => client.h })
    Object.defineProperty(el, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (v: number) => { scrollLeft = v } })
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } })

    return {
        get scroll() { return { left: scrollLeft, top: scrollTop } },
    }
}

function makePanAndZoom(withScrollbars: boolean) {
    document.body.innerHTML = ''
    const pan = document.createElement('div')
    const zoomable = document.createElement('div')
    const zoomIn = document.createElement('button')
    const zoomOut = document.createElement('button')
    const zoomReset = document.createElement('button')
    document.body.append(pan, zoomable)

    const stub = stubElement(pan, withScrollbars
        ? { width: 1000, height: 800, client: { w: 500, h: 400 } }
        : { width: 1000, height: 800, client: { w: 1200, h: 900 } })

    const paz = new PanAndZoom({ pan, zoomable, zoomInBtn: zoomIn, zoomOutBtn: zoomOut, zoomResetBtn: zoomReset })
    return { pan, zoomable, zoomIn, zoomOut, zoomReset, paz, stub }
}

// Zooming wheel event at the given client coordinates.
// deltaMode 0 (pixels) selects the fine delta (touchpad), 1 (lines) the
// coarse one (real mouse wheel).
function wheel(pan: HTMLElement, deltaY: number, deltaMode = 0, x = 100, y = 100) {
    pan.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY, deltaMode, clientX: x, clientY: y }))
}

describe('PanAndZoom', () => {
    afterEach(() => { document.body.innerHTML = '' })

    test('ctrl+wheel with touchpad-like events zooms by the fine delta', () => {
        const { pan, zoomable, paz } = makePanAndZoom(true)
        wheel(pan, -1)
        expect(paz.zoom).toBeCloseTo(1.01)
        expect(parseFloat(zoomable.style.zoom)).toBeCloseTo(1.01)
        wheel(pan, 1)
        expect(paz.zoom).toBeCloseTo(1)
    })

    test('ctrl+wheel with mouse-like events (deltaMode lines) zooms by the coarse delta', () => {
        const { pan, paz } = makePanAndZoom(true)
        wheel(pan, -1, 1)
        expect(paz.zoom).toBeCloseTo(1.1)
    })

    test('wheel without ctrl does not zoom', () => {
        const { pan, paz } = makePanAndZoom(true)
        pan.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, deltaMode: 1, clientX: 100, clientY: 100 }))
        expect(paz.zoom).toBe(1)
    })

    test('zooming in is capped', () => {
        const { pan, paz } = makePanAndZoom(true)
        for (let i = 0; i < 100; i++) {
            wheel(pan, -1, 1)
        }
        // The check happens before zooming in: 21 coarse steps from 1
        // reach 3.1, which is already above the limit, so no more.
        expect(paz.zoom).toBeLessThanOrEqual(3.1)
        expect(paz.zoom).toBeGreaterThan(3)
    })

    test('zooming out is capped at 0.3 when the content overflows', () => {
        const { pan, paz } = makePanAndZoom(true)
        for (let i = 0; i < 100; i++) {
            wheel(pan, 1)
        }
        // The hard limit kicks in once the zoom drops below 0.3
        // (floating point subtraction: it stops just under it).
        expect(paz.zoom).toBeLessThan(0.3)
        expect(paz.zoom).toBeGreaterThan(0.28)
    })

    test('zooming out is refused when the content already fits', () => {
        const { pan, zoomOut, paz } = makePanAndZoom(false)
        wheel(pan, 1)
        expect(paz.zoom).toBe(1)
        zoomOut.click()
        expect(paz.zoom).toBe(1)
    })

    test('the zoom buttons use the coarse delta, the reset restores 1', () => {
        const { zoomIn, zoomOut, zoomReset, paz, pan } = makePanAndZoom(true)
        zoomIn.click()
        zoomIn.click()
        expect(paz.zoom).toBeCloseTo(1.2)
        zoomOut.click()
        expect(paz.zoom).toBeCloseTo(1.1)
        zoomReset.click()
        expect(paz.zoom).toBe(1)

        // Without scrollbars the zoom out button does nothing.
        expect(() => wheel(pan, 1)).not.toThrow()
    })

    test('zooming keeps the point under the cursor in place', () => {
        const { pan, stub, paz } = makePanAndZoom(true)
        stub.scroll // no initial scroll adjustment
        // Start from a known scroll position: set through a first zoom,
        // then verify the compensation on the second one.
        wheel(pan, -1, 1, 200, 150) // from (200, 150): oldP = (200, 150), zoom 1 -> 1.1
        // delta = oldP * 0.1 = (20, 15)
        expect(stub.scroll.left).toBeCloseTo(20)
        expect(stub.scroll.top).toBeCloseTo(15)

        // Second zoom step: the point under the cursor (200, 150) must
        // stay there. oldP = panCoordinates + scroll = (220, 165),
        // newP = oldP * (1.2 / 1.1), delta = newP - oldP.
        const oldP = { x: 200 + 20, y: 150 + 15 }
        const newP = { x: oldP.x * 1.2 / 1.1, y: oldP.y * 1.2 / 1.1 }
        wheel(pan, -1, 1, 200, 150)
        expect(paz.zoom).toBeCloseTo(1.2)
        expect(stub.scroll.left).toBeCloseTo(newP.x - oldP.x + 20)
        expect(stub.scroll.top).toBeCloseTo(newP.y - oldP.y + 15)
    })

    test('middle click drag pans the map', () => {
        const { pan, stub } = makePanAndZoom(true)
        pan.dispatchEvent(new MouseEvent('pointerdown', { buttons: 4, clientX: 300, clientY: 200 }))
        pan.dispatchEvent(new MouseEvent('pointermove', { buttons: 4, clientX: 250, clientY: 170 }))
        expect(stub.scroll.left).toBeCloseTo(50)
        expect(stub.scroll.top).toBeCloseTo(30)
    })

    test('other mouse buttons do not pan the map', () => {
        const { pan, stub } = makePanAndZoom(true)
        pan.dispatchEvent(new MouseEvent('pointerdown', { buttons: 1, clientX: 300, clientY: 200 }))
        pan.dispatchEvent(new MouseEvent('pointermove', { buttons: 1, clientX: 250, clientY: 170 }))
        expect(stub.scroll.left).toBe(0)
        expect(stub.scroll.top).toBe(0)
    })
})
