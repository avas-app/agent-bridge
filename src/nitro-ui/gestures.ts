// screen.swipe and screen.pan for NitroUI. A pan on a view with a pan
// recognizer drives the recognizer's callback, the way taps do; anything else
// is a finger dragged by the native module.
import { devToolsHook, installRootTracking } from '../runtime/commit-hook'
import { type Fiber, fiberRoots, measureHost } from '../runtime/find-text-core'
import { requireHost } from '../runtime/host'
import { collectScreen } from '../runtime/screen/elements'
import { resolveTarget, type Target } from '../runtime/screen/targets'
import type { Tools } from '../runtime/types'
import { type NativeGestures, PACKAGE } from './native'

// GestureRecognizerState in nitro-ui-renderer.
const BEGAN = 1
const CHANGED = 2
const ENDED = 3

type Point = { x: number; y: number }
type PanRecognizer = {
  onPan?: (recognizer: unknown, view: unknown) => void
  gestureRecognizerShouldBegin?: (recognizer: unknown, view: unknown) => boolean
  isEnabled?: boolean
}

export const MISSING = (tool: string) =>
  `${tool} needs ${PACKAGE}: install ${PACKAGE}, rebuild the app, or use agent-device`

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const DIRECTIONS = ['up', 'down', 'left', 'right']
const GESTURE_KEYS = ['from', 'to', 'by', 'direction', 'distance']
const SWIPE_MS = 250
const PAN_MS = 600

const readNumber = (value: unknown, name: string): number | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`"${name}" is a number; got ${JSON.stringify(value)}`)
  return value
}

const readPoint = (value: unknown, name: string): Point => {
  if (Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n)))
    return { x: value[0] as number, y: value[1] as number }
  throw new Error(`${name} is [x, y] in points; got ${JSON.stringify(value)}`)
}

const round2 = (n: number) => Math.round(n * 100) / 100

function screenNow() {
  installRootTracking()
  return collectScreen(fiberRoots(devToolsHook()), requireHost().window())
}

function locate(target: Target, index?: number) {
  return resolveTarget(screenNow().found, target, undefined, { index })
}

const center = (r: { x: number; y: number; width: number; height: number }): Point => ({
  x: r.x + r.width / 2,
  y: r.y + r.height / 2,
})

function recognizersOf(fiber: Fiber): PanRecognizer[] {
  const list = (fiber.memoizedProps as { gestureRecognizers?: PanRecognizer[] } | null)?.gestureRecognizers
  return (list ?? []).filter((r) => typeof r.onPan === 'function')
}

/** The pan recognizer on the element or the nearest host view around it. */
function panOf(fiber: Fiber): { recognizer: PanRecognizer; host: Fiber } | null {
  for (let f: Fiber | null = fiber; f; f = f.return) {
    if (f.tag !== 5) continue
    const [recognizer] = recognizersOf(f)
    if (recognizer) return { recognizer, host: f }
  }
  return null
}

// `state`, `translation` and `velocity` read native touch state, so they are shadowed on the object.
function shadowed<T extends object, R>(recognizer: T, values: Record<string, unknown>, call: () => R): R {
  const saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(recognizer, key)] as const)
  const restore = () => {
    for (const [key, own] of saved) {
      if (own) Object.defineProperty(recognizer, key, own)
      else delete (recognizer as Record<string, unknown>)[key]
    }
  }
  try {
    for (const [key, value] of Object.entries(values)) {
      try {
        Object.defineProperty(recognizer, key, { configurable: true, writable: true, value })
      } catch {
        // caught by the read-back below
      }
    }
    // A native recognizer may be sealed or ignore own properties; calling onPan then would read real touch state.
    const read = recognizer as { state?: unknown; translation?: () => unknown }
    const took =
      read.state === values.state &&
      (typeof values.translation !== 'function' ||
        JSON.stringify(read.translation?.()) === JSON.stringify((values.translation as () => unknown)()))
    if (!took) throw new Error('Could not set the pan recognizer\'s state and translation, so screen.pan cannot drive it')
    return call()
  } finally {
    restore()
  }
}

