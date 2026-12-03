import Foundation

public enum ElementKind: String, Sendable, CaseIterable {
    case button, input, text, view, webview
}

/// In window points.
public struct ScreenRect: Sendable, Equatable {
    public var x, y, width, height: Double
    public init(x: Double, y: Double, width: Double, height: Double) {
        (self.x, self.y, self.width, self.height) = (x, y, width, height)
    }
}

/// The same shape as the JS runtime's `ScreenElement`, plus `source` and `native`.
public struct ScreenElement: Sendable, Equatable {
    public enum Checked: Sendable, Equatable { case yes, no, mixed }

    public var kind: ElementKind
    public var text: String?
    public var testID: String?
    public var label: String?
    public var placeholder: String?
    public var value: String?
    public var editable: Bool?
    public var role: String?
    public var disabled: Bool?
    public var checked: Checked?
    public var selected: Bool?
    public var expanded: Bool?
    public var actions: [String]?
    public var rect: ScreenRect?
    /// Only in `screen.snapshot({all: true})`.
    public var onScreen: Bool?
    /// Only in `screen.snapshot({all: true})`: on a screen the user can't reach.
    public var hidden: Bool?
    public var source: String?
    /// The native class behind the element.
    public var native: String?

    public init(kind: ElementKind) { self.kind = kind }

    public var json: JSON {
        var m: [String: JSON] = ["kind": .string(kind.rawValue)]
        let strings = [
            "text": text, "testID": testID, "label": label, "placeholder": placeholder,
            "value": value, "role": role, "source": source, "native": native,
        ]
        for (key, v) in strings { if let v { m[key] = .string(v) } }
        let flags = [
            "editable": editable, "disabled": disabled, "selected": selected,
            "expanded": expanded, "onScreen": onScreen, "hidden": hidden,
        ]
        for (key, v) in flags { if let v { m[key] = .bool(v) } }
        if let checked { m["checked"] = checked == .mixed ? "mixed" : .bool(checked == .yes) }
        if let actions { m["actions"] = .array(actions.map(JSON.string)) }
        m["rect"] = rect.map { ["x": .number($0.x), "y": .number($0.y), "width": .number($0.width), "height": .number($0.height)] } ?? .null
        return .object(m)
    }
}
