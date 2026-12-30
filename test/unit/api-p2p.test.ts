import { PeerConnection } from '../../ts/api-p2p.mts'

class FakeDataChannel {
  readyState = 'connecting'
  sent: string[] = []
  close() { this.readyState = 'closed' }
  send(msg: string) { this.sent.push(msg) }
}

// FakePC is a minimal RTCPeerConnection double. It records whether close()
// was called and lets the test drive the ICE state machine.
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

describe('PeerConnection', () => {
  beforeEach(() => {
    FakePC.instances = []
    ;(globalThis as any).RTCPeerConnection = FakePC
  })

  it('closes the raw peer connection even if ICE never connected', () => {
    const pc = new PeerConnection()
    const signaler = { send() {}, onMessage: (_: any) => {} }
    const events: Array<[boolean, boolean]> = []
    pc.onConnectionChange = (connected, terminal) => events.push([connected, terminal])

    pc.connect({}, signaler as any, false)
    const raw = FakePC.instances[0]

    pc.close()

    // close() must reach the RTCPeerConnection even though it never got
    // to the connected state (this._peer used to be set only then).
    expect(raw.closed).toBe(true)

    // A late ICE event must not resurrect the closed connection.
    raw.iceConnectionState = 'connected'
    raw.oniceconnectionstatechange()
    expect(events).toEqual([])
  })

  it('does not send or queue messages after close', () => {
    const pc = new PeerConnection()
    const signaler = { send() {}, onMessage: (_: any) => {} }
    pc.connect({}, signaler as any, false)
    const raw = FakePC.instances[0]

    pc.send('before')
    pc.close()
    pc.send('after')

    expect(raw.channels[0].sent).toEqual([])
  })
})