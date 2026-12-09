// Translates NitroUI's host elements into the React Native shaped props the
// screen tools read. Shapes follow nitro-ui-renderer 0.3.
import { type Fiber, HOST_COMPONENT } from '../runtime/find-text-core'
import type { ScreenAdapter } from '../runtime/host'
import { firstHost } from '../runtime/screen/elements'
import { type NativeGestures, type ScrollState, PACKAGE } from './native'

export const SCROLL_UNSUPPORTED = `Scrolling is not supported on NitroUI yet; install ${PACKAGE} or use agent-device`

const OFFSCREEN_FIBER = 22
// GestureRecognizerState in nitro-ui-renderer.
const BEGAN = 1
const ENDED = 3

type Recognizer = {
  isEnabled?: boolean
  state?: number
  numberOfTapsRequired?: number
  minimumPressDuration?: number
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
// NitroUI's usual button: a long press that begins on touch down and taps when it ends.
const touchDownOf = (fiber: Fiber) =>
  recognizersOf(fiber).find((r) => isLongPress(r) && r.minimumPressDuration === 0)

/** The host children of a host fiber, looking through composites. */
function childHosts(fiber: Fiber, out: Fiber[] = []): Fiber[] {
  for (let f = fiber.child; f; f = f.sibling) {
    if (f.tag === HOST_COMPONENT) out.push(f)
    else childHosts(f, out)
  }
  return out
}

type NativeView = { opacity?: number; isUserInteractionEnabled?: boolean }

const nativeOf = (fiber: Fiber) => fiber.stateNode as NativeView | null

const hostAbove = (fiber: Fiber) => {
  let up = fiber.return
  while (up && up.tag !== HOST_COMPONENT) up = up.return
  return up
}

/** Whether a native navigator leaves a screen out of sight, or in sight under a modal. */
function navigationState(fiber: Fiber): 'hidden' | 'covered' | undefined {
  if (fiber.type !== 'NavigationScreen') return undefined
  const up = hostAbove(fiber)
  if (!up) return undefined
  // Native navigators keep the other screens mounted; detached views still report a frame.
  const screens = childHosts(up).filter((h) => h.type === 'NavigationScreen')
  const at = screens.findIndex((h) => h.stateNode === fiber.stateNode)
  const last = screens.length - 1
  const props = propsOf(up)
  let shown = true
  if (up.type === 'NavigationTabs') shown = at === props?.selectedIndex
  else if (up.type === 'NavigationStack') {
    let base = last
    while (base > 0 && propsOf(screens[base] as Fiber)?.presentation === 'modal') base--
    if (at >= base) return at < last ? 'covered' : undefined
    shown = false
  } else if (up.type === 'NavigationSplit') {
    // The placeholder, the inspector, the sidebar's route, then the details.
    const collapsed =
      props?.collapsed === true || (up.stateNode as { isCollapsed?: boolean } | null)?.isCollapsed === true
    const detail = last > 2
    if (at === 0) shown = !collapsed && !detail
    else if (at === 1) shown = props?.inspectorVisible === true
    else if (at === 2) shown = !collapsed || !detail
    else shown = at === last
  }
  return shown ? undefined : 'hidden'
}

// setHidden() has no getter, so a view hidden through its ref still reads as shown.
function isHidden(fiber: Fiber): boolean {
  if ((propsOf(fiber)?.style as { opacity?: unknown } | undefined)?.opacity === 0) return true
  if (nativeOf(fiber)?.opacity === 0) return true
  // Suspense and Activity hide with setHidden() and leave the props alone.
  for (let up = fiber.return; up && up.tag !== HOST_COMPONENT; up = up.return)
    if (up.tag === OFFSCREEN_FIBER && (up as { memoizedState?: unknown }).memoizedState) return true
  return navigationState(fiber) === 'hidden'
}

/** Whether a touch cannot reach a view: it or an ancestor takes none, or a modal covers it. */
function isUntouchable(fiber: Fiber): boolean {
  for (let f: Fiber | null = fiber; f; f = f.return) {
    if (f.tag !== HOST_COMPONENT) continue
    if (propsOf(f)?.isUserInteractionEnabled === false) return true
    if (nativeOf(f)?.isUserInteractionEnabled === false) return true
    if (navigationState(f) === 'covered') return true
  }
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

function hold(recognizer: Recognizer, view: unknown) {
  checkBegins(recognizer, view)
  for (const state of [BEGAN, ENDED])
    inState(recognizer, state, () => recognizer.onLongPress?.(recognizer, view))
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
      const tap = tapOf(made.fiber)
      if (tap) {
        checkBegins(tap, view)
        return inState(tap, ENDED, () => tap.onTap?.(tap, view))
      }
      const touchDown = touchDownOf(made.fiber)
      if (!touchDown) throw new Error('This view only has a long press; pass {"long":true}')
      hold(touchDown, view)
    },
    onLongPress() {
      hold(longPressOf(made.fiber) as Recognizer, view)
    },
    onChangeText(proposedText) {
      const input = view as NativeInput
      // The TextInput component keeps these; the host under it gets neither.
      const { onBeforeTextChange, onTextChanged } = (propsOf(made.fiber.return) ?? {}) as InputHandlers
      const before = input.text
      const accepted = onBeforeTextChange
        ? onBeforeTextChange({ text: before, proposedText })
        : proposedText
      if (accepted === before && proposedText !== before)
        throw new Error('onBeforeTextChange rejected the edit, so the text is unchanged')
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
  const off = isUntouchable(fiber)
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

type Frame = { x: number; y: number; width: number; height: number }

/** Where a ScrollView sits, to find its native scroll view from a window point. */
function probes(frame: Frame): { x: number; y: number }[] {
  const inset = Math.min(8, frame.width / 4, frame.height / 4)
  const { x, y, width, height } = frame
  return [
    { x: x + width / 2, y: y + height / 2 },
    { x: x + inset, y: y + inset },
    { x: x + width - inset, y: y + height - inset },
  ]
}

const scrollers = new WeakMap<object, object>()

// What a scroll method needs: the native scroll view whose size is the view's own, not a list inside it.
function scrollerFor(view: { getFrameInWindow: () => Frame }, native: NativeGestures) {
  let scroller = scrollers.get(view)
  if (scroller) return scroller
  const aim = () => {
    const frame = view.getFrameInWindow()
    let first: { x: number; y: number; state: ScrollState } | undefined
    let error: unknown
    for (const point of probes(frame)) {
      try {
        const state = native.scrollState(point.x, point.y)
        const match = { ...point, state }
        if (Math.abs(state.width - frame.width) < 1 && Math.abs(state.height - frame.height) < 1) return match
        first ??= match
      } catch (e) {
        error ??= e
      }
    }
    if (first) return first
    throw error
  }
  scroller = {
    scrollTo({ x = 0, y = 0, animated = false }: { x?: number; y?: number; animated?: boolean }) {
      const { x: px, y: py } = aim()
      native.scrollTo(px, py, x, y, animated)
    },
  }
  scrollers.set(view, scroller)
  return scroller
}

/** The screen adapter; it scrolls through the native module when the app has one. */
export function createNitroScreen(native: () => NativeGestures | null): ScreenAdapter {
  return {
    ...nitroScreen,
    get scrollError() {
      return native() ? undefined : SCROLL_UNSUPPORTED
    },
    instance(fiber) {
      if (fiber.tag !== HOST_COMPONENT || fiber.type !== 'ScrollView') return undefined
      const module = native()
      const view = fiber.stateNode as { getFrameInWindow?: () => Frame } | null
      if (!module || !view?.getFrameInWindow) return null
      return scrollerFor(view as { getFrameInWindow: () => Frame }, module)
    },
  }
}

const nitroScreen: ScreenAdapter = {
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
  readText: (fiber) => (fiber.type === 'TextInput' ? (fiber.stateNode as NativeInput).text : undefined),
  text(fiber) {
    if (fiber.type !== 'Text') return undefined
    const props = propsOf(fiber)
    const content = props?.children ?? props?.text
    if (Array.isArray(content)) return content.join('') || null
    return typeof content === 'string' || typeof content === 'number' ? String(content) : null
  },
}
