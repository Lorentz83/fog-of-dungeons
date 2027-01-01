// End to end tests for the zoom and pan of the map editor (master only,
// the zoom is not reflected to the players). See helpers.js for how to
// start the server.

const { By } = require('selenium-webdriver')
const {
  BASE_URL,
  newDriver,
  createMap,
  defogSpot,
  dropMarker,
  fogPixel,
  mapZoom,
  openMapEditSection,
} = require('./helpers')
const { bigPNG } = require('./bigimage')

let driver

beforeEach(async () => {
  driver = await newDriver()
  // A fixed window size keeps the layout (and the scrollbars)
  // deterministic across runs.
  await driver.manage().window().setRect({ width: 800, height: 600 })
  await driver.get(BASE_URL)
})

afterEach(async () => {
  await driver.quit()
})

// Zooms in n times with the sidebar button.
async function zoomIn(n) {
  for (let i = 0; i < n; i++) {
    await driver.findElement(By.id('zoom_in')).click()
  }
}

// Simulates a ctrl+wheel zoom (mouse like: one event per line) at the
// given client coordinates.
async function wheelZoom(x, y, up) {
  await driver.executeScript(`
    const el = document.getElementById('zoomable');
    el.dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, ctrlKey: true,
      deltaMode: 1, deltaY: arguments[2] ? -1 : 1, clientX: arguments[0], clientY: arguments[1]}));`, x, y, up)
}

test('zoom buttons change the zoom, reset restores it and zoom out respects the map size', async () => {
  await createMap(driver, 'zoom buttons')
  await openMapEditSection(driver)

  expect(await mapZoom(driver)).toBe(1)

  await zoomIn(3)
  expect(await mapZoom(driver)).toBeCloseTo(1.3, 5)

  await driver.findElement(By.id('zoom_reset')).click()
  expect(await mapZoom(driver)).toBe(1)

  // The small test map (200x300) always fits the window: zooming out
  // must be refused.
  for (let i = 0; i < 3; i++) {
    await driver.findElement(By.id('zoom_out')).click()
  }
  expect(await mapZoom(driver)).toBe(1)
})

test('zooming out is possible while the map overflows and stops when it fits again', async () => {
  // A big map (1024px wide) overflows the 800px window once loaded.
  await createMap(driver, 'zoom out', bigPNG(3000, 2000))
  await openMapEditSection(driver)

  await zoomIn(2)
  expect(await mapZoom(driver)).toBeCloseTo(1.2, 5)

  // Zooming out is allowed while the content overflows.
  await driver.findElement(By.id('zoom_out')).click()
  expect(await mapZoom(driver)).toBeCloseTo(1.1, 5)

  // Zooming out repeatedly stops once the content fits again.
  for (let i = 0; i < 30; i++) {
    await driver.findElement(By.id('zoom_out')).click()
  }
  const settled = await mapZoom(driver)
  expect(settled).toBeLessThan(1)
  expect(settled).toBeGreaterThan(0.15)
  for (let i = 0; i < 3; i++) {
    await driver.findElement(By.id('zoom_out')).click()
  }
  expect(await mapZoom(driver)).toBeCloseTo(settled, 5)
})

test('ctrl+wheel zoom keeps the point under the cursor in place', async () => {
  // The big map overflows the window: only with scrollbars available the
  // zoom can compensate and keep the cursor point in place.
  await createMap(driver, 'wheel zoom', bigPNG(3000, 2000))
  await dropMarker(driver, 100, 100)

  // The marker placed at map coordinates (83, 83) must stay under the
  // cursor while zooming.
  const center = () => driver.executeScript(`
    const m = document.querySelector('#map_container .marker');
    const r = m.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2]`)

  const before = await center()
  await wheelZoom(before[0], before[1], true)
  expect(await mapZoom(driver)).toBeCloseTo(1.1, 5)

  const after = await center()
  // A small residual is expected: the browser rounds the layout to
  // fractions of a pixel. Without any compensation the point would
  // drift by a tenth of its distance from the origin.
  expect(Math.abs(after[0] - before[0])).toBeLessThanOrEqual(3)
  expect(Math.abs(after[1] - before[1])).toBeLessThanOrEqual(3)
})

test('defog and markers use map coordinates while zoomed', async () => {
  await createMap(driver, 'zoomed editing', bigPNG(3000, 2000))
  await openMapEditSection(driver)

  await zoomIn(10)
  const z = await mapZoom(driver)
  expect(z).toBeCloseTo(2, 1)

  // Defogging at a client offset of 100*z from the canvas corner must
  // clear the fog at map coordinates (100, 100), not (100*z, 100*z).
  await defogSpot(driver, 100 * z, 100 * z)
  await driver.wait(async () => (await fogPixel(driver, 100, 100))[3] !== 255, 10000,
    'defog did not happen at the expected map coordinates')
  expect((await fogPixel(driver, 200, 200))[3]).toBe(255) // untouched

  // Dropping a marker at client offset (100*z, 100*z) centers it at map
  // coordinates (100, 100): the icon is 34px wide, its center goes where
  // the pointer is.
  await dropMarker(driver, 100 * z, 100 * z)
  await driver.wait(async () => (await driver.findElements(By.css('#map_container .marker'))).length === 1, 10000)
  const pos = await driver.executeScript(
    `const m = document.querySelector('#map_container .marker');
     return [parseFloat(m.style.left), parseFloat(m.style.top)]`)
  // The marker top-left is at the pointer minus half icon, in client
  // space: its center must be exactly at the pointer position.
  expect(pos[0] + 17 / z).toBeCloseTo(100, 5)
  expect(pos[1] + 17 / z).toBeCloseTo(100, 5)
})

test('middle click drag pans the map', async () => {
  await createMap(driver, 'pan', bigPNG(3000, 2000))

  const scroll = () => driver.executeScript(
    `const el = document.getElementById('zoomable'); return [el.scrollLeft, el.scrollTop]`)

  // The map overflows the window, the scroll position can change.
  await driver.executeScript(`
    const el = document.getElementById('zoomable');
    el.dispatchEvent(new MouseEvent('pointerdown', {bubbles: true, buttons: 4, clientX: 400, clientY: 300}));
    el.dispatchEvent(new MouseEvent('pointermove', {bubbles: true, buttons: 4, clientX: 350, clientY: 270}));`)

  await driver.wait(async () => {
    const [left, top] = await scroll()
    return left >= 45 && left <= 55 && top >= 25 && top <= 35
  }, 10000, 'middle click drag did not pan the map')
})
