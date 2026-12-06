import Foundation

/// A point in window points.
public struct ScreenPoint: Sendable, Equatable {
    public var x, y: Double
    public init(x: Double, y: Double) { (self.x, self.y) = (x, y) }
}

/// Real touches for `screen.swipe`, `screen.pan` and taps on views that only have a recognizer.
@MainActor
public protocol TouchSynthesizing: AnyObject {
    /// The area touches can land in.
    var bounds: ScreenRect { get }
    func tap(at point: ScreenPoint) async throws
    /// One finger down at the first point, along the rest, up at the last. Without `fling` it rests
    /// before it lifts, so a scroll view stops where the finger did.
    func drag(along path: [ScreenPoint], durationMs: Int, fling: Bool) async throws
}
