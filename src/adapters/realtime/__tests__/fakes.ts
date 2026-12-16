import type { ToolFn, Tools } from '../../../core/types'

export const run = (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

type Handler = ((event: any) => void) | null

// Like the real ones: an EventTarget whose on* and readyState are prototype accessors,
// and whose on* handler keeps the place it was first set at.
class FakeTarget extends EventTarget {
  state = 1
  url = 'wss://example.com/live?x=1'
  private slots = new Map<string, { fn: Handler; listener: (event: Event) => void }>()
  get readyState() {
    return this.state
  }
  protected handler(type: string): Handler {
    return this.slots.get(type)?.fn ?? null
  }
  protected setHandler(type: string, fn: Handler) {
    const slot = this.slots.get(type)
    if (typeof fn !== 'function') {
      if (slot) super.removeEventListener(type, slot.listener)
      this.slots.delete(type)
    } else if (slot) slot.fn = fn
    else {
      const next = { fn: fn as Handler, listener: (event: Event) => next.fn?.call(this, event) }
      this.slots.set(type, next)
      // The class's own method, so a patched instance method doesn't see the handler.
      EventTarget.prototype.addEventListener.call(this, type, next.listener)
    }
  }
  get onmessage() {
    return this.handler('message')
  }
  set onmessage(fn: Handler) {
    this.setHandler('message', fn)
  }
  get onopen() {
    return this.handler('open')
  }
  set onopen(fn: Handler) {
    this.setHandler('open', fn)
  }
  get onerror() {
    return this.handler('error')
  }
  set onerror(fn: Handler) {
    this.setHandler('error', fn)
  }
  emit(type: string) {
    this.dispatchEvent(new Event(type))
  }
  deliver(data: unknown, type = 'message') {
    this.dispatchEvent(new MessageEvent(type, { data }))
  }
}

export class FakeSocket extends FakeTarget {
  sent: unknown[] = []
  get onclose() {
    return this.handler('close')
  }
  set onclose(fn: Handler) {
    this.setHandler('close', fn)
  }
  send(data: unknown) {
    this.sent.push(data)
  }
}

export class FakeEventSource extends FakeTarget {}

// event-source-polyfill: no global EventSource, plain on* fields it reads and calls
// itself, and a readyState it assigns.
export class PolyfillEventSource {
  readyState = 1
  onmessage: Handler | undefined = undefined
  onopen: Handler | undefined = undefined
  onerror: Handler | undefined = undefined
  private handlers: Record<string, ((event: unknown) => void)[]> = {}
  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = (this.handlers[type] ??= [])
    if (!list.includes(listener)) list.push(listener)
  }
  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.handlers[type] = (this.handlers[type] ?? []).filter((l) => l !== listener)
  }
  emit(type: string, event: Record<string, unknown> = { type }) {
    const own = (this as unknown as Record<string, Handler>)[`on${type}`]
    if (typeof own === 'function') own.call(this, event)
    for (const listener of [...(this.handlers[type] ?? [])]) listener.call(this, event)
  }
}
