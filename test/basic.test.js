// End to end tests driving a real Chrome against a running server.
//
// Start the server first, e.g.:
//   port=127.0.0.1:8081 ./docker-dev-server.sh
// then run:
//   npm test
//
// BASE_URL can be set to test a different server (default http://localhost:8081/).
// Set HEADFUL=1 to see the browser.

const path = require('path')
const { Builder, Browser, By, until } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')

const BASE_URL = process.env.BASE_URL || 'http://localhost:8081/'
const TEST_IMAGE = path.resolve(__dirname, 'tmpimg.jpg')

let driver

beforeEach(async () => {
  const options = new chrome.Options()
  if (!process.env.HEADFUL) {
    options.addArguments('--headless=new')
  }
  // Every test gets a fresh browser, hence an empty IndexedDB.
  driver = await new Builder().forBrowser(Browser.CHROME).setChromeOptions(options).build()
  await driver.get(BASE_URL)
})

afterEach(async () => {
  await driver.quit()
})

// Waits until the dialog has finished its opening animation.
async function waitForOpacity(element, expected) {
  await driver.wait(async () => (await element.getCssValue('opacity')) === expected, 10000)
}

async function openNewMapDialog() {
  const dialog = await driver.findElement(By.id('new_map_dialog'))
  await driver.findElement(By.id('new_map_btn')).click()
  await driver.wait(async () => (await dialog.getAttribute('open')) !== null, 10000, 'new map dialog did not open')
  return dialog
}

// Creates a map and waits until the edit page is ready (map loaded and room joined).
async function createMap(name) {
  const dialog = await openNewMapDialog()
  await waitForOpacity(dialog, '1')

  await driver.findElement(By.css('#new_map_dialog input[name="map_name"]')).sendKeys(name)
  await driver.findElement(By.name('map_file')).sendKeys(TEST_IMAGE)
  await driver.findElement(By.css('#new_map_dialog form button[value="submit"]')).click()

  await driver.wait(until.urlContains('#map='), 10000)
  // The page adds the room to the hash once connected, which creates another history entry.
  await driver.wait(until.urlContains('&room='), 10000)
  await driver.wait(
    async () => (await driver.findElements(By.css('#map_container canvas'))).length >= 2,
    10000,
    'map canvases did not appear',
  )
}

// Simulates a defog stroke on the given point of the map (the native way,
// mouse events, cannot be trusted cross-platform in headless mode).
async function defogSpot(x, y) {
  await driver.executeScript(`
    const c = document.querySelectorAll('#map_container canvas')[1];
    const r = c.getBoundingClientRect();
    const opts = {bubbles: true, cancelable: true, buttons: 1, pointerId: 1,
                  clientX: r.left + arguments[0], clientY: r.top + arguments[1]};
    c.dispatchEvent(new PointerEvent('mousedown', opts));
    c.dispatchEvent(new PointerEvent('pointermove', opts));`, x, y)
}

// Simulates dropping a marker from the palette on the map (selenium cannot
// perform native HTML5 drag and drop).
async function dropMarker(x, y) {
  await driver.executeScript(`
    const dt = new DataTransfer();
    dt.setData('text/marker', JSON.stringify({width: 34, height: 34, bgX: 0, bgY: 0, image: 'markers.png'}));
    const mc = document.getElementById('map_container');
    const r = mc.getBoundingClientRect();
    mc.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: dt,
                                            clientX: r.left + arguments[0], clientY: r.top + arguments[1]}));`, x, y)
}

// Returns the [r, g, b, a] of a pixel of the fog canvas.
async function fogPixel(x, y) {
  return driver.executeScript(`
    const c = document.querySelectorAll('#map_container canvas')[1];
    const d = c.getContext('2d').getImageData(arguments[0], arguments[1], 1, 1).data;
    return [d[0], d[1], d[2], d[3]];`, x, y)
}

// Returns the number of markers currently on the map.
async function markerCount() {
  return driver.executeScript(
    `return [...document.querySelectorAll('#map_container .marker')].filter(m => m.isConnected).length`)
}

