// End to end tests for the master page, driving a real Chrome against a
// running server. See helpers.js for how to start the server.

const { By } = require('selenium-webdriver')
const {
  BASE_URL,
  newDriver,
  waitForOpacity,
  openNewMapDialog,
  createMap,
  defogSpot,
  dropMarker,
  fogPixel,
  markerCount,
  roomID,
  switchMap,
  openMapEditSection,
} = require('./helpers')
const { bigPNG } = require('./bigimage')

let driver

beforeEach(async () => {
  driver = await newDriver()
  await driver.get(BASE_URL)
})

afterEach(async () => {
  await driver.quit()
})

test('Test new map dialog display', async () => {
  const dialog = await driver.findElement(By.id('new_map_dialog'))
  expect(await dialog.getCssValue('opacity')).toBe('0')

  await openNewMapDialog(driver)

  await waitForOpacity(driver, dialog, '1')
})

test('Initial map list is empty', async () => {
  const mapList = await driver.findElements(By.css('#map_list li'))

  expect(mapList.length).toBe(0)
})

test('Map list correctly populated', async () => {
  expect((await driver.findElements(By.css('#map_table tbody tr'))).length).toBe(0)

  await createMap(driver, 'foobar')

  // Go back to the landing page (one step for the room, one for the map).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)
  await driver.wait(async () => (await driver.findElements(By.css('#map_table tbody tr'))).length === 1, 10000)

  const link = await driver.findElement(By.css('#map_table tbody tr a'))
  expect(await link.getText()).toBe('foobar')
})

test('Reset fog re-covers the map and is undoable', async () => {
  await createMap(driver, 'fog test')

  // A freshly created map is fully covered by opaque fog.
  expect((await fogPixel(driver, 50, 50))[3]).toBe(255)

  await defogSpot(driver, 50, 50)
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 0, 10000, 'defog did not happen')

  await driver.findElement(By.css('.side_bar summary[aria-label="map edit"]')).click()
  await driver.findElement(By.id('reset_fog')).click()
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 255, 10000, 'reset fog did not re-cover the map')

  // The fog must be restored in its original color, not in a default one.
  const [r, g, b] = await fogPixel(driver, 50, 50)
  expect([r, g, b]).toEqual(await (async () => {
    const corner = await fogPixel(driver, 5, 5) // never defogged, so still the original color
    return [corner[0], corner[1], corner[2]]
  })())

  // Undo restores the defogged state.
  await driver.findElement(By.id('undo')).click()
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 0, 10000, 'undo did not restore the defogged fog')
})

test('Clear all markers removes the markers and is undoable', async () => {
  await createMap(driver, 'markers test')

  await dropMarker(driver, 80, 90)
  await dropMarker(driver, 150, 160)
  await driver.wait(async () => (await markerCount(driver)) === 2, 10000, 'markers were not added')

  await openMapEditSection(driver)
  await driver.findElement(By.id('clear_markers')).click()
  // The markers fade out with a CSS transition before being removed.
  await driver.wait(async () => (await markerCount(driver)) === 0, 10000, 'markers were not cleared')

  // Undo restores the markers. The map edit section is already open.
  // TODO: undo may belong better into the top bar
  await driver.findElement(By.id('undo')).click()
  await driver.wait(async () => (await markerCount(driver)) === 2, 10000, 'undo did not restore the markers')
})

test('large map images are scaled down to the maximum size', async () => {
  // Landscape: the width is capped at 1024, the height follows.
  await createMap(driver, 'big landscape', bigPNG(3000, 2000))
  let size = await driver.executeScript(
    `const c = document.querySelectorAll('#map_container canvas')[0]; return [c.width, c.height]`)
  expect(size).toEqual([1024, 682])

  // Back to the landing page (one step for the room, one for the map).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)

  // Portrait: the height is capped at 1024, the width follows.
  await createMap(driver, 'big portrait', bigPNG(2000, 3000))
  size = await driver.executeScript(
    `const c = document.querySelectorAll('#map_container canvas')[0]; return [c.width, c.height]`)
  expect(size).toEqual([682, 1024])
})

test('Map switcher swaps maps preserving their state and the room', async () => {
  await createMap(driver, 'switchable A')

  // Customize map A: defog a spot and drop a marker.
  await defogSpot(driver, 50, 50)
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 0, 10000, 'defog did not happen')
  await dropMarker(driver, 80, 90)
  await driver.wait(async () => (await markerCount(driver)) === 1, 10000, 'marker was not added')
  // Give the debounced fog save (500ms) time to commit.
  await driver.sleep(1000)

  // Go back to the landing page and create map B (same browser, same storage).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)
  await createMap(driver, 'switchable B')
  const room = await roomID(driver)
  expect(room).toBeTruthy()

  // Map B is fully fogged and has no markers. The new map may still be
  // loading, so wait instead of reading the previous map's canvas.
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 255, 10000, 'map B is not fully fogged')
  await driver.wait(async () => (await markerCount(driver)) === 0, 10000, 'map B has markers')

  // Swap to map A from the sidebar: its state is restored and the room
  // (hence the connected players) is preserved.
  await switchMap(driver, 'switchable A')
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 0, 10000, 'map A fog was not restored')
  await driver.wait(async () => (await markerCount(driver)) === 1, 10000, 'map A markers were not restored')
  expect(await roomID(driver)).toBe(room)

  // Swap back to map B: its state is untouched too.
  await switchMap(driver, 'switchable B')
  await driver.wait(async () => (await fogPixel(driver, 50, 50))[3] === 255, 10000, 'map B fog was not restored')
  await driver.wait(async () => (await markerCount(driver)) === 0, 10000, 'map B markers were not restored')
  expect(await roomID(driver)).toBe(room)
})
