#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import UIKit

@MainActor
final class UIKitNode: ScreenNode {
    let view: UIView
    var element: ScreenElement
    var parts: [String] = []
    var onScreen = false
    let isHidden: Bool
    private let enclosingScroller: UIKitScroller?

    init(_ view: UIView, element: ScreenElement, scroller: UIKitScroller?, hidden: Bool) {
        self.view = view
        self.element = element
        enclosingScroller = scroller
        isHidden = hidden
    }

    var identity: ObjectIdentifier { ObjectIdentifier(view) }
    var canPress: Bool { element.kind == .button }
    var canFill: Bool { view is UITextField || (view as? UITextView)?.isEditable == true }
    var scroller: (any ScreenScroller)? { enclosingScroller }
    var isSwiftUIWrapper: Bool {
        (view is UITableViewCell || view is UICollectionViewCell) && String(reflecting: type(of: view)).hasPrefix("SwiftUI.")
    }

    func isInside(_ other: any ScreenNode) -> Bool {
        guard let other = other as? UIKitNode else { return false }
        return view.isDescendant(of: other.view)
    }

    func receivesTouch() -> Bool {
        guard let hit = hitView(of: element.rect, in: view.window), hit.isDescendant(of: view) else { return false }
        return !isPressBlocked(view, pressable: true)
    }

