// End to end tests for the master <-> player synchronization, driving two
// real Chrome instances (one master, one player) against a running server.
// See helpers.js for how to start the server.
//
// All the assertions are on data (DOM state, canvas pixels, image sources),
// no visual inspection is involved.

const { Key } = require('selenium-webdriver')
const {
  BASE_URL,
  newDriver,
  createMap,
  playerURL,
  roomID,
  playersNum,
  defogSpot,
  dropMarker,
  fogPixel,
} = require('./helpers')

let master
let player

beforeEach(async () => {
  master = await newDriver()
  await master.get(BASE_URL)
})

afterEach(async () => {
  await master.quit()
  if (player) {
    await player.quit()
    player = undefined
  }
})

// Returns the sources of the images shown in the player map container.
// The map is the image with a data: URL (the other one is the spinner).
async function playerImgSrcs(driver) {
  return driver.executeScript(
    `return [...document.querySelectorAll('#map_container img')].map(i => i.src)`)
}

// Returns the size of the currently loaded map image on the player page,
// or null if no map has been received yet.
async function playerMapSize(driver) {
  return driver.executeScript(`
    const img = [...document.querySelectorAll('#map_container img')]
      .find(i => i.src.startsWith('data:image') && i.complete && i.naturalWidth > 0);
    return img ? [img.naturalWidth, img.naturalHeight] : null`)
}

// Returns {left, top} of the first marker on the map, null if there is none.
async function firstMarkerPosition(driver) {
  return driver.executeScript(`
    const m = document.querySelector('#map_container .marker');
    return m ? {left: m.style.left, top: m.style.top} : null`)
}

// Returns true if the pulsing pointer ring is visible on the map.
// The ring is a div with a red inline border, removed after its 3s animation.
async function hasPingRing(driver) {
  return driver.executeScript(`
    return [...document.querySelectorAll('#map_container div')]
      .some(d => d.style.border.includes('red'))`)
}

// Simulates the player double click used to ping a position on the map.
async function playerPing(driver, x, y) {
  await driver.executeScript(`
    const mc = document.getElementById('map_container');
    const r = mc.getBoundingClientRect();
    mc.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 2,
                                              clientX: r.left + arguments[0], clientY: r.top + arguments[1]}));`, x, y)
}

test('a player joining receives the current map and follows the master edits', async () => {
  await createMap(master, 'sync test')

  // Defog before the player joins: the joining player must receive the
  // already updated map (the cached state, not the initial one).
  await defogSpot(master, 50, 50)
  await master.wait(async () => (await fogPixel(master, 50, 50))[3] === 0, 10000, 'defog did not happen')

  player = await newDriver()
  await player.get(await playerURL(master))

  // The player page shows the map received from the master: same size as
  // the master's canvas, and a data URL (not the spinner).
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')
  const playerSize = await playerMapSize(player)
  const masterSize = await master.executeScript(`
    const c = document.querySelectorAll('#map_container canvas')[0];
    return [c.width, c.height]`)
  expect(playerSize).toEqual(masterSize)

  // The status line shows the joined room.
  const room = await roomID(master)
  await player.wait(
    async () => (await player.executeScript(`return document.getElementById('status').textContent`)).includes(room),
    10000, 'player status does not show the room')

  // Markers dropped by the master appear on the player map, in the same position.
  await dropMarker(master, 80, 90)
  await player.wait(async () => (await firstMarkerPosition(player)) !== null, 10000, 'marker did not reach the player')
  expect(await firstMarkerPosition(player)).toEqual(await firstMarkerPosition(master))

  // Further defogs are pushed live: the player map is updated with a new image.
  const srcsBefore = await playerImgSrcs(player)
  await defogSpot(master, 150, 150)
  await master.wait(async () => (await fogPixel(master, 150, 150))[3] === 0, 10000, 'defog did not happen')
  await player.wait(
    async () => (await playerImgSrcs(player)).some(s => s.startsWith('data:image') && !srcsBefore.includes(s)),
    30000, 'player did not receive the map update')
})

test('a player ping appears on the master map and is echoed to all the players', async () => {
  await createMap(master, 'ping test')

  player = await newDriver()
  await player.get(await playerURL(master))
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')

  // The ring lives as long as its 3 seconds animation, the checks must not
  // lag behind (the default polling is fast enough).
  await playerPing(player, 100, 100)

  await master.wait(async () => await hasPingRing(master), 10000, 'ping did not reach the master')
  await player.wait(async () => await hasPingRing(player), 10000, 'ping was not echoed to the player')
})

test('the master counts the connected players and notices the disconnections', async () => {
  await createMap(master, 'players count')

  player = await newDriver()
  await player.get(await playerURL(master))
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')
  await master.wait(async () => (await playersNum(master)) === '1', 15000, 'the player was not counted')

  // Abruptly closing the player browser must be detected.
  await player.quit()
  player = undefined
  await master.wait(async () => (await playersNum(master)) === '0', 30000, 'the disconnection was not detected')
})

test('a player refresh reconnects and receives the map again', async () => {
  await createMap(master, 'refresh test')

  player = await newDriver()
  await player.get(await playerURL(master))
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')

  await player.navigate().refresh()

  await player.wait(async () => (await playerMapSize(player)) !== null, 30000,
    'player did not receive the map again after the refresh')
})

test('a player refresh reconnects without duplicating the players count', async () => {
  await createMap(master, 'refresh count test')

  player = await newDriver()
  await player.get(await playerURL(master))
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')
  await master.wait(async () => (await playersNum(master)) === '1', 15000, 'the player was not counted')

  // Watch the counter while the player reconnects: the refreshed player
  // resumes its identity (the ID is kept in the session storage), so the
  // master must see one player, not one per reconnection.
  let maxPlayers = 1
  await player.navigate().refresh()
  await player.wait(async () => {
    const n = parseInt(await playersNum(master), 10)
    if (!Number.isNaN(n)) {
      maxPlayers = Math.max(maxPlayers, n)
    }
    return (await playerMapSize(player)) !== null
  }, 30000, 'player did not receive the map again after the refresh')

  expect(maxPlayers).toBe(1)
  expect(await playersNum(master)).toBe('1')
})

test('the master sees the name chosen by the player', async () => {
  await createMap(master, 'player name test')

  player = await newDriver()
  await player.get(await playerURL(master))
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000, 'player did not receive the map')

  const nameInput = await player.findElement({ id: 'player_name' })
  await nameInput.sendKeys('Alice', Key.TAB)

  const masterSees = async (name) => async () => {
    const items = await master.findElements({ css: '#players_list li' })
    const texts = await Promise.all(items.map(i => i.getText()))
    return texts.includes(name)
  }
  await master.wait(masterSees('Alice'), 10000, 'the player name did not appear on the master')

  // The name is sent again on the new connection after a refresh.
  await player.navigate().refresh()
  await player.wait(async () => (await playerMapSize(player)) !== null, 30000,
    'player did not receive the map again after the refresh')
  await master.wait(masterSees('Alice'), 10000, 'the player name did not survive the refresh')
})
