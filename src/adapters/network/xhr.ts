import { signalMockAnswered } from '../../shared/mock-signal'
import { bodyText, errorMessage } from './body'
import { parseHeaderBlock } from './headers'
import {
  answer,
  blockedResponse,
  contentTypeOf,
  markResponse,
  finishEntry,
  isOffline,
  isSending,
  isSkipped,
  matchingMocks,
  mockRequest,
  type NetworkState,
  OFFLINE_MESSAGE,
  responseParts,
  sleep,
  startEntry,
} from './state'
import type { LogEntry, MockResponse } from './types'

type Entry = LogEntry
type Meta = {
  method: string
  url: string
  internal: boolean
  headers: Record<string, string>
  aborted?: boolean
}

// React Native's XMLHttpRequest, as far as mocking needs it: the hooks its
// native networking module calls, so a mock goes through the real code path.
type RNXhr = XMLHttpRequest & {
  __didCreateRequest: (id: number) => void
  __didReceiveResponse: (id: number, status: number, headers: Record<string, string>, url: string) => void
  __didReceiveData: (id: number, data: string) => void
  __didCompleteResponse: (id: number, error: string, timedOut: boolean) => void
}

const META = Symbol('agent-bridge.xhr')
type Tagged = XMLHttpRequest & { [META]?: Meta }

const isRN = (xhr: XMLHttpRequest): xhr is RNXhr =>
  typeof (xhr as Partial<RNXhr>).__didReceiveResponse === 'function' &&
  typeof (xhr as Partial<RNXhr>).__didCompleteResponse === 'function'

function responseTextOf(xhr: XMLHttpRequest): string | undefined {
  try {
    if (xhr.responseType === '' || xhr.responseType === 'text') return xhr.responseText
    if (xhr.responseType === 'json') return JSON.stringify(xhr.response)
  } catch {
    // responseText throws for some response types; the log does without
  }
  return undefined
}

function track(xhr: XMLHttpRequest, entry: Entry): void {
  let error: string | undefined
  xhr.addEventListener('error', () => (error = OFFLINE_MESSAGE))
  xhr.addEventListener('timeout', () => (error = 'timed out'))
  xhr.addEventListener('abort', () => (error = 'aborted'))
  xhr.addEventListener('loadend', () => {
    const text = error ? undefined : responseTextOf(xhr)
    finishEntry(entry, {
      status: error ? undefined : xhr.status,
      error,
      responseBody: text,
      contentType: xhr.getResponseHeader?.('content-type') ?? undefined,
      responseHeaders: error ? undefined : parseHeaderBlock(xhr.getAllResponseHeaders?.()),
    })
    // Blobs and array buffers aren't logged, so they can't become a mock either.
    if (!error && text === undefined) markResponse(entry, 'none')
  })
}

let fakeRequestId = 0

function fire(xhr: XMLHttpRequest, type: string): void {
  const Ctor =
    (type === 'readystatechange' ? undefined : globalThis.ProgressEvent) ??
    globalThis.Event
  xhr.dispatchEvent(new Ctor(type))
}

function respond(xhr: XMLHttpRequest, mocked: MockResponse, url: string): void {
  const offline = isOffline(mocked)
  const { status, text, headers } = responseParts(mocked)

  if (isRN(xhr)) {
    const id = -++fakeRequestId
    xhr.__didCreateRequest(id)
    if (offline) return xhr.__didCompleteResponse(id, OFFLINE_MESSAGE, false)
    xhr.__didReceiveResponse(id, status, headers, url)
    if (xhr.responseType === 'arraybuffer' && typeof btoa === 'function') {
      xhr.__didReceiveData(id, btoa(unescape(encodeURIComponent(text))))
    } else if (xhr.responseType !== 'blob') {
      xhr.__didReceiveData(id, text)
    }
    return xhr.__didCompleteResponse(id, '', false)
  }

  // Browsers and anything else: shadow the read-only fields, then fire events.
  const define = (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values))
      Object.defineProperty(xhr, key, { value, configurable: true })
  }
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  )
  let response: unknown = text
  if (xhr.responseType === 'json') {
    try {
      response = JSON.parse(text)
    } catch {
      response = null
    }
  }
  define({
    readyState: 4,
    status: offline ? 0 : status,
    statusText: '',
    responseURL: url,
    responseText: offline ? '' : text,
    response: offline ? '' : response,
    getAllResponseHeaders: () =>
      offline
        ? ''
        : Object.entries(lower)
            .map(([k, v]) => `${k}: ${v}\r\n`)
            .join(''),
    getResponseHeader: (name: string) => lower[name.toLowerCase()] ?? null,
  })
  fire(xhr, 'readystatechange')
  fire(xhr, offline ? 'error' : 'load')
  fire(xhr, 'loadend')
}

