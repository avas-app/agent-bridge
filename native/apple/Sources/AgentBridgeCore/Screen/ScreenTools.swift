#if DEBUG
import Foundation

private let targetHelp = "target is a string (testID, label, placeholder or text) or an object that must match every key it sets: {testID, label, placeholder, text, at:[x,y], index}."

private let pageLimit = 40

/// `screen.*` over every registered engine.
@MainActor
final class ScreenTools {
    var engines: [any ScreenEngine] = []
    var touch: (any TouchSynthesizing)?

    nonisolated init() {}

    nonisolated func tools() -> [String: Tool] {
        [
            "screen.swipe": Tool(
                description: "A quick finger swipe that flings lists and flips pages: \"up\" | \"down\" | \"left\" | \"right\" (the way the finger moves) or {from: [x,y] | target, to: [x,y] | by: [dx,dy] | direction, distance}; then {duration (ms, 250), steps}. Without from it is centred on the screen; distance defaults to 60% of the screen (or of the from element). \(targetHelp)",
                maxArgs: 2, run: .main { [self] args in try await swipe(args) }),
            "screen.pan": Tool(
                description: "A slow finger drag, for sliders, draggable views and pull-to-refresh: the same arguments as screen.swipe, duration 600 ms by default.",
                maxArgs: 2, run: .main { [self] args in try await pan(args) }),
            "screen.snapshot": Tool(
                description: "Buttons, inputs, text, and identified or labelled views on screen, with rects and state. Options: {all, format: \"json\"|\"text\", kinds, within}.",
                maxArgs: 1, run: .main { [self] args in try snapshot(args.first) }),
            "screen.press": Tool(
                description: "Press a button, then wait for the UI. \(targetHelp) Options: {index, force, scroll, action}.",
                maxArgs: 2, run: .main { [self] args in try await press(args) }),
            "screen.fill": Tool(
                description: "Type into an input: [target, text]. \(targetHelp) Options: {submit, type, index, force, scroll}.",
                maxArgs: 3, run: .main { [self] args in try await fill(args) }),
            "screen.scroll": Tool(
                description: "Scroll: a target (or {to: target}) to bring into view, {toEnd:true}, {toStart:true} or {by: points}; the last argument may be {within: target, index}. \(targetHelp)",
                maxArgs: 2, run: .main { [self] args in try await scroll(args) }),
        ]
    }

    private func collect() throws -> ScreenCollection {
        var all = ScreenCollection(nodes: [], scrollers: [])
        // Last engine first: reading SwiftUI's tree is what puts testIDs on the UIKit views it draws with.
        for found in try engines.reversed().map({ try $0.collect() }).reversed() {
            all.nodes += found.nodes
            all.scrollers += found.scrollers
        }
        all.nodes = mergeDuplicates(all.nodes)
        return all
    }

    private func settle() async {
        for engine in engines { await engine.settle() }
    }

    /// The same element after the UI changed.
    private func reread(_ node: any ScreenNode) throws -> any ScreenNode {
        try collect().nodes.first { $0.identity == node.identity } ?? node
    }

    // MARK: snapshot

