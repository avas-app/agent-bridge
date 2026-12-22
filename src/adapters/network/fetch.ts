import { signalMockAnswered } from '../../shared/mock-signal'
import { bodyText, errorMessage, isTextual } from './body'
import type { MockResponse } from './types'
import {
  answer,
  blockedResponse,
  contentTypeOf,
  finishEntry,
  isOffline,
  isSending,
  isSkipped,
  matchingMocks,
  mockRequest,
  type NetworkState,
  OFFLINE_MESSAGE,
  type RequestLine,
  responseParts,
  sleep,
  markResponse,
  networkState,
  setRequestBody,
  setResponseBody,
  startEntry,
} from './state'

type FetchFn = (input: unknown, init?: RequestInit) => Promise<Response>
type RequestLike = {
  url?: string
  method?: string
  headers?: unknown
  clone?: () => { text: () => Promise<string> }
}

export function headersRecord(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  const h = headers as {
    forEach?: (fn: (value: string, key: string) => void) => void
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value)
  } else if (typeof h.forEach === 'function') {
    h.forEach((value, key) => {
      out[key.toLowerCase()] = value
    })
  } else {
    for (const [key, value] of Object.entries(headers))
      out[key.toLowerCase()] = String(value)
  }
  return out
}

// 204, 205 and 304 can't carry a body; Response throws if given one.
const nullBody = (status: number) => [101, 204, 205, 304].includes(status)

function mockedResponse(response: MockResponse): Response {
  const { status, text, headers } = responseParts(response)
  const body = nullBody(status) ? null : text
  if (typeof Response !== 'undefined')
    return new Response(body, { status, headers })
  // No Response class: enough of one for `await res.json()` style code.
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    url: '',
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text),
    clone() {
      return mockedResponse(response)
    },
  } as unknown as Response
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

// Global, so a second copy of this module still knows a wrapped function.
const WRAPPED = Symbol.for('@avasapp/agent-bridge/fetch')

const requestOf = (input: unknown) =>
  (typeof input === 'object' && input ? input : {}) as RequestLike

function requestLine(input: unknown, init?: RequestInit): RequestLine {
  const req = requestOf(input)
  return {
    method: String(init?.method ?? req.method ?? 'GET').toUpperCase(),
    url: typeof input === 'string' ? input : (req.url ?? String(input)),
  }
}

// An original fetch opens its XHR, or calls another fetch, synchronously: `sending`
// tells those apart from new requests, so nothing is logged twice.
function send(
  state: NetworkState,
  sending: NonNullable<NetworkState['sending']>,
  fetch: FetchFn,
  input: unknown,
  init?: RequestInit,
) {
  const outer = state.sending
  state.sending = sending
  try {
    return fetch.call(globalThis, input, init)
  } finally {
    state.sending = outer
  }
}

