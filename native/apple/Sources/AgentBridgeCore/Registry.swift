#if DEBUG
import Foundation

enum ToolRun: @unchecked Sendable {
    case main(@MainActor ([JSON]) async throws -> JSON?)
    case background(@Sendable ([JSON]) async throws -> JSON?)

    func callAsFunction(_ args: [JSON]) async throws -> JSON? {
        switch self {
        case .main(let run): return try await onMain(run, args)
        case .background(let run): return try await run(args)
        }
    }
}

@MainActor
private func onMain(_ run: @MainActor ([JSON]) async throws -> JSON?, _ args: [JSON]) async throws -> JSON? {
    try await run(args)
}

struct Tool: @unchecked Sendable {
    var description: String?
    var maxArgs: Int?
    var run: ToolRun
    /// For `*.restore` tools: what it could undo now, nil or false for nothing.
    var pending: (@MainActor () -> JSON?)?
}

final class Registry: @unchecked Sendable {
    let logs = LogCapture()
    let loadId: String
    private let lock = NSLock()
    private var tools: [String: Tool] = [:]
    private var listeners: [UUID: @Sendable () -> Void] = [:]

    init(loadId: String = randomId()) {
        self.loadId = loadId
        for (name, tool) in bridgeTools(self) { tools[name] = tool }
    }

    func add(_ name: String, _ tool: Tool) {
        lock.lock()
        tools[name] = tool
        let notify = Array(listeners.values)
        lock.unlock()
        notify.forEach { $0() }
    }

    func remove(_ name: String) {
        lock.lock()
        tools[name] = nil
        let notify = Array(listeners.values)
        lock.unlock()
        notify.forEach { $0() }
    }

    func onChange(_ listener: @escaping @Sendable () -> Void) -> UUID {
        lock.lock(); defer { lock.unlock() }
        let id = UUID()
        listeners[id] = listener
        return id
    }

    func removeListener(_ id: UUID) {
        lock.lock(); defer { lock.unlock() }
        listeners[id] = nil
    }

    func all() -> [(name: String, tool: Tool)] {
        lock.lock(); defer { lock.unlock() }
        return tools.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    }

    func tool(_ name: String) -> Tool? {
        lock.lock(); defer { lock.unlock() }
        return tools[name]
    }

    func list() -> [ToolInfo] {
        all().map { ToolInfo(name: $0.name, description: $0.tool.description) }
    }

    /// With `detail` false only the area names matter.
    @MainActor
    func pendingByArea() -> [String: JSON] {
        var out: [String: JSON] = [:]
        for (name, tool) in all() where name.hasSuffix(".restore") && name != "bridge.restore" {
            guard let found = tool.pending?(), found != .null, found != .bool(false) else { continue }
            out[String(name.dropLast(".restore".count))] = found
        }
        return out
    }

    func dispatch(_ call: CallMessage, from: String) async -> ResultMessage {
        // The client's health ping and pending check must not take errors meant for the next real call.
        let quiet = call.tool == "bridge.ping" || call.tool == "bridge.pending"
        if !quiet { logs.begin(call.tool) }
        var result = await run(call, from: from)
        if !quiet { logs.end(call.tool) }
        result.loadId = loadId
        // After the tool ran, so a reply shows the state it left behind.
        let areas = await pendingByArea().keys.sorted()
        if !areas.isEmpty { result.pending = areas }
        if !quiet {
            let errors = logs.takeErrors()
            if !errors.isEmpty { result.logs = errors }
        }
        return result
    }

    private func run(_ call: CallMessage, from: String) async -> ResultMessage {
        let start = DispatchTime.now().uptimeNanoseconds
        func ms() -> Double { (Double(DispatchTime.now().uptimeNanoseconds - start) / 10_000).rounded() / 100 }
        do {
            guard let tool = tool(call.tool) else {
                throw ToolError("Unknown tool \"\(call.tool)\". Known: \(list().map(\.name).joined(separator: ", "))")
            }
            let args = call.args ?? []
            if let max = tool.maxArgs, args.count > max {
                throw ToolError("\(call.tool) takes at most \(max) argument\(max == 1 ? "" : "s"), got \(args.count). A JSON array is spread into the arguments; wrap it once more to pass an array as one argument.")
            }
            let value = try await tool.run(args)
            return ResultMessage(id: call.id, from: from, ok: true, value: value, ms: ms())
        } catch {
            return ResultMessage(id: call.id, from: from, ok: false, error: errorText(error), ms: ms())
        }
    }
}

func errorText(_ error: Error) -> String {
    if let error = error as? ToolError { return error.message }
    if let error = error as? LocalizedError, let text = error.errorDescription { return text }
    return String(describing: error)
}

func randomId() -> String {
    String((0..<8).map { _ in "0123456789abcdefghijklmnopqrstuvwxyz".randomElement()! })
}
#endif
