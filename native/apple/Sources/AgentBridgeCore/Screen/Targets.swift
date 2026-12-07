// The targeting of src/runtime/screen/targets.ts and the text form of snapshot-text.ts.
#if DEBUG
import Foundation

struct Target: Equatable {
    var string: String?
    var testID, label, placeholder, text: String?
    var at: (x: Double, y: Double)?
    var index: Int?
    var json: JSON

    static func == (a: Target, b: Target) -> Bool { a.json == b.json }

    private static let keys = ["testID", "label", "placeholder", "text", "at", "index"]

    init(_ json: JSON) throws {
        self.json = json
        if let string = json.stringValue {
            self.string = string
            return
        }
        guard let m = json.objectValue else {
            throw ToolError("A target is a string or an object with \(Self.keys.joined(separator: ", ")); got \(json.text)")
        }
        let unknown = m.keys.filter { !Self.keys.contains($0) }.sorted()
        if !unknown.isEmpty {
            throw ToolError("Unknown target key \(unknown.map { JSON.string($0).text }.joined(separator: ", ")). Valid keys: \(Self.keys.joined(separator: ", "))")
        }
        func string(_ key: String) throws -> String? {
            guard let v = m[key] else { return nil }
            guard let s = v.stringValue else { throw ToolError("Target \"\(key)\" must be a string; got \(v.text)") }
            return s
        }
        testID = try string("testID")
        label = try string("label")
        placeholder = try string("placeholder")
        text = try string("text")
        if let v = m["at"] {
            guard let list = v.arrayValue, list.count == 2, let x = list[0].doubleValue, let y = list[1].doubleValue else {
                throw ToolError("Target \"at\" must be [x, y] in window points; got \(v.text)")
            }
            at = (x, y)
        }
        if let v = m["index"] {
            guard let i = v.intValue else { throw ToolError("Target \"index\" must be an integer; got \(v.text)") }
            index = i
        }
    }

    var tiers: [(ScreenElement) -> Bool] {
        if let s = string {
            return [
                { $0.testID == s }, { $0.label == s }, { $0.placeholder == s }, { $0.text == s },
                { $0.text?.contains(s) == true },
            ]
        }
        let fields: (ScreenElement) -> Bool = { e in
            (testID == nil || e.testID == testID) && (at.map { covers(e, $0) } ?? true)
                && (label == nil || e.label == label) && (placeholder == nil || e.placeholder == placeholder)
        }
        guard let text else { return [fields] }
        return [{ fields($0) && $0.text == text }, { fields($0) && $0.text?.contains(text) == true }]
    }

    var shown: String { json.text }
}

private func covers(_ e: ScreenElement, _ point: (x: Double, y: Double)) -> Bool {
    guard let r = e.rect else { return false }
    return point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height
}

/// A view that is only a label must not shadow a button or text with the same words.
@MainActor
private func labelOnly(_ n: any ScreenNode) -> Bool {
    let e = n.element
    return e.kind == .view && e.testID == nil && e.text == nil && e.placeholder == nil && !n.canPress && !n.canFill
}

/// Matches from the first tier that has any.
@MainActor
func matchTarget(_ nodes: [any ScreenNode], _ target: Target) -> [any ScreenNode] {
    for pool in [nodes.filter { !labelOnly($0) }, nodes.filter(labelOnly)] {
        for test in target.tiers {
            let matches = pool.filter { test($0.element) }
            if matches.isEmpty { continue }
            if target.at == nil { return matches }
            // Innermost first, so a point on an icon means the icon, not its screen.
            func area(_ n: any ScreenNode) -> Double { n.element.rect.map { $0.width * $0.height } ?? 0 }
            return matches.enumerated().sorted { (area($0.element), $0.offset) < (area($1.element), $1.offset) }.map(\.element)
        }
    }
    return []
}

func describe(_ e: ScreenElement, max: Int = 40, wholeIds: Bool = false) -> String {
    func clip(_ s: String) -> String { s.count > max ? String(s.prefix(max - 1)) + "…" : s }
    func quote(_ s: String) -> String { JSON.string(s).text }
    // Labels and placeholders match a target exactly, so a snapshot must not cut them.
    func id(_ s: String) -> String { wholeIds ? s : clip(s) }
    let stated = e.checked != nil || e.selected != nil || e.expanded != nil
    var bits = [stated ? (e.role ?? e.kind.rawValue) : e.kind.rawValue]
    if let v = e.testID, !v.isEmpty { bits.append("#\(v)") }
    if let v = e.text, !v.isEmpty { bits.append(quote(clip(v))) }
    if let v = e.label, !v.isEmpty, v != e.text { bits.append("label=\(quote(id(v)))") }
    if let v = e.placeholder, !v.isEmpty { bits.append("placeholder=\(quote(id(v)))") }
    if let v = e.value { bits.append("value=\(quote(clip(v)))") }
    if let v = e.checked { bits.append(v == .yes ? "checked" : v == .no ? "unchecked" : "mixed") }
    if let v = e.selected { bits.append(v ? "selected" : "unselected") }
    if let v = e.expanded { bits.append(v ? "expanded" : "collapsed") }
    if e.disabled == true { bits.append("disabled") }
    return bits.joined(separator: " ")
}

