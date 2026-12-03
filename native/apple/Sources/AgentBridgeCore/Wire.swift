// Messages between an app and `agent-bridge daemon` (docs/protocol.md).
#if DEBUG
import Foundation

let protocolVersion = 1

struct ToolInfo: Equatable, Sendable {
    var name: String
    var description: String?
}

struct DeviceInfo: Equatable, Sendable {
    var deviceId: String
    var installId: String?
    var name: String
    var platform: String
    var protocolVersion: Double
    var runtime: String?
    var loadId: String?
    var tools: [ToolInfo]
}

struct LogEntry: Equatable, Sendable {
    var level: String
    var message: String
    var stack: String?
    var at: Double
    var during: String?
    var after: String?
}

struct CallMessage: Equatable, Sendable {
    var id: String
    var tool: String
    var args: [JSON]?
    var journalAck: String?
    var journalKey: String?
}

struct ResultMessage: Equatable, Sendable {
    var id: String
    var from: String
    var ok: Bool
    /// Nil is `undefined`: no `value` field.
    var value: JSON?
    var error: String?
    var ms: Double
    var logs: [LogEntry]?
    var loadId: String?
    var pending: [String]?
    var journal: Double?
    var journalData: [String: JSON]?
}

enum Sender { case app, daemon }

enum WireMessage: Equatable, Sendable {
    case hello(protocolVersion: Int, token: String?, device: DeviceInfo)
    case result(ResultMessage)
    case event(name: String, data: JSON?)
    case toolsChanged([ToolInfo])
    case welcome(protocolVersion: Int)
    case error(code: String, message: String)
    case call(CallMessage)
    case listTools

    /// Nil for a `type` this version doesn't know. Throws on a malformed message.
    static func parse(_ frame: String, from sender: Sender) throws -> WireMessage? {
        let json: JSON
        do { json = try JSON.parse(frame) } catch { throw invalid("not JSON") }
        guard let m = json.objectValue, let type = m["type"]?.stringValue, !type.isEmpty else {
            throw invalid("expected an object with a type")
        }
        let f = Fields(m)
        switch (sender, type) {
        case (.app, "hello"):
            return .hello(
                protocolVersion: try f.integer("protocolVersion"),
                token: try f.optionalString("token"),
                device: try device(m["device"]))
        case (.app, "result"):
            let ok = try f.bool("ok")
            var result = ResultMessage(
                id: try f.text("id"), from: try f.text("from"), ok: ok, value: m["value"],
                ms: try f.number("ms"))
            if !ok { result.error = try f.string("error") }
            if let logs = m["logs"] {
                guard let list = logs.arrayValue else { throw invalid("logs must be an array") }
                result.logs = try list.map(log)
            }
            result.loadId = try f.optionalString("loadId")
            if let pending = m["pending"] {
                guard let list = pending.arrayValue else { throw invalid("pending must be an array") }
                result.pending = list.compactMap(\.stringValue)
            }
            if m["journal"] != nil { result.journal = try f.number("journal") }
            result.journalData = m["journalData"]?.objectValue
            return .result(result)
        case (.app, "event"):
            return .event(name: try f.text("name"), data: m["data"])
        case (.app, "toolsChanged"):
            return .toolsChanged(try tools(m["tools"]))
        case (.daemon, "welcome"):
            return .welcome(protocolVersion: try f.integer("protocolVersion"))
        case (.daemon, "error"):
            return .error(code: try f.text("code"), message: try f.string("message"))
        case (.daemon, "call"):
            var args: [JSON]?
            if let value = m["args"] {
                guard let list = value.arrayValue else { throw invalid("args must be an array") }
                args = list
            }
            return .call(CallMessage(
                id: try f.text("id"), tool: try f.text("tool"), args: args,
                journalAck: try f.optionalString("journalAck"),
                journalKey: try f.optionalString("journalKey")))
        case (.daemon, "listTools"):
            return .listTools
        default:
            return nil
        }
    }

