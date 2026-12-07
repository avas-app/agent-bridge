// diag.renders: counts what each React commit rendered, and why. No react-native imports.
// It runs inside every commit of the app, so it allocates only for a new
// component type or a commit that makes the slowest list.
import { devToolsHook, hookRoots, installCommitHook } from '../commit-hook'
import { CLASS, componentName, type DiagFiber, hasHooks, isComposite, STOP, walkFibers } from './fiber'
import { DEFAULT_LIMIT, MAX_LIMIT } from './tree'

export type RenderBudget = {
  maxCommitMs?: number
  /** By component name. */
  maxRenders?: Record<string, number>
  maxTotalRenders?: number
}

export type StopOptions = { budget?: RenderBudget; limit?: number }

/**
 * `state` is a class's state, `hooks` a hook's; `parent` is a render with nothing of its own
 * changed; `unknown` is the same, but it read other contexts than before or its props could not
 * be read, so one of those may have changed.
 */
export type RenderReason = 'mount' | 'props' | 'state' | 'hooks' | 'context' | 'parent' | 'unknown'

const REASONS: RenderReason[] = ['mount', 'props', 'state', 'hooks', 'context', 'parent', 'unknown']

export type ComponentRenders = {
  name: string
  renders: number
  /** With its children. Only when `timing` is true, as is `selfMs`. */
  totalMs?: number
  selfMs?: number
  reasons: Partial<Record<RenderReason, number>>
}

export type SlowCommit = {
  ms?: number
  /** Milliseconds after `start`. */
  at: number
  renders: number
  /** The first ones that rendered, parents first. */
  components: string[]
}

export type RenderSummary = {
  commits: number
  renders: number
  /** How long it recorded. */
  ms: number
  timing: boolean
  truncated: boolean
  /** Renders whose props threw on being compared. */
  unreadable?: number
  components: ComponentRenders[]
  /** Components that rendered but are past `limit`. */
  more?: number
  slowest: SlowCommit[]
  /** `unchecked`: `maxRenders` names that could not be looked up among the mounted components. */
  budget?: { passed: true; renders?: Record<string, number>; unchecked?: string[] }
}

export const LIMITS = { commits: 2000, types: 2000, slowest: 5, names: 20, mounted: 50_000 }

type Entry = Record<RenderReason, number> & {
  name: string
  renders: number
  totalMs: number
  selfMs: number
  /** The last commit it rendered in. */
  seen: number
}

type Commit = { ms: number; at: number; renders: number; components: string[]; capped: boolean }

type Recording = {
  limits: typeof LIMITS
  startedAt: number
  commits: number
  renders: number
  timed: boolean
  /** Past the commit cap: only totals and commit times are still counted. */
  capped: boolean
  /** A component type was left out. */
  typesFull: boolean
  /** The listener threw, so every count may be short. */
  failed: boolean
  unreadable: number
  entries: Map<unknown, Entry>
  slowest: Commit[]
  stack: DiagFiber[]
  names: string[]
  off: () => void
}

type Timed = DiagFiber & { flags?: number; actualDuration?: number; treeBaseDuration?: number }

// React's flag for "this component's render ran".
const PERFORMED_WORK = 1

// On globalThis, so a Fast Refresh of this module can still stop the recording.
const RECORDING = Symbol.for('@avasapp/agent-bridge/renders')
const scope = globalThis as { [RECORDING]?: Recording }

const now = () => performance.now()
const round = (ms: number) => Math.round(ms * 100) / 100

type Hook = { memoizedState: unknown; queue?: unknown; next: Hook | null }
type Context = { context: unknown; memoizedValue: unknown; next: Context | null }

// Own keys, by descriptor: a getter would be app code run on every commit, so it counts as changed.
function propsChanged(a: unknown, b: unknown): boolean {
  if (a === b) return false
  const next = (a ?? {}) as object
  const prev = (b ?? {}) as object
  const keys = Object.keys(next)
  if (keys.length !== Object.keys(prev).length) return true
  for (const key of keys) {
    const n = Object.getOwnPropertyDescriptor(next, key)
    const p = Object.getOwnPropertyDescriptor(prev, key)
    if (!n || !p?.enumerable || !('value' in n) || !('value' in p) || !Object.is(n.value, p.value))
      return true
  }
  return false
}

