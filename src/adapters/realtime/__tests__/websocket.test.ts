import { describe, expect, mock, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { webSocketTools } from '../websocket'

const run = (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

// WebSocket.readyState.
const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

// A browser-style WebSocket: addEventListener stores handlers and the test
// plays the server with deliver()/emit(), as a real socket would.
class FakeSocket {
  readyState = OPEN
  sent: unknown[] = []
  onmessage: ((event: unknown) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  private handlers = new Map<string, Set<(event: unknown) => void>>()
  addEventListener(type: string, handler: (event: unknown) => void) {
    const set = this.handlers.get(type) ?? new Set<(event: unknown) => void>()
    set.add(handler)
    this.handlers.set(type, set)
  }
  removeEventListener(type: string, handler: (event: unknown) => void) {
    this.handlers.get(type)?.delete(handler)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  deliver(data: unknown) {
    this.emit('message', { type: 'message', data })
  }
  emit(type: string, event: unknown = { type }) {
    for (const handler of [...(this.handlers.get(type) ?? [])]) handler(event)
    // A real dispatch also calls the on* handler, which is a plain property
    // once the adapter has restored it.
    const own = Object.getOwnPropertyDescriptor(this, `on${type}`)
    if (own && 'value' in own && typeof own.value === 'function') own.value.call(this, event)
  }
  listenerCount(type: string) {
    return this.handlers.get(type)?.size ?? 0
  }
}

const setup = () => {
  const socket = new FakeSocket()
  return { socket, tools: webSocketTools(socket) }
}

describe('webSocketTools', () => {
  test('logs incoming messages from addEventListener and onmessage', () => {
    const { socket, tools } = setup()
    const viaAdd = mock()
    const viaProperty = mock()
    socket.addEventListener('message', viaAdd)
    socket.onmessage = viaProperty

    socket.deliver('hi')
    expect(viaAdd).toHaveBeenCalledWith({ type: 'message', data: 'hi' })
    expect(viaProperty).toHaveBeenCalledTimes(1)
    expect(run(tools, 'realtime.log')).toEqual([
      expect.objectContaining({ channel: 'message', data: 'hi', injected: false }),
    ])
    expect(run(tools, 'realtime.channels')).toEqual([
      { name: 'message', listeners: 2, muted: false },
    ])
  })

  test('logs what the app sends and still sends it', () => {
    const { socket, tools } = setup()
    socket.send('{"kind":"ping"}')
    expect(socket.sent).toEqual(['{"kind":"ping"}'])
    expect(run(tools, 'realtime.log')).toEqual([
      expect.objectContaining({ channel: 'message', data: { kind: 'ping' }, sent: true, injected: false }),
    ])
  })

  test('realtime.emit delivers a fake MessageEvent to every listener', () => {
    const { socket, tools } = setup()
    const a = mock()
    const b = mock()
    socket.onmessage = a
    socket.addEventListener('message', b)

    expect(run(tools, 'realtime.emit', 'message', 'hello')).toMatchObject({ delivered: 2 })
    expect(a).toHaveBeenLastCalledWith({ type: 'message', data: 'hello' })
    expect(b).toHaveBeenLastCalledWith({ type: 'message', data: 'hello' })

    run(tools, 'realtime.emit', 'message', { a: 1 })
    expect(a).toHaveBeenLastCalledWith({ type: 'message', data: '{"a":1}' })
    expect(run(tools, 'realtime.log')).toEqual([
      expect.objectContaining({ data: { a: 1 }, injected: true }),
      expect.objectContaining({ data: 'hello', injected: true }),
    ])
  })

  test('mute drops real messages, injected ones still get through', () => {
    const { socket, tools } = setup()
    const handler = mock()
    socket.onmessage = handler

    run(tools, 'realtime.mute', 'message')
    socket.deliver('real')
    expect(handler).not.toHaveBeenCalled()
    run(tools, 'realtime.emit', 'message', 'fake')
    expect(handler).toHaveBeenCalledWith({ type: 'message', data: 'fake' })
  })

  test('fakes the connection state, firing close and open as the app sees them', () => {
    const { socket, tools } = setup()
    const onOpen = mock()
    const onClose = mock()
    const viaAdd = mock()
    socket.onopen = onOpen
    socket.onclose = onClose
    socket.addEventListener('close', viaAdd)

    run(tools, 'realtime.connection', 'closing')
    expect(socket.readyState).toBe(CLOSING)
    expect(onClose).not.toHaveBeenCalled()

    run(tools, 'realtime.connection', 'closed')
    expect(socket.readyState).toBe(CLOSED)
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ type: 'close', code: 1000, wasClean: true }))
    expect(viaAdd).toHaveBeenCalledTimes(1)

    // Real messages are dropped until the connection is open again.
    const handler = mock()
    socket.onmessage = handler
    socket.deliver('while-closed')
    expect(handler).not.toHaveBeenCalled()

    run(tools, 'realtime.connection', 'open')
    expect(socket.readyState).toBe(OPEN)
    expect(onOpen).toHaveBeenCalledTimes(1)
    socket.deliver('now-open')
    expect(handler).toHaveBeenCalledWith({ type: 'message', data: 'now-open' })
  })

  test('restore puts readyState, handlers and send back', () => {
    const socket = new FakeSocket()
    const originalSend = socket.send
    const originalAdd = socket.addEventListener
    const tools = webSocketTools(socket)
    const handler = mock()
    socket.onmessage = handler
    socket.send('logged')
    expect(run(tools, 'realtime.log')).toHaveLength(1)

    run(tools, 'realtime.connection', 'closed')
    expect(socket.readyState).toBe(CLOSED)

    run(tools, 'realtime.restore')
    expect(socket.readyState).toBe(OPEN)
    expect(socket.send).toBe(originalSend)
    expect(socket.addEventListener).toBe(originalAdd)
    expect(socket.onmessage).toBe(handler)

    // The handler still works, and nothing is logged now.
    socket.deliver('after-restore')
    expect(handler).toHaveBeenLastCalledWith({ type: 'message', data: 'after-restore' })
    expect(run(tools, 'realtime.log')).toHaveLength(1)
  })

  test('the log redacts credentials in a sent JSON payload', () => {
    const { socket, tools } = setup()
    socket.send(JSON.stringify({ token: 'demo-secret', user: { password: 'pw', name: 'Ann' } }))
    const [shown] = run(tools, 'realtime.log') as { data: Record<string, any> }[]
    expect(shown!.data.token).toBe('[redacted]')
    expect(shown!.data.user).toEqual({ password: '[redacted]', name: 'Ann' })
    const [full] = run(tools, 'realtime.log', { full: true }) as { data: Record<string, any> }[]
    expect(full!.data.token).toBe('demo-secret')
  })

  test('patches a socket once and honours a custom namespace and describe', () => {
    const socket = new FakeSocket()
    const tools = webSocketTools(socket, {
      namespace: 'ws',
      describe: (message) => ({ event: message.type, data: message.data }),
    })
    expect(webSocketTools(socket)).toBe(tools)
    socket.addEventListener('message', mock())
    socket.deliver('x')
    expect(run(tools, 'ws.log')).toEqual([
      expect.objectContaining({ channel: 'message', event: 'message', data: 'x' }),
    ])
    expect(run(tools, 'ws.channels')).toHaveLength(1)
  })
})