    func press(action: String?) throws -> String? {
        if let action { return try perform(action) }
        if try deliver(to: view) { return via(view) }
        var up = view.superview
        while let parent = up, !(parent is UIWindow) {
            if parent is UIControl || isSelectableCell(parent), try deliver(to: parent) { return "ancestor" }
            up = parent.superview
        }
        if view.accessibilityActivate() { return "accessibilityActivate" }
        throw ToolError("\(element.kind.rawValue) \(element.testID.map { "#\($0)" } ?? element.text ?? element.native ?? "") has no control, selectable cell or \"activate\" accessibility action; use a real tap", noControl: true)
    }

    private func via(_ view: UIView) -> String? {
        if view is UISwitch { return "valueChanged" }
        if view is UITableViewCell { return "didSelectRow" }
        if view is UICollectionViewCell { return "didSelectItem" }
        if view is UIControl { return nil }
        return "accessibilityActivate"
    }

    private func deliver(to view: UIView) throws -> Bool {
        if let toggle = view as? UISwitch {
            toggle.setOn(!toggle.isOn, animated: false)
            toggle.sendActions(for: .valueChanged)
            return true
        }
        if let field = view as? UITextField { return field.becomeFirstResponder() }
        if holdsValue(view) {
            throw ToolError("\(String(describing: type(of: view))) holds a value that a press can't change, and setting it isn't supported yet; use a real tap")
        }
        if let control = view as? UIControl {
            let events = control.allControlEvents
            // One event only: a UIButton adds its primary action to touchUpInside by itself.
            if events.contains(.touchUpInside) { control.sendActions(for: .touchUpInside) }
            else if events.contains(.primaryActionTriggered) { control.sendActions(for: .primaryActionTriggered) }
            else { return control.accessibilityActivate() }
            return true
        }
        if let cell = view as? UITableViewCell, isSelectableCell(cell), let table = enclosing(UITableView.self, cell),
           let path = table.indexPath(for: cell) {
            var chosen: IndexPath? = path
            if let willSelect = table.delegate?.tableView(_:willSelectRowAt:) { chosen = willSelect(table, path) }
            guard let chosen else { return true }
            table.selectRow(at: chosen, animated: false, scrollPosition: .none)
            table.delegate?.tableView?(table, didSelectRowAt: chosen)
            // As iOS 27 does for a tap, editing and multiple selection included.
            if #available(iOS 16.0, *), table.delegate?.tableView?(table, canPerformPrimaryActionForRowAt: chosen) != false {
                table.delegate?.tableView?(table, performPrimaryActionForRowAt: chosen)
            }
            return true
        }
        if let cell = view as? UICollectionViewCell, isSelectableCell(cell), let list = enclosing(UICollectionView.self, cell),
           let path = list.indexPath(for: cell) {
            // A refused selection stops didSelect, not the primary action: a tap does the same.
            let allowed = list.delegate?.collectionView?(list, shouldSelectItemAt: path) != false
            if allowed && (!list.isEditing || list.allowsSelectionDuringEditing) {
                list.selectItem(at: path, animated: false, scrollPosition: [])
                list.delegate?.collectionView?(list, didSelectItemAt: path)
            }
            if #available(iOS 16.0, *), list.delegate?.collectionView?(list, canPerformPrimaryActionForItemAt: path) != false {
                list.delegate?.collectionView?(list, performPrimaryActionForItemAt: path)
            }
            return true
        }
        return view.accessibilityActivate()
    }

    private func perform(_ action: String) throws -> String {
        switch action {
        case "activate":
            if !view.accessibilityActivate() { throw ToolError("accessibilityActivate() was not handled") }
        case "increment", "decrement":
            if element.actions?.contains(action) != true { throw ToolError("This element is not adjustable") }
            if action == "increment" { view.accessibilityIncrement() } else { view.accessibilityDecrement() }
            (view as? UIControl)?.sendActions(for: .valueChanged)
        default:
            throw ToolError("Unknown accessibility action \"\(action)\"; use activate, increment or decrement")
        }
        return "accessibilityAction:\(action)"
    }

    func fill(_ text: String, options: FillOptions) async throws -> FillOutcome {
        guard let input = view as? (UIView & UITextInput) else { throw ToolError("Not a text input") }
        if !input.isFirstResponder && !input.becomeFirstResponder() {
            throw ToolError("The input refused to become first responder")
        }
        let before = shownText
        if let all = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument) {
            input.selectedTextRange = all
        }
        if text.isEmpty {
            if input.hasText { replace(input, with: "") }
        } else if options.type {
            var first = true
            for character in text {
                if !first { await Task.yield() }
                replace(input, with: String(character))
                first = false
            }
        } else {
            replace(input, with: text)
        }
        // Read before submitting: a return handler may clear the field.
        let now = shownText
        let secure = (view as? UITextField)?.isSecureTextEntry == true || (view as? UITextView)?.isSecureTextEntry == true
        if options.submit { submit() }
        return FillOutcome(
            filled: secure ? String(repeating: "•", count: now.count) : now,
            warning: now == text ? nil
                : now == before ? "the input rejected the change (its delegate, most likely)"
                : "the input changed what was typed (its delegate or a formatter)")
    }

    private var shownText: String {
        (view as? UITextField)?.text ?? (view as? UITextView)?.text ?? ""
    }

    /// Replaces the selection as the keyboard would, asking the delegate first.
    private func replace(_ input: UIView & UITextInput, with text: String) {
        let selected = input.selectedTextRange
        let range = NSRange(
            location: selected.map { input.offset(from: input.beginningOfDocument, to: $0.start) } ?? 0,
            length: selected.map { input.offset(from: $0.start, to: $0.end) } ?? 0)
        if let field = input as? UITextField,
           field.delegate?.textField?(field, shouldChangeCharactersIn: range, replacementString: text) == false {
            return
        }
        if let view = input as? UITextView,
           view.delegate?.textView?(view, shouldChangeTextIn: range, replacementText: text) == false {
            return
        }
        if text.isEmpty { input.deleteBackward() } else { input.insertText(text) }
    }

    private func submit() {
        if let field = view as? UITextField {
            if field.delegate?.textFieldShouldReturn?(field) == false { return }
            field.sendActions(for: .editingDidEndOnExit)
            field.sendActions(for: .primaryActionTriggered)
        } else if let text = view as? UITextView {
            replace(text, with: "\n")
        }
    }
}

/// The view a touch at the centre of a window-space rect would reach.
@MainActor
func hitView(of rect: ScreenRect?, in window: UIWindow?) -> UIView? {
    guard let rect, let window else { return nil }
    let point = CGPoint(x: rect.x + rect.width / 2, y: rect.y + rect.height / 2)
    return window.bounds.contains(point) ? window.hitTest(point, with: nil) : nil
}

private func holdsValue(_ view: UIView) -> Bool {
    view is UISegmentedControl || view is UIStepper || view is UISlider || view is UIDatePicker || view is UIPageControl
}

/// Whether a press stops at this view. UIKit's decorative inner controls listen to nothing.
@MainActor
private func takesPress(_ view: UIView) -> Bool {
    if let control = view as? UIControl {
        return !control.isEnabled || control is UISwitch || control is UITextField || holdsValue(control)
            || !control.allControlEvents.isDisjoint(with: [.touchUpInside, .primaryActionTriggered])
    }
    return isSelectableCell(view)
}