    func snapshot(_ options: JSON?) throws -> JSON {
        let all = options?["all"]?.boolValue == true
        let format = options?["format"]?.stringValue ?? "json"
        guard format == "json" || format == "text" else {
            throw ToolError("screen.snapshot format is \"json\" or \"text\", not \(JSON.string(format).text)")
        }
        var kinds: [ElementKind] = []
        if let value = options?["kinds"] {
            let list = value.stringValue.map { [JSON.string($0)] } ?? value.arrayValue
            guard let list else { throw ToolError("screen.snapshot kinds is a list like [\"button\",\"input\"], not \(value.text)") }
            kinds = try list.map {
                guard let kind = $0.stringValue.flatMap(ElementKind.init(rawValue:)) else {
                    throw ToolError("screen.snapshot kinds are \(ElementKind.allCases.map(\.rawValue).joined(separator: ", ")); \($0.text) is not one")
                }
                return kind
            }
        }
        let nodes = try collect().nodes
        let shown = nodes.filter { !$0.isHidden }
        let pool = all ? nodes : shown.filter { $0.onScreen }
        let hidden = all ? 0 : nodes.count - shown.count
        var items = pool
        var scoped: String?
        if let within = try options?["within"].map(Target.init) {
            let scope = try resolveTarget(nodes, within, offscreen: all)
            scoped = describe(scope.element)
            items = items.filter { $0 !== scope && $0.isInside(scope) }
        }
        if !kinds.isEmpty { items = items.filter { kinds.contains($0.element.kind) } }
        let elements = items.map { node -> ScreenElement in
            var e = node.element
            if all {
                e.onScreen = node.onScreen
                if node.isHidden { e.hidden = true }
            }
            return e
        }
        if format == "text" {
            var empty = "(nothing on screen)"
            if !kinds.isEmpty || scoped != nil {
                let what = kinds.isEmpty ? "" : kinds.map(\.rawValue).joined(separator: "/") + " "
                empty = "(no \(what)elements\(scoped.map { " inside \($0)" } ?? ""))"
            }
            let lines = try zip(items, elements).map { node, element in
                (element: element, index: try matchIndex(pool, node))
            }
            return .string(snapshotText(lines, hidden: hidden, empty: empty))
        }
        var out: [String: JSON] = ["elements": .array(elements.map(\.json))]
        if hidden > 0 { out["hidden"] = JSON(hidden) }
        return .object(out)
    }

    private func matchIndex(_ pool: [any ScreenNode], _ node: any ScreenNode) throws -> Int? {
        let e = node.element
        guard let name = e.testID ?? e.label ?? e.placeholder ?? e.text, !name.isEmpty else { return nil }
        return matchTarget(pool, try Target(.string(name))).firstIndex { $0 === node }
    }

    // MARK: resolving

    private func resolve(
        _ target: Target, options: JSON?, afterText: Bool = false, prefer: @escaping (any ScreenNode) -> Bool
    ) async throws -> any ScreenNode {
        let index = options?["index"]?.intValue
        let wantsScroll = options?["scroll"].map { $0 != .bool(false) && $0 != .null } ?? false
        if wantsScroll && target.at != nil {
            throw ToolError("{at:[x,y]} is a point on the screen and can't be scrolled to; drop {scroll:true} or target by text or testID")
        }
        func has() throws -> Bool {
            matchTarget(try collect().nodes.filter { !$0.isHidden }, target).count > (target.index ?? index ?? 0)
        }
        var note = ""
        if wantsScroll, !(try has()) { note = try await page(until: has) }
        do {
            let found = try resolveTarget(
                try collect().nodes, target, prefer: prefer, index: index, afterText: afterText, offscreen: wantsScroll)
            return found.onScreen ? found : try await reveal(found)
        } catch let error as ToolError where !note.isEmpty {
            throw ToolError("\(error.message). \(note)")
        }
    }

    /// Pages the main scrollable down, then up, for a row it has not rendered yet.
    private func page(until has: () throws -> Bool) async throws -> String {
        guard let list = mainScroller(try collect()) else { return "{scroll:true} found nothing on screen to page" }
        let start = list.metrics.offset
        var pages = 0
        for direction in [1.0, -1.0] {
            if direction < 0 {
                list.scroll(to: start)
                await settle()
            }
            while pages < pageLimit {
                let now = list.metrics
                let next = min(now.max, max(0, now.offset + direction * max(1, now.page * 0.9)))
                if abs(next - now.offset) < 1 { break }
                list.scroll(to: next)
                await settle()
                pages += 1
                if try has() { return "" }
            }
        }
        list.scroll(to: start)
        await settle()
        return "{scroll:true} paged the list \(pages) page(s) without finding a match, then scrolled back"
    }

    private func bringIntoView(_ node: any ScreenNode) async throws -> any ScreenNode {
        var current = node
        var scroller = current.scroller
        while let next = scroller {
            if next.identity != current.identity {
                next.reveal(current)
                await settle()
                current = try reread(current)
                if current.onScreen { break }
            }
            scroller = next.parent
        }
        return current
    }

