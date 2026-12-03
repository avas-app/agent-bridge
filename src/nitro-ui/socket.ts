import type { Socket, SocketConstructor } from '../runtime/types'

/** nitro-networking's WebSocket HybridObject, as far as it is used here. */
export type NitroSocket = {
  send: (data: string) => Promise<void>
  close: () => void
  addOnOpenedListener: (listener: () => void) => unknown
  addOnMessageReceivedListener: (listener: (data: string | ArrayBuffer) => void) => unknown
  addOnClosedListener: (listener: () => void) => unknown
  addOnErrorListener: (listener: (error: Error) => void) => unknown
}

/** Gives nitro-networking's WebSocket the standard shape the transports use. */
export function standardSocket(Native: new (url: string) => NitroSocket): SocketConstructor {
  return class implements Socket {
    readyState = 0
    onopen: Socket['onopen'] = null
    onmessage: Socket['onmessage'] = null
    onclose: Socket['onclose'] = null
    onerror: Socket['onerror'] = null
    private native: NitroSocket
    private sent: Promise<unknown> = Promise.resolve()

    constructor(url: string) {
      this.native = new Native(url)
      this.native.addOnOpenedListener(() => {
        this.readyState = 1
        this.onopen?.()
      })
      this.native.addOnMessageReceivedListener((data) =>
        this.onmessage?.({ data: typeof data === 'string' ? data : new TextDecoder().decode(data) }),
      )
      this.native.addOnErrorListener(() => this.onerror?.())
      this.native.addOnClosedListener(() => {
        this.readyState = 3
        this.onclose?.()
      })
    }

    send(data: string) {
      // Message order is only kept when each send is awaited.
      this.sent = this.sent
        .then(() => this.native.send(data))
        .catch(() => {
          if (this.readyState >= 2) return
          // A failed send leaves the socket open; closing it makes the transport reconnect.
          this.onerror?.()
          this.close()
        })
    }

    close() {
      this.readyState = 2
      this.native.close()
    }
  }
}