    var json: JSON {
        var m: [String: JSON] = [:]
        switch self {
        case .hello(let version, let token, let device):
            m = ["type": "hello", "protocolVersion": JSON(version), "device": device.json]
            m["token"] = token.map(JSON.string)
        case .result(let r):
            m = ["type": "result", "id": .string(r.id), "from": .string(r.from), "ok": .bool(r.ok), "ms": .number(r.ms)]
            m["value"] = r.value
            m["error"] = r.error.map(JSON.string)
            m["logs"] = r.logs.map { .array($0.map(\.json)) }
            m["loadId"] = r.loadId.map(JSON.string)
            m["pending"] = r.pending.map { .array($0.map(JSON.string)) }
            m["journal"] = r.journal.map(JSON.number)
            m["journalData"] = r.journalData.map(JSON.object)
        case .event(let name, let data):
            m = ["type": "event", "name": .string(name)]
            m["data"] = data
        case .toolsChanged(let tools):
            m = ["type": "toolsChanged", "tools": .array(tools.map(\.json))]
        case .welcome(let version):
            m = ["type": "welcome", "protocolVersion": JSON(version)]
        case .error(let code, let message):
            m = ["type": "error", "code": .string(code), "message": .string(message)]
        case .call(let c):
            m = ["type": "call", "id": .string(c.id), "tool": .string(c.tool)]
            m["args"] = c.args.map(JSON.array)
            m["journalAck"] = c.journalAck.map(JSON.string)
            m["journalKey"] = c.journalKey.map(JSON.string)
        case .listTools:
            m = ["type": "listTools"]
        }
        return .object(m)
    }

    private static func device(_ value: JSON?) throws -> DeviceInfo {
        guard let m = value?.objectValue else { throw invalid("device must be an object") }
        let f = Fields(m)
        let runtime = try f.optionalString("runtime")
        if let runtime, !["rn", "nitroui", "ios", "android", "web"].contains(runtime) {
            throw invalid("unknown device.runtime")
        }
        return DeviceInfo(
            deviceId: try f.text("deviceId"), installId: try f.optionalString("installId"),
            name: try f.text("name"), platform: try f.text("platform"),
            protocolVersion: try f.number("protocol"), runtime: runtime,
            loadId: try f.optionalString("loadId"), tools: try tools(m["tools"]))
    }

    private static func tools(_ value: JSON?) throws -> [ToolInfo] {
        guard let list = value?.arrayValue else { throw invalid("tools must be an array") }
        return try list.map {
            guard let m = $0.objectValue else { throw invalid("each tool needs a name") }
            let f = Fields(m)
            return ToolInfo(name: try f.text("name"), description: try f.optionalString("description"))
        }
    }

    private static func log(_ value: JSON) throws -> LogEntry {
        guard let m = value.objectValue else { throw invalid("a log entry must be an object") }
        let f = Fields(m)
        return LogEntry(
            level: try f.text("level"), message: try f.string("message"),
            stack: try f.optionalString("stack"), at: try f.number("at"),
            during: try f.optionalString("during"), after: try f.optionalString("after"))
    }
}

private func invalid(_ what: String) -> ToolError { ToolError("Invalid message: \(what)") }

private struct Fields {
    let m: [String: JSON]
    init(_ m: [String: JSON]) { self.m = m }

    func string(_ key: String) throws -> String {
        guard let v = m[key]?.stringValue else { throw invalid("\(key) must be a string") }
        return v
    }
    func text(_ key: String) throws -> String {
        let v = try string(key)
        if v.isEmpty { throw invalid("\(key) must be a non-empty string") }
        return v
    }
    func optionalString(_ key: String) throws -> String? {
        m[key] == nil ? nil : try string(key)
    }
    func number(_ key: String) throws -> Double {
        guard let v = m[key]?.doubleValue else { throw invalid("\(key) must be a number") }
        return v
    }
    func integer(_ key: String) throws -> Int {
        guard let v = m[key]?.intValue else { throw invalid("\(key) must be an integer") }
        return v
    }
    func bool(_ key: String) throws -> Bool {
        guard let v = m[key]?.boolValue else { throw invalid("\(key) must be a boolean") }
        return v
    }
}

extension ToolInfo {
    var json: JSON {
        var m: [String: JSON] = ["name": .string(name)]
        m["description"] = description.map(JSON.string)
        return .object(m)
    }
}

extension DeviceInfo {
    var json: JSON {
        var m: [String: JSON] = [
            "deviceId": .string(deviceId), "name": .string(name), "platform": .string(platform),
            "protocol": .number(protocolVersion), "tools": .array(tools.map(\.json)),
        ]
        m["installId"] = installId.map(JSON.string)
        m["runtime"] = runtime.map(JSON.string)
        m["loadId"] = loadId.map(JSON.string)
        return .object(m)
    }
}

extension LogEntry {
    var json: JSON {
        var m: [String: JSON] = ["level": .string(level), "message": .string(message), "at": .number(at)]
        m["stack"] = stack.map(JSON.string)
        m["during"] = during.map(JSON.string)
        m["after"] = after.map(JSON.string)
        return .object(m)
    }
}
#endif
