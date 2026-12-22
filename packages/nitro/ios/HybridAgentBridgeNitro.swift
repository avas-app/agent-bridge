internal import NitroModules

#if DEBUG
internal import UIKit

// Looked for in the app binary to prove a release build has none of this.
private let marker = "AGENT_BRIDGE_NITRO_NATIVE"

// Front to back. `windows` is back to front and the sort is stable, so equal levels keep their order.
private func visibleWindows() -> [UIWindow] {
  UIApplication.shared.connectedScenes
    .compactMap { $0 as? UIWindowScene }
    .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
    .flatMap { $0.windows }
    .filter { !$0.isHidden }
    .sorted { $0.windowLevel < $1.windowLevel }
    .reversed()
}

// Points come in the scene's coordinates; a window may not start at its origin.
private func local(_ point: CGPoint, in window: UIWindow) -> CGPoint {
  window.windowScene.map { window.convert(point, from: $0.coordinateSpace) } ?? point
}

// The window a touch at the point goes to; the keyboard's windows cover the whole screen.
private func windowAt(_ point: CGPoint) -> UIWindow? {
  visibleWindows().first {
    !String(describing: type(of: $0)).contains("Keyboard") && $0.hitTest(local(point, in: $0), with: nil) != nil
  }
}

private func scrollViewAt(_ point: CGPoint) -> UIScrollView? {
  for window in visibleWindows() {
    var view = window.hitTest(local(point, in: window), with: nil)
    while let current = view {
      // A text view is a scroll view too, but a user scrolls the page behind it.
      if let scroll = current as? UIScrollView, !(current is UITextView) { return scroll }
      view = current.superview
    }
  }
  return nil
}

private func stateOf(_ scroll: UIScrollView) -> ScrollState {
  let inset = scroll.adjustedContentInset
  let bounds = scroll.bounds.size
  return ScrollState(
    offsetX: Double(scroll.contentOffset.x + inset.left),
    offsetY: Double(scroll.contentOffset.y + inset.top),
    maxX: Double(max(0, scroll.contentSize.width + inset.left + inset.right - bounds.width)),
    maxY: Double(max(0, scroll.contentSize.height + inset.top + inset.bottom - bounds.height)),
    width: Double(bounds.width),
    height: Double(bounds.height)
  )
}

private func require(_ point: CGPoint) throws -> UIScrollView {
  guard let scroll = scrollViewAt(point) else {
    throw RuntimeError("No scroll view at (\(point.x), \(point.y)) [\(marker)]")
  }
  return scroll
}
#endif

final class HybridAgentBridgeNitro: HybridAgentBridgeNitroSpec {
  #if DEBUG
  static var enabled: Bool { true }

  static func scrollState(x: Double, y: Double) throws -> ScrollState {
    stateOf(try require(CGPoint(x: x, y: y)))
  }

  static func scrollTo(x: Double, y: Double, offsetX: Double, offsetY: Double, animated: Bool) throws -> ScrollState {
    let scroll = try require(CGPoint(x: x, y: y))
    let inset = scroll.adjustedContentInset
    let state = stateOf(scroll)
    let target = CGPoint(
      x: min(max(0, offsetX), state.maxX) - Double(inset.left),
      y: min(max(0, offsetY), state.maxY) - Double(inset.top)
    )
    scroll.setContentOffset(target, animated: animated)
    return stateOf(scroll)
  }

  static func swipe(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double, steps: Double) throws -> any Promise<Bool> {
    let from = CGPoint(x: fromX, y: fromY)
    let promise: any Promise<Bool> = .pending()
    let count = max(1, Int(steps))
    guard let window = windowAt(from) else { throw RuntimeError("No window at (\(fromX), \(fromY)) [\(marker)]") }
    guard !TouchDriver.busy else { throw RuntimeError("Another drag is still running; wait for it to finish [\(marker)]") }
    let sent = TouchDriver.swipe(
      in: window, from: local(from, in: window), to: local(CGPoint(x: toX, y: toY), in: window), duration: durationMs / 1000, steps: count
    ) { promise.resolve(result: true) }
    if sent { return promise }

    // Without the private touch API, step the scroll view under the start point; there is no fling.
    let scroll = try require(from)
    let state = stateOf(scroll)
    let inset = scroll.adjustedContentInset
    let target = CGPoint(
      x: min(max(0, state.offsetX + fromX - toX), state.maxX) - Double(inset.left),
      y: min(max(0, state.offsetY + fromY - toY), state.maxY) - Double(inset.top)
    )
    let start = scroll.contentOffset
    let interval = max(0.005, durationMs / 1000 / Double(count))
    // One offset write per step, so scrollViewDidScroll sees the drag as it goes.
    for i in 1...count {
      DispatchQueue.main.asyncAfter(deadline: .now() + interval * Double(i)) {
        let t = CGFloat(i) / CGFloat(count)
        scroll.contentOffset = CGPoint(
          x: start.x + (target.x - start.x) * t,
          y: start.y + (target.y - start.y) * t
        )
        if i == count { promise.resolve(result: false) }
      }
    }
    return promise
  }
  #else
  static var enabled: Bool { false }

  static func scrollState(x: Double, y: Double) throws -> ScrollState {
    throw RuntimeError("Not available in release builds")
  }

  static func scrollTo(x: Double, y: Double, offsetX: Double, offsetY: Double, animated: Bool) throws -> ScrollState {
    throw RuntimeError("Not available in release builds")
  }

  static func swipe(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double, steps: Double) throws -> any Promise<Bool> {
    throw RuntimeError("Not available in release builds")
  }
  #endif
}
