import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import type { ToolFn, Tools } from '../../../core/types'
import { mock, networkTools, strictNetwork, wrapFetch } from '../index'
import * as noop from '../noop'
import { resetNetworkState } from '../state'
import type { LogEntry } from '../types'
import { FakeRNXHR, FakeXHR, nativeFetch, server, xhrFetch } from './fakes'

const g = globalThis as unknown as Record<string, unknown>
const saved = { fetch: g.fetch, XMLHttpRequest: g.XMLHttpRequest }
const API = 'https://api.sprout.example'

const log = () => {
  const tool = (networkTools() as Tools)['net.log']!
  return (typeof tool === 'function' ? tool : (tool.run as ToolFn))() as LogEntry[]
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

/** Stands in for a native client such as nitro-fetch: no global fetch, no XHR. */
let calls: Array<[unknown, unknown]>
let cloned: number
const nativeClient = async (input: string, init?: RequestInit & { stream?: boolean }) => {
  calls.push([input, init])
  const res = new Response('{"real":true}', { headers: { 'content-type': 'application/json' } })
  const clone = res.clone.bind(res)
  res.clone = () => ((cloned += 1), clone())
  return res
}

beforeEach(() => {
  calls = []
  cloned = 0
  server.handle = (_m, url) => ({ status: 200, body: JSON.stringify({ real: url }) })
  server.hits = []
})

afterEach(() => {
  resetNetworkState()
  Object.assign(g, saved)
})

for (const kind of ['web', 'rn'] as const) {
  describe(`wrapFetch (${kind})`, () => {
    beforeEach(() => {
      g.XMLHttpRequest = kind === 'rn' ? class extends FakeRNXHR {} : class extends FakeXHR {}
      g.fetch = kind === 'rn' ? xhrFetch : nativeFetch
    })

    test('logs a request and passes the arguments and response through', async () => {
      const api = wrapFetch(nativeClient)
      const init = { method: 'POST', body: '{"name":"Fern"}', stream: false }
      const res = await api(`${API}/plants`, init)
      expect(await res.json()).toEqual({ real: true })
      expect(calls).toHaveLength(1)
      expect(calls[0]![1]).toBe(init)
      await tick()
      expect(log()).toMatchObject([
        { method: 'POST', url: `${API}/plants`, status: 200, requestBody: '{"name":"Fern"}', responseBody: '{"real":true}' },
      ])
    })

    test('answers from mocks and fails unmocked requests in strict mode', async () => {
      const api = wrapFetch(nativeClient)
      mock('/plants', { json: ['fern'] })
      expect(await (await api(`${API}/plants`)).json()).toEqual(['fern'])
      const error = spyOn(console, 'error').mockImplementation(() => {})
      strictNetwork()
      expect((await api(`${API}/me`)).status).toBe(501)
      error.mockRestore()
      expect(calls).toHaveLength(0)
    })

    test('does not read a streamed body', async () => {
      const api = wrapFetch(nativeClient)
      await api(`${API}/chat`, { stream: true })
      await tick()
      expect(cloned).toBe(0)
      expect(log()[0]).toMatchObject({ status: 200 })
      expect(log()[0]!.responseBody).toBeUndefined()
    })

    test('wrapping twice, or wrapping global fetch, logs once', async () => {
      const original = g.fetch as typeof fetch
      const api = wrapFetch(nativeClient)
      expect(wrapFetch(api)).toBe(api)
      await api(`${API}/a`)
      expect(wrapFetch(globalThis.fetch)).toBe(globalThis.fetch)
      await wrapFetch(globalThis.fetch)(`${API}/b`)
      await wrapFetch(original)(`${API}/c`)
      expect(log().map((e) => e.url)).toEqual([`${API}/c`, `${API}/b`, `${API}/a`])
    })

    test('logs once when the wrapped function calls global fetch itself', async () => {
      // nitro-fetch's web build does this.
      const api = wrapFetch((url: string) => fetch(url))
      await api(`${API}/plants`)
      await fetch(`${API}/flags`)
      expect(log().map((e) => e.url)).toEqual([`${API}/flags`, `${API}/plants`])
    })

    test('logs once when one wrapped function calls another', async () => {
      const api = wrapFetch(nativeClient)
      const authed = wrapFetch((url: string, init?: RequestInit) =>
        api(url, { ...init, headers: { authorization: 'x' } }),
      )
      await authed(`${API}/plants`)
      expect(calls).toHaveLength(1)
      expect(log().map((e) => e.url)).toEqual([`${API}/plants`])
    })

    test('checks a fetch or XHR for another request made while wrapped', async () => {
      const api = wrapFetch((url: string) => {
        void fetch('https://telemetry.example/fetch')
        const xhr = new XMLHttpRequest()
        xhr.open('POST', 'https://telemetry.example/xhr')
        xhr.send()
        return nativeClient(url)
      })
      const error = spyOn(console, 'error').mockImplementation(() => {})
      strictNetwork({ allow: [API] })
      await api(`${API}/a`)
      await tick()
      error.mockRestore()
      expect(server.hits).toEqual([])
      expect(log().map((e) => `${e.method} ${e.url} ${e.status}`).sort()).toEqual([
        `GET ${API}/a 200`,
        'GET https://telemetry.example/fetch 501',
        'POST https://telemetry.example/xhr 501',
      ])
    })

    test('checks the full URL a base-URL helper asks for, even from a skipped one', async () => {
      const api = wrapFetch((path: string) => fetch(`${API}/v1${path}`))
      mock(`${API}/v1/plants`, { json: 'mocked' })
      expect(await (await api('/plants')).json()).toBe('mocked')
      const error = spyOn(console, 'error').mockImplementation(() => {})
      strictNetwork()
      // `/status` is Metro's, so the wrapped call itself is not logged.
      expect((await api('/status')).status).toBe(501)
      error.mockRestore()
      expect(server.hits).toEqual([])
    })

    test('logs once when the wrapped function sends the same request by XHR', async () => {
      const api = wrapFetch((url: string) => xhrFetch(url))
      await api(`${API}/plants`)
      expect(log().map((e) => e.url)).toEqual([`${API}/plants`])
    })

    test('logs once when the global fetch under it is a wrapped function', async () => {
      g.fetch = wrapFetch(nativeClient)
      await wrapFetch((url: string) => fetch(url))(`${API}/g`)
      expect(log().map((e) => e.url)).toEqual([`${API}/g`])
    })
  })
}

test('the wrapped function promises only the call, not extra properties', () => {
  g.XMLHttpRequest = class extends FakeXHR {}
  g.fetch = nativeFetch
  const client = Object.assign((url: string, _init?: { stream?: boolean }) => nativeClient(url), {
    get: () => 1,
  })
  const api = wrapFetch(client)
  const typed: (url: string, init?: { stream?: boolean }) => Promise<Response> = api
  expect(typeof typed).toBe('function')
  // @ts-expect-error: `get` stays on the original
  expect(api.get).toBeUndefined()
})

test('the release stub returns the function it was given', () => {
  expect(noop.wrapFetch(nativeClient)).toBe(nativeClient)
})
