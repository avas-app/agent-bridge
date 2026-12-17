import * as React from 'react'
import { useEffect, useSyncExternalStore } from 'react'

import { ON_BRIDGE_START } from '../core/lifecycle'
import type { Tools } from '../core/types'
import { DIALS_MARKER } from '../shared/protocol'
import {
  type Dial,
  type DialMeta,
  type DialTheme,
  type DialValue,
  type NumberMeta,
  type Spec,
  addOwner,
  apply,
  currentOwner,
  changed,
  list,
  register,
  reset,
  resolveToken,
  set,
  setTheme,
  trackScreen,
  type ScreenSource,
  subscribe,
  subscribeAll,
  tokens,
} from './registry'

import { highlight, rects, setOutlineColor } from './highlight'
import { installRefreshRecovery } from './recover'

export { DialsOverlay } from './overlay'
// Exported so the string stays in the bundle: `assert-absent` looks for it.
export { DIALS_MARKER }
export type { Dial, DialMeta, DialTheme, NumberMeta }
export type { DialRects } from './highlight'

export type DialsOptions = { theme?: DialTheme; outline?: { color?: string }; screen?: ScreenSource }

function read<T extends DialValue>(id: string, spec: Spec): T {
  const entry = register(id, spec)
  const owner = currentOwner(React)
  useEffect(() => (owner ? addOwner(id, owner) : undefined), [id])
  const value = useSyncExternalStore(
    subscribe(id),
    () => entry.value,
    () => entry.value,
  )
  entry.renders++
  return value as T
}

type Comp = React.ComponentType<Record<string, unknown>>
// A formatter and a component are both functions; component names start uppercase.
const isComponent = (v: unknown) => {
  if (typeof v === 'function') {
    const f = v as { name?: string; displayName?: string; prototype?: { isReactComponent?: unknown } }
    return !!f.prototype?.isReactComponent || /^[A-Z]/.test(f.displayName ?? f.name ?? '')
  }
  return !!v && typeof v === 'object' && '$$typeof' in (v as object)
}

const hosts = new Map<string, Comp>()
const latest = new Map<string, { spec: Spec; variants: Record<string, Comp> }>()

// Component variants render through one stable host per dial, so each rendered
// instance (each card) is a reader to outline, not the screen that picked it.
function variantHost(id: string, spec: Spec, variants: Record<string, Comp>): Comp {
  register(id, spec)
  latest.set(id, { spec, variants })
  let Host = hosts.get(id)
  if (!Host) {
    Host = function DialVariant(props: Record<string, unknown>) {
      const now = latest.get(id)!
      const key = read<string>(id, now.spec)
      const C = now.variants[key] ?? now.variants[now.spec.def as string]
      return C ? React.createElement(C, props) : null
    }
    hosts.set(id, Host)
  }
  return Host
}

const color = (id: string, def: string, meta?: DialMeta): string => read(id, { type: 'color', def, meta })
const number = (id: string, def: number, meta?: NumberMeta): number => read(id, { type: 'number', def, meta })
const enumDial = <T extends string>(id: string, def: T, options: readonly T[], meta?: DialMeta): T =>
  read(id, { type: 'enum', def, options: [...options], meta })
const boolean = (id: string, def: boolean, meta?: DialMeta): boolean => read(id, { type: 'boolean', def, meta })
const text = (id: string, def: string, meta?: DialMeta): string => read(id, { type: 'text', def, meta })
const variant = <T>(id: string, variants: Record<string, T>, def: string, meta?: DialMeta): T => {
  const spec: Spec = { type: 'variant', def, options: Object.keys(variants), meta }
  const all = Object.values(variants)
  if (all.length > 0 && all.every(isComponent)) return variantHost(id, spec, variants as Record<string, Comp>) as T
  const key = read<string>(id, spec)
  return (variants[key] ?? variants[def]) as T
}
const token = <T extends string | number>(id: string, tokenPath: string, fallback: T, meta?: DialMeta): T => {
  // The dial holds a token path; the user picks another path from the same group.
  const path = read<string>(id, { type: 'token', def: tokenPath, tokenPath, meta })
  const leaf = resolveToken(path)
  return (typeof leaf === 'string' || typeof leaf === 'number' ? leaf : fallback) as T
}

/**
 * Tunable values the agent puts in app code. Release builds return the default.
 * Each one is a hook: use the `dial.use*` names, which the React Compiler and the
 * hooks lint rules recognise. The short names (`dial.number`) are the same functions
 * and break in components the React Compiler memoises.
 */
