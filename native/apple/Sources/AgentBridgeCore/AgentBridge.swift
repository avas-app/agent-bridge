import Foundation

/// Lets coding agents drive a running debug build. Everything here does nothing in Release.
public enum AgentBridge {
    /// Registers a tool that runs on the main actor. Registering a name again replaces it.
    public static func register(
        _ name: String, description: String? = nil,
        run: @escaping @MainActor ([JSON]) async throws -> JSON
    ) {
        #if DEBUG
        Bridge.shared.registry.add(name, Tool(description: description, run: .main { try await run($0) }))
        #endif
    }

    /// Registers a tool that runs off the main thread.
    public static func registerOffMain(
        _ name: String, description: String? = nil,
        run: @escaping @Sendable ([JSON]) async throws -> JSON
    ) {
        #if DEBUG
        Bridge.shared.registry.add(name, Tool(description: description, run: .background { try await run($0) }))
        #endif
    }

    /// Registers `<area>.restore`, which `bridge.restore` runs. `pending` says what
    /// it would undo (`true` or detail), or nil when there is nothing.
    public static func registerRestore(
        _ area: String, description: String? = nil,
        pending: @escaping @MainActor () -> JSON?,
        run: @escaping @MainActor () async throws -> JSON
    ) {
        #if DEBUG
        let base = area.hasSuffix(".restore") ? String(area.dropLast(".restore".count)) : area
        Bridge.shared.registry.add(
            "\(base).restore",
            Tool(description: description ?? "Undo what the agent changed in \(base).",
                 run: .main { _ in try await run() }, pending: pending))
        #endif
    }

    public static func unregister(_ name: String) {
        #if DEBUG
        Bridge.shared.registry.remove(name)
        #endif
    }

    /// Goes with the next reply, and into `bridge.logs`.
    public static func logError(_ message: String) {
        #if DEBUG
        Bridge.shared.registry.logs.record("error", message)
        #endif
    }

    public static func logWarning(_ message: String) {
        #if DEBUG
        Bridge.shared.registry.logs.record("warn", message)
        #endif
    }

    /// Adds a source of screen elements and the `screen.*` tools over all of them.
    @MainActor
    public static func addScreenEngine(_ engine: any ScreenEngine) {
        #if DEBUG
        Bridge.shared.addScreenEngine(engine)
        #endif
    }

    /// Sets how `screen.swipe`, `screen.pan` and taps are delivered.
    @MainActor
    public static func setTouchSynthesizer(_ touch: any TouchSynthesizing) {
        #if DEBUG
        Bridge.shared.screenTools().touch = touch
        #endif
    }

    /// Disconnects from the daemon. Registered tools are kept.
    public static func stop() {
        #if DEBUG
        Bridge.shared.stop()
        #endif
    }

    /// The core of `start`; the platform module adds its tools first.
    package static func connect(url: URL?, token: String?, name: String?, platform: String) {
        #if DEBUG
        Bridge.shared.start(url: url, token: token, name: name, platform: platform)
        #endif
    }

}

#if DEBUG
/// Found by scanning a binary: it must never be in a Release build.
let runtimeMarker = "AGENT_BRIDGE_NATIVE_RUNTIME"

final class Bridge: @unchecked Sendable {
    static let shared = Bridge()

    let registry = Registry()
    private let deviceId = randomId()
    private lazy var defaults = DefaultsStore()
    private let lock = NSLock()
    private var client: DaemonClient?
    private var screen: ScreenTools?

    /// Built-ins never replace a tool the app registered first.
    private func addBuiltins(_ tools: [String: Tool]) {
        for (name, tool) in tools where registry.tool(name) == nil { registry.add(name, tool) }
    }

    func start(url: URL?, token: String?, name: String?, platform: String) {
        addBuiltins(defaults.tools())
        addBuiltins(["app.info": appInfoTool(platform: platform)])
        addBuiltins(networkTools())
        URLProtocol.registerClass(MockURLProtocol.self)
        let target = url ?? URL(string: "ws://localhost:8099")!
        let registry = registry
        let deviceId = deviceId
        let installId = BridgeStorage.standard.installId()
        let appName = name ?? AgentBridgeCore.appName()
        let client = DaemonClient(
            options: DaemonClientOptions(url: target, token: token), registry: registry,
            device: {
                DeviceInfo(
                    deviceId: deviceId, installId: installId, name: appName, platform: platform,
                    protocolVersion: Double(protocolVersion), runtime: platform == "ios" ? "ios" : nil,
                    loadId: registry.loadId, tools: registry.list())
            })
        lock.lock()
        let old = self.client
        self.client = client
        lock.unlock()
        NSLog("agent-bridge: connecting to %@ (%@)", target.absoluteString, runtimeMarker)
        Task {
            await old?.stop()
            await client.start()
        }
    }

    func stop() {
        lock.lock()
        let old = client
        client = nil
        lock.unlock()
        _ = MockStore.shared.remove(id: nil)
        Task { await old?.stop() }
    }

    @MainActor
    func screenTools() -> ScreenTools {
        if let screen { return screen }
        let tools = ScreenTools()
        screen = tools
        addBuiltins(tools.tools())
        return tools
    }

    @MainActor
    func addScreenEngine(_ engine: any ScreenEngine) {
        screenTools().engines.append(engine)
    }
}
#endif
