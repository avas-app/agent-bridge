// The screen as UIKit's view tree shows it. Public API only.
#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import UIKit

@MainActor
final class UIKitScreenEngine: ScreenEngine {
    private let windows: () -> [UIWindow]

    init(windows: @escaping @MainActor () -> [UIWindow] = UIKitScreenEngine.appWindows) {
        self.windows = windows
    }

    static func appWindows() -> [UIWindow] {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState != .background }
            .flatMap(\.windows)
            // The keyboard's own windows.
            .filter { !String(describing: type(of: $0)).contains("Keyboard") && !String(describing: type(of: $0)).contains("TextEffects") }
            .sorted { $0.windowLevel.rawValue < $1.windowLevel.rawValue }
    }

    func collect() throws -> ScreenCollection {
        var walk = Walk()
        for window in windows() where !window.isHidden {
            window.layoutIfNeeded()
            walk.modalRoot = Self.modalRoot(of: window)
            walk.visit(window, Walk.Context())
        }
        return ScreenCollection(nodes: walk.finish(), scrollers: walk.scrollers)
    }

    /// The container of the top presented view controller: everything outside it is behind it.
    static func modalRoot(of window: UIWindow) -> UIView? {
        var top = window.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        guard let top, top !== window.rootViewController else { return nil }
        var view: UIView? = top.presentationController?.containerView ?? top.viewIfLoaded
        // A popover or a see-through sheet may not live in this window.
        while let v = view, v.superview != nil, v.superview !== window { view = v.superview }
        return view?.window === window ? view : nil
    }

    func settle() async {
        for _ in 0..<60 {
            try? await Task.sleep(nanoseconds: 50_000_000)
            let busy = windows().contains { window in
                var controller = window.rootViewController
                while let c = controller {
                    if c.transitionCoordinator != nil { return true }
                    controller = c.presentedViewController
                }
                return false
            }
            if !busy { break }
        }
        windows().forEach { $0.layoutIfNeeded() }
    }
}

@MainActor
private struct Walk {
    struct Context {
        var owner: UIKitNode?
        var scroller: UIKitScroller?
        var hidden = false
    }

    var modalRoot: UIView?
    var nodes: [UIKitNode] = []
    var scrollers: [UIKitScroller] = []

