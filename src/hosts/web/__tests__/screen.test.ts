// screen.* on a plain react-dom page, with no DevTools hook for the bridge to find.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import * as React from 'react'

import { setHost } from '../../../core/host'
import { setupReactDom } from '../../../core/diag/__tests__/react-dom-harness'
import { screenTools } from '../../../core/tools/screen'
import { createWebHost } from '../host'

const h = React.createElement
const HOOK = '__REACT_DEVTOOLS_GLOBAL_HOOK__'

let dom: Awaited<ReturnType<typeof setupReactDom>>
beforeAll(async () => {
  dom = await setupReactDom()
  // React keeps the hook it registered with; the bridge sees a page without one.
  delete (globalThis as Record<string, unknown>)[HOOK]
  // happy-dom lays nothing out, so every element reports the same box.
  const win = (globalThis as { window: { Element: { prototype: object } } }).window
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ x: 10, y: 10, width: 100, height: 20 }),
  })
  setHost(createWebHost({ innerWidth: 800, innerHeight: 600, location: { host: 'x' } } as never))
})
afterEach(async () => {
  await dom.unmountAll()
})
afterAll(() => {
  setHost(undefined)
  dom.restore()
})

const tools = () => screenTools()
// A real page isn't inside act(); the tools have to wait for React themselves.
async function call(name: string, ...args: unknown[]) {
  const g = globalThis as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = false
  try {
    return await (tools()[name] as { run: (...a: unknown[]) => Promise<any> }).run(...args)
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true
  }
}

function Page() {
  const [name, setName] = React.useState('')
  const [count, setCount] = React.useState(0)
  const [agree, setAgree] = React.useState(false)
  const [tab, setTab] = React.useState('a')
  const [sent, setSent] = React.useState('')
  const [color, setColor] = React.useState('red')
  return h(
    'div',
    null,
    h('p', null, `count ${count}`),
    h('p', null, `name ${name}|agree ${agree}|tab ${tab}|sent ${sent}|color ${color}`),
    h('button', { 'data-testid': 'inc', onClick: () => setCount((c) => c + 1) }, 'Increase'),
    h('button', { 'aria-label': 'Close dialog', onClick: () => setCount((c) => c + 10) }, 'x'),
    h('button', { 'data-testid': 'off', disabled: true, onClick: () => setCount(99) }, 'Off'),
    h('a', { href: '#go', onClick: () => setSent('link') }, 'Go there'),
    h('div', { role: 'tab', onClick: () => setTab('b') }, 'Second tab'),
    h('label', null, 'Your name', h('input', { 'data-testid': 'name', value: name, onChange: (e: any) => setName(e.target.value) })),
    h('input', { placeholder: 'Search plants', onChange: () => {} }),
    h('label', { htmlFor: 'age' }, 'Age'),
    h('input', { id: 'age', type: 'number', defaultValue: '' }),
    h('input', { type: 'checkbox', 'aria-label': 'Agree', checked: agree, onChange: (e: any) => setAgree(e.target.checked) }),
    h('select', { 'aria-label': 'Color', value: color, onChange: (e: any) => setColor(e.target.value) },
      h('option', { value: 'red' }, 'Red'), h('option', { value: 'blue' }, 'Blue')),
    h('form', { onSubmit: (e: any) => { e.preventDefault(); setSent('form') } },
      h('input', { 'data-testid': 'q', defaultValue: '' }), h('button', { type: 'submit' }, 'Send')),
    h('div', { 'aria-hidden': 'true' }, h('button', { 'data-testid': 'ghost', onClick: () => {} }, 'Ghost')),
  )
}

const text = async () => (await call('screen.snapshot', { format: 'text' })) as string

test('roots are found with no DevTools hook', async () => {
  expect((globalThis as Record<string, unknown>)[HOOK]).toBeUndefined()
  await dom.render(h(Page))
  expect(await text()).toContain('count 0')
})

