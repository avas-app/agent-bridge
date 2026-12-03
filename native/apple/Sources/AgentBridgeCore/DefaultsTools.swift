#if DEBUG
import Foundation

/// `defaults.*` over UserDefaults. The first change to a key remembers what was
/// stored under it, which `defaults.restore` puts back.
final class DefaultsStore: @unchecked Sendable {
    private let defaults: UserDefaults
    private let domain: String?
    private let lock = NSLock()
    private var originals: [String: Any?] = [:]

    init(_ defaults: UserDefaults = .standard, domain: String? = Bundle.main.bundleIdentifier) {
        self.defaults = defaults
        self.domain = domain
    }

    /// What the app itself stored: not a registered or system-wide fallback.
    private func stored(_ key: String) -> Any? {
        guard let domain else { return defaults.object(forKey: key) }
        return defaults.persistentDomain(forName: domain)?[key]
    }

    func get(_ key: String) -> JSON {
        defaults.object(forKey: key).map(JSON.init(plist:)) ?? .null
    }

    func set(_ key: String, _ value: JSON) throws {
        let plist = try value.plist()
        lock.lock(); defer { lock.unlock() }
        remember(key)
        defaults.set(plist, forKey: key)
    }

    func remove(_ key: String) {
        lock.lock(); defer { lock.unlock() }
        remember(key)
        defaults.removeObject(forKey: key)
    }

    private func remember(_ key: String) {
        if originals.index(forKey: key) == nil { originals.updateValue(stored(key), forKey: key) }
    }

    var changed: [String] {
        lock.lock(); defer { lock.unlock() }
        return originals.keys.sorted()
    }

    func restore() -> [String] {
        lock.lock(); defer { lock.unlock() }
        for (key, value) in originals {
            if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
        }
        let keys = originals.keys.sorted()
        originals.removeAll()
        return keys
    }

    func tools() -> [String: Tool] {
        @Sendable func key(_ args: [JSON], _ tool: String) throws -> String {
            guard let key = args.first?.stringValue, !key.isEmpty else { throw ToolError("\(tool) takes a key") }
            return key
        }
        return [
            "defaults.get": Tool(
                description: "Read a UserDefaults value: [key]. Null when unset.", maxArgs: 1,
                run: .background { args in self.get(try key(args, "defaults.get")) }),
            "defaults.set": Tool(
                description: "Write a UserDefaults value: [key, value]. bridge.restore puts the old one back.", maxArgs: 2,
                run: .background { args in
                    let name = try key(args, "defaults.set")
                    guard args.count == 2 else { throw ToolError("defaults.set takes a key and a value") }
                    try self.set(name, args[1])
                    return self.get(name)
                }),
            "defaults.remove": Tool(
                description: "Remove a UserDefaults value: [key]. bridge.restore puts it back.", maxArgs: 1,
                run: .background { args in
                    self.remove(try key(args, "defaults.remove"))
                    return true
                }),
            "defaults.restore": Tool(
                description: "Put back every UserDefaults key changed through defaults.set and defaults.remove.",
                run: .background { _ in ["restored": .array(self.restore().map(JSON.string))] },
                pending: {
                    let keys = self.changed
                    return keys.isEmpty ? nil : .array(keys.map(JSON.string))
                }),
        ]
    }
}

extension JSON {
    init(plist value: Any) {
        switch value {
        case let v as NSNumber:
            self = CFGetTypeID(v) == CFBooleanGetTypeID() ? .bool(v.boolValue) : .number(v.doubleValue)
        case let v as String: self = .string(v)
        case let v as [Any]: self = .array(v.map(JSON.init(plist:)))
        case let v as [String: Any]: self = .object(v.mapValues(JSON.init(plist:)))
        case let v as Date: self = .string(ISO8601DateFormatter().string(from: v))
        case let v as Data: self = .object(["base64": .string(v.base64EncodedString())])
        default: self = .string(String(describing: value))
        }
    }

    func plist() throws -> Any {
        switch self {
        case .null: throw ToolError("UserDefaults can't store null; use defaults.remove")
        case .bool(let v): return v
        case .number(let v): return Int(exactly: v).map { $0 as Any } ?? v
        case .string(let v): return v
        case .array(let v): return try v.map { try $0.plist() }
        case .object(let v): return try v.mapValues { try $0.plist() }
        }
    }
}
#endif
