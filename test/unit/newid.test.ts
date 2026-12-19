// Unit tests for newID and the marker data types (ts/common.mts).

import { newID, MarkerIcon, PositionedMarker } from '../../ts/common.mjs'

const ALPHABET = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'

describe('newID', () => {
    afterEach(() => jest.restoreAllMocks())

    test('uses only the readable alphabet', () => {
        for (let i = 0; i < 50; i++) {
            for (const c of newID()) {
                expect(ALPHABET).toContain(c)
            }
        }
    })

    test('IDs generated within the same millisecond are different', () => {
        // The time based prefix would be identical, the random suffix
        // must tell the IDs apart.
        jest.spyOn(Date, 'now').mockReturnValue(1700000000000)
        const ids = new Set<string>()
        for (let i = 0; i < 10; i++) {
            ids.add(newID())
        }
        expect(ids.size).toBe(10)
    })

    test('the random suffix makes the ID longer than the time part', () => {
        jest.spyOn(Date, 'now').mockReturnValue(1700000000000)
        // For the current epoch the time part is 7 characters, plus 3
        // random ones.
        expect(newID().length).toBeGreaterThanOrEqual(10)
    })
})

describe('marker types', () => {
    test('MarkerIcon copies the given configuration', () => {
        const mi = new MarkerIcon({ width: 12, height: 34, bgX: 5, bgY: 6, image: 'x.png' })
        expect(mi.width).toBe(12)
        expect(mi.height).toBe(34)
        expect(mi.bgX).toBe(5)
        expect(mi.bgY).toBe(6)
        expect(mi.image).toBe('x.png')
    })

    test('PositionedMarker gets a fresh ID per instance', () => {
        const a = new PositionedMarker(new MarkerIcon({ width: 1, height: 1, bgX: 0, bgY: 0, image: 'x' }))
        const b = new PositionedMarker(new MarkerIcon({ width: 1, height: 1, bgX: 0, bgY: 0, image: 'x' }))
        expect(a.id).not.toBe(b.id)
        expect(a.x).toBe(0)
        expect(a.y).toBe(0)
    })
})
