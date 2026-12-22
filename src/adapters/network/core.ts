import type { Tools } from '../../core/types'
import { escapeRegex } from '../../shared/escape-regex'
import { signalMocksRemoved } from '../../shared/mock-signal'
import { type ApiRoutes, apiRoutes, type MockApiOptions } from './api'
import { truncateBody } from './body'
import { patchFetch, wrapOwnFetch } from './fetch'
import { compileMatch, operationName } from './match'
import {
  addMock,
  deriveDevHost,
  fullResponse,
  type Mock,
  mockOrder,
  mockRequest,
  networkState,
  publicEntry,
  removeMocks,
  requestBodyForMatch,
  shadowedMocks,
  strictRule,
  strictRules,
} from './state'
import type {
  MockHandler,
  MockMatch,
  MockOptions,
  MockResponse,
  MockRoute,
  StrictOptions,
} from './types'
import { patchXhr } from './xhr'

/**
 * Starts logging fetch and XMLHttpRequest traffic. Runs once per app; mocks
 * and `networkTools()` call it for you. Metro and Expo dev-server requests are
 * never logged or mocked.
 */
export function installNetwork(): void {
  const state = networkState()
  if (state.installed) return
  state.installed = true
  state.devHost = deriveDevHost()
  for (const undo of [patchXhr(state), patchFetch(state)])
    if (undo) state.uninstall.push(undo)
}

/**
 * For a fetch that isn't the global one, such as react-native-nitro-fetch's:
 * use the returned function and its requests are logged, mocked and held to
 * strict mode like global fetch's.
 */
export function wrapFetch<T extends (input: never, init?: never) => Promise<Response>>(
  fetch: T,
): (...args: Parameters<T>) => Promise<Response> {
  installNetwork()
  return wrapOwnFetch(fetch as unknown as Parameters<typeof wrapOwnFetch>[0]) as unknown as (
    ...args: Parameters<T>
  ) => Promise<Response>
}

/**
 * Answers matching requests from the app's own code, e.g. a fake backend.
 * Agent mocks (from `net.mock`) are tried first, whatever their priority;
 * `net.restore` keeps these.
 */
export function mock(
  match: MockMatch,
  response: MockResponse | MockHandler,
  options?: MockOptions,
): { id: string; remove: () => boolean } {
  installNetwork()
  const state = networkState()
  const { id } = addMock(state, 'app', match, response, options)
  return { id, remove: () => removeMocks(state, (m) => m.id === id) > 0 }
}

/** Registers several app mocks. Returns a function that removes them. */
export function mockRequests(routes: MockRoute[]): () => void {
  const added = routes.map((r) => mock(r.match, r.response, r.options))
  return () => {
    for (const m of added) m.remove()
  }
}

/**
 * Answers many endpoints under one base URL, e.g. a scenario's fixtures:
 * `mockApi(API, { 'GET /me': { json: user }, 'GET /plants/:id': ({ params }) => ... })`.
 * `:name` matches a path segment and `*` the rest; the query string is ignored.
 * Pass '' as the base URL to match the path on any host. Returns a function
 * that removes the routes.
 */
export function mockApi(
  baseUrl: string,
  routes: ApiRoutes,
  options?: MockApiOptions,
): () => void {
  return mockRequests(apiRoutes(baseUrl, routes, options))
}

/**
 * Strict mode: a fetch or XMLHttpRequest that no mock answers fails with an
 * error response (501 by default, or like offline with `offline: true`) and
 * a console error naming it, instead of
 * reaching a server. Only JS requests: native networking (images, native
 * SDKs, WebSockets) isn't covered. Returns a function that turns it off.
 */
export function strictNetwork(options: StrictOptions = {}): () => void {
  installNetwork()
  const state = networkState()
  const rule = strictRule(options)
  state.strictApp.push(rule)
  return () => {
    state.strictApp = state.strictApp.filter((r) => r !== rule)
  }
}

export type NetworkToolsOptions = {
  /** Extra URLs never to log or mock: substrings or RegExps. */
  skip?: Array<string | RegExp>
  /** How many requests `net.log` keeps. Default 100. */
  logSize?: number
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Objects merge key by key; anything else in the patch replaces. */
function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlain(base) || !isPlain(patch)) return patch
  const out = { ...base }
  for (const [key, value] of Object.entries(patch)) out[key] = deepMerge(base[key], value)
  return out
}