    private func reveal(_ node: any ScreenNode) async throws -> any ScreenNode {
        let shown = try await bringIntoView(node)
        if !shown.onScreen {
            throw ToolError("\(describe(shown.element)) is not on screen and no scrollable around it can bring it into view")
        }
        return shown
    }

    // MARK: actions

    private func refuseDisabled(_ node: any ScreenNode, _ options: JSON?) throws {
        if node.element.disabled == true && options?["force"]?.boolValue != true {
            throw ToolError("\(describe(node.element)) is disabled; pass {force:true} to act on it anyway")
        }
    }

    func press(_ args: [JSON]) async throws -> JSON {
        guard let first = args.first else { throw ToolError("screen.press takes a target") }
        let target = try Target(first)
        let options = args.count > 1 ? args[1] : nil
        if options?["long"]?.boolValue == true { throw ToolError("{long:true} is not supported on this runtime yet") }
        var action: String?
        if let value = options?["action"] {
            guard let name = value.stringValue else { throw ToolError("\"action\" must be an accessibility action name; got \(value.text)") }
            action = name
        }
        let found = try await resolve(target, options: options) { node in
            action.map { node.element.actions?.contains($0) == true } ?? (node.canPress || node.element.kind == .button)
        }
        try refuseDisabled(found, options)
        let element = found.element
        var via: String?
        do {
            via = try found.press(action: action)
        } catch let error as ToolError {
            // A view with only a recognizer: a real tap is all it takes. Other refusals stay refusals.
            guard action == nil, error.noControl, let touch, let r = element.rect else { throw error }
            guard found.receivesTouch() else {
                throw ToolError("\(describe(element)) is covered by another view or takes no touches, so a tap would not reach it")
            }
            try await touch.tap(at: ScreenPoint(x: r.x + r.width / 2, y: r.y + r.height / 2))
            via = "touch"
        }
        await settle()
        var out = element.json.objectValue ?? [:]
        if let via { out["via"] = .string(via) }
        return .object(out)
    }

    func fill(_ args: [JSON]) async throws -> JSON {
        guard args.count >= 2 else { throw ToolError("screen.fill takes a target and a text") }
        let target = try Target(args[0])
        let text = args[1].stringValue ?? args[1].text
        let options = args.count > 2 ? args[2] : nil
        let found = try await resolve(target, options: options, afterText: true) { $0.canFill }
        try refuseDisabled(found, options)
        if !found.canFill { throw ToolError("\(describe(found.element)) is not a text input") }
        if found.element.editable == false { throw ToolError("\(describe(found.element)) is not editable") }
        let outcome = try await found.fill(text, options: FillOptions(
            submit: options?["submit"]?.boolValue == true, type: options?["type"]?.boolValue == true))
        await settle()
        var out: [String: JSON] = ["filled": .string(outcome.filled), "element": try reread(found).element.json]
        if let warning = outcome.warning { out["warning"] = .string(warning) }
        return .object(out)
    }

    // MARK: scroll

    private enum Command { case to(Target), toEnd, toStart, by(Double) }

    private func command(_ arg: JSON?) throws -> Command? {
        guard let arg, arg != .null else { return nil }
        let names = ["to", "toEnd", "toStart", "by"]
        guard let m = arg.objectValue, names.contains(where: { m[$0] != nil }) else { return .to(try Target(arg)) }
        guard m.count == 1, let (key, value) = m.first else {
            throw ToolError("screen.scroll takes one of {to: target}, {toEnd:true}, {toStart:true} or {by: points}; got \(arg.text)")
        }
        if key == "to" { return .to(try Target(value)) }
        if key == "by" {
            guard let n = value.doubleValue else { throw ToolError("{by} is a number of points (negative scrolls back); got \(value.text)") }
            return .by(n)
        }
        guard value == .bool(true) else { throw ToolError("{\(key)} must be true; got \(value.text)") }
        return key == "toEnd" ? .toEnd : .toStart
    }

    private func mainScroller(_ all: ScreenCollection) -> (any ScreenScroller)? {
        all.scrollers.filter { !$0.isHidden && $0.visibleArea > 0 && $0.metrics.max > 0 }
            .max { $0.visibleArea < $1.visibleArea }
    }

