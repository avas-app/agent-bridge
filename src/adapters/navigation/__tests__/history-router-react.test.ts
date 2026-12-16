import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement, useEffect, useState } from 'react'

import { setupReactDom } from '../../../core/diag/__tests__/react-dom-harness'
import type { ToolFn, Tools } from '../../../core/types'
import { historyRouterTools } from '../history-router'

const navigate = (tools: Tools, to: string): Promise<any> =>
  (tools['nav.navigate'] as { run: ToolFn }).run(to) as Promise<any>

let dom: Awaited<ReturnType<typeof setupReactDom>>
beforeEach(async () => {
  dom = await setupReactDom()
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('http://localhost/')
})
afterEach(async () => {
  await dom.unmountAll()
  dom.restore()
})

function App({ listens }: { listens: boolean }) {
  const [path, setPath] = useState('/')
  useEffect(() => {
    if (!listens) return
    const update = () => setPath(window.location.pathname)
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [listens])
  return createElement('p', null, path)
}

describe('nav.navigate in a React app', () => {
  test('no warning when the app renders the new URL', async () => {
    await dom.render(createElement(App, { listens: true }))
    expect((await navigate(historyRouterTools(), '/a')).warning).toBeUndefined()
  })

  test('warns when the URL changed but React rendered nothing', async () => {
    await dom.render(createElement(App, { listens: false }))
    expect((await navigate(historyRouterTools(), '/a')).warning).toContain('React rendered nothing')
  })

  test('no warning for a page without React', async () => {
    expect((await navigate(historyRouterTools(), '/a')).warning).toBeUndefined()
  })
})
