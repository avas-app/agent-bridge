// Translates NitroUI's host elements into the React Native shaped props the
// screen tools read. Shapes follow nitro-ui-renderer 0.3.
import { type Fiber, HOST_COMPONENT } from '../runtime/find-text-core'
import type { ScreenAdapter } from '../runtime/host'
import { firstHost } from '../runtime/screen/elements'

export const SCROLL_UNSUPPORTED = 'Scrolling is not supported on NitroUI yet; use agent-device'

const OFFSCREEN_FIBER = 22
// GestureRecognizerState in nitro-ui-renderer.
const BEGAN = 1
const ENDED = 3

type Recognizer = {
  isEnabled?: boolean
  state?: number
  numberOfTapsRequired?: number
  gestureRecognizerShouldBegin?: (recognizer: unknown, view: unknown) => boolean
  onTap?: (recognizer: unknown, view: unknown) => void
  onLongPress?: (recognizer: unknown, view: unknown) => void
}

type TextChange = { text: string }

type InputHandlers = {
  onBeforeTextChange?: (edit: { text: string; proposedText: string }) => string
  onTextChanged?: (change: TextChange) => void
}

type NativeInput = { text: string; setText: (text: string) => void }

type Props = Record<string, unknown>

const propsOf = (fiber: Fiber | null) =>
  fiber?.memoizedProps && typeof fiber.memoizedProps === 'object'
    ? (fiber.memoizedProps as Props)
    : null

const recognizersOf = (fiber: Fiber) =>
  (propsOf(fiber)?.gestureRecognizers as Recognizer[] | undefined) ?? []

const isTap = (r: Recognizer) => typeof r.onTap === 'function'
const isLongPress = (r: Recognizer) => typeof r.onLongPress === 'function'

// A single tap over a double tap, when a view has both.
const tapOf = (fiber: Fiber) => {
  const taps = recognizersOf(fiber).filter(isTap)
  return taps.find((r) => (r.numberOfTapsRequired ?? 1) <= 1) ?? taps[0]
}
const longPressOf = (fiber: Fiber) => recognizersOf(fiber).find(isLongPress)

/** The host children of a host fiber, looking through composites. */
function childHosts(fiber: Fiber, out: Fiber[] = []): Fiber[] {
  for (let f = fiber.child; f; f = f.sibling) {
    if (f.tag === HOST_COMPONENT) out.push(f)
    else childHosts(f, out)
  }
  return out
}

function isHidden(fiber: Fiber): boolean {
  if ((propsOf(fiber)?.style as { opacity?: unknown } | undefined)?.opacity === 0) return true
  let up = fiber.return
  // Suspense and Activity hide with setHidden() and leave the props alone.
  for (; up && up.tag !== HOST_COMPONENT; up = up.return)
    if (up.tag === OFFSCREEN_FIBER && (up as { memoizedState?: unknown }).memoizedState) return true
  if (fiber.type !== 'NavigationScreen' || !up) return false
  // Native navigators keep the other screens mounted; detached views still report a frame.
  const screens = childHosts(up).filter((h) => h.type === 'NavigationScreen')
  const at = screens.findIndex((h) => h.stateNode === fiber.stateNode)
  if (up.type === 'NavigationTabs') return at !== propsOf(up)?.selectedIndex
  if (up.type === 'NavigationStack') return at !== screens.length - 1
  return false
}

// `state` is a native getter, and handlers read it from their own recognizer as
// often as from the argument, so it is shadowed on the object itself.
function inState(recognizer: Recognizer, state: number, call: () => void) {
  const own = Object.getOwnPropertyDescriptor(recognizer, 'state')
  Object.defineProperty(recognizer, 'state', { configurable: true, get: () => state })
  try {
    call()
  } finally {
    if (own) Object.defineProperty(recognizer, 'state', own)
    else delete recognizer.state
  }
}

function checkBegins(recognizer: Recognizer, view: unknown) {
  if (recognizer.gestureRecognizerShouldBegin?.(recognizer, view) === false)
    throw new Error("The gesture's gestureRecognizerShouldBegin returned false, so a touch would not fire it")
}

type Handlers = {
  fiber: Fiber
  onPress: () => void
  onLongPress: () => void
  onChangeText: (text: string) => void
  onSubmitEditing: () => never
}

// Per native view, so the functions stay the same across renders.
const handlers = new WeakMap<object, Handlers>()

function handlersFor(fiber: Fiber): Handlers {
  const view = fiber.stateNode as object
  let entry = handlers.get(view)
  if (entry) {
    entry.fiber = fiber
    return entry
  }
  const made: Handlers = {
    fiber,
    onPress() {
      const recognizer = tapOf(made.fiber)
      if (!recognizer) throw new Error('This view only has a long press; pass {"long":true}')
      checkBegins(recognizer, view)
      recognizer.onTap?.(recognizer, view)
    },
    onLongPress() {
      const recognizer = longPressOf(made.fiber) as Recognizer
      checkBegins(recognizer, view)
      for (const state of [BEGAN, ENDED])
        inState(recognizer, state, () => recognizer.onLongPress?.(recognizer, view))
    },
    onChangeText(proposedText) {
      const input = view as NativeInput
      // The TextInput component keeps these; the host under it gets neither.
      const { onBeforeTextChange, onTextChanged } = (propsOf(made.fiber.return) ?? {}) as InputHandlers
      const before = input.text
      const accepted = onBeforeTextChange
        ? onBeforeTextChange({ text: before, proposedText })
        : proposedText
      if (accepted === before) return
      input.setText(accepted)
      // setText emits no native edit event.
      onTextChanged?.({ text: accepted })
    },
    onSubmitEditing() {
      throw new Error('The text was filled, but NitroUI inputs have no submit event: press the button that submits')
    },
  }
  handlers.set(view, made)
  return made
}

function hostProps(fiber: Fiber, props: Props): Props | undefined {
  const hidden = isHidden(fiber)
  const input = fiber.type === 'TextInput'
  const tap = tapOf(fiber)
  const long = longPressOf(fiber)
  if (!hidden && !input && !tap && !long) return undefined
  const out: Props = { ...props }
  if (hidden) out['aria-hidden'] = true
  if (!input && !tap && !long) return out
  const own = handlersFor(fiber)
  const off = props.isUserInteractionEnabled === false
  if (input) {
    out.value = (fiber.stateNode as NativeInput).text
    out.onChangeText = own.onChangeText
    out.onSubmitEditing = own.onSubmitEditing
    if (off) out.editable = false
  }
  if (tap || long) {
    // A long press alone still makes the view a button, so it is listed.
    out.onPress = own.onPress
    if (long) out.onLongPress = own.onLongPress
    if (off || (tap ?? long)?.isEnabled === false) out.disabled = true
  }
  return out
}

export const nitroScreen: ScreenAdapter = {
  props(fiber) {
    const props = propsOf(fiber)
    if (!props) return undefined
    if (fiber.tag === HOST_COMPONENT) return hostProps(fiber, props)
    // TextInput's initial text would otherwise read as the input's value.
    if ('defaultValue' in props && firstHost(fiber)?.type === 'TextInput') {
      const { defaultValue: _, ...rest } = props
      return rest
    }
    return undefined
  },
  text(fiber) {
    if (fiber.type !== 'Text') return undefined
    const props = propsOf(fiber)
    const content = props?.children ?? props?.text
    if (Array.isArray(content)) return content.join('') || null
    return typeof content === 'string' || typeof content === 'number' ? String(content) : null
  },
  scrollError: SCROLL_UNSUPPORTED,
}
