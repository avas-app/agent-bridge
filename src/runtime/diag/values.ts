// Props and state as capped JSON. Calls no getters, toJSON or other app code,
// except a Proxy's traps: Hermes has no way to tell a Proxy from its target.
import { toJson } from '../to-json'
import { componentName, type DiagFiber, read } from './fiber'

export const MAX_DEPTH = 4
export const MAX_ENTRIES = 50
export const MAX_STRING = 500
/** Rough size, in characters, of everything one serializer returns. */
export const MAX_CHARS = 20_000

const TRUNCATED = '[Truncated]'

const own = (o: object, key: string): unknown =>
  Object.getOwnPropertyDescriptor(o, key)?.value

const valueOf = (owner: object, d: PropertyDescriptor | undefined): unknown => {
  if (!d?.get) return d?.value
  // React Native dev builds freeze host-view props into `identity.bind(null, value)` getters.
  return own(d.get, 'name') === 'bound identity' && Object.isFrozen(owner) ? d.get() : '[Getter]'
}

const fnLabel = (fn: object) => {
  const name = own(fn, 'name')
  return typeof name === 'string' && name ? `[Function ${name}]` : '[Function]'
}

/** Objects that would drag in the whole renderer: shown by name only. */
function opaque(o: object): string | null {
  const kind = own(o, '$$typeof')
  if (typeof kind === 'symbol' && /react\.(transitional\.)?element/.test(String(kind)))
    return `<${componentName({ tag: typeof own(o, 'type') === 'string' ? 5 : 0, type: own(o, 'type') } as DiagFiber)}>`
  // nodeName is a getter on a real DOM node, so it is not read.
  if ('nodeType' in o && 'nodeName' in o) return '[DOM node]'
  if ('__nativeTag' in o || '_nativeTag' in o || '__internalInstanceHandle' in o)
    return '[Host instance]'
  if (own(o, 'tag') !== undefined && 'stateNode' in o && 'return' in o) return '[Fiber]'
  return null
}

// Map and Set's own size getters, so an app subclass's can't run.
const sizeOf = (proto: object, o: object) =>
  Object.getOwnPropertyDescriptor(proto, 'size')!.get!.call(o) as number

/** One budget shared by every value it serializes. */
export function serializer(maxChars = MAX_CHARS): (value: unknown) => unknown {
  let left = maxChars
  const ancestors = new Set<object>()

  // A Proxy can throw from any check, and a revoked one always does.
  const copy = (value: unknown, depth: number): unknown => {
    try {
      return unsafe(value, depth)
    } catch {
      left -= 14
      return '[Unreadable]'
    }
  }

  const unsafe = (value: unknown, depth: number): unknown => {
    if (left <= 0) return TRUNCATED
    if (typeof value === 'string') {
      const max = Math.min(MAX_STRING, left)
      const out =
        value.length > max ? `${value.slice(0, max)}… (${value.length} chars)` : value
      left -= out.length + 2
      return out
    }
    if (typeof value === 'function') {
      const label = fnLabel(value)
      left -= label.length + 2
      return label
    }
    if (value === null || typeof value !== 'object') {
      left -= 8
      return typeof value === 'symbol' ? String(value) : value
    }
    const label = opaque(value)
    if (label) {
      left -= label.length + 2
      return label
    }
    if (ancestors.has(value)) return '[Circular]'
    if (value instanceof Date)
      return Number.isNaN(Date.prototype.getTime.call(value))
        ? 'Invalid Date'
        : Date.prototype.toISOString.call(value)
    if (value instanceof Error)
      return { name: copy(read(value, 'name'), depth + 1), message: copy(read(value, 'message'), depth + 1) }
    if (depth >= MAX_DEPTH) {
      left -= 10
      return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]'
    }
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      left -= 20
      return `[Binary ${value.byteLength} bytes]`
    }
    ancestors.add(value)
    try {
      left -= 2
      // Each branch stops at the caps: a huge collection is never listed in full.
      if (Array.isArray(value) || value instanceof Set) {
        const size = Array.isArray(value) ? value.length : sizeOf(Set.prototype, value)
        const items = Array.isArray(value) ? null : Set.prototype.values.call(value)
        const out: unknown[] = []
        while (out.length < size && out.length < MAX_ENTRIES && left > 0)
          out.push(copy(items ? items.next().value : valueOf(value, Object.getOwnPropertyDescriptor(value, String(out.length))), depth + 1))
        if (out.length < size) out.push(`… ${size - out.length} more`)
        return out
      }
      const out: Record<string, unknown> = {}
      let shown = 0
      const full = () => shown >= MAX_ENTRIES || left <= 0
      const add = (key: string, item: unknown) => {
        left -= key.length + 3
        // defineProperty, so a key named __proto__ stays a key.
        Object.defineProperty(out, key, { value: copy(item, depth + 1), enumerable: true, configurable: true })
        shown++
      }
      if (value instanceof Map) {
        for (const [k, v] of Map.prototype.entries.call(value)) {
          if (full()) break
          add(typeof k === 'object' || typeof k === 'function' ? '[Object key]' : String(k), v)
        }
        const rest = sizeOf(Map.prototype, value) - shown
        if (rest > 0) out['…'] = `${rest} more`
        return out
      }
      for (const key in value) {
        const d = Object.getOwnPropertyDescriptor(value, key)
        if (!d) continue
        if (full()) {
          out['…'] = 'more'
          break
        }
        add(key, valueOf(value, d))
      }
      return out
    } finally {
      ancestors.delete(value)
    }
  }

  return (value) => toJson(copy(value, 0))
}
