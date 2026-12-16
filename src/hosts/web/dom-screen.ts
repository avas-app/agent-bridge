// Translates react-dom host elements into the React Native shaped props the
// screen tools read: data-testid, aria-*, labels, onClick and form fields.
import { computeAccessibleName, getRole } from 'dom-accessibility-api'

import { type Fiber, HOST_COMPONENT } from '../../core/find-text-core'
import type { ScreenAdapter } from '../../core/host'
import { isSecretField } from '../../shared/secret-field'

type Props = Record<string, unknown>
type Handler = (...args: unknown[]) => unknown

const PRESS_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'checkbox', 'switch', 'radio', 'option'])
const PRESS_INPUTS = new Set(['checkbox', 'radio', 'submit', 'button', 'reset', 'image'])
const NOT_TEXT = new Set([...PRESS_INPUTS, 'file', 'color', 'range', 'hidden'])
const TOGGLES = new Set(['checkbox', 'radio', 'switch'])

// One function per element: handler identity is how the tools tell one control from two.
const handlers = new WeakMap<object, Record<string, Handler>>()
function stable(node: object, key: string, make: () => Handler): Handler {
  let own = handlers.get(node)
  if (!own) handlers.set(node, (own = {}))
  return (own[key] ??= make())
}

const viewOf = (node: Element) => node.ownerDocument.defaultView as unknown as Window & typeof globalThis

function fire(node: Element, type: string) {
  node.dispatchEvent(new (viewOf(node).Event)(type, { bubbles: true, cancelable: true }))
}

// React tracks the value it last set, so only the native setter makes onChange see a change.
function write(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, text: string) {
  const view = viewOf(node)
  const proto =
    node.tagName === 'TEXTAREA'
      ? view.HTMLTextAreaElement.prototype
      : node.tagName === 'SELECT'
        ? view.HTMLSelectElement.prototype
        : view.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(node, text)
  fire(node, node.tagName === 'SELECT' ? 'change' : 'input')
}

const isField = (node: unknown): node is HTMLInputElement | HTMLTextAreaElement =>
  !!node && typeof node === 'object' && /^(INPUT|TEXTAREA)$/.test((node as Element).tagName ?? '') &&
  !NOT_TEXT.has((node as HTMLInputElement).type)

// Like the webview adapter: a password or code never leaves the page, only whether it is set.
const shown = (field: HTMLInputElement | HTMLTextAreaElement) =>
  isSecretField(field, nameOf(field)) && field.value ? '[hidden]' : field.value

