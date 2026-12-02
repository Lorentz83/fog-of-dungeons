// End to end tests driving a real Chrome against a running server.
//
// Start the server first, e.g.:
//   port=127.0.0.1:8081 ./docker-dev-server.sh
// then run:
//   npm test
//
// BASE_URL can be set to test a different server (default http://localhost:8081/beta/).
// Set HEADFUL=1 to see the browser.

const path = require('path')
const { Builder, Browser, By, until } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')

const BASE_URL = process.env.BASE_URL || 'http://localhost:8081/beta/'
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

// Clicks on "New map" until the dialog opens.
// The page registers the click handler only after it has opened the local
// storage, and there is no visible signal when it is ready, so a click done
// right after the page load may be lost.
async function openNewMapDialog() {
  const dialog = await driver.findElement(By.id('new_map_dialog'))
  await driver.wait(async () => {
    if (await dialog.getAttribute('open') === null) {
      await driver.findElement(By.id('new_map_btn')).click()
      await driver.sleep(200)
    }
    return await dialog.getAttribute('open') !== null
  }, 10000, 'new map dialog did not open')
  return dialog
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

  const dialog = await openNewMapDialog()
  await waitForOpacity(dialog, '1')

  await driver.findElement(By.css('#new_map_dialog input[name="map_name"]')).sendKeys('foobar')
  await driver.findElement(By.name('map_file')).sendKeys(TEST_IMAGE)
  await driver.findElement(By.css('#new_map_dialog form button[value="submit"]')).click()

  // Once the map is saved the page moves to the edit view.
  await driver.wait(until.urlContains('#map='), 10000)
  // The page adds the room to the hash once connected, which creates another history entry.
  await driver.wait(until.urlContains('&room='), 10000)

  // Go back to the landing page (one step for the room, one for the map).
  await driver.navigate().back()
  await driver.navigate().back()
  await driver.wait(async () => !(await driver.getCurrentUrl()).includes('#map='), 10000)
  await driver.wait(async () => (await driver.findElements(By.css('#map_list li'))).length === 1, 10000)

  const link = await driver.findElement(By.css('#map_list li a'))
  expect(await link.getText()).toBe('foobar')
})