/// One line per element. `index` is the match number a `{index}` takes for the line's best target.
func snapshotText(_ lines: [(element: ScreenElement, index: Int?)], hidden: Int = 0, empty: String = "(nothing on screen)") -> String {
    let base = lines.map { line -> String in
        let e = line.element
        var bits = [describe(e, max: 80, wholeIds: true)]
        if e.editable == false { bits.append("readonly") }
        if let actions = e.actions, !actions.isEmpty { bits.append("actions=\(actions.joined(separator: ","))") }
        if e.onScreen == false { bits.append("offscreen") }
        if e.hidden == true { bits.append("hidden") }
        return bits.joined(separator: " ")
    }
    let seen = Dictionary(base.map { ($0, 1) }, uniquingKeysWith: +)
    var out = zip(base, lines).map { text, line -> String in
        let e = line.element
        let repeats = (seen[text] ?? 0) > 1
        let named = [e.testID, e.text, e.label, e.placeholder].contains { $0?.isEmpty == false }
        var bits = [text]
        if repeats, let index = line.index { bits.append("index=\(index)") }
        if let r = e.rect, (repeats && line.index == nil) || !named {
            bits.append("@\(Int((r.x + r.width / 2).rounded())),\(Int((r.y + r.height / 2).rounded()))")
        }
        return bits.joined(separator: " ")
    }
    if hidden > 0 { out.append("(\(hidden) hidden: on screens not in front; {all:true} lists them)") }
    return !lines.isEmpty || hidden > 0 ? out.joined(separator: "\n") : empty
}

@MainActor
private func onScreenSummary(_ nodes: [any ScreenNode], max: Int = 15) -> String {
    let on = nodes.filter { $0.onScreen && !$0.isHidden }
    if on.isEmpty { return "nothing" }
    var shown = on.prefix(max).map { describe($0.element) }
    if on.count > max { shown.append("+\(on.count - max) more") }
    return shown.joined(separator: "; ")
}

/// The one element a target means; see `resolveTarget` in targets.ts.
@MainActor
func resolveTarget(
    _ nodes: [any ScreenNode], _ target: Target, prefer: ((any ScreenNode) -> Bool)? = nil,
    index requested: Int? = nil, afterText: Bool = false, offscreen: Bool = false
) throws -> any ScreenNode {
    let reachable = nodes.filter { !$0.isHidden }
    var matches = matchTarget(reachable.filter { $0.onScreen }, target)
    let hasIndex = (requested ?? target.index) != nil
    if offscreen && (matches.isEmpty || hasIndex) { matches = matchTarget(reachable, target) }
    if matches.isEmpty {
        if let other = matchTarget(nodes, target).first {
            if other.isHidden {
                throw ToolError("\(target.shown) matches \(describe(other.element)), which is on a screen that is not in front (hidden, or behind a modal). screen.snapshot {all:true} lists it")
            }
            throw ToolError("\(target.shown) matches \(describe(other.element)), which is not on screen. Pass {scroll:true} to scroll it into view, or use screen.scroll")
        }
        let unrendered = offscreen ? "" : ". A list renders only the rows near its window: pass {scroll:true} to page it for a row it has not rendered yet"
        throw ToolError("Nothing on screen matches \(target.shown). On screen: \(onScreenSummary(nodes))\(unrendered)")
    }
    if let prefer {
        let preferred = matches.filter(prefer)
        if !preferred.isEmpty { matches = preferred }
    }
    if let index = requested ?? target.index ?? (target.at != nil ? 0 : nil) {
        guard matches.indices.contains(index) else {
            throw ToolError("\(target.shown) has \(matches.count) match(es); index \(index) is out of range")
        }
        return matches[index]
    }
    if matches.count > 1 {
        let list = matches.prefix(10).enumerated().map { "\($0.offset): \(describe($0.element.element))" }.joined(separator: "; ")
        let example: String
        if target.string != nil {
            let args: [JSON] = afterText ? [target.json, "<text>", ["index": 1]] : [target.json, ["index": 1]]
            example = "\(JSON.array(args).text) (index as the last argument)"
        } else {
            var m = target.json.objectValue ?? [:]
            m["index"] = 1
            example = "\(JSON.object(m).text) (index inside the target)"
        }
        throw ToolError("\(target.shown) matches \(matches.count) elements; pick one with an index, e.g. \(example), or use a narrower target. \(list)")
    }
    return matches[0]
}
#endif
