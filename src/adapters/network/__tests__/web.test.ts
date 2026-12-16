// networkTools on a web page: happy-dom's fetch and XMLHttpRequest, as a browser has.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

import type { ToolFn, Tools } from '../../../core/types'
import { networkTools } from '../index'
import { resetNetworkState } from '../state'
import type { LogEntry } from '../types'

const run = (tools: Tools, name: string, ...args: unknown[]) => {
  const t = tools[name]
  if (!t) throw new Error(`missing ${name}`)
  return (typeof t === 'function' ? t : (t.run as ToolFn))(...args)
}

const g = globalThis as Record<string, unknown>
const BROWSER = [
  'fetch',
  'XMLHttpRequest',
  'Response',
  'Headers',
  'Request',
  'Event',
  'ProgressEvent',
  'EventTarget',
  'AbortController',
]

let win: Window
let saved: Array<[string, unknown]>

beforeEach(() => {
  win = new Window({ url: 'https://app.example' })
  saved = BROWSER.map((name) => [name, g[name]])
  for (const name of BROWSER) g[name] = (win as unknown as Record<string, unknown>)[name]
})
afterEach(async () => {
  resetNetworkState()
  for (const [name, value] of saved) g[name] = value
  await win.happyDOM.close()
})

const log = (tools: Tools) => run(tools, 'net.log') as LogEntry[]

const sendXhr = (method: string, url: string) =>
  new Promise<XMLHttpRequest>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.onloadend = () => resolve(xhr)
    xhr.open(method, url)
    xhr.send()
  })

describe('networkTools on a web page', () => {
  test('net.mock answers a page fetch and logs it', async () => {
    const tools = networkTools()
    run(tools, 'net.mock', '/api/plants', { json: { name: 'Fern' } })

    const res = await fetch('https://app.example/api/plants')
    expect(await res.json()).toEqual({ name: 'Fern' })
    expect(log(tools)).toMatchObject([
      { method: 'GET', url: 'https://app.example/api/plants', status: 200, mocked: true },
    ])
  })

  test('net.mock answers a page XMLHttpRequest', async () => {
    const tools = networkTools()
    run(tools, 'net.mock', { url: 'https://api.example/plants', method: 'GET' }, { json: { name: 'Fern' } })

    const xhr = await sendXhr('GET', 'https://api.example/plants')
    expect(xhr.status).toBe(200)
    expect(JSON.parse(xhr.responseText)).toEqual({ name: 'Fern' })
    expect(log(tools)).toMatchObject([
      { method: 'GET', url: 'https://api.example/plants', status: 200, mocked: true },
    ])
  })

  test('strict mode answers an unmocked page fetch with 501 and logs it blocked', async () => {
    const tools = networkTools()
    run(tools, 'net.strict', true)

    const res = await fetch('https://api.example/nope')
    expect(res.status).toBe(501)
    expect(log(tools)).toMatchObject([{ url: 'https://api.example/nope', status: 501, blocked: true }])
  })
})
