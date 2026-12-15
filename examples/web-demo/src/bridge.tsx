import { startAgentBridge, type Tools } from '@avasapp/agent-bridge/web'
import { queryTools } from '@avasapp/agent-bridge/tanstack-query'
import { createRealtimeTap } from '@avasapp/agent-bridge/realtime'
import { storeTools } from '@avasapp/agent-bridge/zustand'
import { create } from 'zustand'

import { navigate, queryClient, realtime, useRoute, useSettings } from './app'

const tap = createRealtimeTap()
realtime.wrap = tap.wrap

const settled = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)))

// screen.* is React Native only, so the page brings its own DOM tools.
const byTarget = (target: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${target}"]`) ??
  [...document.querySelectorAll<HTMLElement>('button, a, [role=button]')].find(
    (el) => el.textContent?.trim() === target,
  )
const countText = (text: string, exact = false) =>
  [...document.querySelectorAll<HTMLElement>('main *, header *')].filter((el) => {
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()
    return exact ? own === text : own.includes(text)
  }).length

const pageTools: Tools = {
  'page.navigate': {
    description: 'Go to a route (#/inbox). Returns the route shown.',
    run: async (path: string) => {
      navigate(path)
      await settled()
      return useRoute.getState().path
    },
  },
  'page.press': {
    description: 'Click an element by data-testid or button text.',
    run: async (target: string) => {
      const el = byTarget(target)
      if (!el) throw new Error(`nothing to press: ${target}`)
      el.click()
      await settled()
      return { pressed: target }
    },
  },
  'page.fill': {
    description: 'Type into an input by data-testid.',
    run: async (target: string, value: string) => {
      const el = byTarget(target) as HTMLInputElement | undefined
      if (!el) throw new Error(`no input: ${target}`)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      await settled()
      return { value: el.value }
    },
  },
  'page.findText': {
    description: 'Count elements showing this text. Args: [text, {exact?}]',
    run: (text: string, { exact = false } = {}) => ({ onScreen: countText(text, exact) }),
  },
  'page.png': {
    description: 'A PNG of the given text, drawn in a canvas.',
    run: (text = 'agent-bridge') => {
      const c = document.createElement('canvas')
      c.width = 240
      c.height = 120
      const ctx = c.getContext('2d')!
      ctx.fillStyle = '#2d6a4f'
      ctx.fillRect(0, 0, 240, 120)
      ctx.fillStyle = '#fff'
      ctx.font = '20px sans-serif'
      ctx.fillText(String(text), 16, 66)
      return { image: c.toDataURL('image/png'), width: 240, height: 120 }
    },
  },
  'page.waitFor': {
    description: 'Wait until the text shows. Args: [text, {timeoutMs?}]',
    run: async (text: string, { timeoutMs = 5000 } = {}) => {
      const t0 = performance.now()
      while (countText(text) === 0) {
        if (performance.now() - t0 > timeoutMs) throw new Error(`"${text}" not shown after ${timeoutMs} ms`)
        await new Promise((r) => setTimeout(r, 8))
      }
      return { onScreen: countText(text), waitedMs: Math.round(performance.now() - t0) }
    },
  },
}

type Line = { label: string; ms: number | null }
const useHud = create<{ visible: boolean; title: string; lines: Line[] }>()(() => ({ visible: false, title: '', lines: [] }))
const withLastMs = (lines: Line[], ms?: number | null) => {
  const last = lines[lines.length - 1]
  return ms == null || !last ? lines : [...lines.slice(0, -1), { ...last, ms }]
}
const hudTools: Tools = {
  'hud.show': (title: string) => useHud.setState({ visible: true, title, lines: [] }),
  'hud.push': (label: string, previousMs?: number | null) =>
    useHud.setState((s) => ({ lines: [...withLastMs(s.lines, previousMs), { label, ms: null }] })),
  'hud.roundTrip': (ms: number) => useHud.setState((s) => ({ lines: withLastMs(s.lines, ms) })),
  'hud.setTitle': (title: string, lastMs?: number | null) =>
    useHud.setState((s) => ({ title, lines: withLastMs(s.lines, lastMs) })),
  'hud.hide': () => useHud.setState({ visible: false, title: '', lines: [] }),
}

export function Hud() {
  const { visible, title, lines } = useHud()
  if (!visible) return null
  return (
    <div className="hud">
      <div className="hud-title">{title}</div>
      {lines.map((l, i) => (
        <div className="hud-row" key={i}>
          <span className="n">{String(i + 1).padStart(2, '0')}</span>
          <span className="label">{l.label}</span>
          <span className="ms">{l.ms == null ? '…' : `${l.ms.toFixed(1)} ms`}</span>
        </div>
      ))}
    </div>
  )
}

export function start() {
  startAgentBridge({
    name: 'sprout web',
    tools: {
      ...queryTools(queryClient),
      ...storeTools({ settings: useSettings }),
      ...tap.tools,
      ...pageTools,
      ...hudTools,
    },
  })
}