// Only hooks with a queue can cause a render; memos and effects just follow one.
function hookStateChanged(f: DiagFiber, prev: DiagFiber): boolean {
  let a = f.memoizedState as Hook | null
  let b = prev.memoizedState as Hook | null
  for (; a && b; a = a.next, b = b.next)
    if (a.queue != null && !Object.is(a.memoizedState, b.memoizedState)) return true
  return false
}

// Null when the two renders read different lists of contexts, so they can't all be compared.
function contextChanged(f: DiagFiber, prev: DiagFiber): boolean | null {
  let a = f.dependencies?.firstContext as Context | null | undefined
  let b = prev.dependencies?.firstContext as Context | null | undefined
  for (; a && b; a = a.next, b = b.next) {
    if (a.context !== b.context) return null
    if (!Object.is(a.memoizedValue, b.memoizedValue)) return true
  }
  return a || b ? null : false
}

function addReasons(
  recording: Recording,
  entry: Entry,
  f: DiagFiber,
  prev: DiagFiber | null | undefined,
): void {
  if (!prev) {
    entry.mount++
    return
  }
  let props = false
  let unreadable = false
  try {
    props = propsChanged(f.memoizedProps, prev.memoizedProps)
  } catch {
    // A Proxy's trap: only this render's reason is lost, not the recording.
    unreadable = true
    recording.unreadable++
  }
  const state = f.tag === CLASS && f.memoizedState !== prev.memoizedState
  const hooks = hasHooks(f) && hookStateChanged(f, prev)
  const context = contextChanged(f, prev)
  if (props) entry.props++
  if (state) entry.state++
  if (hooks) entry.hooks++
  if (context) entry.context++
  if (!props && !state && !hooks && !context) entry[context === null || unreadable ? 'unknown' : 'parent']++
}

function count(recording: Recording, f: Timed, prev: Timed | null | undefined): void {
  const { entries, names, limits } = recording
  let entry = entries.get(f.type)
  if (!entry) {
    if (entries.size >= limits.types) {
      recording.typesFull = true
      return
    }
    entry = {
      name: componentName(f),
      renders: 0,
      totalMs: 0,
      selfMs: 0,
      seen: 0,
      mount: 0,
      props: 0,
      state: 0,
      hooks: 0,
      context: 0,
      parent: 0,
      unknown: 0,
    }
    entries.set(f.type, entry)
  }
  entry.renders++
  addReasons(recording, entry, f, prev)
  if (entry.seen !== recording.commits) {
    entry.seen = recording.commits
    if (names.length < limits.names) names.push(entry.name)
  }
  const total = f.actualDuration
  if (!total) return
  let self = total
  // Children React did not touch still carry an earlier commit's durations.
  if (!prev || f.child !== prev.child)
    for (let c = f.child as Timed | null; c; c = c.sibling as Timed | null)
      self -= c.actualDuration ?? 0
  entry.totalMs += total
  entry.selfMs += Math.max(0, self)
}

function keepSlowest(recording: Recording, ms: number, renders: number): void {
  const { slowest, limits } = recording
  const last = slowest[slowest.length - 1]
  if (slowest.length >= limits.slowest && last && (ms - last.ms || renders - last.renders) <= 0)
    return
  const at = round(now() - recording.startedAt)
  slowest.push({ ms, renders, at, components: recording.names.slice(), capped: recording.capped })
  slowest.sort((a, b) => b.ms - a.ms || b.renders - a.renders)
  if (slowest.length > limits.slowest) slowest.pop()
}

function record(recording: Recording, root: unknown): void {
  const top = (root as { current?: Timed } | null | undefined)?.current
  if (!top) return
  recording.commits++
  // Past the cap the walk only counts, so total and time budgets still hold.
  if (recording.commits > recording.limits.commits) recording.capped = true
  const ms = top.actualDuration ?? 0
  if (ms > 0 || (top.treeBaseDuration ?? 0) > 0) recording.timed = true
  const { stack, names } = recording
  names.length = 0
  let renders = 0
  stack.push(top)
  while (stack.length) {
    const f = stack.pop() as Timed
    if (f !== top && f.sibling) stack.push(f.sibling)
    // No alternate: mounted in this commit.
    const prev = f.alternate as Timed | null | undefined
    if (isComposite(f) && (!prev || (f.flags ?? 0) & PERFORMED_WORK)) {
      renders++
      if (!recording.capped) count(recording, f, prev)
    }
    // The same child as before means React bailed out of the whole subtree.
    if (f.child && (!prev || f.child !== prev.child)) stack.push(f.child)
  }
  recording.renders += renders
  if (renders) keepSlowest(recording, ms, renders)
}

