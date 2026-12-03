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
        let storage = temporaryStorage()
        defer { try? FileManager.default.removeItem(at: storage.directory) }
        for (name, tool) in DefaultsStore(defaults, domain: suite, storage: storage).tools() { registry.add(name, tool) }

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

    private func temporaryStorage() -> BridgeStorage {
        BridgeStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent("agent-bridge-\(UUID().uuidString)"))
    }

    private func withDefaults(_ run: (UserDefaults, String, BridgeStorage) async throws -> Void) async throws {
        let suite = "agent-bridge-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let storage = temporaryStorage()
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: storage.directory)
        }
        try await run(defaults, suite, storage)
    }

    private func defaultsRegistry(_ store: DefaultsStore) -> Registry {
        let registry = Registry()
        for (name, tool) in store.tools() { registry.add(name, tool) }
        return registry
    }

    func testRestoreKeepsAValueTheAppChangedSince() async throws {
        try await withDefaults { defaults, suite, storage in
            defaults.set("before", forKey: "a")
            defaults.set("before", forKey: "b")
            let registry = defaultsRegistry(DefaultsStore(defaults, domain: suite, storage: storage))
            _ = await call(registry, "defaults.set", ["a", "agent"])
            _ = await call(registry, "defaults.set", ["b", "agent"])
            _ = await call(registry, "defaults.remove", ["c"])
            defaults.set("app", forKey: "a")
            defaults.set("app", forKey: "c")
            let pending = await call(registry, "bridge.pending")
            XCTAssertEqual(pending.value, ["defaults": ["b"]])
            let result = await call(registry, "defaults.restore")
            XCTAssertEqual(result.value, ["restored": ["b"], "skipped": ["a", "c"]])
            XCTAssertNil(result.pending)
            XCTAssertEqual(defaults.string(forKey: "a"), "app")
            XCTAssertEqual(defaults.string(forKey: "b"), "before")
            XCTAssertEqual(defaults.string(forKey: "c"), "app")
        }
    }

    func testAnAppsNewerValueBecomesTheOriginal() async throws {
        try await withDefaults { defaults, suite, storage in
            defaults.set("before", forKey: "a")
            let registry = defaultsRegistry(DefaultsStore(defaults, domain: suite, storage: storage))
            _ = await call(registry, "defaults.set", ["a", "agent"])
            defaults.set("app", forKey: "a")
            _ = await call(registry, "defaults.set", ["a", "again"])
            _ = await call(registry, "defaults.restore")
            XCTAssertEqual(defaults.string(forKey: "a"), "app")
        }
    }

    func testTheJournalSurvivesARelaunchButNotAnUpdate() async throws {
        try await withDefaults { defaults, suite, storage in
            func launch(_ version: String) -> Registry {
                defaultsRegistry(DefaultsStore(defaults, domain: suite, storage: storage, version: version))
            }
            defaults.set(Data([1]), forKey: "blob")
            var registry = launch("1.0 (1)")
            _ = await call(registry, "defaults.set", ["blob", 2])
            _ = await call(registry, "defaults.set", ["new", true])
            defaults.removePersistentDomain(forName: "unrelated")

            registry = launch("1.0 (1)")
            var result = await call(registry, "bridge.pending")
            XCTAssertEqual(result.value, ["defaults": ["blob", "new"]])
            _ = await call(registry, "bridge.restore")
            XCTAssertEqual(defaults.data(forKey: "blob"), Data([1]))
            XCTAssertNil(defaults.object(forKey: "new"))

            _ = await call(registry, "defaults.set", ["new", true])
            result = await call(launch("1.0 (2)"), "bridge.pending")
            XCTAssertEqual(result.value, [:])
            result = await call(launch("1.0 (1)"), "bridge.pending")
            XCTAssertEqual(result.value, [:], "an update drops the journal for good")
        }
    }

    func testInstallIdIsOutOfReachOfDefaults() async throws {
        try await withDefaults { defaults, suite, storage in
            let id = storage.installId()
            XCTAssertEqual(id.count, 16)
            defaults.removePersistentDomain(forName: suite)
            XCTAssertEqual(BridgeStorage(directory: storage.directory).installId(), id)
            let registry = defaultsRegistry(DefaultsStore(defaults, domain: suite, storage: storage))
            for (tool, args) in [("defaults.get", ["agentBridge.installId"]), ("defaults.remove", ["agentBridge.installId"]),
                                 ("defaults.set", ["agentBridge.x", "y"])] as [(String, [JSON])] {
                let result = await call(registry, tool, args)
                XCTAssertFalse(result.ok, tool)
                XCTAssertTrue(result.error?.contains("agent-bridge's own") == true, result.error ?? "")
            }
        }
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
