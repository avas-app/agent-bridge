import { afterEach, expect, test } from 'bun:test'

import type { ResultMessage } from '../../shared/protocol'
import { startBridge } from '../core'
import type { Fiber, Rect } from '../find-text-core'
import { type Host, setHost } from '../host'
import { composite, host as hostFiber, installHook, text, tree } from '../screen/__tests__/fake-tree'
import type { TransportContext } from '../types'

let cleanup: Array<() => void> = []
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo()
  setHost(undefined)
})

type Tap = { onTap: () => void }
type View = { frame: Rect; text?: string }

const view = (frame: Rect, props: Record<string, unknown> = {}): Fiber =>
  Object.assign(hostFiber(props, null), { stateNode: { frame } satisfies View })

test('a host that is not React Native drives snapshot, press, fill and scroll', async () => {
  let taps = 0
  let filled = ''
  let scrolledTo: unknown
  const tap: Tap = { onTap: () => taps++ }
  const frame = { x: 10, y: 20, width: 100, height: 40 }
  const button = view(frame, { gestureRecognizers: [tap] })
  const input = view({ ...frame, y: 80 }, { name: 'entry' })
  const list = view({ x: 0, y: 140, width: 300, height: 300 }, { name: 'list' })
  const root = {
    current: tree(composite(), tree(view(frame), tree(button, tree(view(frame), text('Count'))), input, list)),
  }
  const fake = installHook([root])
  delete (fake.hook as { getFiberRoots?: unknown }).getFiberRoots
  cleanup.push(fake.remove)

  const adapted = new WeakMap<object, Record<string, unknown>>()
  const adapt = (fiber: Fiber) => {
    const props = fiber.memoizedProps as { gestureRecognizers?: Tap[]; name?: string } | null
    if (!props || typeof props !== 'object') return undefined
    let out = adapted.get(props)
    if (!out) {
      const [recognizer] = props.gestureRecognizers ?? []
      if (recognizer) out = { onPress: () => recognizer.onTap() }
      else if (props.name === 'entry') out = { testID: 'entry', onChangeText: () => {} }
      else if (props.name === 'list') out = { testID: 'list' }
      else return undefined
      adapted.set(props, out)
    }
    return out
  }
  const nitro: Host = {
    platform: 'ios',
    runtime: 'nitroui',
    window: () => ({ width: 300, height: 600 }),
    measure: (fiber) => (fiber.stateNode as View | null)?.frame ?? null,
    reload: () => {},
    screen: {
      props: adapt,
      instance: (fiber) =>
        fiber === list ? { scrollTo: (to: unknown) => (scrolledTo = to) } : undefined,
      setText: (_fiber, value) => {
        filled = value
        return true
      },
    },
  }

  let context!: TransportContext
  cleanup.push(
    startBridge({
      host: nitro,
      transports: [{ name: 'fake', start: (c) => ((context = c), () => {}) }],
    }),
  )
  fake.commit()

  const call = async (tool: string, ...args: unknown[]) => {
    const reply: ResultMessage = await context.dispatch({ type: 'call', id: '1', tool, args } as never)
    expect(reply).toMatchObject({ ok: true })
    return (reply as { value: unknown }).value
  }

  expect(context.info()).toMatchObject({ platform: 'ios', name: 'ios' })
  expect(await call('screen.snapshot')).toMatchObject({
    elements: [
      { kind: 'button', text: 'Count', rect: frame },
      { kind: 'input', testID: 'entry' },
      { kind: 'view', testID: 'list' },
    ],
  })
  await call('screen.press', 'Count')
  expect(taps).toBe(1)
  await call('screen.fill', 'entry', 'hello')
  expect(filled).toBe('hello')
  await call('screen.scroll', { toStart: true }, { within: 'list' })
  expect(scrolledTo).toMatchObject({ y: 0 })
})

test('the install id stays across bridge restarts in one load, unlike the deviceId', () => {
  const seen: Array<ReturnType<TransportContext['info']>> = []
  const transports = [{ name: 'spy', start: (c: TransportContext) => (seen.push(c.info()), () => {}) }]
  const host: Host = { platform: 'test', runtime: 'web', window: () => ({ width: 1, height: 1 }), measure: () => null, reload: () => {} }
  startBridge({ host, transports })()
  startBridge({ host, transports })()
  expect(seen[0]?.installId).toMatch(/^[a-z0-9]{8,}$/)
  expect(seen[1]?.installId).toBe(seen[0]?.installId as string)
  expect(seen[1]?.deviceId).not.toBe(seen[0]?.deviceId)
})
