#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import UIKit

@MainActor
final class SwiftUINode: ScreenNode {
    let object: NSObject
    let host: UIView
    var element: ScreenElement
    var order = 0
    let isHidden: Bool
    let onScreen: Bool
    private let traits: UIAccessibilityTraits

    /// A node needs a position in the window; one without is not on screen at all.
    init?(_ object: NSObject, host: UIView, hidden: Bool) {
        guard let window = host.window else { return nil }
        let frame = window.convert(object.accessibilityFrame, from: window.screen.coordinateSpace)
        guard !frame.isNull, !frame.isInfinite, frame.width > 0 || frame.height > 0 else { return nil }
        self.object = object
        self.host = host
        let traits = object.accessibilityTraits
        self.traits = traits
        isHidden = hidden
        var shown = frame.intersection(window.bounds).intersection(host.convert(host.bounds, to: window))
        // Content under a navigation bar or past a scroll view's edge is clipped away.
        for case let scroll as UIScrollView in sequence(first: host, next: \.superview) {
            shown = shown.intersection(scroll.convert(scroll.bounds.inset(by: scroll.adjustedContentInset), to: nil))
        }
        // A sliver at an edge is not enough; a tall row partly scrolled away still is.
        let enough = !shown.isNull && shown.width > 0 && shown.height > 0
            && shown.width >= min(frame.width / 2, 44) && shown.height >= min(frame.height / 2, 44)
        // A view over the host (a sheet, a popover) takes the touch; no hit, or one on a view around the host, is just a part nothing listens to.
        let hit = enough ? window.hitTest(CGPoint(x: shown.midX, y: shown.midY), with: nil) : nil
        // Whatever the screen's own hosting view draws over a list (a floating button) is part of the screen, not a cover.
        let screen = sequence(first: host, next: \.superview).filter { String(describing: type(of: $0)).contains("HostingView") }.last ?? host
        let covered = hit.map { !$0.isDescendant(of: screen) && !host.isDescendant(of: $0) } == true
        onScreen = enough && !covered

        var e = ScreenElement(kind: .view)
        e.source = "swiftui"
        e.native = String(describing: type(of: object))
        e.testID = identifier(of: object)
        let label = object.accessibilityLabel.flatMap { $0.isEmpty ? nil : $0 } ?? SwiftUINode.combinedLabel(object)
        let value = object.accessibilityValue.flatMap { $0.isEmpty ? nil : $0 }
        e.rect = ScreenRect(
            x: Double(frame.minX.rounded()), y: Double(frame.minY.rounded()),
            width: Double(frame.width.rounded()), height: Double(frame.height.rounded()))
        if traits.contains(.button) || traits.contains(.link) || traits.contains(.keyboardKey) {
            e.kind = .button
            e.text = label
        } else if traits.contains(.staticText) || (object.isAccessibilityElement && label != nil && traits == .none) {
            e.kind = .text
            e.text = label
        } else {
            e.label = label
        }
        if traits.contains(.staticText), label == nil { e.text = value }
        // A switch reads "1" or "0".
        if traits.contains(SwiftUINode.toggleButton) {
            e.role = "switch"
            e.checked = value == "1" ? .yes : .no
        } else if traits.contains(.adjustable) {
            e.role = "adjustable"
            e.value = value
            e.actions = ["increment", "decrement"]
        } else {
            if traits.contains(.header) { e.role = "header" }
            else if traits.contains(.link) { e.role = "link" }
            else if traits.contains(.image) { e.role = "image" }
            else if traits.contains(.searchField) { e.role = "search" }
            if e.kind != .text, let value { e.value = value }
        }
        if traits.contains(.selected) { e.selected = true }
        if traits.contains(.notEnabled) { e.disabled = true }
        let custom = (object.accessibilityCustomActions ?? []).map(\.name)
        if !custom.isEmpty { e.actions = (e.actions ?? []) + custom }
        self.element = e
    }