function end(): Recording | undefined {
  const recording = scope[RECORDING]
  recording?.off()
  delete scope[RECORDING]
  return recording
}

export function startRenders(limits: Partial<typeof LIMITS> = {}): { recording: true; restarted?: true } {
  const state = installCommitHook()
  if (!state) throw new Error('No React DevTools hook, so renders cannot be recorded (a release build?)')
  const restarted = !!end()
  const recording: Recording = {
    limits: { ...LIMITS, ...limits },
    startedAt: now(),
    commits: 0,
    renders: 0,
    timed: false,
    capped: false,
    typesFull: false,
    failed: false,
    unreadable: 0,
    entries: new Map(),
    slowest: [],
    stack: [],
    names: [],
    off: () => state.listeners.delete(listener),
  }
  const listener = (root: unknown) => {
    try {
      record(recording, root)
    } catch {
      // Counts are now partial, and a budget must not pass on them.
      recording.failed = true
      recording.stack.length = 0
    }
  }
  state.listeners.add(listener)
  scope[RECORDING] = recording
  return { recording: true, ...(restarted && { restarted: true as const }) }
}

/** Drops a recording without a summary. */
export function discardRenders(): { stopped: boolean } {
  return { stopped: !!end() }
}

/** What a restore would drop, or false. */
export function recordingState(): false | { commits: number; renders: number } {
  const recording = scope[RECORDING]
  return recording ? { commits: recording.commits, renders: recording.renders } : false
}

const BUDGET_KEYS = ['maxCommitMs', 'maxRenders', 'maxTotalRenders']

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

function check(value: unknown, what: string, whole: boolean): void {
  if (typeof value !== 'number' || !(value >= 0) || (whole && !Number.isInteger(value)))
    throw new Error(`diag.renders.stop ${what} is a ${whole ? 'whole ' : ''}number from 0; got ${JSON.stringify(value)}`)
}

