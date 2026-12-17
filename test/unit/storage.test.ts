// Unit tests for MapStorage (ts/storage.mjs), the master's IndexedDB
// layer. Uses fake-indexeddb: a fresh in memory database per test.
//
// jsdom provides no structuredClone (and the Node global is not visible
// in its test environment), so a small clone function is installed for
// fake-indexeddb. It covers the data shapes stored by the tests: Blobs
// are immutable, a reference is as good as a copy.

import { Blob } from 'node:buffer'
import { IDBFactory } from 'fake-indexeddb'
import { MapStorage, StoredMap } from '../../ts/storage.mjs'
import { PositionedMarker, MarkerIcon } from '../../ts/common.mjs'

function cloneForTests(value: any): any {
    if (value === null || typeof value !== 'object') return value
    if (value instanceof Blob) return value
    if (Array.isArray(value)) return value.map(cloneForTests)
    const out: any = {}
    for (const k of Object.keys(value)) out[k] = cloneForTests(value[k])
    return out
}

beforeAll(() => {
    ;(globalThis as any).structuredClone = cloneForTests
})

function marker(x: number, y: number): PositionedMarker {
    const m = new PositionedMarker(new MarkerIcon({ width: 34, height: 34, bgX: 0, bgY: 0, image: 'markers.png' }))
    m.x = x
    m.y = y
    return m
}

async function newStorage(): Promise<MapStorage> {
    ;(globalThis as any).indexedDB = new IDBFactory()
    return MapStorage.init()
}

function map(title: string, markers: PositionedMarker[] = []): StoredMap {
    return new StoredMap({
        title,
        base: new Blob(['base-' + title], { type: 'image/jpeg' }) as any,
        fog: new Blob(['fog-' + title], { type: 'image/png' }) as any,
        markers,
    })
}

describe('MapStorage', () => {
    test('a saved map is listed and returned intact', async () => {
        const storage = await newStorage()
        const m = map('test map', [marker(10, 20)])

        await storage.saveMap(m)

        const all = await storage.allMaps()
        expect(all.length).toBe(1)
        expect(all[0].title).toBe('test map')

        const got = await storage.getMap(m.id)
        expect(got.title).toBe('test map')
        expect(await (got.base as Blob).text()).toBe('base-test map')
        expect(await (got.fog as Blob).text()).toBe('fog-test map')
        expect(got.markers.length).toBe(1)
        expect(got.markers[0].x).toBe(10)
        expect(got.markers[0].y).toBe(20)
    })

    test('allMaps returns all the maps in the database', async () => {
        const storage = await newStorage()
        await storage.saveMap(map('one'))
        await storage.saveMap(map('two'))
        await storage.saveMap(map('three'))

        const titles = (await storage.allMaps()).map(m => m.title).sort()
        expect(titles).toEqual(['one', 'three', 'two'])
    })

    test('getMap rejects for an unknown map', async () => {
        const storage = await newStorage()
        await expect(storage.getMap('nosuchmap')).rejects.toMatch(/not found/)
    })

    test('saving a map twice with the same ID fails', async () => {
        const storage = await newStorage()
        const m = map('original')
        await storage.saveMap(m)

        // add() semantics: a second map with the same key is an error.
        await expect(storage.saveMap(m)).rejects.toMatch(/cannot save/)
    })

    test('saveMapLayer updates a single layer leaving the others alone', async () => {
        const storage = await newStorage()
        const m = map('layers')
        await storage.saveMap(m)

        const updated = await storage.saveMapLayer(m.id, 'markers', [marker(1, 2), marker(3, 4)])
        expect(updated.title).toBe('layers')

        const got = await storage.getMap(m.id)
        expect(got.markers.length).toBe(2)
        expect(await (got.base as Blob).text()).toBe('base-layers') // untouched
        expect(await (got.fog as Blob).text()).toBe('fog-layers')   // untouched

        // The fog layer can be replaced too.
        await storage.saveMapLayer(m.id, 'fog', new Blob(['new-fog'], { type: 'image/png' }))
        const again = await storage.getMap(m.id)
        expect(await (again.fog as Blob).text()).toBe('new-fog')
        expect(again.markers.length).toBe(2)
    })

    test('saveMapLayer rejects for an unknown map', async () => {
        const storage = await newStorage()
        await expect(storage.saveMapLayer('nosuchmap', 'markers', [])).rejects.toMatch(/not found/)
    })

    test('deleteMap removes the map', async () => {
        const storage = await newStorage()
        const m = map('doomed')
        await storage.saveMap(m)

        await storage.deleteMap(m.id)

        expect((await storage.allMaps()).length).toBe(0)
        await expect(storage.getMap(m.id)).rejects.toMatch(/not found/)
    })
})
