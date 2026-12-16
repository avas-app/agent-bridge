// The DOM engine behind every webview.* call and `/dom`: reads and drives one window.
// webview-page.ts is built from it into the injected script, so it imports nothing but
// what may run inside a page.
import { computeAccessibleName, getRole } from 'dom-accessibility-api'

import { isSecretField, watchSecretFields } from '../shared/secret-field'

export type DomElement = {
  ref?: string
  kind: string
  text?: string
  testID?: string
  label?: string
  placeholder?: string
  value?: string
  role?: string
  editable?: boolean
  disabled?: boolean
  checked?: boolean | 'mixed'
  selected?: boolean
  expanded?: boolean
  frame?: string
  note?: string
  options?: Array<{ value: string; label: string; selected?: boolean }>
  rect: { x: number; y: number; width: number; height: number } | null
}
type Found = { info: DomElement; el: any; hasText: boolean } // oxlint-disable-line no-explicit-any
export type DomTarget =
  | string
  | {
      testID?: string
      label?: string
      placeholder?: string
      text?: string
      role?: string
      ref?: string
      selector?: string
      index?: number
    }

type Info = DomElement
type Target = DomTarget
type RefStore = { next: number; byRef: Map<string, any>; byElement: WeakMap<object, string> } // oxlint-disable-line no-explicit-any

export type DomPressOptions = { force?: boolean; index?: number }
export type DomFillOptions = { submit?: boolean; force?: boolean; index?: number }
export type DomSnapshotOptions = {
  /** Keeps refs from repeating across documents. */
  firstRef?: number
  /** At most this many elements; `truncated` says some were left out. */
  max?: number
  /** Only what is on screen now. */
  viewport?: boolean
}
export type DomScrollOptions = { dx?: number; dy?: number; index?: number }
export type DomWaitOptions = { gone?: boolean; timeoutMs?: number }
export type DomSettled = { ms: number; capped: boolean }

/** Read and drive one window. Every method rejects with a message written for an agent. */
export type Dom = {
  snapshot: (
    options?: DomSnapshotOptions,
  ) => Promise<{ url: string; title: string; elements: DomElement[]; truncated?: true }>
  press: (target: DomTarget, options?: DomPressOptions) => Promise<{ element: DomElement; settled: DomSettled }>
  fill: (
    target: DomTarget,
    text: string,
    options?: DomFillOptions,
  ) => Promise<{ filled: string; element: DomElement; settled: DomSettled }>
  /** Scrolls the target, or the page without one. Positive is down and right. */
  scroll: (
    target: DomTarget | null | undefined,
    options: DomScrollOptions,
  ) => Promise<{ element?: DomElement; scrollX: number; scrollY: number; settled: DomSettled }>
  waitFor: (target: DomTarget, options?: DomWaitOptions) => Promise<{ found: boolean; waitedMs: number; settled: DomSettled }>
}