test('press a button by testID, label and text', async () => {
  await dom.render(h(Page))
  await call('screen.press', { testID: 'inc' })
  expect(await text()).toContain('count 1')
  await call('screen.press', { label: 'Close dialog' })
  expect(await text()).toContain('count 11')
  await call('screen.press', 'Increase')
  expect(await text()).toContain('count 12')
})

test('a disabled button is refused, a link and a tab are pressable', async () => {
  await dom.render(h(Page))
  await expect(call('screen.press', { testID: 'off' })).rejects.toThrow(/disabled/)
  expect(await text()).toContain('count 0')
  await call('screen.press', 'Go there')
  expect(await text()).toContain('sent link')
  await call('screen.press', 'Second tab')
  expect(await text()).toContain('tab b')
})

test('fill an input by testID, label and placeholder', async () => {
  const { container } = await dom.render(h(Page))
  await call('screen.fill', { testID: 'name' }, 'Ada')
  expect(await text()).toContain('name Ada|')
  await call('screen.fill', { label: 'Your name' }, 'Grace')
  expect(await text()).toContain('name Grace|')
  await call('screen.fill', { placeholder: 'Search plants' }, 'ferns')
  const search = container.querySelector('input[placeholder]') as unknown as HTMLInputElement
  expect(search.value).toBe('ferns')
  await call('screen.fill', { label: 'Age' }, '42')
  expect((container.querySelector('#age') as unknown as HTMLInputElement).value).toBe('42')
})

test('fill with submit sends the form', async () => {
  await dom.render(h(Page))
  await call('screen.fill', { testID: 'q' }, 'hello', { submit: true })
  expect(await text()).toContain('sent form')
})

test('setValue flips a checkbox and picks a select option', async () => {
  await dom.render(h(Page))
  await call('screen.setValue', { label: 'Agree' }, true)
  expect(await text()).toContain('agree true')
  await call('screen.setValue', { label: 'Color' }, 'blue')
  expect(await text()).toContain('color blue')
})

test('aria-hidden content is not pressable', async () => {
  await dom.render(h(Page))
  expect(await text()).not.toContain('Ghost')
})

function Review() {
  const [country, setCountry] = React.useState('us')
  return h(
    'div',
    null,
    h('p', null, `country ${country}`),
    h('label', null, 'Country ',
      h('select', { value: country, onChange: (e: any) => setCountry(e.target.value) },
        h('option', { value: 'us' }, 'United States'), h('option', { value: 'ca' }, 'Canada'))),
    h('div', { hidden: '' }, h('button', { onClick: () => {} }, 'Tucked away')),
  )
}

test('a wrapping label names its control without the text inside the control', async () => {
  await dom.render(h(Review))
  expect(await text()).not.toContain('Country United States')
  await call('screen.setValue', { label: 'Country' }, 'ca')
  expect(await text()).toContain('country ca')
})

test('hidden="" hides an element', async () => {
  await dom.render(h(Review))
  expect(await text()).not.toContain('Tucked away')
})

test('style and script contents are not text', async () => {
  await dom.render(
    h('div', null,
      h('button', { 'aria-label': 'Open tools', onClick: () => {} }, h('style', null, '.badge{color:red}'), 'Tools'),
      h('style', null, '.a{x:1}', '.b{y:2}'),
      h('script', { type: 'application/json' }, '{"secret":1}')),
  )
  const snap = await text()
  expect(snap).not.toContain('color:red')
  expect(snap).not.toContain('x:1')
  expect(snap).not.toContain('secret')
  expect(snap).toContain('Tools')
})

function Input(props: Record<string, unknown>) {
  return h('input', { className: 'field', ...props })
}

function Wrapped() {
  const [sent, setSent] = React.useState('')
  const [typed, setTyped] = React.useState('')
  return h(
    'form',
    { onSubmit: (e: any) => { e.preventDefault(); setSent(String(e.target.elements.namedItem('email')?.value)) } },
    h('p', null, `sent ${sent}|typed ${typed}`),
    h(Input, { name: 'email', placeholder: 'Email', onChange: (e: any) => setTyped(e.target.value) }),
    h('input', { type: 'password', 'aria-label': 'Password', defaultValue: '' }),
  )
}

