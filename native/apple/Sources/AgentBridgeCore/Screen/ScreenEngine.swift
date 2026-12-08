import Foundation

public struct ScrollMetrics: Sendable, Equatable {
    /// Points scrolled along the scroll axis.
    public var offset: Double
    public var max: Double
    /// How much of the content shows at once.
    public var page: Double
    public init(offset: Double, max: Double, page: Double) {
        (self.offset, self.max, self.page) = (offset, max, page)
    }
}

public struct FillOptions: Sendable {
    public var submit: Bool
    /// One character at a time.
    public var type: Bool
    public init(submit: Bool = false, type: Bool = false) { (self.submit, self.type) = (submit, type) }
}

public struct FillOutcome: Sendable {
    public var filled: String
    public var warning: String?
    public init(filled: String, warning: String? = nil) { (self.filled, self.warning) = (filled, warning) }
}

/// One element as an engine found it, with what can be done to it.
@MainActor
public protocol ScreenNode: AnyObject {
    /// Settable so two engines' reports of one control can be merged.
    var element: ScreenElement { get set }
    var onScreen: Bool { get }
    /// Behind another screen, or hidden: the user can't reach it.
    var isHidden: Bool { get }
    /// Stable for the same native object across collects.
    var identity: ObjectIdentifier { get }
    var canPress: Bool { get }
    var canFill: Bool { get }
    /// A UIKit cell that SwiftUI draws a row in: its content is the other engine's.
    var isSwiftUIWrapper: Bool { get }
    /// The nearest enclosing scrollable, or the element itself when it is one.
    var scroller: (any ScreenScroller)? { get }
    func isInside(_ other: any ScreenNode) -> Bool
    /// Whether a touch at the centre of the element would land on it, not on something above it.
    func receivesTouch() -> Bool
    /// Returns how the press was delivered when it was not the element's own handler.
    func press(action: String?) throws -> String?
    func fill(_ text: String, options: FillOptions) async throws -> FillOutcome
}

@MainActor
public extension ScreenNode {
    func receivesTouch() -> Bool { true }
    var isSwiftUIWrapper: Bool { false }
}

@MainActor
public protocol ScreenScroller: AnyObject {
    var identity: ObjectIdentifier { get }
    var isHidden: Bool { get }
    /// On-screen area, to pick the main scrollable.
    var visibleArea: Double { get }
    var parent: (any ScreenScroller)? { get }
    var metrics: ScrollMetrics { get }
    func scroll(to offset: Double)
    func scrollToEnd()
    /// Brings a node inside this scrollable into view.
    func reveal(_ node: any ScreenNode)
}

public struct ScreenCollection {
    public var nodes: [any ScreenNode]
    public var scrollers: [any ScreenScroller]
    public init(nodes: [any ScreenNode], scrollers: [any ScreenScroller]) {
        (self.nodes, self.scrollers) = (nodes, scrollers)
    }
}

/// A source of screen elements: one per UI toolkit.
@MainActor
public protocol ScreenEngine: AnyObject {
    /// In tree order.
    func collect() throws -> ScreenCollection
    /// Waits for the UI to catch up with an action.
    func settle() async
}
