import { MasterPeerConnection } from '../../ts/api.mts'

class FakeDataChannel {
  readyState = 'connecting'
  sent: string[] = []
  close() { this.readyState = 'closed' }
  send(msg: string) { this.sent.push(msg) }
}

class FakePC {
  static instances: FakePC[] = []
  iceConnectionState = 'new'
  onicecandidate: any = null
  onnegotiationneeded: any = null
  oniceconnectionstatechange: any = null
  closed = false
  channels: FakeDataChannel[] = []

  constructor(public cfg: any) { FakePC.instances.push(this) }

  createDataChannel() {
    const dc = new FakeDataChannel()
    this.channels.push(dc)
    return dc
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async addIceCandidate() {}
  close() {
    this.closed = true
    this.iceConnectionState = 'closed'
  }
}

class FakeWS {
  static instances: FakeWS[] = []
  listeners: Record<string, Function[]> = {}
  sent: any[] = []
  closed = false

  constructor(public url: string) { FakeWS.instances.push(this) }

  addEventListener(type: string, cb: Function) {
    (this.listeners[type] ||= []).push(cb)
  }
  emit(type: string, ev: any = {}) {
    for (const cb of this.listeners[type] || []) cb(ev)
  }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.closed = true }
}

const flush = async () => { await Promise.resolve(); await Promise.resolve() }

function newPlayer(ws: FakeWS, id: string, generation?: number) {
  ws.emit('message', {
    data: JSON.stringify({ type: 'NewPlayer', player_id: id, generation: generation }),
  })
}

describe('MasterPeerConnection', () => {
  beforeEach(() => {
    FakePC.instances = []
    FakeWS.instances = []
    ;(globalThis as any).RTCPeerConnection = FakePC
    ;(globalThis as any).WebSocket = FakeWS
  })

  it('ignores events from a connection replaced while negotiating', async () => {
    const master = new MasterPeerConnection('room')
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'pABC123')
    const oldRaw = FakePC.instances[0]
    const oldConn = (master as any)._connections.get('pABC123')

    // The same player reconnects before the first attempt finished
    // negotiating: the old connection must be replaced and closed.
    newPlayer(ws, 'pABC123')
    const newRaw = FakePC.instances[1]
    const newConn = (master as any)._connections.get('pABC123')
    expect(newConn).not.toBe(oldConn)
    expect(oldRaw.closed).toBe(true)

    // A late ICE event from the replaced connection must not put it back
    // in the roster.
    oldRaw.iceConnectionState = 'connected'
    oldRaw.oniceconnectionstatechange()
    expect((master as any)._players.get('pABC123')).toBeUndefined()

    // The current connection is still tracked normally.
    newRaw.iceConnectionState = 'connected'
    newRaw.oniceconnectionstatechange()
    expect((master as any)._players.get('pABC123')).toBe(newConn)
  })

  it('ignores a late announcement from a replaced seat', async () => {
    const master = new MasterPeerConnection('room')
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'pABC123', 2)
    const firstConn = (master as any)._connections.get('pABC123')
    expect(FakePC.instances.length).toBe(1)

    // A NewPlayer from the previous seat arrives late: it must not replace
    // the current connection.
    newPlayer(ws, 'pABC123', 1)
    expect(FakePC.instances.length).toBe(1)
    expect((master as any)._connections.get('pABC123')).toBe(firstConn)

    // A newer seat is accepted as usual.
    newPlayer(ws, 'pABC123', 3)
    expect(FakePC.instances.length).toBe(2)
    expect((master as any)._connections.get('pABC123')).not.toBe(firstConn)
  })

  it('tracks the display names of the connected players', async () => {
    const rosters: any[] = []
    const master = new MasterPeerConnection('room')
    master.onRosterChange = (roster) => rosters.push(roster)
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'pABC123', 1)
    const raw = FakePC.instances[0]
    raw.iceConnectionState = 'connected'
    raw.oniceconnectionstatechange()

    const conn = (master as any)._players.get('pABC123')
    conn.onMessage(JSON.stringify({ type: 'name', name: '  Alice  ' }))

    expect(rosters[rosters.length - 1]).toEqual([{ id: 'pABC123', name: 'Alice' }])
  })
})