// Selects the given map in the sidebar map switcher.
async function switchMap(title) {
  await driver.wait(async () => await driver.executeScript(`
    const sel = document.getElementById('map_selector');
    const opt = [...sel.options].find(o => o.innerText === arguments[0]);
    if (!opt) return false;
    if (sel.value !== opt.value) {
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', {bubbles: true}));
    }
    return true;`, title), 10000, `map "${title}" not found in the selector`)
}

// Returns the room parameter of the current URL.
async function currentRoom() {
  const url = await driver.getCurrentUrl()
  return new URL(url).hash.match(/[?&]room=([^&]+)/)?.[1]
}

test('Test new map dialog display', async () => {
  const dialog = await driver.findElement(By.id('new_map_dialog'))
  expect(await dialog.getCssValue('opacity')).toBe('0')

  await openNewMapDialog()

  await waitForOpacity(dialog, '1')
})

test('Initial map list is empty', async () => {
  const mapList = await driver.findElements(By.css('#map_list li'))

  expect(mapList.length).toBe(0)
})

test('Map list correctly populated', async () => {
  expect((await driver.findElements(By.css('#map_list li'))).length).toBe(0)

  await createMap('foobar')

  // Go back to the landing page (one step for the room, one for the map).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)
  await driver.wait(async () => (await driver.findElements(By.css('#map_list li'))).length === 1, 10000)

  const link = await driver.findElement(By.css('#map_list li a'))
  expect(await link.getText()).toBe('foobar')
})

test('Reset fog re-covers the map and is undoable', async () => {
  await createMap('fog test')

  // A freshly created map is fully covered by opaque fog.
  expect((await fogPixel(50, 50))[3]).toBe(255)

  await defogSpot(50, 50)
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 0, 10000, 'defog did not happen')

  await driver.findElement(By.id('reset_fog')).click()
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 255, 10000, 'reset fog did not re-cover the map')

  // The fog must be restored in its original color, not in a default one.
  const [r, g, b] = await fogPixel(50, 50)
  expect([r, g, b]).toEqual(await (async () => {
    const corner = await fogPixel(5, 5) // never defogged, so still the original color
    return [corner[0], corner[1], corner[2]]
  })())

  // Undo restores the defogged state.
  await driver.findElement(By.id('undo')).click()
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 0, 10000, 'undo did not restore the defogged fog')
})

test('Clear all markers removes the markers and is undoable', async () => {
  await createMap('markers test')

  await dropMarker(80, 90)
  await dropMarker(150, 160)
  await driver.wait(async () => (await markerCount()) === 2, 10000, 'markers were not added')

  await driver.findElement(By.id('clear_markers')).click()
  // The markers fade out with a CSS transition before being removed.
  await driver.wait(async () => (await markerCount()) === 0, 10000, 'markers were not cleared')

  // Undo restores the markers.
  await driver.findElement(By.id('undo')).click()
  await driver.wait(async () => (await markerCount()) === 2, 10000, 'undo did not restore the markers')
})

test('Map switcher swaps maps preserving their state and the room', async () => {
  await createMap('switchable A')

  // Customize map A: defog a spot and drop a marker.
  await defogSpot(50, 50)
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 0, 10000, 'defog did not happen')
  await dropMarker(80, 90)
  await driver.wait(async () => (await markerCount()) === 1, 10000, 'marker was not added')
  // Give the debounced fog save (500ms) time to commit.
  await driver.sleep(1000)

  // Go back to the landing page and create map B (same browser, same storage).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)
  await createMap('switchable B')
  const room = await currentRoom()
  expect(room).toBeTruthy()

  // Map B is fully fogged and has no markers.
  expect((await fogPixel(50, 50))[3]).toBe(255)
  expect(await markerCount()).toBe(0)

  // Swap to map A from the sidebar: its state is restored and the room
  // (hence the connected players) is preserved.
  await switchMap('switchable A')
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 0, 10000, 'map A fog was not restored')
  await driver.wait(async () => (await markerCount()) === 1, 10000, 'map A markers were not restored')
  expect(await currentRoom()).toBe(room)

  // Swap back to map B: its state is untouched too.
  await switchMap('switchable B')
  await driver.wait(async () => (await fogPixel(50, 50))[3] === 255, 10000, 'map B fog was not restored')
  await driver.wait(async () => (await markerCount()) === 0, 10000, 'map B markers were not restored')
  expect(await currentRoom()).toBe(room)
})