    func scroll(_ args: [JSON]) async throws -> JSON {
        // `{within}` alone is the options argument with no command.
        var first = args.first
        var options = args.count > 1 ? args[1] : nil
        if args.count == 1, first?["within"] != nil { (first, options) = (nil, first) }
        let command = try command(first)
        let all = try collect()
        var within: (any ScreenScroller)?
        if let value = options?["within"] {
            let node = try resolveTarget(all.nodes, try Target(value), index: nil, offscreen: true)
            guard let scroller = node.scroller else { throw ToolError("\(describe(node.element)) is not a scrollable or inside one") }
            within = scroller
        }
        var scroller = within
        var target: (any ScreenNode)?
        if case .to(let wanted) = command {
            let node = try resolveTarget(all.nodes, wanted, index: options?["index"]?.intValue, offscreen: true)
            if let within {
                within.reveal(node)
                await settle()
                target = try reread(node)
            } else {
                guard node.scroller != nil else { throw ToolError("\(describe(node.element)) is not inside a scrollable") }
                target = try await bringIntoView(node)
                scroller = target?.scroller
            }
        } else {
            guard let list = scroller ?? mainScroller(all) else { throw ToolError("Nothing on screen scrolls") }
            scroller = list
            switch command {
            case .toEnd: list.scrollToEnd()
            case .toStart: list.scroll(to: 0)
            case .by(let n): list.scroll(to: min(list.metrics.max, max(0, list.metrics.offset + n)))
            case .to, nil: throw ToolError("screen.scroll takes a target, {toEnd:true}, {toStart:true} or {by: points}")
            }
            await settle()
        }
        var out: [String: JSON] = [:]
        if let metrics = scroller?.metrics {
            out["offset"] = .number((metrics.offset * 100).rounded() / 100)
            out["max"] = .number((metrics.max * 100).rounded() / 100)
        }
        if let target {
            out["element"] = target.element.json
            out["onScreen"] = .bool(target.onScreen)
        }
        return .object(out)
    }

    // MARK: touch

    private func synthesizer() throws -> any TouchSynthesizing {
        guard let touch else { throw ToolError("Touch synthesis is not available in this app (it needs the AgentBridge debug build)") }
        return touch
    }

    private func center(_ r: ScreenRect) -> ScreenPoint { ScreenPoint(x: r.x + r.width / 2, y: r.y + r.height / 2) }

    private func gesturePoint(_ value: JSON, _ name: String) throws -> ScreenPoint {
        guard let list = value.arrayValue, list.count == 2, let x = list[0].doubleValue, let y = list[1].doubleValue else {
            throw ToolError("\(name) is [x, y] in points; got \(value.text)")
        }
        return ScreenPoint(x: x, y: y)
    }

    private func gestureNumber(_ object: JSON?, _ key: String) throws -> Double? {
        guard let value = object?[key], value != .null else { return nil }
        guard let n = value.doubleValue else { throw ToolError("\"\(key)\" is a number; got \(value.text)") }
        return n
    }

