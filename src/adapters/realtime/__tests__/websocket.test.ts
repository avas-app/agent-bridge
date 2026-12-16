import { describe, expect, mock, test } from 'bun:test'

import { webSocketTools } from '../websocket'
import { FakeSocket, run } from './fakes'

// WebSocket.readyState.
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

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
    expect(viaAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', data: 'hi' }))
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
    expect(a).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'message', data: 'hello' }))
    expect(b).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'message', data: 'hello' }))

    run(tools, 'realtime.emit', 'message', { a: 1 })
    expect(a).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'message', data: '{"a":1}' }))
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
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', data: 'fake' }))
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
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ type: 'message', data: 'now-open' }))
  })

  test('restore puts readyState, handlers and send back', () => {
    const socket = new FakeSocket()
    const originalSend = socket.send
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
    expect(socket.onmessage).toBe(handler)

    // The handler still works, and nothing is logged now.
    socket.deliver('after-restore')
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'message', data: 'after-restore' }))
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

describe('webSocketTools keeps the socket behaving as before', () => {
  test('once runs once, and a muted message does not use it up', () => {
    const { socket, tools } = setup()
    const once = mock()
    socket.addEventListener('message', once, { once: true })
    run(tools, 'realtime.mute', 'message')
    socket.deliver('muted')
    run(tools, 'realtime.unmute', 'message')
    socket.deliver('a')
    socket.deliver('b')
    expect(once).toHaveBeenCalledTimes(1)
    expect(run(tools, 'realtime.channels')).toEqual([])
  })

  test('once is used up by a faked event too', () => {
    const { socket, tools } = setup()
    const once = mock()
    socket.addEventListener('close', once, { once: true })
    run(tools, 'realtime.connection', 'closed')
    socket.emit('close')
    expect(once).toHaveBeenCalledTimes(1)
  })

  test('an aborted signal removes the listener', () => {
    const { socket, tools } = setup()
    const handler = mock()
    const controller = new AbortController()
    socket.addEventListener('message', handler, { signal: controller.signal })
    controller.abort()
    socket.deliver('x')
    socket.addEventListener('message', handler, { signal: controller.signal })
    socket.deliver('y')
    expect(handler).not.toHaveBeenCalled()
    expect(run(tools, 'realtime.channels')).toEqual([])
  })

  test('a duplicate add is ignored and one remove takes it away', () => {
    const { socket, tools } = setup()
    const handler = mock()
    socket.addEventListener('message', handler)
    socket.addEventListener('message', handler)
    socket.deliver('a')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(run(tools, 'realtime.emit', 'message', 'b')).toMatchObject({ delivered: 1 })
    socket.removeEventListener('message', handler)
    socket.deliver('c')
    expect(handler).toHaveBeenCalledTimes(2)
  })

  test('a listener can be removed after restore', () => {
    const { socket, tools } = setup()
    const handler = mock()
    socket.addEventListener('message', handler)
    run(tools, 'realtime.restore')
    socket.removeEventListener('message', handler)
    socket.deliver('x')
    expect(handler).not.toHaveBeenCalled()
  })

  test('listener order and on* position survive restore', () => {
    const { socket, tools } = setup()
    const seen: string[] = []
    socket.addEventListener('message', () => seen.push('first'))
    socket.onmessage = () => seen.push('old')
    socket.addEventListener('message', () => seen.push('last'))
    socket.onmessage = () => seen.push('prop')
    socket.deliver('x')
    run(tools, 'realtime.restore')
    socket.deliver('y')
    expect(seen).toEqual(['first', 'prop', 'last', 'first', 'prop', 'last'])
  })

  test('a handler set before the tap fires once and is muted by it', () => {
    const socket = new FakeSocket()
    const handler = mock()
    socket.onmessage = handler
    const tools = webSocketTools(socket)
    socket.deliver('a')
    expect(handler).toHaveBeenCalledTimes(1)
    run(tools, 'realtime.mute', 'message')
    socket.deliver('b')
    expect(handler).toHaveBeenCalledTimes(1)
    socket.onmessage = null
    run(tools, 'realtime.unmute', 'message')
    socket.deliver('c')
    expect(handler).toHaveBeenCalledTimes(1)
  })

  test('listeners run with this = the socket, handleEvent with its object', () => {
    const { socket } = setup()
    const seen: unknown[] = []
    const object = {
      handleEvent(this: unknown) {
        seen.push(this)
      },
    }
    socket.addEventListener('message', function (this: unknown) {
      seen.push(this)
    })
    socket.addEventListener('message', object as never)
    socket.deliver('x')
    expect(seen[0]).toBe(socket)
    expect(seen[1]).toBe(object)
    socket.removeEventListener('message', object as never)
    socket.deliver('y')
    expect(seen).toHaveLength(3)
  })

  test('faked events look like real ones', () => {
    const { socket, tools } = setup()
    const onMessage = mock()
    const onClose = mock()
    socket.onmessage = onMessage
    socket.onclose = onClose
    run(tools, 'realtime.emit', 'message', 'x')
    expect(onMessage.mock.calls[0]![0].target).toBe(socket)
    expect(onMessage.mock.calls[0]![0].currentTarget).toBe(socket)
    expect(onMessage.mock.calls[0]![0].origin).toBe('wss://example.com')
    run(tools, 'realtime.connection', 'closed')
    expect(onClose.mock.calls[0]![0].target).toBe(socket)
  })

  test('the agent sets the close code', () => {
    const { socket, tools } = setup()
    const onClose = mock()
    socket.onclose = onClose
    run(tools, 'realtime.connection', 'closed', { code: 1006 })
    expect(onClose.mock.calls[0]![0]).toMatchObject({ code: 1006, reason: '', wasClean: false })
  })

  test('un-faking after the real socket closed does not fire open', () => {
    const { socket, tools } = setup()
    const onOpen = mock()
    socket.onopen = onOpen
    run(tools, 'realtime.connection', 'closed')
    socket.state = CLOSED
    expect(run(tools, 'realtime.connection', null)).toEqual({ state: 'closed', real: 'closed', faked: false })
    expect(socket.readyState).toBe(CLOSED)
    expect(onOpen).not.toHaveBeenCalled()
  })

  test('tools tap again after restore', () => {
    const { socket, tools } = setup()
    const handler = mock()
    socket.onmessage = handler
    run(tools, 'realtime.restore')
    socket.send('unlogged')
    socket.deliver('unlogged')
    run(tools, 'realtime.mute', 'message')
    socket.deliver('muted')
    socket.send('logged')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(run(tools, 'realtime.log')).toEqual([
      expect.objectContaining({ data: 'logged', sent: true }),
      expect.objectContaining({ data: 'muted', dropped: 'muted' }),
    ])
  })

  test('the log names binary data', () => {
    const { socket, tools } = setup()
    socket.addEventListener('message', mock())
    socket.deliver(new ArrayBuffer(3))
    socket.deliver(new Blob(['ab']))
    socket.send(new Uint8Array(4))
    expect((run(tools, 'realtime.log') as { data: unknown }[]).map((e) => e.data)).toEqual([
      '<Uint8Array 4 bytes>',
      '<Blob 2 bytes>',
      '<ArrayBuffer 3 bytes>',
    ])
  })
})
