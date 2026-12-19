// End to end tests for the player page alone (no master needed).
// See helpers.js for how to start the server.

const { until } = require('selenium-webdriver')
const { BASE_URL, newDriver } = require('./helpers')

let driver

beforeEach(async () => {
  driver = await newDriver()
})

afterEach(async () => {
  await driver.quit()
})

test('the player page without a room id asks for the map URL', async () => {
  await driver.get(new URL('player.html', BASE_URL).href)

  // The missing room id is reported to the user.
  const alert = await driver.wait(until.alertIsPresent(), 10000, 'no alert for the missing room id')
  expect(await alert.getText()).toContain('Map ID missing')
  await alert.accept()

  // The page shows the fallback message and reports the disconnection.
  await driver.wait(
    async () => (await driver.executeScript(`return document.getElementById('map_container').textContent`))
      .includes('Ask your master for a map URL'),
    10000)
})

test('the player page with an unknown room id reports the connection failure', async () => {
  await driver.get(new URL('player.html#id=nosuchroom123', BASE_URL).href)

  // The connection to the master cannot be established, the page must
  // not stay silent about it.
  await driver.wait(
    async () => (await driver.executeScript(`return document.getElementById('map_container').textContent`))
      .includes('Error'),
    15000, 'no error message for the unknown room')
})
