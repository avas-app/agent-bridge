import type { CallMessage, DeviceInfo, ResultMessage } from '../shared/protocol'
import type { Host } from './host'
import type { OptionsSchema } from './options-schema'

// oxlint-disable-next-line no-explicit-any -- tools take whatever JSON the agent sends
export type ToolFn = (...args: any[]) => unknown

export type ToolDefinition =
  | ToolFn
  | {
      description?: string
      /**
       * The most arguments `run` takes. A call with more fails instead of
       * dropping the extras, so a mis-shaped call is not read as a success.
       */
      maxArgs?: number
      run: ToolFn
      /**
       * On a `*.restore` tool: whether the agent has changed something it
       * would undo. A session reports these areas if the app reloads.
       * Return a falsy value for nothing; a truthy one is shown by
       * `bridge.pending` as the detail (`true` for none), e.g. what it will
       * put back. Only `bridge.pending` passes `{ detail: true }`; replies
       * call it bare, so build the detail only when asked.
       */
      pending?: (options?: { detail?: boolean }) => unknown
      /**
       * On a `*.restore` tool: what it could undo that lives in persistent
       * storage (so it outlives a reload), as JSON, or undefined. A session
       * keeps it, and hands it to `adopt` after the app reloads.
       */
      journal?: () => unknown
      /**
       * Takes what `journal` returned before a reload and re-arms the undo for
       * it in the new load, without changing the app. Returns an
       * `AdoptResult`.
       */
      adopt?: (data: unknown) => unknown
      /** Goes up when `journal` may have changed. Not shared state: keep it in the adapter's own module. */
      journalRev?: () => number
    }

/** What `adopt` reports. `retry` is the part of the journal to offer again (the area was not ready). */
export type AdoptResult = {
  adopted: string[]
  already: string[]
  changed: string[]
  retry?: unknown
  /** Why `retry` is not ready. */
  error?: string
  /** Entries that were not the expected shape and were dropped. */
  invalid?: string[]
  /** Entries left alone because they belong to another storage instance than the one now registered. */
  skipped?: string[]
  /** Values that do not survive a JSON round trip, so the journal could not keep them. */
  notKept?: string[]
}

/** Tools by name. Namespace them with a dot, e.g. `query.pin`. */
export type Tools = Record<string, ToolDefinition>

/** The part of the standard WebSocket the transports use. */
export type Socket = {
  readyState: number
  send: (data: string) => void
  close: () => void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
}

export type SocketConstructor = new (url: string) => Socket

export type TransportContext = {
  info: () => DeviceInfo
  /** host:port of the dev server the app's code came from, when the host knows it. */
  devServerHost?: () => string | null | undefined
  /** The host's WebSocket, when there is no global one. */
  webSocket?: SocketConstructor
  dispatch: (call: CallMessage) => Promise<ResultMessage>
}

export type Transport = {
  name: string
  /** Starts listening; returns a function that stops. */
  start: (context: TransportContext) => () => void
}

export type ScenarioContext<O = unknown> = {
  /** What the agent or flow passed to `scenario.apply`, or undefined. */
  options: O | undefined
  /**
   * Calls any bridge tool by name, e.g. `call('store.set', 'auth', {...})`.
   * What a tool changes is undone by its own restorer in `bridge.restore`.
   */
  call: (tool: string, ...args: unknown[]) => Promise<unknown>
  /**
   * Runs `fn` when the scenario is undone, after every other restorer. Use it
   * for anything the tools' restorers don't cover: app mocks, gates, native
   * state. Undo callbacks run newest first.
   */
  onUndo: (fn: () => unknown) => void
}

/** A named setup the app defines and the agent applies, e.g. a signed-in user. */
export type Scenario<O = unknown> = {
  description?: string
  /**
   * JSON Schema (2020-12) for `options`. `scenario.apply` rejects options
   * that don't fit before `apply` runs, and `scenario.list` shows it. Keys an
   * object schema doesn't list are rejected unless it sets
   * `additionalProperties`. No options are checked as `{}`.
   */
  options?: OptionsSchema
  /** Sets the app up. Its return value goes back to the agent. */
  apply: (context: ScenarioContext<O>) => unknown
}

// oxlint-disable-next-line no-explicit-any -- each scenario picks its own options type
export type Scenarios = Record<string, Scenario<any>>

export type AgentBridgeOptions = {
  /** Your tools, or a function returning them (read on every call). */
  tools?: Tools | (() => Tools)
  /** Named setups for `scenario.*`, or a function returning them (read on every call). */
  scenarios?: Scenarios | (() => Scenarios)
  /** How this app shows up in `agent-bridge devices`. */
  name?: string
  /** Defaults to CDP only. Add `expoTransport()` on Expo. */
  transports?: Transport[]
  /** The platform the bridge runs on. Defaults to React Native. Read once, at start. */
  host?: Host
}