function submit(node: HTMLInputElement | HTMLTextAreaElement) {
  const form = node.form
  if (form && typeof form.requestSubmit === 'function') return form.requestSubmit()
  const view = viewOf(node)
  for (const type of ['keydown', 'keypress', 'keyup'])
    node.dispatchEvent(new view.KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
}

const nameOf = (node: Element): string | undefined => computeAccessibleName(node).trim() || undefined

const flag = (v: unknown) => v === true || v === 'true'

const ROLE_TAGS = /^(button|summary|a|select|input)$/

// Only controls get a role of their own; getRole has none for some input types.
const implicitRole = (node: Element, tag: string): string | undefined =>
  ROLE_TAGS.test(tag) && !node.hasAttribute('role') ? (getRole(node) ?? undefined) : undefined

// A react-native-web composite already carries onPress: its host div must not add a second control.
const underPress = (fiber: Fiber) => {
  for (let up = fiber.return; up && up.tag !== HOST_COMPONENT; up = up.return)
    if (typeof (up.memoizedProps as Props | null)?.onPress === 'function') return true
  return false
}

function toProps(fiber: Fiber, node: HTMLElement, p: Props): Props | undefined {
  const tag = fiber.type as string
  const type = (node as HTMLInputElement).type
  const out: Props = { ...p }
  let changed = false
  const set = (key: string, value: unknown) => {
    out[key] = value
    changed = true
  }

  if (typeof p['data-testid'] === 'string' && out.testID === undefined) set('testID', p['data-testid'])

  const role = (p.accessibilityRole ?? p.role ?? implicitRole(node, tag)) as string | undefined
  if (role && p.accessibilityRole === undefined && p.role === undefined) set('accessibilityRole', role)

  const named = typeof p['aria-labelledby'] === 'string' || /^(input|textarea|select)$/.test(tag)
  let label = typeof p['aria-label'] === 'string' || !named ? undefined : nameOf(node)
  if (label === node.getAttribute('placeholder')) label = undefined
  if (label && out.accessibilityLabel === undefined) set('accessibilityLabel', label)

  if (flag(p['aria-hidden'])) set('aria-hidden', true)
  if (p.hidden != null && p.hidden !== false) set('style', [p.style, { display: 'none' }])

  const disabled = p.disabled === true || flag(p['aria-disabled'])
  const checkable = tag === 'input' && (type === 'checkbox' || type === 'radio')
  const ariaChecked = p['aria-checked']
  const checked = checkable
    ? (node as HTMLInputElement).checked
    : ariaChecked === 'mixed'
      ? 'mixed'
      : ariaChecked === undefined
        ? undefined
        : flag(ariaChecked)
  const state: Props = {}
  if (disabled) state.disabled = true
  if (checked !== undefined) state.checked = checked
  if (p['aria-selected'] !== undefined) state.selected = flag(p['aria-selected'])
  if (p['aria-expanded'] !== undefined) state.expanded = flag(p['aria-expanded'])
  if (Object.keys(state).length && out.accessibilityState === undefined) set('accessibilityState', state)

  if (typeof out.onPress !== 'function' && !underPress(fiber)) {
    const pressable =
      PRESS_ROLES.has(role ?? '') ||
      tag === 'button' ||
      tag === 'summary' ||
      (tag === 'a' && 'href' in p) ||
      (tag === 'input' && PRESS_INPUTS.has(type)) ||
      typeof p.onClick === 'function'
    if (pressable) set('onPress', stable(node, 'press', () => () => node.click()))
  }

  if (isField(node) || tag === 'textarea') {
    const field = node as HTMLInputElement
    set('value', shown(field))
    set('onChangeText', stable(node, 'text', () => (text) => write(field, String(text))))
    set('onSubmitEditing', stable(node, 'submit', () => () => submit(field)))
    set('onFocus', stable(node, 'focus', () => () => field.focus()))
    set('onBlur', stable(node, 'blur', () => () => field.blur()))
    // The tools would call the app's onChange with a fake event; onChangeText sends a real one.
    delete out.onChange
    if (field.readOnly || field.disabled) set('editable', false)
  } else if (tag === 'select') {
    const select = node as HTMLSelectElement
    set('value', select.value)
    set('values', Array.from(select.options, (o) => o.value))
    set('onValueChange', stable(node, 'value', () => (v) => write(select, String(v))))
    delete out.onChange
  } else if (checkable || TOGGLES.has(role ?? '')) {
    const now = () => (checkable ? (node as HTMLInputElement).checked : flag(node.getAttribute('aria-checked')))
    set('value', now())
    set('onValueChange', stable(node, 'toggle', () => (v) => v !== now() && node.click()))
  }
  return changed ? out : undefined
}

export const domScreen: ScreenAdapter = {
  props(fiber) {
    if (fiber.tag !== HOST_COMPONENT || typeof fiber.type !== 'string') return undefined
    const node = fiber.stateNode as HTMLElement | null
    const p = fiber.memoizedProps as Props | null
    if (!node || !p || typeof p !== 'object' || typeof node.closest !== 'function') return undefined
    return toProps(fiber, node, p)
  },
  setText(fiber, text) {
    const node = fiber.stateNode
    if (!isField(node)) return undefined
    write(node, text)
    return true
  },
  readText(fiber) {
    const node = fiber.stateNode
    return isField(node) ? shown(node) : undefined
  },
}