    mutating func visit(_ view: UIView, _ context: Context) {
        var context = context
        if view.isHidden || view.alpha < 0.01 || view.accessibilityElementsHidden { context.hidden = true }
        if let root = modalRoot, let window = view.window, view !== window, view.superview === window, view !== root {
            context.hidden = true
        }
        if let scroll = view as? UIScrollView, !(view is UITextView), scrolls(scroll) {
            let scroller = UIKitScroller(scroll, parent: context.scroller, hidden: context.hidden)
            scrollers.append(scroller)
            context.scroller = scroller
        }

        var node: UIKitNode?
        let isInput = view is UITextField || (view as? UITextView)?.isEditable == true
        if isInteresting(view, owned: context.owner != nil), context.owner.map({ !isBarButtonPart(view, of: $0.view) }) ?? true {
            let new = UIKitNode(view, element: element(for: view), scroller: context.scroller, hidden: context.hidden)
            nodes.append(new)
            node = new
        }
        if node == nil, let owner = context.owner, isBarButtonPart(view, of: owner.view), owner.element.label == nil,
           let label = view.accessibilityLabel, !label.isEmpty {
            owner.element.label = label
        }
        // A visible element doesn't read text that is hidden inside it.
        if let text = ownText(view), let target = node ?? context.owner, target.isHidden || !context.hidden {
            target.parts.append(text)
        }
        // A control's insides are UIKit's own views.
        if isInput || view is UISwitch || view is UISlider || view is UIStepper || view is UIPageControl
            || view is UISegmentedControl || view is UIActivityIndicatorView || view is UIProgressView { return }
        if let node, node.element.kind == .button { context.owner = wrapsControls(view) ? nil : node }
        let modal = view.subviews.last { $0.accessibilityViewIsModal && !$0.isHidden }
        // Lists keep their cells in reuse order; read them top to bottom.
        let children = view is UITableView || view is UICollectionView
            ? view.subviews.sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }
            : view.subviews
        for child in children {
            var next = context
            if let modal, isCovered(child, by: modal) { next.hidden = true }
            visit(child, next)
        }
    }

    /// The button UIKit draws a bar button item with, inside the control that takes the press.
    private func isBarButtonPart(_ view: UIView, of owner: UIView) -> Bool {
        view is UIControl && view !== owner && String(describing: type(of: owner)) == "_UIButtonBarButton"
    }

    func finish() -> [any ScreenNode] {
        for node in nodes {
            let text = node.parts
                .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
                .filter { !$0.isEmpty }.joined(separator: " ")
            if !text.isEmpty {
                node.element.text = text
                if node.element.label == text { node.element.label = nil }
                if node.element.kind == .view { node.element.kind = .text }
            }
            node.onScreen = isOnScreen(node.view)
        }
        return nodes.filter { $0.element.kind != .text || $0.element.text != nil || $0.element.testID != nil }
    }

    private func scrolls(_ view: UIScrollView) -> Bool {
        if view is UITableView || view is UICollectionView { return true }
        let inset = view.adjustedContentInset
        return view.contentSize.height + inset.top + inset.bottom > view.bounds.height + 1
            || view.contentSize.width + inset.left + inset.right > view.bounds.width + 1
    }

    private func isInteresting(_ view: UIView, owned: Bool) -> Bool {
        if view is UIWindow { return false }
        // UIKit's own: SF Symbol names on a button's icon, and a cell's disclosure or checkmark.
        if owned, view is UIImageView, !view.isAccessibilityElement { return false }
        let native = String(describing: type(of: view))
        // The floating bar's container covers the whole screen and is labelled "Toolbar".
        if native.hasPrefix("_UITableCellAccessory") || native.contains("ScrollIndicator") || native == "_UIFloatingBarContainerView" { return false }
        if view is UIControl || view is UITextView { return true }
        if !(view.accessibilityIdentifier ?? "").isEmpty { return true }
        // Inside a button, text and images are part of it.
        if owned { return false }
        if isSelectableCell(view) { return true }
        if view.isAccessibilityElement && view.accessibilityTraits.contains(.button) { return true }
        if view is UILabel { return ownText(view) != nil }
        return !(view.accessibilityLabel ?? "").isEmpty && !(view is UIScrollView)
    }

    private func ownText(_ view: UIView) -> String? {
        let text: String?
        if let label = view as? UILabel { text = label.text }
        else if let area = view as? UITextView, !area.isEditable { text = area.text }
        // Usually the button's own label subview says it.
        else if let button = view as? UIButton, button.titleLabel?.superview == nil {
            text = button.currentTitle ?? button.configuration?.title
        } else if let segmented = view as? UISegmentedControl {
            text = (0..<segmented.numberOfSegments).compactMap { segmented.titleForSegment(at: $0) }.joined(separator: " ")
        } else { text = nil }
        return text?.isEmpty == false ? text : nil
    }

    private func element(for view: UIView) -> ScreenElement {
        let traits = view.accessibilityTraits
        var e = ScreenElement(kind: .view)
        e.source = "uikit"
        e.native = String(describing: type(of: view))
        if let id = view.accessibilityIdentifier, !id.isEmpty { e.testID = id }
        if let label = view.accessibilityLabel, !label.isEmpty { e.label = label }
        let rect = view.convert(view.bounds, to: nil)
        e.rect = ScreenRect(
            x: Double(rect.minX.rounded()), y: Double(rect.minY.rounded()),
            width: Double(rect.width.rounded()), height: Double(rect.height.rounded()))
        if let field = view as? UITextField {
            e.kind = .input
            e.placeholder = field.placeholder
            e.value = mask(field.text ?? "", field.isSecureTextEntry)
            e.editable = field.isEnabled
        } else if let text = view as? UITextView, text.isEditable {
            e.kind = .input
            e.value = mask(text.text ?? "", text.isSecureTextEntry)
            e.editable = true
        } else if view is UIControl || isSelectableCell(view) || traits.contains(.button) || traits.contains(.link) {
            e.kind = .button
        } else if view is UILabel || view is UITextView {
            e.kind = .text
        }
        if let toggle = view as? UISwitch {
            e.role = "switch"
            e.checked = toggle.isOn ? .yes : .no
        } else if let slider = view as? UISlider {
            e.role = "adjustable"
            e.value = String(slider.value)
        } else if let segmented = view as? UISegmentedControl, segmented.selectedSegmentIndex >= 0 {
            e.value = segmented.titleForSegment(at: segmented.selectedSegmentIndex)
        } else if traits.contains(.link) { e.role = "link" }
        else if traits.contains(.header) { e.role = "header" }
        else if traits.contains(.searchField) { e.role = "search" }
        else if traits.contains(.image) { e.role = "image" }
        if traits.contains(.adjustable) || view is UISlider { e.actions = ["increment", "decrement"] }
        if traits.contains(.notEnabled) || isPressBlocked(view, pressable: e.kind == .button || e.kind == .input) {
            e.disabled = true
        }
        if (view as? UIControl)?.isSelected == true || (view as? UITableViewCell)?.isSelected == true
            || (view as? UICollectionViewCell)?.isSelected == true || traits.contains(.selected) {
            e.selected = true
        }
        return e
    }

    private func mask(_ text: String, _ secure: Bool) -> String {
        secure ? String(repeating: "•", count: text.count) : text
    }

    /// A control around an input or two other controls is a layout wrapper: its loose text stays text.
    private func wrapsControls(_ view: UIView) -> Bool {
        guard !(view is UIButton) else { return false }
        var controls = 0
        var todo = view.subviews
        while let next = todo.popLast() {
            if next is UITextField || (next as? UITextView)?.isEditable == true { return true }
            if next is UIControl {
                controls += 1
                if controls >= 2 { return true }
            } else { todo += next.subviews }
        }
        return false
    }

    private func isOnScreen(_ view: UIView) -> Bool {
        guard let window = view.window else { return false }
        let shown = view.convert(view.bounds, to: nil).intersection(window.bounds)
        if shown.isNull || shown.width <= 0 || shown.height <= 0 { return false }
        let center = CGPoint(x: shown.midX, y: shown.midY)
        var up = view.superview
        while let parent = up, parent !== window {
            if let scroll = parent as? UIScrollView {
                // Content under a navigation or tab bar is inset away.
                if !scroll.convert(scroll.bounds.inset(by: scroll.adjustedContentInset), to: nil).contains(center) { return false }
            } else if parent.clipsToBounds, !parent.convert(parent.bounds, to: nil).contains(center) {
                return false
            }
            up = parent.superview
        }
        return true
    }
}

