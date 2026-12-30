// Implements support class to expose a p2p webrtc connection.

import { AsError, AsNegotiation, ISignaler } from "./api-server.mjs";

// PeerConnection is a webRTC data connection.
export class PeerConnection {
    private _peer?: RTCPeerConnection;
    private _data?: RTCDataChannel;
    private _pending: string[] = [];
    private _closed = false;

    // onConnectionChange is called with (true, false) as soon as the
    // connection is established, with (false, false) on a transient
    // disconnection (the connection may recover on its own), and with
    // (false, true) when the connection is gone for good: the owner must
    // release it.
    onConnectionChange = (connected: boolean, terminal: boolean) => {};
    onMessage = (msg: any) => {};

    // Connect to webRTC following the perfect negotiation pattern.
    // https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation
    //
    // Config is the initial configuration.
    // signaler is used only to exchange candidates, no other message is handled, server errors are just logged.
    // one peer must be polite, the other must be not polite.
    //
    // Only the impolite peer creates the data channel up front, and with it
    // starts the negotiation: the two peers never make offers at the same
    // time, so they never collide. The polite peer creates its end of the
    // channel once the transport is connected: the channel is
    // pre-negotiated (agreed id), so it can be created at any time without
    // any further negotiation.
    connect(config: RTCConfiguration, signaler: ISignaler, polite: boolean) {
      console.log('webRTC config', config, 'politeness', polite);

      this._closed = false;
      const pc = new RTCPeerConnection(config);
      // Keep the raw connection from the start: close() must be able to
      // close it even if ICE never reaches the connected state.
      this._peer = pc;

      const makeDataChannel = () => {
        const dc = pc.createDataChannel('data', {
          negotiated: true, // Both sides call createDataChannel with agreed ID.
          id: 0,
        });
        dc.onmessage = (ev) => { this.onMessage(ev.data) };
        dc.onopen = () => {
          // Messages sent before the channel was ready are flushed now,
          // in order.
          for ( const m of this._pending.splice(0) ) {
            this._data!.send(m);
          }
        };
        return dc;
      };
      if ( !polite ) {
        this._data = makeDataChannel();
      }

      pc.onicecandidate = ({ candidate }) => {
        if ( !this._closed ) {
          signaler.send({ candidate: candidate });
        }
      };

      let makingOffer = false;
      pc.onnegotiationneeded = async () => {
        if ( this._closed ) {
          return;
        }
        // This is called as soon as we end.
        try {
          makingOffer = true;
          await pc.setLocalDescription();
          signaler.send({ description: pc.localDescription });
        } catch (err) {
          console.error(err);
        } finally {
          makingOffer = false;
        }
      };

      // The signaling messages must be handled one at a time and in order:
      // the handler is async, and without a queue a candidate may be
      // processed while a previous description is still being applied,
      // which fails because the remote description is not set yet.
      let handling = Promise.resolve();
      const handleMessage = async (msg: any) => {
        const error = AsError(msg);
        if (error) {
          console.log('signal error', error);
          return;
        }
        const n = AsNegotiation(msg);
        if ( n == null) {
          console.log('unsupported message during negotiation', msg);
          return;
        }
        try {
          if (n.description) {
            const offerCollision = n.description.type === 'offer' && (makingOffer || pc.signalingState !== 'stable');

            let ignoreOffer = !polite && offerCollision;
            if (ignoreOffer) {
              return;
            }
            await pc.setRemoteDescription(n.description);
            if (n.description.type === 'offer') {
              await pc.setLocalDescription();
              signaler.send({ description: pc.localDescription });
            }
          } else if (n.candidate) {
            try {
              await pc.addIceCandidate(n.candidate);
            } catch (err) {
              if (!polite) {
                throw err;
              }
            }
          }
        } catch (err) {
          console.error(err);
        }
      };
      signaler.onMessage = (msg: any) => {
        handling = handling.then(() => {
          if ( this._closed ) {
            return;
          }
          return handleMessage(msg);
        });
      };

      pc.oniceconnectionstatechange = () => {
        if ( this._closed ) {
          return;
        }
        console.log('oniceconnectionstatechange', pc.iceConnectionState);
        // https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/iceConnectionState#value
        // new -> checking -> connected -> completed
        // disconnected can be a transient error.
        // pc.restartIce() can be called on failed connection to retry.
        switch( pc.iceConnectionState ) {
          case 'connected':
          case 'completed': // Everything is connected!
            if ( !this._data ) {
              this._data = makeDataChannel(); // The polite peer creates the channel now.
            }
            this._peer = pc;
            this.onConnectionChange(true, false);
            break;
          case 'disconnected':
            // May be a transient error: the connection is kept, it can
            // recover on its own.
            this.onConnectionChange(false, false);
            break;
          case 'failed':
            // Not recoverable without an ICE restart, which we don't do.
            this.onConnectionChange(false, true);
            break;
          case 'closed':
            this._peer = undefined;
            this._data = undefined;
            this.onConnectionChange(false, true);
            break;
        }
      };
    }

    close() {
      this._closed = true;
      this._data?.close();
      this._peer?.close();
      this._data = undefined;
      this._peer = undefined;
      this._pending = [];
    }

    // send sends the message, or saves it if the data channel is not open
    // yet: it will be sent as soon as the channel is ready.
    send(msg: string) {
      if ( this._closed ) {
        return;
      }
      if ( this._data && this._data.readyState === 'open' ) {
        this._data.send(msg);
        return;
      }
      this._pending.push(msg);
    }
  }
