#if DEBUG
import Foundation

/// `defaults.*` over UserDefaults. Each key the agent changes is journaled with
/// what was there and what the agent wrote; `defaults.restore` puts the old value
/// back only while the agent's is still the one stored.
final class DefaultsStore: @unchecked Sendable {
    private static let reserved = "agentBridge."

    /// A missing `original` or `written` means the key was absent.
    private struct Change {
        var original: Any?
        var written: Any?
    }

    private let defaults: UserDefaults
    private let domain: String?
    private let file: URL
    private let version: String
    private let lock = NSLock()
    private var changes: [String: Change] = [:]

    init(
        _ defaults: UserDefaults = .standard, domain: String? = Bundle.main.bundleIdentifier,
        storage: BridgeStorage = .standard, version: String = appVersion()
    ) {
        self.defaults = defaults
        self.domain = domain
        file = storage.directory.appendingPathComponent("defaults-journal.plist")
        self.version = version
        load()
    }

    private func load() {
        guard let data = try? Data(contentsOf: file) else { return }
        let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        // An update may have changed what the keys mean: old values must not come back.
        guard plist?["version"] as? String == version, let saved = plist?["changes"] as? [String: [String: Any]] else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        changes = saved.mapValues { Change(original: $0["original"], written: $0["written"]) }
    }

    private func save(_ changes: [String: Change]) throws {
        if changes.isEmpty {
            if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
            return
        }
        let saved = changes.mapValues { change -> [String: Any] in
            var m: [String: Any] = [:]
            m["original"] = change.original
            m["written"] = change.written
            return m
        }
        let data = try PropertyListSerialization.data(
            fromPropertyList: ["version": version, "changes": saved], format: .binary, options: 0)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
    }

    /// What the app itself stored: not a registered or system-wide fallback.
    private func stored(_ key: String) -> Any? {
        guard let domain else { return defaults.object(forKey: key) }
        return defaults.persistentDomain(forName: domain)?[key]
    }

    private static func same(_ a: Any?, _ b: Any?) -> Bool {
        guard let a, let b else { return a == nil && b == nil }
        return (a as AnyObject).isEqual(b as AnyObject)
    }

    private func check(_ key: String) throws {
        if key.hasPrefix(Self.reserved) { throw ToolError("\(key) is agent-bridge's own key") }
    }

    func get(_ key: String) throws -> JSON {
        try check(key)
        return defaults.object(forKey: key).map(JSON.init(plist:)) ?? .null
    }

    func set(_ key: String, _ value: JSON) throws {
        try write(key, try value.plist())
    }

    func remove(_ key: String) throws {
        try write(key, nil)
    }

    private func write(_ key: String, _ value: Any?) throws {
        try check(key)
        lock.lock(); defer { lock.unlock() }
        let current = stored(key)
        var next = changes
        // A value the app wrote since the agent's is the newer original.
        let original: Any? = next[key].flatMap { Self.same(current, $0.written) ? $0 : nil }.map(\.original) ?? current
        next[key] = Change(original: original, written: value)
        // Journaled first, so a kill in between never leaves a change without its undo.
        try save(next)
        changes = next
        if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
    }

    /// The keys `restore` would put back.
    var changed: [String] {
        lock.lock(); defer { lock.unlock() }
        return changes.filter { Self.same(stored($0.key), $0.value.written) }.keys.sorted()
    }

    func restore() throws -> (restored: [String], skipped: [String]) {
        lock.lock(); defer { lock.unlock() }
        var restored: [String] = []
        var skipped: [String] = []
        for (key, change) in changes.sorted(by: { $0.key < $1.key }) {
            guard Self.same(stored(key), change.written) else {
                skipped.append(key)
                continue
            }
            if let value = change.original { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
            restored.append(key)
        }
        changes = [:]
        try save(changes)
        return (restored, skipped)
    }

    func tools() -> [String: Tool] {
        @Sendable func key(_ args: [JSON], _ tool: String) throws -> String {
            guard let key = args.first?.stringValue, !key.isEmpty else { throw ToolError("\(tool) takes a key") }
            return key
        }
        return [
            "defaults.get": Tool(
                description: "Read a UserDefaults value: [key]. Null when unset.", maxArgs: 1,
                run: .background { args in try self.get(try key(args, "defaults.get")) }),
            "defaults.set": Tool(
                description: "Write a UserDefaults value: [key, value]. bridge.restore puts the old one back.", maxArgs: 2,
                run: .background { args in
                    let name = try key(args, "defaults.set")
                    guard args.count == 2 else { throw ToolError("defaults.set takes a key and a value") }
                    try self.set(name, args[1])
                    return try self.get(name)
                }),
            "defaults.remove": Tool(
                description: "Remove a UserDefaults value: [key]. bridge.restore puts it back.", maxArgs: 1,
                run: .background { args in
                    try self.remove(try key(args, "defaults.remove"))
                    return true
                }),
            "defaults.restore": Tool(
                description: "Put back every UserDefaults key changed through defaults.set and defaults.remove, except those the app has changed since (reported as skipped).",
                run: .background { _ in
                    let done = try self.restore()
                    var out: [String: JSON] = ["restored": .array(done.restored.map(JSON.string))]
                    if !done.skipped.isEmpty { out["skipped"] = .array(done.skipped.map(JSON.string)) }
                    return .object(out)
                },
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
