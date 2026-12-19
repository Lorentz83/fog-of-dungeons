// Shared helpers for the Selenium end to end tests.
//
// The tests need a running server, e.g.:
//   ./docker-dev-server.sh
// then:
//   npm run test:e2e
//
// BASE_URL can be set to test a different server (default http://localhost:8080/).
// Set HEADFUL=1 to see the browser.

const path = require('path')
const { Builder, Browser, By, until } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')

const BASE_URL = process.env.BASE_URL || 'http://localhost:8080/'
const TEST_IMAGE = path.resolve(__dirname, 'tmpimg.jpg')

// newDriver returns a fresh Chrome driver (a fresh browser means an empty IndexedDB).
async function newDriver() {
  const options = new chrome.Options()
  if (!process.env.HEADFUL) {
    options.addArguments('--headless=new')
  }
  return new Builder().forBrowser(Browser.CHROME).setChromeOptions(options).build()
}

// Waits until the dialog has finished its opening animation.
async function waitForOpacity(driver, element, expected) {
  await driver.wait(async () => (await element.getCssValue('opacity')) === expected, 10000)
}

async function openNewMapDialog(driver) {
  const dialog = await driver.findElement(By.id('new_map_dialog'))
  await driver.findElement(By.id('new_map_btn')).click()
  await driver.wait(async () => (await dialog.getAttribute('open')) !== null, 10000, 'new map dialog did not open')
  return dialog
}

// Creates a map and waits until the edit page is ready (map loaded and room joined).
// The image defaults to the small test fixture, any other file path can be used.
async function createMap(driver, name, image = TEST_IMAGE) {
  const dialog = await openNewMapDialog(driver)
  await waitForOpacity(driver, dialog, '1')

  await driver.findElement(By.css('#new_map_dialog input[name="map_name"]')).sendKeys(name)
  await driver.findElement(By.name('map_file')).sendKeys(image)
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

// Returns the room ID of the map currently edited by the given master driver.
async function roomID(driver) {
  const url = await driver.getCurrentUrl()
  const hash = new URL(url).hash
  return new URLSearchParams(hash.substring(1)).get('room')
}

// Returns the URL a player can use to join the map edited by the master driver.
async function playerURL(driver) {
  const room = await roomID(driver)
  if (!room) {
    throw new Error('the master did not join a room yet')
  }
  return new URL(`player.html#id=${room}`, BASE_URL).href
}

// Simulates a defog stroke on the given point of the map (the native way,
// mouse events, cannot be trusted cross-platform in headless mode).
async function defogSpot(driver, x, y) {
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
async function dropMarker(driver, x, y) {
  await driver.executeScript(`
    const dt = new DataTransfer();
    dt.setData('text/marker', JSON.stringify({width: 34, height: 34, bgX: 0, bgY: 0, image: 'markers.png'}));
    const mc = document.getElementById('map_container');
    const r = mc.getBoundingClientRect();
    mc.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: dt,
                                            clientX: r.left + arguments[0], clientY: r.top + arguments[1]}));`, x, y)
}

// Returns the [r, g, b, a] of a pixel of the fog canvas.
async function fogPixel(driver, x, y) {
  return driver.executeScript(`
    const c = document.querySelectorAll('#map_container canvas')[1];
    const d = c.getContext('2d').getImageData(arguments[0], arguments[1], 1, 1).data;
    return [d[0], d[1], d[2], d[3]];`, x, y)
}

// Returns the number of markers currently on the map.
async function markerCount(driver) {
  return driver.executeScript(
    `return [...document.querySelectorAll('#map_container .marker')].filter(m => m.isConnected).length`)
}

// Selects the given map in the sidebar map switcher.
// The option label is used instead of innerText because the section may be
// collapsed, and innerText of a non-rendered element is empty.
async function switchMap(driver, title) {
  await driver.wait(async () => await driver.executeScript(`
    const sel = document.getElementById('map_selector');
    const opt = [...sel.options].find(o => o.label === arguments[0]);
    if (!opt) return false;
    if (sel.value !== opt.value) {
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', {bubbles: true}));
    }
    return true;`, title), 10000, `map "${title}" not found in the selector`)
}

// Returns the current zoom factor of the master map.
async function mapZoom(driver) {
  return driver.executeScript(
    `const z = document.getElementById('map_container').style.zoom; return z ? parseFloat(z) : 1`)
}

// Returns the value of the connected players counter on the master page.
async function playersNum(driver) {
  return driver.executeScript(`return document.getElementById('players_num').value`)
}

// Opens the "map edit" section of the master side bar.
async function openMapEditSection(driver) {
  await driver.findElement(By.css('#side_bar summary[aria-label="map edit"]')).click()
}

module.exports = {
  BASE_URL,
  TEST_IMAGE,
  newDriver,
  waitForOpacity,
  openNewMapDialog,
  createMap,
  roomID,
  playerURL,
  defogSpot,
  dropMarker,
  fogPixel,
  markerCount,
  switchMap,
  mapZoom,
  playersNum,
  openMapEditSection,
}