async function drivePan(
  { recognizer, host }: { recognizer: PanRecognizer; host: Fiber },
  by: Point,
  durationMs: number,
  steps: number,
): Promise<void> {
  const view = host.stateNode
  if (recognizer.isEnabled === false) throw new Error('The pan recognizer is disabled')
  const interval = durationMs / steps
  const speed = { x: by.x / (durationMs / 1000), y: by.y / (durationMs / 1000) }
  const emit = (state: number, i: number, call: () => void) => {
    const moved = { x: (by.x * i) / steps, y: (by.y * i) / steps }
    shadowed(recognizer, { state, translation: () => moved, velocity: () => speed }, call)
  }
  emit(BEGAN, 0, () => {
    if (recognizer.gestureRecognizerShouldBegin?.(recognizer, view) === false)
      throw new Error("The gesture's gestureRecognizerShouldBegin returned false, so a touch would not fire it")
    recognizer.onPan?.(recognizer, view)
  })
  for (let i = 1; i <= steps; i++) {
    await wait(interval)
    emit(CHANGED, i, () => recognizer.onPan?.(recognizer, view))
  }
  emit(ENDED, steps, () => recognizer.onPan?.(recognizer, view))
}

type Gesture = {
  from?: unknown
  to?: unknown
  by?: unknown
  direction?: string
  distance?: number
}

type Plan = { from: Point; to: Point; duration: number; steps: number; found: ReturnType<typeof locate> | null }

/** Reads the arguments the Android tools take: a direction or {from, to | by | direction, distance}, then {duration, steps}. */
function plan(tool: string, args: unknown[], defaultMs: number): Plan {
  const [first, rawOptions] = args
  if (first === undefined || first === null)
    throw new Error(`${tool} takes a direction ("up", "down", "left", "right") or {from, to, by, direction, distance}`)
  const gesture: Gesture = typeof first === 'string' ? { direction: first } : (first as Gesture)
  if (typeof gesture !== 'object' || Array.isArray(gesture))
    throw new Error(`${tool} takes a direction or an object; got ${JSON.stringify(first)}`)
  const unknown = Object.keys(gesture).filter((k) => !GESTURE_KEYS.includes(k))
  if (unknown.length)
    throw new Error(`Unknown ${tool} key ${unknown.map((k) => JSON.stringify(k)).join(', ')}. Valid: ${GESTURE_KEYS.join(', ')}`)
  const options = (rawOptions ?? {}) as Record<string, unknown>
  const badOption = Object.keys(options).filter((k) => k !== 'duration' && k !== 'steps')
  if (badOption.length)
    throw new Error(`Unknown ${tool} option ${badOption.map((k) => JSON.stringify(k)).join(', ')}. Valid: duration, steps`)
  const { direction } = gesture
  if (direction !== undefined && !DIRECTIONS.includes(direction))
    throw new Error(`direction is up, down, left or right; got "${direction}"`)
  const given = ['to', 'by', 'direction'].filter((k) => (gesture as Record<string, unknown>)[k] != null).length
  if (given !== 1) throw new Error(`${tool} needs exactly one of to, by or direction`)

  const window = requireHost().window()
  let start: Point | null = null
  let size = Number.NaN
  let found: Plan['found'] = null
  if (gesture.from != null) {
    if (Array.isArray(gesture.from)) start = readPoint(gesture.from, 'from')
    else {
      found = locate(gesture.from as Target)
      const rect = measureHost(found.host)
      if (!rect) throw new Error('The element has no position to start from')
      size = direction === 'left' || direction === 'right' ? rect.width : rect.height
      start = center(rect)
    }
  }
  if (Number.isNaN(size)) size = direction === 'up' || direction === 'down' ? window.height : window.width
  const distance = readNumber(gesture.distance, 'distance') ?? size * 0.6
  if (distance <= 0) throw new Error('distance is more than 0 points')

  let from: Point
  let to: Point
  if (direction !== undefined) {
    const dx = direction === 'left' ? -distance : direction === 'right' ? distance : 0
    const dy = direction === 'up' ? -distance : direction === 'down' ? distance : 0
    from = start ?? { x: window.width / 2 - dx / 2, y: window.height / 2 - dy / 2 }
    to = { x: from.x + dx, y: from.y + dy }
  } else {
    from = start ?? { x: window.width / 2, y: window.height / 2 }
    if (gesture.to != null) to = readPoint(gesture.to, 'to')
    else {
      const by = readPoint(gesture.by, 'by')
      to = { x: from.x + by.x, y: from.y + by.y }
    }
  }
  const duration = readNumber(options.duration, 'duration') ?? defaultMs
  if (duration < 16) throw new Error(`duration is at least 16 ms; got ${duration}`)
  const steps = readNumber(options.steps, 'steps') ?? Math.max(2, Math.round(duration / 16))
  if (!Number.isInteger(steps) || steps < 1 || steps > 500) throw new Error(`steps is between 1 and 500; got ${steps}`)
  return { from, to, duration, steps, found }
}