/** A regex prints as its source, not as the {} JSON makes of it. */
const describeMatch = (match: Mock['match']) => {
  if (match instanceof RegExp) return String(match)
  if (typeof match === 'object' && match.url instanceof RegExp)
    return { ...match, url: String(match.url) }
  return match
}

/** A mock response with json and body cut at ~2 KB like net.log, unless `full`. */
function describeResponse(response: Mock['response'], full?: boolean) {
  if (typeof response === 'function') return { response: '[handler]' }
  if (full || 'offline' in response) return { response }
  const out: Record<string, unknown> = { ...response }
  let truncated = false
  if (response.json !== undefined) {
    const text = JSON.stringify(response.json) ?? ''
    const cut = truncateBody(text)
    if (cut !== text) {
      out.json = cut
      truncated = true
    }
  }
  if (typeof response.body === 'string') {
    const cut = truncateBody(response.body)
    if (cut !== response.body) {
      out.body = cut
      truncated = true
    }
  }
  return truncated ? { response: out, truncated } : { response }
}

const describeMock = (m: Mock, full?: boolean) => ({
  id: m.id,
  source: m.source,
  match: describeMatch(m.match),
  matches: m.matches,
  ...describeResponse(m.response, full),
  times: m.times,
  hits: m.hits,
  delayMs: m.delayMs || undefined,
  priority: m.priority || undefined,
})

