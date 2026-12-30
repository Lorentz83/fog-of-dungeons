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

function newPlayer(ws: FakeWS, id: string) {
  ws.emit('message', {
    data: JSON.stringify({ type: 'NewPlayer', player_id: id }),
  })
}

describe('MasterPeerConnection', () => {
  beforeEach(() => {
    FakePC.instances = []
    FakeWS.instances = []
    ;(globalThis as any).RTCPeerConnection = FakePC
    ;(globalThis as any).WebSocket = FakeWS
  })

  it('replaces the old connection when a player reconnects with the same P2P client ID', async () => {
    const counts: number[] = []
    const rosters: any[] = []
    const master = new MasterPeerConnection('room')
    master.onPlayersChange = (n) => counts.push(n)
    master.onRosterChange = (r) => rosters.push(r)
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'p001')
    const raw1 = FakePC.instances[0]
    const conn1 = (master as any)._connections.get('p001')
    raw1.iceConnectionState = 'connected'
    raw1.oniceconnectionstatechange()
    conn1.onMessage(JSON.stringify({ type: 'hello', id: 'client-1', name: 'Alice' }))

    expect(counts[counts.length - 1]).toBe(1)
    expect(rosters[rosters.length - 1]).toEqual([{ id: 'client-1', name: 'Alice' }])

    // The player refreshes and connects over a new WebSocket seat (p002)
    // with the same P2P client ID: the old connection must be closed and replaced.
    newPlayer(ws, 'p002')
    const raw2 = FakePC.instances[1]
    const conn2 = (master as any)._connections.get('p002')
    raw2.iceConnectionState = 'connected'
    raw2.oniceconnectionstatechange()
    conn2.onMessage(JSON.stringify({ type: 'hello', id: 'client-1', name: 'Alice' }))

    expect(raw1.closed).toBe(true)
    expect((master as any)._players.get('client-1')).toBe(conn2)
    expect(counts[counts.length - 1]).toBe(1)
    expect(rosters[rosters.length - 1]).toEqual([{ id: 'client-1', name: 'Alice' }])

    // A late disconnect from the replaced connection must not drop the current player.
    raw1.iceConnectionState = 'failed'
    raw1.oniceconnectionstatechange()
    expect((master as any)._players.get('client-1')).toBe(conn2)
  })

  it('keeps distinct players separate even if they share a display name', async () => {
    const rosters: any[] = []
    const master = new MasterPeerConnection('room')
    master.onRosterChange = (r) => rosters.push(r)
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'p001')
    FakePC.instances[0].iceConnectionState = 'connected'
    FakePC.instances[0].oniceconnectionstatechange()
    ;(master as any)._connections.get('p001').onMessage(
      JSON.stringify({ type: 'hello', id: 'client-1', name: 'Alex' }),
    )

    newPlayer(ws, 'p002')
    FakePC.instances[1].iceConnectionState = 'connected'
    FakePC.instances[1].oniceconnectionstatechange()
    ;(master as any)._connections.get('p002').onMessage(
      JSON.stringify({ type: 'hello', id: 'client-2', name: 'Alex' }),
    )

    expect(rosters[rosters.length - 1]).toEqual([
      { id: 'client-1', name: 'Alex' },
      { id: 'client-2', name: 'Alex' },
    ])
  })

  it('updates the display name of a connected player', async () => {
    const rosters: any[] = []
    const master = new MasterPeerConnection('room')
    master.onRosterChange = (roster) => rosters.push(roster)
    const ws = FakeWS.instances[0]
    ws.emit('open')
    await flush()

    newPlayer(ws, 'p001')
    FakePC.instances[0].iceConnectionState = 'connected'
    FakePC.instances[0].oniceconnectionstatechange()

    const conn = (master as any)._connections.get('p001')
    conn.onMessage(JSON.stringify({ type: 'hello', id: 'client-1', name: '' }))
    expect(rosters[rosters.length - 1]).toEqual([{ id: 'client-1', name: '' }])

    conn.onMessage(JSON.stringify({ type: 'name', name: '  Alice  ' }))
    expect(rosters[rosters.length - 1]).toEqual([{ id: 'client-1', name: 'Alice' }])
  })
})
