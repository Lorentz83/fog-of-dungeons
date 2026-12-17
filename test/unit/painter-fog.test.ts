// Unit tests for the fog painting of the Painter (ts/painter.mts).
//
// jsdom cannot decode images, so only the color handling is tested here:
// the canvas mock reports no opaque pixel, which is exactly the condition
// for the fallback color. The real color sampling is covered by the e2e
// tests.

import { Painter } from '../../ts/painter.mjs'

describe('Painter fog color', () => {
    let container: HTMLDivElement
    let painter: Painter

    beforeEach(() => {
        container = document.createElement('div')
        document.body.appendChild(container)
        painter = new Painter(container)
    })

    afterEach(() => {
        container.remove()
    })

    test('fillFog paints the fog with the given color', () => {
        painter.fillFog('#abcdef')
        const ctx = (painter as any)._canvasFog.element.getContext('2d')
        expect(ctx.fillStyle).toBe('#abcdef')
    })

    test('resetFog falls back to the given color when no opaque pixel is left', () => {
        // The canvas mock reports a fully transparent fog: no color can
        // be sampled, the fallback must be used.
        painter.resetFog('#123456')
        const ctx = (painter as any)._canvasFog.element.getContext('2d')
        expect(ctx.fillStyle).toBe('#123456')
    })

    test('resetFog snapshots the fog for the undo before covering it', () => {
        painter.resetFog('#123456')
        const p = painter as any
        expect(p._undoList.length).toBe(1)
        expect(typeof p._undoList[0]).toBe('string')
    })
})
