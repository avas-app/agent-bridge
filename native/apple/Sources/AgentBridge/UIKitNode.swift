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

    func isInside(_ other: any ScreenNode) -> Bool {
        guard let other = other as? UIKitNode else { return false }
        return view.isDescendant(of: other.view)
    }

    func press(action: String?) throws -> String? {
        if let action { return try perform(action) }
        if deliver(to: view) { return via(view) }
        var up = view.superview
        while let parent = up, !(parent is UIWindow) {
            if parent is UIControl || isSelectableCell(parent), deliver(to: parent) { return "ancestor" }
            up = parent.superview
        }
        if view.accessibilityActivate() { return "accessibilityActivate" }
        throw ToolError("\(element.kind.rawValue) \(element.testID.map { "#\($0)" } ?? element.text ?? element.native ?? "") has no control, selectable cell or \"activate\" accessibility action; use a real tap")
    }

    private func via(_ view: UIView) -> String? {
        if view is UISwitch { return "valueChanged" }
        if view is UITableViewCell { return "didSelectRow" }
        if view is UICollectionViewCell { return "didSelectItem" }
        if view is UIControl { return nil }
        return "accessibilityActivate"
    }

    private func deliver(to view: UIView) -> Bool {
        if let toggle = view as? UISwitch {
            toggle.setOn(!toggle.isOn, animated: false)
            toggle.sendActions(for: .valueChanged)
            return true
        }
        if let field = view as? UITextField { return field.becomeFirstResponder() }
        if let control = view as? UIControl {
            let events = control.allControlEvents
            control.sendActions(for: .touchUpInside)
            // A UIButton fires its primary action on touchUpInside by itself.
            if !(control is UIButton) && events.contains(.primaryActionTriggered) && !events.contains(.touchUpInside) {
                control.sendActions(for: .primaryActionTriggered)
            }
            return true
        }
        if let cell = view as? UITableViewCell, isSelectableCell(cell), let table = enclosing(UITableView.self, cell),
           let path = table.indexPath(for: cell) {
            let chosen = table.delegate?.tableView?(table, willSelectRowAt: path) ?? path
            table.selectRow(at: chosen, animated: false, scrollPosition: .none)
            table.delegate?.tableView?(table, didSelectRowAt: chosen)
            return true
        }
        if let cell = view as? UICollectionViewCell, isSelectableCell(cell), let list = enclosing(UICollectionView.self, cell),
           let path = list.indexPath(for: cell) {
            if list.delegate?.collectionView?(list, shouldSelectItemAt: path) == false { return true }
            list.selectItem(at: path, animated: false, scrollPosition: [])
            list.delegate?.collectionView?(list, didSelectItemAt: path)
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
        var refused = false
        if let all = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument) {
            input.selectedTextRange = all
        }
        if text.isEmpty {
            if input.hasText { refused = !replace(input, with: "") }
        } else if options.type {
            var first = true
            for character in text {
                if !first { await Task.yield() }
                if !replace(input, with: String(character)) { refused = true }
                first = false
            }
        } else {
            refused = !replace(input, with: text)
        }
        if options.submit { submit() }
        let now = (view as? UITextField)?.text ?? (view as? UITextView)?.text ?? ""
        return FillOutcome(
            filled: text,
            warning: refused ? "the input's delegate refused the change; it now shows \(now.count) character(s)"
                : now != text && !options.submit ? "the input shows other text than was typed" : nil)
    }

    /// Replaces the selection as the keyboard would, asking the delegate first.
    private func replace(_ input: UIView & UITextInput, with text: String) -> Bool {
        let selected = input.selectedTextRange
        let range = NSRange(
            location: selected.map { input.offset(from: input.beginningOfDocument, to: $0.start) } ?? 0,
            length: selected.map { input.offset(from: $0.start, to: $0.end) } ?? 0)
        if let field = input as? UITextField,
           field.delegate?.textField?(field, shouldChangeCharactersIn: range, replacementString: text) == false {
            return false
        }
        if let view = input as? UITextView,
           view.delegate?.textView?(view, shouldChangeTextIn: range, replacementText: text) == false {
            return false
        }
        if text.isEmpty { input.deleteBackward() } else { input.insertText(text) }
        return true
    }

    private func submit() {
        if let field = view as? UITextField {
            if field.delegate?.textFieldShouldReturn?(field) == false { return }
            field.sendActions(for: .editingDidEndOnExit)
            field.sendActions(for: .primaryActionTriggered)
        } else if let text = view as? UITextView {
            _ = replace(text, with: "\n")
        }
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
