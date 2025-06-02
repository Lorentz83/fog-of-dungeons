// Implements support class to expose a p2p webrtc connection.

import { AsError, AsNegotiation, ISignaler } from "./api-server.mjs";

// PeerConnection is a webRTC data connection.
export class PeerConnection {
    private _peer?: RTCPeerConnection;
    private _data?: RTCDataChannel;
  
    onConnectionChange = (connected: boolean) => {};
    onMessage = (msg: any) => {};
  
    // Connect to webRTC following the perfect negotiation pattern.
    // https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation
    //
    // Config is the initial configuration.
    // signaler is used only to exchange candidates, no other message is handled, server errors are just logged.
    // one peer must be polite, the other must be not polite.
    connect(config: RTCConfiguration, signaler: ISignaler, polite: boolean) {
      console.log('webRTC config', config, 'politeness', polite);
  
      const pc = new RTCPeerConnection(config);
      const dc = pc.createDataChannel('data', {
        negotiated: true, // Both sides call createDataChannel with agreed ID.
        id: 0,
      });
      dc.onmessage = (ev) => { this.onMessage(ev.data) };
  
      pc.onicecandidate = ({ candidate }) => signaler.send({ candidate: candidate });
  
      let makingOffer = false;
      pc.onnegotiationneeded = async () => {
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
  
      let ignoreOffer = false;
      signaler.onMessage = async (msg) => {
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
  
            ignoreOffer = !polite && offerCollision;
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
              if (!ignoreOffer) {
                throw err;
              }
            }
          }
        } catch (err) {
          console.error(err);
        }
      };
  
      pc.oniceconnectionstatechange = () => {
        console.log('oniceconnectionstatechange', pc.iceConnectionState);
        // https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/iceConnectionState#value
        // new -> checking -> connected -> completed
        // disconnected can be a transient error.
        // pc.restartIce() can be called on failed connection to retry.
        switch( pc.iceConnectionState ) {
          case 'connected':
          case 'completed': // Everything is connected!
            this._peer = pc;
            this._data = dc;
            this.onConnectionChange(true);
            break;
          case 'failed':
          case 'disconnected':
            this.onConnectionChange(false);
            break;
          case 'closed':
            this._peer = undefined;
            this._data = undefined;
            this.onConnectionChange(false);
            break;
        }
      };
    }
  
    close() {
      this._data?.close();
      this._peer?.close();
    }
  
    send(msg: string) {
      this._data!.send(msg);
    }
  }
  