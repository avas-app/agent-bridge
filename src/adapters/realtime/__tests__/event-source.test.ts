import { describe, expect, mock, spyOn, test } from 'bun:test'

import { resetRequires } from '../../../core/requires'
import { eventSourceTools } from '../event-source'
import { FakeEventSource, PolyfillEventSource, run } from './fakes'

// EventSource.readyState.
const OPEN = 1
const CLOSED = 2

const setup = () => {
  const source = new FakeEventSource()
  return { source, tools: eventSourceTools(source) }
}

describe('eventSourceTools', () => {
  test('logs named events as well as "message"', () => {
    const { source, tools } = setup()
    const onMessage = mock()
    const onPrice = mock()
    source.onmessage = onMessage
    source.addEventListener('price', onPrice)

    source.deliver('tick')
    source.deliver('{"eur":5}', 'price')
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onPrice).toHaveBeenCalledTimes(1)

    expect(run(tools, 'realtime.log')).toEqual([
      expect.objectContaining({ channel: 'price', data: { eur: 5 }, injected: false }),
      expect.objectContaining({ channel: 'message', data: 'tick', injected: false }),
    ])
    expect(run(tools, 'realtime.channels')).toEqual([
      { name: 'message', listeners: 1, muted: false },
      { name: 'price', listeners: 1, muted: false },
    ])
  })

  test('realtime.emit delivers a named event', () => {
    const { source, tools } = setup()
    const onPrice = mock()
    source.addEventListener('price', onPrice)

    expect(run(tools, 'realtime.emit', 'price', { eur: 6 })).toMatchObject({ delivered: 1 })
    expect(onPrice).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'price', data: '{"eur":6}', lastEventId: '' }))
  })

  test('leaves lifecycle events (open, error) out of the message log', () => {
    const { source, tools } = setup()
    const onOpen = mock()
    const onError = mock()
    source.onopen = onOpen
    source.onerror = onError

    source.emit('open')
    source.emit('error')
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(run(tools, 'realtime.log')).toEqual([])
    expect(run(tools, 'realtime.channels')).toEqual([])
  })

  test('fakes open/closed through readyState', () => {
    const { source, tools } = setup()
    const onOpen = mock()
    source.onopen = onOpen

    run(tools, 'realtime.connection', 'closed')
    expect(source.readyState).toBe(CLOSED)
    run(tools, 'realtime.connection', 'open')
    expect(source.readyState).toBe(OPEN)
    expect(onOpen).toHaveBeenCalledTimes(1)
    run(tools, 'realtime.restore')
    expect(source.readyState).toBe(OPEN)
  })

  test('closed fires error with readyState 2', () => {
    const { source, tools } = setup()
    const states: number[] = []
    source.onerror = () => states.push(source.readyState)
    run(tools, 'realtime.connection', 'closed')
    expect(states).toEqual([CLOSED])
  })

  test('taps a polyfill instance with no global EventSource', () => {
    const real = (globalThis as Record<string, unknown>).EventSource
    delete (globalThis as Record<string, unknown>).EventSource
    try {
      const source = new PolyfillEventSource()
      const onMessage = mock()
      const onPrice = mock()
      source.onmessage = onMessage
      const tools = eventSourceTools(source as never)
      source.addEventListener('price', onPrice)

      source.emit('message', { type: 'message', data: 'a' })
      expect(onMessage).toHaveBeenCalledTimes(1)
      expect(run(tools, 'realtime.emit', 'message', 'b')).toMatchObject({ delivered: 1 })
      expect(onMessage).toHaveBeenCalledTimes(2)
      run(tools, 'realtime.mute', '*')
      source.emit('message', { type: 'message', data: 'c' })
      source.emit('price', { type: 'price', data: '1' })
      expect(onMessage).toHaveBeenCalledTimes(2)
      expect(onPrice).not.toHaveBeenCalled()

      run(tools, 'realtime.connection', 'closed')
      source.readyState = CLOSED
      run(tools, 'realtime.restore')
      expect(source.readyState).toBe(CLOSED)
    } finally {
      ;(globalThis as Record<string, unknown>).EventSource = real
    }
  })

  test('warns once where EventSource is missing', () => {
    resetRequires()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const first = eventSourceTools(undefined as never)
      const second = eventSourceTools(undefined as never)
      expect(() => run(first, 'realtime.log')).toThrow('realtime.log is not available here')
      expect(() => run(second, 'realtime.emit', 'message', 'a')).toThrow('not available here')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toStartWith('agent-bridge: eventsource needs')
    } finally {
      warn.mockRestore()
    }
  })

  test('says why when the instance is unusable', () => {
    for (const source of [undefined, {}]) {
      const tools = eventSourceTools(source as never)
      expect(() => run(tools, 'realtime.log')).toThrow('no addEventListener')
      expect(run(tools, 'realtime.restore')).toEqual({})
    }
  })
})
