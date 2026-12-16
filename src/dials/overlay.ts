import { type ComponentType, createElement, useEffect, useSyncExternalStore } from 'react'

import type { Rect } from '../core/find-text-core'
import { type OutlineView, outlineView, remeasure, watchHighlight } from './highlight'

const EDGE = 'rgba(11,11,12,0.85)'
const THICK = 2
const ARM = 12
const OFFSET = 4
const RADIUS = 3

type Views = { View?: unknown }
const views = (): Views => {
  try {
    // oxlint-disable-next-line no-require-imports
    return require('react-native') as Views
  } catch {
    return {}
  }
}

type V = ComponentType<Record<string, unknown>>
type Style = Record<string, string | number>

// One L-shaped corner: two borders and a small radius on the bend; `grow` widens it for the dark edge behind.
const corner = (x: number, y: number, arm: number, thick: number, color: string, right: boolean, bottom: boolean): Style => ({
  position: 'absolute',
  left: x,
  top: y,
  width: arm,
  height: arm,
  borderColor: color,
  borderTopWidth: bottom ? 0 : thick,
  borderBottomWidth: bottom ? thick : 0,
  borderLeftWidth: right ? 0 : thick,
  borderRightWidth: right ? thick : 0,
  ...(bottom
    ? right
      ? { borderBottomRightRadius: RADIUS }
      : { borderBottomLeftRadius: RADIUS }
    : right
      ? { borderTopRightRadius: RADIUS }
      : { borderTopLeftRadius: RADIUS }),
})

/** The bracket corners around one rect, dark edge before the colour it sits behind. */
function corners(r: Rect, color: string): [string, Style][] {
  const w = r.width + OFFSET * 2
  const h = r.height + OFFSET * 2
  const x = r.x - OFFSET
  const y = r.y - OFFSET
  // Arms stay within a third of the side, so tiny rects keep four separate corners.
  const arm = Math.max(THICK * 2, Math.min(ARM, w / 3, h / 3))
  const spots = [
    [x, y, false, false],
    [x + w - arm, y, true, false],
    [x, y + h - arm, false, true],
    [x + w - arm, y + h - arm, true, true],
  ] as const
  // A dark bracket 1 px larger sits behind the coloured one so it shows on light and dark screens.
  return spots.flatMap(([cx, cy, right, bottom], n): [string, Style][] => [
    [`d${n}`, corner(cx - 1, cy - 1, arm + 2, THICK + 2, EDGE, right, bottom)],
    [`c${n}`, corner(cx, cy, arm, THICK, color, right, bottom)],
  ])
}

/**
 * Draws the outline `dial.highlight` asks for. Render it once, on top of the app (the dev bridge component returns it).
 * On a web page (react-dom or react-native-web) it draws divs under `<html>` instead.
 */
export function DialsOverlay() {
  const view = useSyncExternalStore(watchHighlight, outlineView, outlineView)
  const View = overlayView()
  useEffect(() => (View || typeof document === 'undefined' ? undefined : mountOutline(document)), [View])
  return drawOutline(View, view)
}

/** React Native's `View`; undefined on a page, where react-native-web's would not follow a scroll. */
export const overlayView = () => (typeof document === 'undefined' ? (views().View as V | undefined) : undefined)

/** The element tree for the current outline; split out so tests can pass their own View. */
export function drawOutline(View: V | undefined, { rects, color, hidden }: OutlineView) {
  if (!View || hidden || !rects.length) return null
  return createElement(
    View,
    { pointerEvents: 'none', style: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } },
    ...rects.map((r, i) =>
      createElement(
        View,
        { key: i, pointerEvents: 'none', style: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 } },
        ...corners(r, color).map(([key, style]) => createElement(View, { key, pointerEvents: 'none', style })),
      ),
    ),
  )
}

const px = (style: Style) =>
  Object.entries(style)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${typeof v === 'number' ? `${v}px` : v}`)
    .join(';')

// One box and one set of listeners per page, however many overlays are mounted.
const mounted = new WeakMap<Document, { count: number; off: () => void }>()

/** Keeps the outline on a page in step with `dial.highlight` until the returned function is called. */
export function mountOutline(doc: Document): () => void {
  let shared = mounted.get(doc)
  if (!shared) mounted.set(doc, (shared = { count: 0, off: attachOutline(doc) }))
  const own = shared
  own.count++
  let done = false
  return () => {
    if (done) return
    done = true
    if (--own.count) return
    own.off()
    mounted.delete(doc)
  }
}

/** Cancels out a transform or zoom on `<html>`, which would otherwise move and scale the fixed box. */
function pin(box: HTMLElement) {
  box.style.transform = ''
  const r = box.getBoundingClientRect()
  const x = r.width / 100
  const y = r.height / 100
  if (!x || !y || (!r.left && !r.top && x === 1 && y === 1)) return
  box.style.transform = `translate(${-r.left / x}px,${-r.top / y}px) scale(${1 / x},${1 / y})`
}

function attachOutline(doc: Document): () => void {
  let box: HTMLElement | undefined
  const paint = () => {
    const { rects, color, hidden } = outlineView()
    if (hidden || !rects.length) {
      box?.remove()
      box = undefined
      return
    }
    if (!box) {
      box = doc.createElement('div')
      box.setAttribute('data-agent-bridge-outline', '')
      box.setAttribute('aria-hidden', 'true')
      // 100px square so `pin` can read the scale from its rect.
      box.style.cssText =
        'position:fixed;top:0;left:0;width:100px;height:100px;transform-origin:0 0;pointer-events:none;z-index:2147483647'
      // Not in body: a transform there would become the box's containing block.
      doc.documentElement.appendChild(box)
    }
    pin(box)
    box.replaceChildren(
      ...rects.flatMap((r) =>
        corners(r, color).map(([, style]) => {
          const div = doc.createElement('div')
          div.style.cssText = `${px(style)};border-style:solid;box-sizing:border-box;pointer-events:none`
          return div
        }),
      ),
    )
  }
  const off = watchHighlight(paint)
  const page = doc.defaultView
  let frame: number | undefined
  const schedule = () => {
    if (!page?.requestAnimationFrame) return remeasure()
    frame ??= page.requestAnimationFrame(() => {
      frame = undefined
      remeasure()
    })
  }
  // Capture phase: scrolling containers don't bubble their scroll events.
  page?.addEventListener('scroll', schedule, true)
  page?.addEventListener('resize', schedule)
  paint()
  return () => {
    off()
    page?.removeEventListener('scroll', schedule, true)
    page?.removeEventListener('resize', schedule)
    if (frame !== undefined) page?.cancelAnimationFrame(frame)
    box?.remove()
    box = undefined
  }
}