const covers = (r: { x: number; y: number; width: number; height: number } | null, p: Point) =>
  !!r && p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height

/** The pan recognizer under the start of a drag: on the named element, or on the smallest one that holds the point. */
function panAt({ from, found }: Plan) {
  if (found) return panOf(found.fiber) ?? panOf(found.host)
  const under = screenNow()
    .found.filter((f) => !f.hidden && f.onScreen && covers(f.element.rect ?? null, from))
    .sort((a, b) => (a.element.rect!.width * a.element.rect!.height) - (b.element.rect!.width * b.element.rect!.height))
  for (const f of under) {
    const pan = panOf(f.fiber) ?? panOf(f.host)
    if (pan) return pan
  }
  return null
}

export function gestureTools(native: () => NativeGestures | null, platform: () => string = () => 'android'): Tools {
  const need = (tool: string) => {
    const module = native()
    if (!module) throw new Error(MISSING(tool))
    return module
  }
  const result = (p: Plan, via: string) => ({
    from: [round2(p.from.x), round2(p.from.y)],
    to: [round2(p.to.x), round2(p.to.y)],
    duration: Math.round(p.duration),
    steps: p.steps,
    via,
  })
  return {
    'screen.swipe': {
      description:
        'A quick finger swipe that flings lists and flips pages: "up" | "down" | "left" | "right" (the way the finger moves) or {from: [x,y] | target, to: [x,y] | by: [dx,dy] | direction, distance}; then {duration (ms, 250), steps}. Without from it is centred on the screen; distance defaults to 60% of the screen (or of the from element). On NitroUI it needs @avasapp/agent-bridge-nitro; Android sends touch events, iOS steps the scroll view under the start point (no fling).',
      run: async (...args: unknown[]) => {
        const module = need('screen.swipe')
        const p = plan('screen.swipe', args, SWIPE_MS)
        await module.swipe(p.from.x, p.from.y, p.to.x, p.to.y, p.duration, p.steps)
        await wait(50)
        return result(p, platform() === 'ios' ? 'scroll' : 'touch')
      },
    },
    'screen.pan': {
      description:
        'A slow finger drag, for sliders, draggable views and pull-to-refresh: the same arguments as screen.swipe, duration 600 ms by default. A view with a pan recognizer under the start gets onPan with Began, Changed and Ended and a translation that reads the distance so far; otherwise a finger is dragged (needs @avasapp/agent-bridge-nitro).',
      run: async (...args: unknown[]) => {
        const p = plan('screen.pan', args, PAN_MS)
        const pan = panAt(p)
        if (pan) {
          await drivePan(pan, { x: p.to.x - p.from.x, y: p.to.y - p.from.y }, p.duration, p.steps)
          await wait(50)
          return result(p, 'recognizer')
        }
        const module = need('screen.pan')
        await module.swipe(p.from.x, p.from.y, p.to.x, p.to.y, p.duration, p.steps)
        await wait(50)
        return result(p, platform() === 'ios' ? 'scroll' : 'touch')
      },
    },
  }
}