/// Whether the user couldn't press this: the view that would fire, or one above it, is disabled
/// or takes no touches. With nothing to fire, `pressable` says the view itself is what gets pressed.
@MainActor
func isPressBlocked(_ view: UIView, pressable: Bool) -> Bool {
    let firing = sequence(first: view, next: \.superview).first(where: takesPress)
    guard let start = firing ?? (pressable ? view : nil) else { return false }
    return sequence(first: start, next: \.superview).contains { v in
        if (v as? UIControl)?.isEnabled == false { return true }
        // Labels and images take no touches by default.
        return !v.isUserInteractionEnabled && !(v === view && firing == nil && (v is UILabel || v is UIImageView))
    }
}

@MainActor
final class UIKitScroller: ScreenScroller {
    let view: UIScrollView
    let isHidden: Bool
    private let enclosingScroller: UIKitScroller?

    init(_ view: UIScrollView, parent: UIKitScroller?, hidden: Bool) {
        self.view = view
        enclosingScroller = parent
        isHidden = hidden
    }

    var identity: ObjectIdentifier { ObjectIdentifier(view) }
    var parent: (any ScreenScroller)? { enclosingScroller }

    var visibleArea: Double {
        guard let window = view.window else { return 0 }
        let shown = view.convert(view.bounds, to: nil).intersection(window.bounds)
        return shown.isNull ? 0 : Double(shown.width * shown.height)
    }

    private var horizontal: Bool {
        let inset = view.adjustedContentInset
        return view.contentSize.height + inset.top + inset.bottom <= view.bounds.height + 1
            && view.contentSize.width + inset.left + inset.right > view.bounds.width + 1
    }

    var metrics: ScrollMetrics {
        let inset = view.adjustedContentInset
        if horizontal {
            let max = view.contentSize.width + inset.left + inset.right - view.bounds.width
            return ScrollMetrics(
                offset: Double(view.contentOffset.x + inset.left), max: Double(Swift.max(0, max)),
                page: Double(view.bounds.width - inset.left - inset.right))
        }
        let max = view.contentSize.height + inset.top + inset.bottom - view.bounds.height
        return ScrollMetrics(
            offset: Double(view.contentOffset.y + inset.top), max: Double(Swift.max(0, max)),
            page: Double(view.bounds.height - inset.top - inset.bottom))
    }

    func scroll(to offset: Double) {
        let inset = view.adjustedContentInset
        let clamped = CGFloat(min(metrics.max, Swift.max(0, offset)))
        var point = view.contentOffset
        if horizontal { point.x = clamped - inset.left } else { point.y = clamped - inset.top }
        view.setContentOffset(point, animated: false)
        view.layoutIfNeeded()
    }

    func scrollToEnd() {
        if let table = view as? UITableView,
           let section = (0..<table.numberOfSections).last(where: { table.numberOfRows(inSection: $0) > 0 }) {
            table.scrollToRow(at: IndexPath(row: table.numberOfRows(inSection: section) - 1, section: section), at: .bottom, animated: false)
            table.layoutIfNeeded()
        }
        // Estimated row heights make the end move as rows are measured.
        for _ in 0..<5 {
            let end = metrics.max
            scroll(to: end)
            if abs(metrics.max - end) < 1 { break }
        }
    }

    func reveal(_ node: any ScreenNode) {
        if let swiftUI = node as? SwiftUINode, let rect = swiftUI.element.rect {
            let frame = view.convert(CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height), from: nil)
            scroll(to: Double(horizontal ? frame.midX : frame.midY) - metrics.page / 2)
            return
        }
        guard let target = (node as? UIKitNode)?.view, target.isDescendant(of: view) else { return }
        if let table = view as? UITableView,
           let cell = target as? UITableViewCell ?? enclosing(UITableViewCell.self, target),
           let path = table.indexPath(for: cell) {
            table.scrollToRow(at: path, at: .middle, animated: false)
        } else if let list = view as? UICollectionView,
                  let cell = target as? UICollectionViewCell ?? enclosing(UICollectionViewCell.self, target),
                  let path = list.indexPath(for: cell) {
            list.scrollToItem(at: path, at: horizontal ? .centeredHorizontally : .centeredVertically, animated: false)
        } else {
            let frame = target.convert(target.bounds, to: view)
            let middle = horizontal ? frame.midX : frame.midY
            scroll(to: Double(middle) - metrics.page / 2)
            return
        }
        view.layoutIfNeeded()
    }
}
#endif
