import XCTest

@testable import AgentBridgeCore

final class RegistryTests: XCTestCase {
    private func call(_ registry: Registry, _ tool: String, _ args: [JSON] = []) async -> ResultMessage {
        await registry.dispatch(CallMessage(id: "1", tool: tool, args: args), from: "dev")
    }

    func testRestoreAndPending() async throws {
        let registry = Registry()
        let suite = "agent-bridge-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("before", forKey: "kept")
        for (name, tool) in DefaultsStore(defaults, domain: suite).tools() { registry.add(name, tool) }

        var result = await call(registry, "defaults.set", ["kept", "after"])
        XCTAssertEqual(result.value, "after")
        XCTAssertEqual(result.pending, ["defaults"])
        _ = await call(registry, "defaults.set", ["new", ["a": 1, "b": true]])
        result = await call(registry, "defaults.get", ["new"])
        XCTAssertEqual(result.value, ["a": 1, "b": true])
        _ = await call(registry, "defaults.remove", ["kept"])
        result = await call(registry, "bridge.pending")
        XCTAssertEqual(result.value, ["defaults": ["kept", "new"]])

        result = await call(registry, "bridge.restore")
        XCTAssertNil(result.pending)
        XCTAssertEqual(defaults.string(forKey: "kept"), "before")
        XCTAssertNil(defaults.object(forKey: "new"))
    }

    func testNullAndTooManyArgumentsAreRefused() async {
        let registry = Registry()
        for (name, tool) in DefaultsStore().tools() { registry.add(name, tool) }
        var result = await call(registry, "defaults.set", ["k", .null])
        XCTAssertFalse(result.ok)
        result = await call(registry, "defaults.get", ["a", "b"])
        XCTAssertTrue(result.error?.contains("at most 1 argument") == true)
    }

    func testPublicRegistration() async {
        var count = 0
        AgentBridge.register("t.add", description: "Adds") { args in
            count += args.first?.intValue ?? 0
            return JSON(count)
        }
        AgentBridge.registerOffMain("t.main") { _ in JSON(pthread_main_np() != 0) }
        AgentBridge.registerRestore("t", pending: { count == 0 ? nil : true }) {
            count = 0
            return "reset"
        }
        let registry = Bridge.shared.registry
        let added = await call(registry, "t.add", [2])
        XCTAssertEqual(added.value, 2)
        XCTAssertEqual(added.pending, ["t"])
        let thread = await call(registry, "t.main")
        XCTAssertEqual(thread.value, false)
        let restored = await call(registry, "bridge.restore")
        XCTAssertEqual(restored.value?["t.restore"], "reset")
        XCTAssertEqual(count, 0)
        for name in ["t.add", "t.main", "t.restore"] { AgentBridge.unregister(name) }
    }

    func testLoggedErrorsGoWithTheNextRealReply() async {
        let registry = Registry()
        registry.logs.record("warn", "careful")
        registry.logs.record("error", "bad")
        let ping = await call(registry, "bridge.ping")
        XCTAssertNil(ping.logs)
        let tools = await call(registry, "bridge.tools")
        XCTAssertEqual(tools.logs?.map(\.message), ["bad"])
        let logs = await call(registry, "bridge.logs", [["level": "warn"]])
        XCTAssertNil(logs.logs)
        XCTAssertEqual(logs.value?.arrayValue?.count, 1)
    }
}