    /// `.accessibilityElement(children: .combine)` with an empty label of its own keeps the text only on its children.
    private static func combinedLabel(_ object: NSObject) -> String? {
        guard #available(iOS 17.0, *), object.isAccessibilityElement, let children = object.automationElements else { return nil }
        let text = children.compactMap { ($0 as? NSObject)?.accessibilityLabel }.filter { !$0.isEmpty }.joined(separator: ", ")
        return text.isEmpty ? nil : text
    }

    /// `UIAccessibilityTraitToggleButton`, iOS 17.
    static let toggleButton = UIAccessibilityTraits(rawValue: 1 << 53)

    var identity: ObjectIdentifier { ObjectIdentifier(object) }
    var canPress: Bool { element.kind == .button }
    var canFill: Bool { backingInput() != nil }

    var scroller: (any ScreenScroller)? {
        guard let window = host.window, let rect = element.rect else { return nil }
        let point = CGPoint(x: rect.x + rect.width / 2, y: rect.y + rect.height / 2)
        // Off screen or covered, the hit says nothing about this element: start from its host.
        var view = window.hitTest(point, with: nil).flatMap { $0.isDescendant(of: host) ? $0 : nil } ?? host
        while !(view is UIScrollView && !(view is UITextView)) {
            guard let up = view.superview else { return nil }
            view = up
        }
        return chain(view as! UIScrollView)
    }

    private func chain(_ view: UIScrollView) -> UIKitScroller {
        let parent = enclosing(UIScrollView.self, view)
        return UIKitScroller(view, parent: parent.map(chain), hidden: isHidden)
    }

    func isInside(_ other: any ScreenNode) -> Bool {
        guard let outer = other.element.rect, let inner = element.rect else { return false }
        return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width
            && inner.y + inner.height <= outer.y + outer.height && other.identity != identity
    }

    func receivesTouch() -> Bool {
        hitView(of: element.rect, in: host.window)?.isDescendant(of: host) == true
    }

    func press(action: String?) throws -> String? {
        if let action {
            if let custom = object.accessibilityCustomActions?.first(where: { $0.name == action }) {
                if let handler = custom.actionHandler { _ = handler(custom) }
                else if let target = custom.target { _ = (target as AnyObject).perform(custom.selector, with: custom) }
                return "accessibilityAction:\(action)"
            }
            switch action {
            case "activate":
                if !object.accessibilityActivate() { throw ToolError("accessibilityActivate() was not handled") }
            case "increment", "decrement":
                if element.actions?.contains(action) != true { throw ToolError("This element is not adjustable") }
                if action == "increment" { object.accessibilityIncrement() } else { object.accessibilityDecrement() }
            default:
                throw ToolError("Unknown accessibility action \"\(action)\"; use activate, increment, decrement or one in the element's actions")
            }
            return "accessibilityAction:\(action)"
        }
        if object.accessibilityActivate() { return "accessibilityActivate" }
        throw ToolError("\(element.kind.rawValue) \(element.testID.map { "#\($0)" } ?? element.text ?? element.native ?? "") did not take accessibilityActivate()", noControl: true)
    }

    /// The UITextField or UITextView SwiftUI draws this field with.
    private func backingInput() -> UIView? {
        guard let rect = element.rect else { return nil }
        let point = CGPoint(x: rect.x + rect.width / 2, y: rect.y + rect.height / 2)
        var found: UIView?
        var todo: [UIView] = [host]
        while let view = todo.popLast() {
            if view is UITextField || (view as? UITextView)?.isEditable == true {
                let frame = view.convert(view.bounds, to: nil)
                if frame.contains(point) { found = view }
            }
            todo += view.subviews
        }
        return found
    }

    func fill(_ text: String, options: FillOptions) async throws -> FillOutcome {
        guard let input = backingInput() else { throw ToolError("Not a text input") }
        let node = UIKitNode(input, element: element, scroller: nil, hidden: isHidden)
        return try await node.fill(text, options: options)
    }
}
#endif