export function createDom(
  win: any, // oxlint-disable-line no-explicit-any -- the page's window
): Dom {
  const doc = win.document
  watchSecretFields(doc)
  const TEST_ID = ['data-testid', 'data-test-id', 'data-cy']
  const SKIP = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'DATALIST']
  const INLINE = ['SPAN', 'B', 'I', 'EM', 'STRONG', 'SMALL', 'CODE', 'MARK', 'SUB', 'SUP', 'U', 'S', 'ABBR', 'CITE', 'Q', 'TIME']
  const BUTTON_ROLES = ['button', 'link', 'menuitem', 'tab', 'checkbox', 'switch', 'radio', 'option', 'menuitemcheckbox', 'menuitemradio']
  const INPUT_ROLES = ['textbox', 'searchbox', 'combobox']
  const PUSH_INPUTS = ['button', 'submit', 'reset', 'image']
  const TARGET_KEYS = ['testID', 'label', 'placeholder', 'text', 'role', 'ref', 'selector', 'index']

  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim()
  const attr = (el: any, name: string) => el.getAttribute(name) as string | null // oxlint-disable-line no-explicit-any

  const isHidden = (el: any): boolean => { // oxlint-disable-line no-explicit-any
    if (el.hidden || attr(el, 'aria-hidden') === 'true') return true
    try {
      const style = win.getComputedStyle(el)
      return style.display === 'none' || style.visibility === 'hidden'
    } catch {
      return false
    }
  }

  // Why a user couldn't use it, from it or anything around it.
  const blocked = (el: any): 'hidden' | 'inert' | null => { // oxlint-disable-line no-explicit-any
    for (let at = el; at; ) {
      if (isHidden(at)) return 'hidden'
      if (at.hasAttribute('inert')) return 'inert'
      at = at.parentElement || at.getRootNode?.().host || at.ownerDocument?.defaultView?.frameElement
    }
    return null
  }

  const onScreen = (el: any): boolean => { // oxlint-disable-line no-explicit-any
    for (let at = el; at; at = at.ownerDocument?.defaultView?.frameElement) {
      const view = at.ownerDocument?.defaultView || win
      const r = at.getBoundingClientRect()
      if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < view.innerWidth && r.top < view.innerHeight))
        return false
    }
    return true
  }

  const testIdOf = (el: any) => { // oxlint-disable-line no-explicit-any
    for (const name of TEST_ID) {
      const v = attr(el, name)
      if (v) return v
    }
    return undefined
  }

  const ownText = (el: any): boolean => // oxlint-disable-line no-explicit-any
    Array.from(el.childNodes as ArrayLike<any>).some((n) => n.nodeType === 3 && norm(n.nodeValue)) // oxlint-disable-line no-explicit-any

  const consumed = new WeakSet<object>()
  // An element's text: its own text nodes and the inline elements in it, which
  // are then part of it and not elements of their own.
  const textOf = (el: any, mark: boolean): string => { // oxlint-disable-line no-explicit-any
    const parts: string[] = []
    for (const n of Array.from(el.childNodes as ArrayLike<any>)) { // oxlint-disable-line no-explicit-any
      if (n.nodeType === 3) parts.push(n.nodeValue)
      else if (
        n.nodeType === 1 &&
        INLINE.includes(n.tagName) &&
        !testIdOf(n) &&
        !attr(n, 'aria-label') &&
        !attr(n, 'role') &&
        !isHidden(n)
      ) {
        if (mark) consumed.add(n)
        parts.push(textOf(n, mark))
      }
    }
    return norm(parts.join(' '))
  }

  const kindOf = (el: any): 'button' | 'input' | null => { // oxlint-disable-line no-explicit-any
    const tag = el.tagName as string
    const role = attr(el, 'role')
    if (tag === 'TEXTAREA' || tag === 'SELECT') return 'input'
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase()
      if (type === 'hidden') return null
      if (PUSH_INPUTS.includes(type) || type === 'checkbox' || type === 'radio') return 'button'
      return 'input'
    }
    const editable = attr(el, 'contenteditable')
    if (editable === '' || editable === 'true') return 'input'
    if (role && INPUT_ROLES.includes(role)) return 'input'
    if (tag === 'BUTTON' || tag === 'SUMMARY' || (tag === 'A' && attr(el, 'href') !== null)) return 'button'
    if (role && BUTTON_ROLES.includes(role)) return 'button'
    return null
  }

  const roleOf = (el: any): string | undefined => { // oxlint-disable-line no-explicit-any
    const explicit = attr(el, 'role')
    if (explicit) return explicit
    const role = getRole(el)
    if (role) return role
    // Password, date and the like have no ARIA role; agents still ask for them as textboxes.
    if (el.tagName === 'INPUT') return 'textbox'
    return el.tagName === 'A' ? 'link' : undefined
  }

  const nameOf = (el: any): string => { // oxlint-disable-line no-explicit-any
    try {
      return norm(computeAccessibleName(el, { getComputedStyle: (e, pseudo) => win.getComputedStyle(e, pseudo) }))
    } catch {
      return ''
    }
  }

  const labelOf = (el: any, kind: string, text: string | undefined): string | undefined => { // oxlint-disable-line no-explicit-any
    const aria = attr(el, 'aria-label')
    const labelledBy = attr(el, 'aria-labelledby')
    if (aria && !labelledBy) return aria
    const tag = el.tagName as string
    const control = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    if (!control && !labelledBy && !(kind === 'button' && !text)) return aria || undefined
    let name = nameOf(el)
    if (!name && control && el.id) {
      // Compared as strings: an id can hold characters a selector would need escaped.
      const l: any = Array.from(doc.querySelectorAll('label')).find((x: any) => x.getAttribute('for') === el.id) // oxlint-disable-line no-explicit-any
      name = norm(l ? l.textContent : '')
    }
    return name && name !== attr(el, 'placeholder') ? name : undefined
  }

  const tri = (v: string | null): boolean | 'mixed' | undefined =>
    v === 'true' ? true : v === 'false' ? false : v === 'mixed' ? 'mixed' : undefined

  const describeEl = (el: any, kind: string, text: string | undefined, frame?: string): Info => { // oxlint-disable-line no-explicit-any
    const info: Info = { kind, rect: null }
    const testID = testIdOf(el)
    if (testID) info.testID = testID
    if (text) info.text = text
    const label = labelOf(el, kind, text)
    if (label) info.label = label
    const placeholder = attr(el, 'placeholder')
    if (placeholder) info.placeholder = placeholder
    const role = kind === 'text' ? attr(el, 'role') || undefined : roleOf(el)
    if (role) info.role = role
    const tag = el.tagName as string
    const type = String(el.type || '').toLowerCase()
    if (tag === 'SELECT') {
      info.options = Array.from(el.options as ArrayLike<any>).map((o) => { // oxlint-disable-line no-explicit-any
        const option: { value: string; label: string; selected?: boolean } = {
          value: String(o.value),
          label: norm(o.label || o.textContent),
        }
        if (o.selected) option.selected = true
        return option
      })
    }
    if (kind === 'input') {
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        // Passwords and one-time codes are not echoed back.
        if (isSecretField(el, label)) {
          if (el.value) info.value = '[hidden]'
        } else info.value = String(el.value)
        info.editable = !(el.readOnly || el.disabled)
      } else info.value = norm(el.textContent)
      if (info.editable === undefined) info.editable = true
    }
    if (tag === 'INPUT' && (type === 'checkbox' || type === 'radio')) info.checked = !!el.checked
    else {
      const checked = tri(attr(el, 'aria-checked'))
      if (checked !== undefined) info.checked = checked
    }
    const selected = tri(attr(el, 'aria-selected'))
    if (selected !== undefined && selected !== 'mixed') info.selected = selected
    const expanded = tri(attr(el, 'aria-expanded'))
    if (expanded !== undefined && expanded !== 'mixed') info.expanded = expanded
    if (el.disabled === true || attr(el, 'aria-disabled') === 'true') info.disabled = true
    if (frame) info.frame = frame
    try {
      const r = el.getBoundingClientRect()
      info.rect = {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      }
    } catch {
      // No layout.
    }
    return info
  }

  // Every element an agent can see or act on, in document order: open shadow
  // roots and same-origin iframes included.
  const collect = (withHidden = false): Found[] => {
    const out: Found[] = []
    const visit = (root: any, inButton: boolean, frame?: string, inHeading = false) => { // oxlint-disable-line no-explicit-any
      for (const el of Array.from(root.children as ArrayLike<any>)) { // oxlint-disable-line no-explicit-any
        if (SKIP.includes(el.tagName) || (!withHidden && isHidden(el))) continue
        const tag = el.tagName as string
        if (tag === 'IFRAME' || tag === 'FRAME') {
          let inner: any = null // oxlint-disable-line no-explicit-any
          try {
            // Null or a throw when the frame is cross-origin.
            inner = el.contentDocument
            if (inner) void inner.location.href
          } catch {
            inner = null
          }
          const name = testIdOf(el) || attr(el, 'name') || attr(el, 'id') || String(out.length)
          if (inner && inner.documentElement) visit(inner.documentElement, false, name)
          else {
            const info = describeEl(el, 'iframe', undefined, frame)
            info.note = 'iframe (cross-origin, not reachable)'
            out.push({ info, el, hasText: false })
          }
          continue
        }
        const kind = kindOf(el)
        const consumedInline = consumed.has(el)
        let pushed = false
        let heading = false
        const isHeading = !kind && (/^H[1-6]$/.test(tag) || attr(el, 'role') === 'heading')
        if (kind) {
          const text =
            kind === 'button'
              ? tag === 'INPUT'
                ? norm(el.value)
                : norm(el.textContent)
              : undefined
          out.push({ info: describeEl(el, kind, text || undefined, frame), el, hasText: !!text })
          pushed = true
        } else if (tag === 'IMG' && !inButton) {
          const info = describeEl(el, 'image', undefined, frame)
          const label = attr(el, 'aria-label') || norm(attr(el, 'alt'))
          if (label) info.label = label
          out.push({ info, el, hasText: false })
          pushed = true
        } else if (isHeading && !inButton && norm(el.textContent)) {
          const info = describeEl(el, 'text', norm(el.textContent), frame)
          info.role = 'heading'
          out.push({ info, el, hasText: true })
          pushed = heading = true
        } else if (!inButton && !inHeading && !consumedInline && ownText(el)) {
          const text = textOf(el, true)
          if (text) {
            out.push({ info: describeEl(el, 'text', text, frame), el, hasText: true })
            pushed = true
          }
        }
        if (!pushed && !consumedInline && (testIdOf(el) || attr(el, 'aria-label'))) {
          out.push({ info: describeEl(el, 'view', undefined, frame), el, hasText: false })
        }
        // A select's options are part of it, not text of their own.
        if (tag === 'SELECT') continue
        const below = inButton || kind === 'button'
        if (el.shadowRoot) visit(el.shadowRoot, below, frame, inHeading || heading)
        visit(el, below, frame, inHeading || heading)
      }
    }
    visit(doc.documentElement, false)
    return out
  }

  // Refs live on the window: every injected call is a fresh copy of this code.
  const refs = (): RefStore =>
    (win.__agentBridgeRefs ??= { next: 1, byRef: new Map(), byElement: new WeakMap() }) as RefStore

  const withRef = (f: Found): Info => {
    const ref = refs().byElement.get(f.el)
    return ref ? { ref, ...f.info } : f.info
  }

  // Numbers are never reused, so a ref from an older snapshot can't point at something else.
  const takeRefs = (found: Found[], firstRef = 1): Info[] => {
    const store = refs()
    store.next = Math.max(store.next, firstRef)
    store.byRef = new Map()
    store.byElement = new WeakMap()
    return found.map((f) => {
      const ref = `e${store.next++}`
      store.byRef.set(ref, f.el)
      store.byElement.set(f.el, ref)
      return { ref, ...f.info }
    })
  }

  const refIn = (target: Target): string | undefined =>
    typeof target === 'string' ? (/^e\d+$/.test(target) ? target : undefined) : target?.ref

  const stale = (ref: string) =>
    new Error(`Ref ${ref} is stale or unknown: refs come from the latest snapshot, so take a new one`)

  const describe = (i: Info): string => {
    const clip = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s)
    if (i.note) return i.note
    const bits = [i.checked !== undefined || i.selected !== undefined || i.expanded !== undefined ? i.role || i.kind : i.kind]
    if (i.testID) bits.push(`#${i.testID}`)
    if (i.text) bits.push(JSON.stringify(clip(i.text)))
    if (i.label && i.label !== i.text) bits.push(`label=${JSON.stringify(clip(i.label))}`)
    if (i.placeholder) bits.push(`placeholder=${JSON.stringify(clip(i.placeholder))}`)
    if (i.value !== undefined) bits.push(`value=${JSON.stringify(clip(i.value))}`)
    if (i.checked !== undefined) bits.push(i.checked === true ? 'checked' : i.checked === false ? 'unchecked' : 'mixed')
    if (i.selected !== undefined) bits.push(i.selected ? 'selected' : 'unselected')
    if (i.expanded !== undefined) bits.push(i.expanded ? 'expanded' : 'collapsed')
    if (i.disabled) bits.push('disabled')
    return bits.join(' ')
  }

  const showTarget = (t: Target) => JSON.stringify(t)

  // Same order as screen.*: testID, label, placeholder, text (exact, then
  // substring), then role. A view that is only an aria-label matches last.
  // Elements a selector names that the list leaves out, such as a plain scroll container.
  const bySelector = (found: Found[], selector: string, withHidden: boolean): Found[] => {
    let all: any[] // oxlint-disable-line no-explicit-any
    try {
      all = Array.from(doc.querySelectorAll(selector))
    } catch {
      throw new Error(`Bad selector: ${JSON.stringify(selector)} is not a CSS selector`)
    }
    const listed = found.filter((f) => f.el.matches(selector))
    if (listed.length) return listed
    return all
      .filter((el) => withHidden || blocked(el) !== 'hidden')
      .map((el) => ({ info: describeEl(el, kindOf(el) || 'view', undefined), el, hasText: false }))
  }

  const match = (found: Found[], target: Target, withHidden = false): Found[] => {
    if (typeof target !== 'string') {
      if (target === null || typeof target !== 'object' || Array.isArray(target))
        throw new Error(`A target is a string or an object with ${TARGET_KEYS.join(', ')}; got ${JSON.stringify(target)}`)
      const unknown = Object.keys(target).filter((k) => !TARGET_KEYS.includes(k))
      if (unknown.length)
        throw new Error(`Unknown target key ${unknown.map((k) => JSON.stringify(k)).join(', ')}. Valid keys: ${TARGET_KEYS.join(', ')}`)
    }
    const ref = refIn(target)
    const el = ref === undefined ? undefined : refs().byRef.get(ref)
    if (el) return found.filter((f) => f.el === el)
    // A string shaped like a ref may still be a testID or text.
    if (ref !== undefined && typeof target !== 'string') return []
    const selector = typeof target === 'string' ? undefined : target.selector
    const labelOnly = (f: Found) =>
      f.info.kind === 'view' && !f.info.testID && !f.info.text && !f.info.placeholder
    type Test = (i: Info) => boolean
    let tests: Test[]
    if (typeof target === 'string') {
      const lower = target.toLowerCase()
      tests = [
        (i) => i.testID === target,
        (i) => i.label === target,
        (i) => i.placeholder === target,
        (i) => i.text === target,
        (i) => !!i.text && i.text.includes(target),
        (i) => !!i.role && i.role.toLowerCase() === lower,
      ]
    } else {
      const { testID, label, placeholder, text, role } = target
      const fields: Test = (i) =>
        (testID === undefined || i.testID === testID) &&
        (label === undefined || i.label === label) &&
        (placeholder === undefined || i.placeholder === placeholder) &&
        (role === undefined || (!!i.role && i.role.toLowerCase() === role.toLowerCase()))
      tests =
        text === undefined
          ? [fields]
          : [(i) => fields(i) && i.text === text, (i) => fields(i) && !!i.text && i.text.includes(text)]
    }
    const usable = (selector === undefined ? found : bySelector(found, selector, withHidden)).filter(
      (f) => f.info.kind !== 'iframe',
    )
    const pools = selector === undefined ? [usable.filter((f) => !labelOnly(f)), usable.filter(labelOnly)] : [usable]
    for (const pool of pools)
      for (const test of tests) {
        const matches = pool.filter((f) => test(f.info))
        if (matches.length) return matches
      }
    return []
  }

  const summary = (found: Found[], max = 15) => {
    const shown = found.slice(0, max).map((f) => describe(f.info))
    if (found.length > max) shown.push(`+${found.length - max} more`)
    return shown.length ? shown.join('; ') : 'nothing'
  }

  const resolve = (
    target: Target,
    prefer: (f: Found) => boolean,
    index: number | undefined,
    force?: boolean,
  ): Found => {
    const found = collect()
    let matches = match(found, target)
    // Looked for among the hidden only to say so, or with force.
    if (!matches.length) matches = match(collect(true), target, true)
    const ref = refIn(target)
    if (!matches.length && ref !== undefined) throw stale(ref)
    if (!matches.length)
      throw new Error(`Nothing in the page matches ${showTarget(target)}. On the page: ${summary(found)}`)
    const preferred = matches.filter(prefer)
    if (preferred.length) matches = preferred
    const at = index ?? (typeof target === 'object' ? target.index : undefined)
    if (at !== undefined) {
      const pick = matches[at]
      if (!pick) throw new Error(`${showTarget(target)} has ${matches.length} match(es); index ${at} is out of range`)
      return pick
    }
    if (matches.length > 1) {
      const list = matches.slice(0, 10).map((f, i) => `${i}: ${describe(f.info)}`).join('; ')
      throw new Error(
        `${showTarget(target)} matches ${matches.length} elements; pick one with an index, e.g. {"index":1} as the last argument, or use a narrower target. ${list}`,
      )
    }
    return matches[0] as Found
  }

  // Next animation frame, then 100 ms with no DOM mutations, capped at 2 s.
  const settle = (): Promise<{ ms: number; capped: boolean }> =>
    new Promise((resolveSettle) => {
      const t0 = Date.now()
      let finished = false
      let started = false
      let quiet: ReturnType<typeof setTimeout> | undefined
      let cap: ReturnType<typeof setTimeout> | undefined
      let observer: any = null // oxlint-disable-line no-explicit-any
      const done = (capped: boolean) => {
        if (finished) return
        finished = true
        clearTimeout(quiet)
        clearTimeout(cap)
        if (observer) observer.disconnect()
        resolveSettle({ ms: Date.now() - t0, capped })
      }
      cap = setTimeout(() => done(true), 2000)
      const begin = () => {
        if (started || finished) return
        started = true
        const wait = () => {
          clearTimeout(quiet)
          quiet = setTimeout(() => done(false), 100)
        }
        try {
          observer = new win.MutationObserver(wait)
          const options = { subtree: true, childList: true, attributes: true, characterData: true }
          // Mutations inside open shadow roots and same-origin iframes don't
          // reach the top document's observer.
          const observe = (root: any) => { // oxlint-disable-line no-explicit-any
            observer.observe(root, options)
            for (const el of Array.from(root.querySelectorAll('*') as ArrayLike<any>)) { // oxlint-disable-line no-explicit-any
              if (el.shadowRoot) observe(el.shadowRoot)
              if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
                try {
                  if (el.contentDocument && el.contentDocument.documentElement) observe(el.contentDocument)
                } catch {
                  // Cross-origin.
                }
              }
            }
          }
          observe(doc)
        } catch {
          // Quiet period only.
        }
        wait()
      }
      if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(begin)
      // A hidden page gets no frames.
      setTimeout(begin, 100)
    })

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  const click = (el: any) => { // oxlint-disable-line no-explicit-any
    try {
      if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' })
    } catch {
      // Not scrollable.
    }
    const init = { bubbles: true, cancelable: true, composed: true, view: win }
    if (typeof win.PointerEvent === 'function') el.dispatchEvent(new win.PointerEvent('pointerdown', init))
    el.dispatchEvent(new win.MouseEvent('mousedown', init))
    if (typeof el.focus === 'function') el.focus()
    if (typeof win.PointerEvent === 'function') el.dispatchEvent(new win.PointerEvent('pointerup', init))
    el.dispatchEvent(new win.MouseEvent('mouseup', init))
    el.click()
  }

  const setValue = (el: any, text: string) => { // oxlint-disable-line no-explicit-any
    const tag = el.tagName as string
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const proto = tag === 'INPUT' ? win.HTMLInputElement : tag === 'TEXTAREA' ? win.HTMLTextAreaElement : win.HTMLSelectElement
      const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
      // The prototype's setter, so React's and Vue's value tracking sees a change.
      if (setter) setter.call(el, text)
      else el.value = text
    } else el.textContent = text
  }

  const refuseBlocked = (found: Found, force: boolean | undefined) => {
    const why = force ? null : blocked(found.el)
    if (why) throw new Error(`${describe(found.info)} is ${why}; pass {"force":true} to use it anyway`)
  }

  const snapshot: Dom['snapshot'] = async (options = {}) => {
    const { max } = options
    if (max !== undefined && !(Number.isInteger(max) && max > 0)) throw new Error('max is a positive whole number')
    let found = collect()
    if (options.viewport) found = found.filter((f) => onScreen(f.el))
    const truncated = max !== undefined && found.length > max
    const elements = takeRefs(truncated ? found.slice(0, max) : found, options.firstRef)
    return {
      url: String(win.location.href),
      title: String(doc.title || ''),
      elements,
      ...(truncated ? { truncated } : {}),
    }
  }

  const press: Dom['press'] = async (target, options = {}) => {
    const found = resolve(target, (f) => f.info.kind === 'button', options.index, options.force)
    refuseBlocked(found, options.force)
    if (found.info.disabled && !options.force)
      throw new Error(`${describe(found.info)} is disabled; pass {"force":true} to press it anyway`)
    const element = withRef(found)
    click(found.el)
    const settled = await settle()
    return { element, settled }
  }

  const fill: Dom['fill'] = async (target, value, options = {}) => {
    const found = resolve(target, (f) => f.info.kind === 'input', options.index, options.force)
    if (found.info.kind !== 'input')
      throw new Error(`${describe(found.info)} is not an input; webview.press it instead`)
    refuseBlocked(found, options.force)
    if (found.info.editable === false) throw new Error(`${describe(found.info)} is not editable`)
    let text = String(value)
    const el = found.el
    if (el.tagName === 'SELECT') {
      const choices = Array.from(el.options as ArrayLike<any>) // oxlint-disable-line no-explicit-any
      const pick =
        choices.find((o) => String(o.value) === text) ||
        choices.find((o) => norm(o.label || o.textContent) === text)
      if (!pick)
        throw new Error(
          `${JSON.stringify(text)} is not an option of ${describe(found.info)}. Options: ${choices.map((o) => `${JSON.stringify(String(o.value))} (${JSON.stringify(norm(o.label || o.textContent))})`).join(', ')}`,
        )
      text = String(pick.value)
    }
    const secret = isSecretField(el, found.info.label)
    if (typeof el.focus === 'function') el.focus()
    setValue(el, text)
    const isSelect = el.tagName === 'SELECT'
    if (!isSelect) el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    else el.dispatchEvent(new win.Event('input', { bubbles: true }))
    el.dispatchEvent(new win.Event('change', { bubbles: true }))
    if (options.submit) {
      const key = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }
      const down = new win.KeyboardEvent('keydown', key)
      el.dispatchEvent(down)
      el.dispatchEvent(new win.KeyboardEvent('keyup', key))
      if (!down.defaultPrevented && el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit()
    }
    const settled = await settle()
    const after = collect(options.force).find((f) => f.el === el)
    return { filled: secret ? '[redacted]' : text, element: withRef(after || found), settled }
  }

  const scroll: Dom['scroll'] = async (target, options = {}) => {
    const dx = Number(options.dx ?? 0)
    const dy = Number(options.dy ?? 0)
    if (!(dx || dy)) throw new Error('scroll takes {dy} and/or {dx} in pixels')
    const found = target == null ? undefined : resolve(target, () => false, options.index)
    const view = found ? found.el : win
    if (typeof view.scrollBy === 'function') view.scrollBy(dx, dy)
    else {
      view.scrollLeft += dx
      view.scrollTop += dy
    }
    const settled = await settle()
    return {
      ...(found ? { element: withRef(found) } : {}),
      scrollX: Math.round((found ? view.scrollLeft : win.scrollX) || 0),
      scrollY: Math.round((found ? view.scrollTop : win.scrollY) || 0),
      settled,
    }
  }

  const waitFor: Dom['waitFor'] = async (target, options = {}) => {
    const timeout = options.timeoutMs ?? 5000
    const t0 = Date.now()
    for (;;) {
      const present = match(collect(), target).length > 0
      if (present !== !!options.gone) break
      if (Date.now() - t0 >= timeout) {
        const found = collect()
        throw new Error(
          options.gone
            ? `${showTarget(target)} is still on the page after ${timeout} ms. On the page: ${summary(found)}`
            : `Timed out after ${timeout} ms waiting for ${showTarget(target)}. On the page: ${summary(found)}`,
        )
      }
      await sleep(50)
    }
    const settled = await settle()
    return { found: !options.gone, waitedMs: Date.now() - t0, settled }
  }

  return { snapshot, press, fill, scroll, waitFor }
}

export type DomOp = keyof Dom

/** One call as data, the way the webview.* tools send it. */
export function runOp(
  dom: Dom,
  call: { op: DomOp; target?: DomTarget; text?: string; options?: Record<string, unknown> },
): Promise<unknown> {
  const { op, target, text, options = {} } = call
  if (op === 'snapshot') return dom.snapshot(options)
  if (op === 'press') return dom.press(target as DomTarget, options)
  if (op === 'fill') return dom.fill(target as DomTarget, String(text), options)
  if (op === 'scroll') return dom.scroll(target, options)
  if (op === 'waitFor') return dom.waitFor(target as DomTarget, options)
  return Promise.reject(new Error(`Unknown operation ${String(op)}`))
}
