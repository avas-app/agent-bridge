import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

import { createDom } from '../engine'

function page(html: string) {
  const win = new Window({ url: 'https://mini.example.org/' })
  win.document.body.innerHTML = html
  const $ = (selector: string) => win.document.querySelector(selector) as any
  return { win, $, dom: createDom(win) }
}
const byId = async (dom: ReturnType<typeof createDom>, id: string) =>
  (await dom.snapshot()).elements.find((e) => e.testID === id)!

describe('secret fields', () => {
  test('a password stays hidden after "show password"', async () => {
    const { dom, $ } = page('<input data-testid="p" type="password" value="hunter2">')
    expect((await byId(dom, 'p')).value).toBe('[hidden]')
    $('input').type = 'text'
    expect((await byId(dom, 'p')).value).toBe('[hidden]')
    const filled = await dom.fill('p', 'hunter3')
    expect(filled.filled).toBe('[redacted]')
    expect(JSON.stringify(filled)).not.toContain('hunter')
  })

  test.each([
    'autocomplete="cc-number"',
    'autocomplete="cc-csc"',
    'autocomplete="cc-exp"',
    'name="cvv"',
    'aria-label="CVC"',
    'id="client-secret"',
    'placeholder="API token"',
  ])('%s is hidden', async (attributes) => {
    const { dom } = page(`<input data-testid="f" ${attributes} value="4111">`)
    expect((await byId(dom, 'f')).value).toBe('[hidden]')
  })
})

describe('press and fill safety', () => {
  test('fill refuses checkboxes and radios', async () => {
    const { dom } = page('<input type="checkbox" data-testid="c"><input type="radio" data-testid="r">')
    await expect(dom.fill('c', 'x', { force: true })).rejects.toThrow(/webview\.press it instead/)
    await expect(dom.fill('r', 'x')).rejects.toThrow(/webview\.press it instead/)
  })

  test.each([
    ['inert', '<div inert><input data-testid="i"><button data-testid="b">Go</button></div>'],
    ['hidden', '<div hidden><input data-testid="i"><button data-testid="b">Go</button></div>'],
    ['hidden', '<div style="display:none"><input data-testid="i"><button data-testid="b">Go</button></div>'],
  ])('refuses %s elements unless forced', async (why, html) => {
    const { dom, $ } = page(html)
    let pressed = 0
    $('button').addEventListener('click', () => pressed++)
    await expect(dom.press('b')).rejects.toThrow(`is ${why}; pass {"force":true}`)
    await expect(dom.fill('i', 'x')).rejects.toThrow(`is ${why}; pass {"force":true}`)
    expect($('input').value).toBe('')
    expect(pressed).toBe(0)
    await dom.press('b', { force: true })
    await dom.fill('i', 'x', { force: true })
    expect($('input').value).toBe('x')
    expect(pressed).toBe(1)
  })

  test('a ref to an element hidden since the snapshot says so', async () => {
    const { dom, $ } = page('<button>Go</button>')
    const [button] = (await dom.snapshot()).elements
    $('button').hidden = true
    await expect(dom.press(button!.ref!)).rejects.toThrow('is hidden')
  })
})

describe('what preview tools need', () => {
  test('CSS selector targets, listed or not', async () => {
    const { dom, $ } = page('<div class="list"></div><button class="go">A</button><button class="go">B</button><input id="q">')
    let scrolled: unknown[] = []
    $('.list').scrollBy = (...args: unknown[]) => (scrolled = args)
    await dom.scroll({ selector: '.list' }, { dy: 50 })
    expect(scrolled).toEqual([0, 50])
    expect((await dom.press({ selector: '.go', index: 1 })).element.text).toBe('B')
    await dom.fill({ selector: '#q' }, 'hi')
    expect($('#q').value).toBe('hi')
    await expect(dom.press({ selector: '.go' })).rejects.toThrow(/matches 2 elements/)
    await expect(dom.press({ selector: '.none' })).rejects.toThrow(/Nothing in the page matches/)
    await expect(dom.press({ selector: '[[' })).rejects.toThrow('Bad selector: "[["')
  })

  test('max caps the snapshot and says so', async () => {
    const { dom } = page('<button>A</button><button>B</button><button>C</button>')
    const two = await dom.snapshot({ max: 2 })
    expect(two.elements.map((e) => e.text)).toEqual(['A', 'B'])
    expect(two.truncated).toBe(true)
    expect((await dom.snapshot({ max: 3 })).truncated).toBeUndefined()
    await expect(dom.snapshot({ max: 0 })).rejects.toThrow(/positive whole number/)
  })

  test('viewport lists only what is on screen', async () => {
    const { dom, win, $ } = page('<button id="in">In</button><button id="below">Below</button>')
    $('#in').getBoundingClientRect = () => ({ x: 0, y: 10, left: 0, top: 10, right: 50, bottom: 30, width: 50, height: 20 })
    const y = win.innerHeight + 10
    $('#below').getBoundingClientRect = () => ({ x: 0, y, left: 0, top: y, right: 50, bottom: y + 20, width: 50, height: 20 })
    expect((await dom.snapshot({ viewport: true })).elements.map((e) => e.text)).toEqual(['In'])
    expect((await dom.snapshot()).elements).toHaveLength(2)
  })

  test('headings and images are items of their own', async () => {
    const { dom } = page('<h2><span>Menu</span></h2><h3>Fish <div>and chips</div></h3><img alt="Logo" src="x.png"><img src="y.png">')
    const { elements } = await dom.snapshot()
    expect(elements.map((e) => [e.kind, e.role, e.text ?? e.label])).toEqual([
      ['text', 'heading', 'Menu'],
      ['text', 'heading', 'Fish and chips'],
      ['image', 'img', 'Logo'],
      ['image', elements[3]!.role, undefined],
    ])
  })
})