/** Patches XMLHttpRequest's prototype to log requests and answer them from mocks. */
export function patchXhr(state: NetworkState): (() => void) | null {
  const XHR = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest })
    .XMLHttpRequest
  if (typeof XHR !== 'function') return null
  const proto = XHR.prototype as Tagged
  const { open, send, setRequestHeader, abort } = proto

  proto.open = function (this: Tagged, method: string, url: string | URL, ...rest: unknown[]) {
    const line = { method: String(method).toUpperCase(), url: String(url) }
    this[META] = {
      ...line,
      // The XHR a fetch sends itself with is already logged. React Native's may spell
      // the URL differently; a wrapped function can make other requests, so compare those.
      internal: state.sending?.wrapped === false || isSending(state, line),
      headers: {},
    }
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof proto.open

  proto.setRequestHeader = function (this: Tagged, name: string, value: string) {
    const meta = this[META]
    if (meta) meta.headers[name.toLowerCase()] = value
    return setRequestHeader.call(this, name, value)
  }

  proto.abort = function (this: Tagged) {
    const meta = this[META]
    if (meta) meta.aborted = true
    return abort.call(this)
  }

  proto.send = function (this: Tagged, body?: Document | XMLHttpRequestBodyInit | null) {
    const meta = this[META]
    if (!meta || meta.internal || isSkipped(state, meta.url))
      return send.call(this, body)

    // An abort() before send() cancels nothing; only one after it does.
    meta.aborted = false
    const { method, url } = meta
    const text = bodyText(body)
    const entry = startEntry(state, {
      method,
      url,
      requestBody: text,
      requestHeaders: meta.headers,
    })
    // No mock answered: the network, or strict mode's error response.
    const passOn = () => {
      if (meta.aborted) {
        finishEntry(entry, { error: 'aborted' })
        return
      }
      const blocked = blockedResponse(state, method, url, text)
      if (!blocked) {
        track(this, entry)
        return send.call(this, body)
      }
      const { status, text: out, headers } = responseParts(blocked)
      if (!state.deviceOffline) entry.blocked = true
      finishEntry(
        entry,
        isOffline(blocked)
          ? { error: `${OFFLINE_MESSAGE} (${state.deviceOffline ? 'device offline' : 'strict network'})` }
          : { status, responseBody: out, contentType: contentTypeOf(headers), responseHeaders: headers },
      )
      // Answered after send returns, as a real response would be.
      void Promise.resolve().then(() => {
        if (!meta.aborted) respond(this, blocked, url)
      })
    }

    const candidates = matchingMocks(state, method, url, { text })
    if (!candidates.length) return passOn()

    const request = async () => mockRequest(method, url, meta.headers, text)
    answer(state, candidates, request).then(
      async (hit) => {
        if (!hit) return passOn()
        entry.mocked = true
        if (hit.mock.source === 'agent') signalMockAnswered(hit.mock.id, entry.id)
        await sleep(hit.mock.delayMs)
        if (meta.aborted) {
          finishEntry(entry, { error: 'aborted' })
          return
        }
        const offline = isOffline(hit.response)
        const { status, text: out, headers } = responseParts(hit.response)
        finishEntry(
          entry,
          offline
            ? { error: `${OFFLINE_MESSAGE} (mocked offline)` }
            : { status, responseBody: out, contentType: contentTypeOf(headers), responseHeaders: headers },
        )
        respond(this, hit.response, url)
      },
      (error: unknown) => {
        entry.mocked = true
        finishEntry(entry, { error: errorMessage(error) })
        respond(this, { offline: true }, url)
      },
    )
  }

  return () => {
    Object.assign(proto, { open, send, setRequestHeader, abort })
  }
}