/** Read the request log and mock responses: `net.*`. */
export function networkTools(options: NetworkToolsOptions = {}): Tools {
  installNetwork()
  const state = networkState()
  if (options.skip) state.skip = options.skip
  if (options.logSize !== undefined) {
    if (!Number.isInteger(options.logSize) || options.logSize < 1)
      throw new Error('logSize must be a whole number of at least 1')
    state.logSize = options.logSize
  }
  const isAgent = (m: Mock) => m.source === 'agent'
  const logged = (id: number) => {
    const entry = state.log.find((e) => e.id === id)
    if (!entry) throw new Error(`No logged request with id ${id}; it may have left the log`)
    return entry
  }
  const addAgentMock = (
    match: MockMatch,
    response: MockResponse,
    { times, delayMs, priority }: Omit<MockOptions, 'id'>,
  ) => {
    const added = addMock(state, 'agent', match, response, { times, delayMs, priority })
    const shadows = shadowedMocks(state, added).map((m) => m.id)
    return shadows.length
      ? { id: added.id, matches: added.matches, shadows }
      : { id: added.id, matches: added.matches }
  }

  return {
    'net.log': {
      description:
        'Recent requests, newest first: method, url, startedAt (epoch ms), status, ms, bodies (~2 KB, cut with "… (+N chars)"), error, mocked. Filter by url substring, method, since (epoch ms: startedAt >= since) or sinceId (id > sinceId); full: true returns whole bodies (truncated: true when one is too large or gone); clear: true empties the log after reading. net.entry gets one request whole.',
      run: (
        filter: {
          url?: string
          method?: string
          since?: number
          sinceId?: number
          limit?: number
          full?: boolean
          clear?: boolean
        } = {},
      ) => {
        const method = filter.method?.toUpperCase()
        if (filter.since !== undefined && !(filter.since >= 1e11))
          throw new Error('since is an epoch time in ms (e.g. Date.now()); use sinceId for log ids')
        const entries = state.log
          .filter(
            (e) =>
              (!filter.url || e.url.includes(filter.url)) &&
              (!method || e.method === method) &&
              (filter.since === undefined || e.startedAt >= filter.since) &&
              (filter.sinceId === undefined || e.id > filter.sinceId),
          )
          .reverse()
          .slice(0, filter.limit ?? 20)
          .map((e) => publicEntry(e, filter.full))
        if (filter.clear) state.log.length = 0
        return entries
      },
    },
    'net.entry': {
      description:
        'One logged request by id, with its request and response bodies whole (not cut at ~2 KB) and its request and response headers (lower-case names). Authorization, Cookie, Set-Cookie, Proxy-Authorization and X-Api-Key values are cut to a short prefix; { full: true } as the second argument shows them whole. Ids come from net.log.',
      run: (id: number, options: { full?: boolean } = {}) =>
        publicEntry(logged(id), true, options?.full ? 'full' : 'cut'),
    },
    'net.mock': {
      description:
        'Answer matching requests with a canned response until unmocked. match: "/path" (any URL containing it) or { url?: string | { regex }, path?: "/orders/:id" (the whole path on any host, query ignored; :name is one segment, * the rest), method?, body?: JSON subset the JSON request body must contain (objects by key, arrays by length and position), graphql?: "OperationName" (operationName in the JSON body or ?operationName=) }; every key given must match and one of url, path, body, graphql is required. The result has `matches`, which says in words what the mock matches. response: { status?, json?, body?, headers? } or { offline: true }. options: { times?, delayMs?, priority? }. The newest mock is tried first, so a later broad mock shadows an earlier specific one; give the specific one a higher priority (default 0, ties newest first; negative makes a fallback); agent mocks still come before the app mocks. The result lists `shadows` when the new mock will be tried before an agent mock it also matches.',
      run: (
        match: MockMatch,
        response: MockResponse,
        mockOptions: Omit<MockOptions, 'id'> = {},
      ) => {
        if (typeof response !== 'object' || response === null)
          throw new Error('response must be an object, e.g. { status: 500 }')
        return addAgentMock(match, response, mockOptions)
      },
    },
    'net.waitFor': {
      description:
        'Wait until a request matching `match` (as net.mock: "/path" or { url?, path?, method?, body?, graphql? }) has finished, and return its entry like net.entry. Finished requests already in the log count, so pass { sinceId } (a log id from net.log) to ignore older ones. [match, { timeoutMs?: 5000, status?, sinceId? }]. A request that failed, was mocked or blocked still counts; status narrows it. Body and graphql checks need the request body: JSON up to 1 MB, and a Request object\'s body only when a mock read it. Times out with an error saying what it looked at.',
      run: (
        match: MockMatch,
        waitOptions: { timeoutMs?: number; status?: number; sinceId?: number } = {},
      ) => {
        const compiled = compileMatch(match)
        const { timeoutMs = 5000, status, sinceId } = waitOptions ?? {}
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000)
          throw new Error('timeoutMs must be between 1 and 120000')
        const deadline = Date.now() + timeoutMs
        let unreadable = 0
        const find = () => {
          unreadable = 0
          for (const e of state.log) {
            // The body is read after the headers; an entry whose body is still coming isn't finished.
            if (e.pending || fullResponse(e).state === 'pending') continue
            if (sinceId !== undefined && e.id <= sinceId) continue
            if (status !== undefined && e.status !== status) continue
            if (!compiled.test(e.method, e.url)) continue
            if (!compiled.needsBody) return e
            const body = requestBodyForMatch(e)
            if (body === undefined && e.requestBody !== undefined) unreadable += 1
            else if (compiled.testBody(mockRequest(e.method, e.url, {}, body))) return e
          }
          return undefined
        }
        return (async () => {
          for (;;) {
            const found = find()
            if (found) return publicEntry(found, true, 'cut')
            if (Date.now() >= deadline) break
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          throw new Error(
            `Timed out after ${timeoutMs} ms waiting for a finished request matching ${compiled.matches}${
              status !== undefined ? ` with status ${status}` : ''
            }${
              unreadable ? ` (${unreadable} matched the URL but their body was not kept)` : ''
            }; ${state.log.length} requests are logged`,
          )
        })()
      },
    },
    'net.mockFromLog': {
      description:
        'Mock the same method and URL as a logged request (id from net.log) with its status and whole response body, optionally changed by patch: JSON objects merge deeply, other values replace. [id, patch?, options?] options as net.mock. Returns { id, matches, match, response }; on a GraphQL request the mock only matches that operationName; `warning` appears when a POST body was not kept and the mock may answer other operations too.',
      run: (
        id: number,
        patch?: unknown,
        mockOptions: Omit<MockOptions, 'id'> = {},
      ) => {
        const entry = logged(id)
        if (entry.status === undefined)
          throw new Error(`Request ${id} has no response to copy (${entry.error ?? 'still pending'})`)
        const { state: kept, body, contentType } = fullResponse(entry)
        if (kept !== 'kept' || body === undefined)
          throw new Error(
            `Request ${id}'s response body can't be copied: ${
              {
                pending: 'it is still being read, try again',
                none: 'it was not captured (binary or unreadable)',
                cut: 'it is too large',
                evicted: 'it was dropped to save memory',
                kept: 'it is missing',
              }[kept]
            }`,
          )
        const response: MockResponse = { status: entry.status }
        if (patch !== undefined) {
          let json: unknown
          try {
            json = JSON.parse(body)
          } catch {
            throw new Error(`Request ${id}'s response is not JSON, so it can't take a patch`)
          }
          response.json = deepMerge(json, patch)
        } else {
          // The text as the server sent it, not re-serialised (big ints survive).
          response.body = body
          if (contentType) response.headers = { 'content-type': contentType }
        }
        // A GraphQL endpoint is one URL for every operation: keep this mock to the logged one.
        const sent = requestBodyForMatch(entry)
        let graphql = operationName(mockRequest(entry.method, entry.url, {}, sent))
        // A body too long to keep whole still shows its start; operationName usually comes first.
        if (!graphql && sent === undefined && entry.requestBody !== undefined)
          graphql = /"operationName":"((?:[^"\\]|\\.)*)"/.exec(entry.requestBody)?.[1]
        const unread =
          !graphql && !['GET', 'HEAD'].includes(entry.method) && sent === undefined
            ? 'This request\'s body was not kept, so the mock matches every request to that URL, whatever its GraphQL operation. Check it, or unmock and use net.mock with graphql.'
            : undefined
        const match = {
          url: { regex: `^${escapeRegex(entry.url)}$` },
          method: entry.method,
          ...(graphql && { graphql }),
        }
        return {
          ...addAgentMock(match, response, mockOptions),
          match: { url: entry.url, method: entry.method, ...(graphql && { graphql }) },
          response,
          ...(unread && { warning: unread }),
        }
      },
    },
    'net.mocks': {
      description:
        'Active mocks, agent and app, in the order they are tried, each with `matches` in words. Response json and body over ~2 KB are cut like net.log (json shown as its cut JSON text, "… (+N chars)"), with truncated: true; { full: true } returns them whole.',
      run: (options: { full?: boolean } = {}) =>
        [...state.mocks].sort(mockOrder).map((m) => describeMock(m, options.full)),
    },
    'net.unmock': {
      description:
        'Remove one agent mock by id, or every agent mock when no id. Returns how many. With the query adapter, queries that fetched while the mock answered are reset, so its fake data can\'t outlive it.',
      run: (id?: string) => {
        const removed = state.mocks.filter(
          (m) => isAgent(m) && (id === undefined || m.id === id),
        )
        const count = removeMocks(state, (m) => removed.includes(m))
        // A spent mock (times) is already gone, so the id alone still counts.
        signalMocksRemoved(id === undefined ? undefined : [id])
        return count
      },
    },
    'net.strict': {
      description:
        'Strict mode: requests no mock answers fail with a 501 (or like offline) instead of reaching a server. [true | false | { allow?: [substring | { regex }], status?, offline? }] sets it for the agent, [null] follows the app again; no args reads it. Returns { strict, source, allow, blocked }.',
      run: (...args: unknown[]) => {
        if (args.length) {
          const value = args[0]
          if (value === null || value === undefined) state.strictAgent = null
          else if (value === false) state.strictAgent = false
          else if (value === true) state.strictAgent = strictRule()
          else if (typeof value === 'object') state.strictAgent = strictRule(value as StrictOptions)
          else throw new Error('Pass true, false, null or { allow?, status?, offline? }')
        }
        const rules = strictRules(state)
        return {
          strict: rules.length > 0,
          source: state.strictAgent !== null ? 'agent' : rules.length ? 'app' : null,
          allow: rules.flatMap((r) => r.allowShown),
          blocked: [...state.blocked.values()].slice(-20).reverse(),
        }
      },
    },
    'net.clear': {
      description:
        'Empty the request log and the strict-mode blocked list. Returns how many log entries it held.',
      run: () => {
        state.blocked.clear()
        return state.log.splice(0).length
      },
    },
    'net.restore': {
      pending: () => state.strictAgent !== null || state.mocks.some(isAgent),
      description:
        "Undo the agent's network changes: remove agent mocks and its net.strict setting, keep the app's. Returns how many mocks were removed. With the query adapter, queries that fetched while an agent mock answered are reset (query.restore reports how many).",
      run: () => {
        state.strictAgent = null
        const count = removeMocks(state, isAgent)
        signalMocksRemoved()
        return count
      },
    },
  }
}

export type { ApiHandler, ApiRequest, ApiRoutes, MockApiOptions } from './api'
export type {
  LogEntry,
  MockHandler,
  MockMatch,
  MockOptions,
  MockRequest,
  MockResponse,
  MockRoute,
  StrictOptions,
} from './types'