test('fill reaches an uncontrolled input inside a component, and {submit:true} sends its form', async () => {
  const { container } = await dom.render(h(Wrapped))
  await call('screen.fill', { placeholder: 'Email' }, 'ada@example.com', { submit: true })
  expect((container.querySelector('input[name=email]') as unknown as HTMLInputElement).value).toBe('ada@example.com')
  expect(await text()).toContain('typed ada@example.com')
  expect(await text()).toContain('sent ada@example.com')
})

test('a password value is hidden in the snapshot and the fill result', async () => {
  const { container } = await dom.render(h(Wrapped))
  const result = await call('screen.fill', { label: 'Password' }, 'hunter2hunter2')
  expect((container.querySelector('input[type=password]') as unknown as HTMLInputElement).value).toBe('hunter2hunter2')
  expect(JSON.stringify(result)).not.toContain('hunter2')
  const snap = await text()
  expect(snap).not.toContain('hunter2')
  expect(snap).toContain('[hidden]')
})

function WrappedPassword() {
  const [pw, setPw] = React.useState('')
  return h(Input, { type: 'password', 'aria-label': 'Password', value: pw, onChange: (e: any) => setPw(e.target.value) })
}

test('a wrapped controlled password stays hidden', async () => {
  const { container } = await dom.render(h(WrappedPassword))
  const result = await call('screen.fill', { label: 'Password' }, 'hunter2hunter2')
  expect((container.querySelector('input[type=password]') as unknown as HTMLInputElement).value).toBe('hunter2hunter2')
  expect(JSON.stringify(result)).not.toContain('hunter2')
  const snap = await text()
  expect(snap).not.toContain('hunter2')
  expect(snap).toContain('[hidden]')
})

test('one-time codes and PINs are hidden like passwords', async () => {
  await dom.render(
    h(
      'div',
      null,
      h('input', { 'aria-label': 'Verification', autoComplete: 'one-time-code', defaultValue: '271828' }),
      h('label', null, 'PIN', h('input', { defaultValue: '314159' })),
    ),
  )
  const snap = await text()
  expect(snap).not.toContain('271828')
  expect(snap).not.toContain('314159')
})

function Reveal() {
  const [shown, setShown] = React.useState(false)
  return h(
    'div',
    null,
    h('input', { type: shown ? 'text' : 'password', 'aria-label': 'Word', defaultValue: 'hunter2' }),
    h('button', { onClick: () => setShown(true) }, 'Show'),
  )
}

test('a password stays hidden after "show password"', async () => {
  const { container } = await dom.render(h(Reveal))
  expect(await text()).not.toContain('hunter2')
  await call('screen.press', 'Show')
  expect((container.querySelector('input') as unknown as HTMLInputElement).type).toBe('text')
  expect(await text()).not.toContain('hunter2')
})

test('a password switched to text before any read stays hidden', async () => {
  const win = (globalThis as unknown as { window: Window }).window
  createWebHost({ innerWidth: 800, innerHeight: 600, location: { host: 'x' }, document: win.document } as never)
  const field = (type: string) => h('input', { 'data-testid': 'f', type })
  const { container, rerender } = await dom.render(field('password'))
  const input = container.querySelector('input') as unknown as HTMLInputElement
  input.value = 'hunter2'
  await rerender(field('text'))
  await new Promise((r) => setTimeout(r, 10))
  expect(await text()).not.toContain('hunter2')
  expect(JSON.stringify(await call('screen.snapshot'))).not.toContain('hunter2')
  const filled = await call('screen.fill', { testID: 'f' }, 'hunter3')
  expect(JSON.stringify([filled, await text()])).not.toContain('hunter3')
})