/// Whether a modal sibling puts this view out of reach.
@MainActor
func isCovered(_ view: UIView, by modal: UIView) -> Bool {
    if view === modal { return false }
    // A presentation's dimming view is modal and its sheet is drawn over it; over any other modal view, siblings stay covered.
    let name = String(describing: type(of: modal))
    var presents = name.contains("UIDimmingView") || name.contains("UITransitionView")
    var controller = modal.window?.rootViewController
    while !presents, let next = controller?.presentedViewController {
        presents = next.presentationController?.containerView === modal
        controller = next
    }
    return !presents || isBelow(view, modal)
}

@MainActor
private func isBelow(_ view: UIView, _ other: UIView) -> Bool {
    guard view !== other, let siblings = other.superview?.subviews,
          let a = siblings.firstIndex(of: view), let b = siblings.firstIndex(of: other) else { return false }
    return a < b
}

@MainActor
func isSelectableCell(_ view: UIView) -> Bool {
    if let cell = view as? UITableViewCell, let table = enclosing(UITableView.self, cell) {
        return table.allowsSelection && (!table.isEditing || table.allowsSelectionDuringEditing) && responds(table.delegate, to: [
            "tableView:didSelectRowAtIndexPath:", "tableView:performPrimaryActionForRowAtIndexPath:",
        ])
    }
    if let cell = view as? UICollectionViewCell, let list = enclosing(UICollectionView.self, cell) {
        return list.allowsSelection && responds(list.delegate, to: [
            "collectionView:didSelectItemAtIndexPath:", "collectionView:performPrimaryActionForItemAtIndexPath:",
        ])
    }
    return false
}

@MainActor
private func responds(_ delegate: AnyObject?, to selectors: [String]) -> Bool {
    selectors.contains { delegate?.responds(to: NSSelectorFromString($0)) == true }
}

@MainActor
func enclosing<T: UIView>(_ type: T.Type, _ view: UIView) -> T? {
    var up = view.superview
    while let v = up {
        if let found = v as? T { return found }
        up = v.superview
    }
    return nil
}
#endif