/** Logs a request and answers it from mocks; `fetch` makes the real one. */
function intercept(
  state: NetworkState,
  fetch: FetchFn,
  wrapped: boolean,
  input: unknown,
  init?: RequestInit,
  streamed = false,
): Promise<Response> {
  const req = requestOf(input)
  const { method, url } = requestLine(input, init)
  const callOriginal: FetchFn = (i, o) => send(state, { method, url, wrapped }, fetch, i, o)
  if (isSkipped(state, url)) return callOriginal(input, init)

  let requestBody = bodyText(init?.body)
  const entry = startEntry(state, {
    method,
    url,
    requestBody,
    requestHeaders: headersRecord(init?.headers ?? req.headers),
  })

  const real = () => {
    let promise: Promise<Response>
    try {
      promise = callOriginal(input, init)
    } catch (error) {
      finishEntry(entry, { error: errorMessage(error) })
      throw error
    }
    return promise.then(
      (res) => {
        finishEntry(entry, { status: res.status, responseHeaders: headersRecord(res.headers) })
        const type = res.headers?.get?.('content-type') ?? undefined
        if (!streamed && isTextual(type) && typeof res.clone === 'function') {
          markResponse(entry, 'pending')
          res
            .clone()
            .text()
            .then((text) => setResponseBody(entry, text, type))
            .catch(() => markResponse(entry, 'none'))
        } else markResponse(entry, 'none')
        return res
      },
      (error: unknown) => {
        finishEntry(entry, { error: errorMessage(error) })
        throw error
      },
    )
  }

  // No mock answered: the network, or strict mode's error response.
  const passOn = () => {
    const blocked = blockedResponse(state, method, url, requestBody)
    if (!blocked) return real()
    if (!state.deviceOffline) entry.blocked = true
    if (isOffline(blocked)) {
      finishEntry(entry, { error: `${OFFLINE_MESSAGE} (${state.deviceOffline ? 'device offline' : 'strict network'})` })
      return Promise.reject(new TypeError(OFFLINE_MESSAGE))
    }
    const { status, text, headers } = responseParts(blocked)
    finishEntry(entry, { status, responseBody: text, contentType: contentTypeOf(headers), responseHeaders: headers })
    return Promise.resolve(mockedResponse(blocked))
  }

  // A Request object's body can only be read asynchronously, so a body check waits for it.
  // A binary one is never read: it can't match JSON, and the log has no use for it.
  const bodyKnown =
    init?.body !== undefined ||
    !req.clone ||
    method === 'GET' ||
    method === 'HEAD' ||
    !isTextual(headersRecord(init?.headers ?? req.headers)['content-type'])
  const candidates = matchingMocks(state, method, url, bodyKnown ? { text: requestBody } : undefined)
  if (!candidates.length) return passOn()

  let built: Promise<ReturnType<typeof mockRequest>> | undefined
  const request = () =>
    (built ??= (async () => {
      let body = requestBody
      if (body === undefined && !bodyKnown) {
        body = await Promise.resolve()
          .then(() => req.clone!().text())
          .catch(() => undefined)
        setRequestBody(entry, body)
        requestBody = body
      }
      return mockRequest(
        method,
        url,
        headersRecord(init?.headers ?? req.headers),
        body || undefined,
      )
    })())

  const answered = answer(state, candidates, request, bodyKnown).catch((error) => {
    // A handler threw: the app sees the error, the log says why.
    entry.mocked = true
    finishEntry(entry, { error: errorMessage(error) })
    throw error
  })
  return answered.then(async (hit) => {
    if (!hit) return passOn()
    entry.mocked = true
    if (hit.mock.source === 'agent') signalMockAnswered(hit.mock.id, entry.id)
    await sleep(hit.mock.delayMs)
    if (init?.signal?.aborted) {
      finishEntry(entry, { error: 'aborted' })
      throw abortError()
    }
    if (isOffline(hit.response)) {
      finishEntry(entry, { error: `${OFFLINE_MESSAGE} (mocked offline)` })
      throw new TypeError(OFFLINE_MESSAGE)
    }
    const { status, text, headers } = responseParts(hit.response)
    finishEntry(entry, { status, responseBody: text, contentType: contentTypeOf(headers), responseHeaders: headers })
    return mockedResponse(hit.response)
  })
}

const mark = (fetch: FetchFn) => Object.assign(fetch, { [WRAPPED]: true })

/** Wraps global fetch to log requests and answer them from mocks. */
export function patchFetch(state: NetworkState): (() => void) | null {
  const g = globalThis as unknown as { fetch?: FetchFn }
  const original = g.fetch
  if (typeof original !== 'function') return null

  const wrapped = mark(function fetch(input, init) {
    const line = requestLine(input, init)
    // A `wrapFetch` function sending the request it has already logged.
    if (state.sending?.wrapped && isSending(state, line))
      return send(state, { ...line, wrapped: false }, original, input, init)
    return intercept(state, original, false, input, init)
  })

  g.fetch = wrapped
  return () => {
    if (g.fetch === wrapped) g.fetch = original
  }
}

/** The same for a fetch of the app's own, which can't be patched from outside. */
export function wrapOwnFetch(fetch: FetchFn): FetchFn {
  if ((fetch as { [WRAPPED]?: boolean })[WRAPPED]) return fetch
  return mark((input, init) => {
    const state = networkState()
    const line = requestLine(input, init)
    // Another wrapper, or global fetch, has already logged this request.
    if (isSending(state, line)) return send(state, { ...line, wrapped: true }, fetch, input, init)
    // `stream` is nitro-fetch's flag; its `clone()` loses a streamed body.
    const streamed = (init as { stream?: boolean } | undefined)?.stream === true
    return intercept(state, fetch, true, input, init, streamed)
  })
}