export const dial = {
  useColor: color,
  useNumber: number,
  useEnum: enumDial,
  useBoolean: boolean,
  useText: text,
  /** Pick one of `variants` by key: `dial.useVariant('card', { roomy: RoomyCard, tiles: TileCard }, 'roomy')`. */
  useVariant: variant,
  /** The value of the picked theme token (starts at `tokenPath`), or `fallback` when it can't be resolved. */
  useToken: token,
  /** @deprecated Use `dial.useColor`: the React Compiler skips calls not named `use*`. */
  color,
  /** @deprecated Use `dial.useNumber`: the React Compiler skips calls not named `use*`. */
  number,
  /** @deprecated Use `dial.useEnum`: the React Compiler skips calls not named `use*`. */
  enum: enumDial,
  /** @deprecated Use `dial.useBoolean`: the React Compiler skips calls not named `use*`. */
  boolean,
  /** @deprecated Use `dial.useText`: the React Compiler skips calls not named `use*`. */
  text,
  /** @deprecated Use `dial.useVariant`: the React Compiler skips calls not named `use*`. */
  variant,
  /** @deprecated Use `dial.useToken`: the React Compiler skips calls not named `use*`. */
  token,
}

const unwrapRun = (run: (...a: never[]) => unknown) => run as never

/**
 * The `dial.*` tools. Spread them into `useAgentBridge({ tools })`; `theme`
 * feeds `dial.token` and `dial.tokens`.
 */
export function dialTools(options: DialsOptions = {}): Tools {
  setTheme(options.theme)
  setOutlineColor(options.outline?.color)
  // Read by `assert-absent`; a use, so tree-shaking ESM bundlers keep the string.
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(DIALS_MARKER)] = true
  // React Native has no `document`; there it stays for the app's life.
  const page = typeof document !== 'undefined'
  if (!page) installRefreshRecovery()
  trackScreen(options.screen)
  const tools: Tools = {
    'dial.list': {
      description: 'Every dial: id, type, value, original, constraints, desc, tokenPath and how often it rendered. With a useDials screen option: screens (where its readers mounted) and onScreen.',
      maxArgs: 0,
      run: () => list(),
    },
    'dial.set': {
      description: 'dial.set(id, value): change one dial live. Errors list the allowed values.',
      maxArgs: 2,
      run: unwrapRun((id: string, value: unknown) => set(id, value)),
    },
    'dial.apply': {
      description: 'dial.apply({id: value}): set many dials; ids with no dial yet are kept and reported as unknown.',
      maxArgs: 1,
      run: unwrapRun((values: Record<string, unknown>) => apply(values)),
    },
    'dial.reset': {
      description: 'dial.reset(id?): put one dial, or all, back to its original value.',
      maxArgs: 1,
      run: unwrapRun((id?: string) => reset(id)),
    },
    'dial.tokens': {
      description: 'The theme given to useDials as {tokens, labels}, or null.',
      maxArgs: 0,
      run: () => tokens(),
    },
    'dial.rects': {
      description: 'dial.rects(id): window-point rects of the first view of each mounted component reading the dial, plus the pixel ratio and window size.',
      maxArgs: 1,
      run: unwrapRun((id: string) => rects(id)),
    },
    'dial.highlight': {
      description: 'dial.highlight(id | null, { color }?): outline the components reading the dial (needs <DialsOverlay/>); null clears.',
      maxArgs: 2,
      run: unwrapRun((id: string | null, opts?: { color?: string }) => highlight(id ?? null, opts)),
    },
    'dial.restore': {
      description: 'Put every dial back to its original value.',
      maxArgs: 0,
      run: () => ({ reset: reset().length }),
      pending: ({ detail } = {}) => {
        const ids = changed()
        return ids.length ? (detail ? ids : true) : false
      },
    },
  }
  // On a page it lasts as long as the bridge does.
  if (page)
    Object.assign(tools['dial.list'] as object, {
      [ON_BRIDGE_START]: () => installRefreshRecovery(undefined, undefined, undefined, subscribeAll) ?? (() => {}),
    })
  return tools
}

/**
 * Call once in the dev bridge file: `useAgentBridge({ tools: { ...useDials({ theme }) } })`.
 * It sets up the theme and returns the `dial.*` tools, so there is one call to
 * wire; it uses no React state, which makes it safe to call every render.
 */
export function useDials(options: DialsOptions = {}): Tools {
  return dialTools(options)
}
