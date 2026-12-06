internal import NitroModules

#if DEBUG
internal import UIKit

// Looked for in the app binary to prove a release build has none of this.
private let marker = "AGENT_BRIDGE_NITRO_NATIVE"

private func scrollViewAt(_ point: CGPoint) -> UIScrollView? {
  let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
  let windows = scenes.flatMap { $0.windows }.sorted { $0.windowLevel > $1.windowLevel }
  for window in windows where !window.isHidden {
    var view = window.hitTest(window.convert(point, from: nil), with: nil)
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

  // Without synthesized touches, a swipe over a scroll view moves it the way the finger would.
  static func swipe(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double, steps: Double) throws -> any Promise<Void> {
    let scroll = try require(CGPoint(x: fromX, y: fromY))
    let state = stateOf(scroll)
    let inset = scroll.adjustedContentInset
    let target = CGPoint(
      x: min(max(0, state.offsetX + fromX - toX), state.maxX) - Double(inset.left),
      y: min(max(0, state.offsetY + fromY - toY), state.maxY) - Double(inset.top)
    )
    let promise: any Promise<Void> = .pending()
    UIView.animate(
      withDuration: max(0.05, durationMs / 1000),
      delay: 0,
      options: [.curveLinear, .allowUserInteraction, .beginFromCurrentState],
      animations: { scroll.contentOffset = target },
      completion: { _ in promise.resolve() }
    )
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

  static func swipe(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double, steps: Double) throws -> any Promise<Void> {
    throw RuntimeError("Not available in release builds")
  }
  #endif
}