    /// The arguments of the Android runtime: a direction or {from, to, by, direction, distance}, then {duration, steps}.
    private func drag(_ tool: String, _ args: [JSON], defaultMs: Double) async throws -> JSON {
        let touch = try synthesizer()
        let bounds = touch.bounds
        let usage = "\(tool) takes a direction (\"up\", \"down\", \"left\", \"right\") or {from, to, by, direction, distance}"
        guard let first = args.first, first != .null else { throw ToolError(usage) }
        var gesture = first
        if let direction = first.stringValue { gesture = ["direction": .string(direction)] }
        guard let object = gesture.objectValue else { throw ToolError("\(tool) takes a direction or an object; got \(first.text)") }
        let keys = ["from", "to", "by", "direction", "distance"]
        let unknown = object.keys.filter { !keys.contains($0) }.sorted()
        if !unknown.isEmpty {
            throw ToolError("Unknown \(tool) key \(unknown.map { JSON.string($0).text }.joined(separator: ", ")). Valid: \(keys.joined(separator: ", "))")
        }
        let options = args.count > 1 && args[1] != .null ? args[1] : nil
        if let options {
            guard let m = options.objectValue else { throw ToolError("\(tool) options are {duration, steps}; got \(options.text)") }
            let bad = m.keys.filter { !["duration", "steps"].contains($0) }.sorted()
            if !bad.isEmpty { throw ToolError("Unknown \(tool) option \(bad.map { JSON.string($0).text }.joined(separator: ", ")). Valid: duration, steps") }
        }
        let names = ["up", "down", "left", "right"]
        var direction: String?
        if let d = object["direction"], d != .null {
            guard let text = d.stringValue, names.contains(text) else { throw ToolError("direction is up, down, left or right; got \(d.text)") }
            direction = text
        }
        let given = ["to", "by", "direction"].filter { object[$0] != nil && object[$0] != .null }.count
        guard given == 1 else { throw ToolError("\(tool) needs exactly one of to, by or direction") }

        // A target starts the finger at its centre; no start means the middle of the screen.
        var start: ScreenPoint?
        var size = Double.nan
        if let raw = object["from"], raw != .null {
            if raw.arrayValue != nil {
                start = try gesturePoint(raw, "from")
            } else {
                let found = try await resolve(try Target(raw), options: nil) { _ in true }
                guard let rect = found.element.rect else { throw ToolError("\(describe(found.element)) has no position to start from") }
                size = direction == "left" || direction == "right" ? rect.width : rect.height
                start = center(rect)
            }
        }
        let vertical = direction == "up" || direction == "down"
        if size.isNaN { size = vertical ? bounds.height : bounds.width }
        let distance = try gestureNumber(gesture, "distance") ?? size * 0.6
        guard distance > 0 else { throw ToolError("distance is more than 0 points") }
        let mid = center(bounds)

        let from: ScreenPoint, to: ScreenPoint
        if let direction {
            let dx = direction == "left" ? -distance : direction == "right" ? distance : 0
            let dy = direction == "up" ? -distance : direction == "down" ? distance : 0
            from = start ?? ScreenPoint(x: mid.x - dx / 2, y: mid.y - dy / 2)
            to = ScreenPoint(x: from.x + dx, y: from.y + dy)
        } else {
            from = start ?? mid
            if let end = object["to"], end != .null {
                to = try gesturePoint(end, "to")
            } else {
                let by = try gesturePoint(object["by"]!, "by")
                to = ScreenPoint(x: from.x + by.x, y: from.y + by.y)
            }
        }
        let duration = try gestureNumber(options, "duration") ?? defaultMs
        guard duration >= 16 else { throw ToolError("duration is at least 16 ms; got \(duration)") }
        var steps = max(2, Int((duration / 16).rounded()))
        if let given = options?["steps"], given != .null {
            guard let n = given.intValue else { throw ToolError("\"steps\" is a number; got \(given.text)") }
            steps = n
        }
        guard (1...500).contains(steps) else { throw ToolError("steps is between 1 and 500; got \(steps)") }
        func inside(_ p: ScreenPoint) -> Bool {
            p.x >= bounds.x && p.x <= bounds.x + bounds.width && p.y >= bounds.y && p.y <= bounds.y + bounds.height
        }
        guard inside(from) else { throw ToolError("The \(tool) starts at \(point(from).text), which is off screen") }
        let path = (0...steps).map { i -> ScreenPoint in
            let t = Double(i) / Double(steps)
            return ScreenPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
        }
        // A swipe lifts at speed and flings; a pan rests before it lifts.
        try await touch.drag(along: path, durationMs: Int(duration.rounded()), fling: tool == "screen.swipe")
        await settle()
        return ["from": point(from), "to": point(to), "duration": .number(duration.rounded()), "steps": JSON(steps)]
    }

    func swipe(_ args: [JSON]) async throws -> JSON { try await drag("screen.swipe", args, defaultMs: 250) }
    func pan(_ args: [JSON]) async throws -> JSON { try await drag("screen.pan", args, defaultMs: 600) }

    private func point(_ p: ScreenPoint) -> JSON {
        [.number((p.x * 100).rounded() / 100), .number((p.y * 100).rounded() / 100)]
    }
}
#endif