function checkOptions(options: StopOptions): void {
  if (!isObject(options)) throw new Error('diag.renders.stop takes {budget?, limit?}')
  const unknown = Object.keys(options).filter((k) => k !== 'budget' && k !== 'limit')
  if (unknown.length) throw new Error(`Unknown diag.renders.stop option ${unknown.join(', ')}. Valid: budget, limit`)
  const { budget, limit } = options
  if (limit !== undefined) {
    check(limit, 'limit', true)
    if (limit < 1) throw new Error('diag.renders.stop limit is a whole number from 1; got 0')
  }
  if (budget === undefined) return
  if (!isObject(budget)) throw new Error(`diag.renders.stop budget takes {${BUDGET_KEYS.join(', ')}}`)
  const bad = Object.keys(budget).filter((k) => !BUDGET_KEYS.includes(k))
  if (bad.length) throw new Error(`Unknown budget key ${bad.join(', ')}. Valid: ${BUDGET_KEYS.join(', ')}`)
  const { maxCommitMs, maxRenders, maxTotalRenders } = budget
  if (maxCommitMs !== undefined) check(maxCommitMs, 'budget.maxCommitMs', false)
  if (maxTotalRenders !== undefined) check(maxTotalRenders, 'budget.maxTotalRenders', true)
  if (maxRenders === undefined) return
  if (!isObject(maxRenders)) throw new Error('budget.maxRenders takes {ComponentName: count}')
  for (const [name, max] of Object.entries(maxRenders)) check(max, `budget.maxRenders.${name}`, true)
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** `complete` is false when the tree was too big or threw, so a missing name proves nothing. */
function mountedNames(max: number): { names: Set<string>; complete: boolean } {
  const names = new Set<string>()
  let left = max
  try {
    const hook = devToolsHook()
    const roots = hook ? hookRoots(hook).map((r) => r.current as DiagFiber) : []
    walkFibers(roots, 0, (f) => {
      if (left-- <= 0) return STOP
      if (isComposite(f)) names.add(componentName(f))
      return 0
    })
  } catch {
    return { names, complete: false }
  }
  return { names, complete: left >= 0 }
}

function closest(name: string, names: Iterable<string>): string[] {
  const wanted = name.toLowerCase()
  const score = (other: string) => {
    const o = other.toLowerCase()
    if (o.includes(wanted) || wanted.includes(o)) return Infinity
    let i = 0
    while (i < o.length && o[i] === wanted[i]) i++
    return i
  }
  return [...new Set(names)].sort((a, b) => score(b) - score(a)).slice(0, 3)
}

function judge(recording: Recording, budget: RenderBudget) {
  const breaches: string[] = []
  const renders: Record<string, number> = {}
  const partial = recording.capped || recording.typesFull
  let mounted: ReturnType<typeof mountedNames> | undefined
  const unchecked: string[] = []
  for (const [name, max] of Object.entries(budget.maxRenders ?? {})) {
    let n = 0
    let seen = false
    for (const entry of recording.entries.values())
      if (entry.name === name) {
        n += entry.renders
        seen = true
      }
    renders[name] = n
    if (n > max) breaches.push(`${name} rendered ${plural(n, 'time')} (max ${max})`)
    // A memoized component that stayed still is mounted; a mistyped name is nowhere.
    if (seen || partial) continue
    mounted ??= mountedNames(recording.limits.mounted)
    if (mounted.names.has(name)) continue
    if (!mounted.complete) {
      unchecked.push(name)
      continue
    }
    const near = closest(name, [...Array.from(recording.entries.values(), (e) => e.name), ...mounted.names])
    breaches.push(
      `no component named ${name} rendered or is mounted (closest: ${near.join(', ') || 'none'})`,
    )
  }
  const { maxTotalRenders: total, maxCommitMs: ms } = budget
  if (total !== undefined && recording.renders > total)
    breaches.push(`${plural(recording.renders, 'render')} in total (max ${total})`)
  if (ms !== undefined && recording.commits) {
    if (!recording.timed) breaches.push('maxCommitMs cannot be checked: this build reports no render timing')
    for (const commit of recording.slowest)
      if (recording.timed && commit.ms > ms) {
        // No names: either past the commit cap, or every type in it was past the type cap.
        const what = commit.components.length
          ? ` rendering ${commit.components.join(', ')}`
          : commit.capped
            ? ', past the commit cap'
            : ', of component types past the type cap'
        breaches.push(`a commit took ${round(commit.ms)} ms (max ${ms})${what}`)
      }
  }
  if (recording.failed)
    breaches.push('the recording hit an error and is incomplete, so the budget cannot be checked')
  else if (budget.maxRenders && partial)
    breaches.push('maxRenders cannot be checked in full, the recording was truncated: record a shorter stretch')
  return { breaches, renders, unchecked }
}

export function stopRenders(options: StopOptions = {}): RenderSummary {
  // Before anything is dropped, so a mistyped budget can be sent again.
  checkOptions(options)
  const recording = end()
  if (!recording)
    throw new Error('diag.renders is not recording: call diag.renders.start first (an app reload ends a recording)')
  const { budget } = options
  const judged = budget && judge(recording, budget)
  const sorted = [...recording.entries.values()].sort((a, b) => b.renders - a.renders || b.selfMs - a.selfMs)
  if (judged?.breaches.length) {
    const top = sorted.slice(0, 5).map((e) => `${e.name} ${e.renders}`)
    throw new Error(
      `Render budget broken:\n- ${judged.breaches.join('\n- ')}\n${plural(recording.commits, 'commit')}; most renders: ${top.join(', ') || 'none'}`,
    )
  }
  const timing = recording.timed
  const limit = Math.min(options.limit ?? DEFAULT_LIMIT, MAX_LIMIT)
  const more = sorted.length - limit
  return {
    commits: recording.commits,
    renders: recording.renders,
    ms: round(now() - recording.startedAt),
    timing,
    truncated: recording.capped || recording.typesFull || recording.failed,
    ...(recording.unreadable && { unreadable: recording.unreadable }),
    components: sorted.slice(0, limit).map((e) => {
      const reasons: ComponentRenders['reasons'] = {}
      for (const reason of REASONS)
        if (e[reason]) reasons[reason] = e[reason]
      return {
        name: e.name,
        renders: e.renders,
        ...(timing && { totalMs: round(e.totalMs), selfMs: round(e.selfMs) }),
        reasons,
      }
    }),
    ...(more > 0 && { more }),
    slowest: recording.slowest.map(({ ms, capped: _, ...commit }) => ({ ...(timing && { ms: round(ms) }), ...commit })),
    ...(judged && {
      budget: {
        passed: true as const,
        ...(budget.maxRenders && { renders: judged.renders }),
        ...(judged.unchecked.length && { unchecked: judged.unchecked }),
      },
    }),
  }
}
