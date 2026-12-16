import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { eventSourceTools } from '../event-source'

const run = (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

// EventSource.readyState.
const CONNECTING = 0
const OPEN = 1
const CLOSED = 2

class FakeEventSource {
  readyState = OPEN
  onmessage: ((event: unknown) => void) | null = null
  onopen: (() => void) | null = null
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
  emit(type: string, event: unknown = { type }) {
    for (const handler of [...(this.handlers.get(type) ?? [])]) handler(event)
    const own = Object.getOwnPropertyDescriptor(this, `on${type}`)
    if (own && 'value' in own && typeof own.value === 'function') own.value.call(this, event)
  }
}

// React Native has no EventSource, so the adapter checks the global; a page has one.
const g = globalThis as Record<string, unknown>
const realEventSource = g.EventSource
beforeEach(() => {
  g.EventSource = class {}
})
afterEach(() => {
  g.EventSource = realEventSource
})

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

    source.emit('message', { type: 'message', data: 'tick' })
    source.emit('price', { type: 'price', data: '{"eur":5}' })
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
    expect(onPrice).toHaveBeenLastCalledWith({ type: 'price', data: '{"eur":6}' })
  })

  test('leaves lifecycle events (open, error) out of the message log', () => {
    const { source, tools } = setup()
    const onOpen = mock()
    const onError = mock()
    source.onopen = onOpen
    source.onerror = onError

    source.emit('open', { type: 'open' })
    source.emit('error', { type: 'error' })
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

  test('returns no tools where EventSource is missing (React Native)', () => {
    delete g.EventSource
    const source = new FakeEventSource()
    expect(eventSourceTools(source)).toEqual({})
  })
})
