// One node per control when the UIKit and SwiftUI engines both report it.
#if DEBUG
import Foundation

@MainActor
func mergeDuplicates(_ nodes: [any ScreenNode]) -> [any ScreenNode] {
    var dropped = Set<ObjectIdentifier>()
    // A blank row cell gets in the way of a control listed in it; around plain text, the cell is what takes the press.
    for cell in nodes where cell.isSwiftUIWrapper && isBlank(cell.element) {
        let inside = nodes.filter { $0 !== cell && !$0.isSwiftUIWrapper && $0.isHidden == cell.isHidden && holds(cell, $0) }
        if inside.contains(where: { $0.canPress || $0.canFill }) {
            dropped.insert(cell.identity)
            continue
        }
        let texts = inside.filter { $0.element.kind == .text && $0.element.text != nil }
        var parts: [String] = []
        for text in texts.compactMap(\.element.text) where !parts.contains(text) { parts.append(text) }
        if !parts.isEmpty { cell.element.text = parts.joined(separator: ", ") }
        for text in texts where text.element.testID == nil { dropped.insert(text.identity) }
    }
    let swiftUI = nodes.filter { $0.element.source == "swiftui" }
    for uikit in nodes where uikit.element.source == "uikit" {
        // Smallest first: a row around a toggle may report the switch role too.
        let candidates = uikit.element.role == "switch" ? swiftUI.sorted { area($0) < area($1) } : swiftUI
        for other in candidates where !dropped.contains(uikit.identity) && !dropped.contains(other.identity) {
            guard uikit.isHidden == other.isHidden else { continue }
            // A SwiftUI toggle spans its label, or is 2 pt narrower than its UISwitch, which has the live state.
            let toggle = uikit.element.role == "switch" && other.element.role == "switch" && holdsCentre(other, uikit)
            guard toggle || (holds(uikit, other) && holds(other, uikit) && compatible(uikit.element, other.element)) else { continue }
            let preferOther = !toggle && !uikit.canFill && other.canPress && (!uikit.canPress || isBlank(uikit.element))
            let (kept, lost) = preferOther ? (other, uikit) : (uikit, other)
            fill(&kept.element, from: lost.element)
            dropped.insert(lost.identity)
            break
        }
    }
    return dropped.isEmpty ? nodes : nodes.filter { !dropped.contains($0.identity) }
}

@MainActor
private func area(_ node: any ScreenNode) -> Double {
    node.element.rect.map { $0.width * $0.height } ?? 0
}

private func isBlank(_ e: ScreenElement) -> Bool {
    [e.testID, e.text, e.label, e.value, e.placeholder, e.role].allSatisfy { $0 == nil }
}

@MainActor
private func holdsCentre(_ outer: any ScreenNode, _ inner: any ScreenNode) -> Bool {
    guard let o = outer.element.rect, let i = inner.element.rect else { return false }
    let (x, y) = (i.x + i.width / 2, i.y + i.height / 2)
    return x >= o.x && x <= o.x + o.width && y >= o.y && y <= o.y + o.height
}

/// Within a point, for rounding.
@MainActor
private func holds(_ outer: any ScreenNode, _ inner: any ScreenNode) -> Bool {
    guard let o = outer.element.rect, let i = inner.element.rect else { return false }
    return i.x >= o.x - 1 && i.y >= o.y - 1 && i.x + i.width <= o.x + o.width + 1 && i.y + i.height <= o.y + o.height + 1
}

private func compatible(_ a: ScreenElement, _ b: ScreenElement) -> Bool {
    func agree(_ x: String?, _ y: String?) -> Bool { x == nil || y == nil || x == y }
    let (x, y) = (a.text ?? a.label, b.text ?? b.label)
    // A combined SwiftUI element reads "Wi-Fi, On" where its UIKit view says "Wi-Fi".
    let combined = x.map { x in y.map { x.hasPrefix($0 + ", ") || $0.hasPrefix(x + ", ") } ?? false } ?? false
    return agree(a.role, b.role) && agree(a.testID, b.testID) && (agree(x, y) || combined)
}

private func fill(_ e: inout ScreenElement, from other: ScreenElement) {
    e.testID = e.testID ?? other.testID
    e.text = e.text ?? other.text
    e.label = e.label ?? other.label
    if e.label == e.text { e.label = nil }
}
#endif
