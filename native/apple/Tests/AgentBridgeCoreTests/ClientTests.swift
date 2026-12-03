import XCTest

@testable import AgentBridgeCore

final class ClientTests: XCTestCase {
    private var server: TestServer!
    private var client: DaemonClient!
    private var registry: Registry!

    private func connect(
        token: String? = nil, mismatchRetry: TimeInterval = 30, log: (@Sendable (String) -> Void)? = nil
    ) async throws -> (TestServer.Connection, JSON) {
        server = try TestServer()
        let url = try await server.start()
        registry = Registry(loadId: "load1")
        registry.add("echo", Tool(description: "Echoes", run: .main { args in .array(args) }))
        registry.add("boom", Tool(run: .background { [registry] _ in
            registry?.logs.record("error", "it broke")
            throw ToolError("boom")
        }))
        let registry = registry!
        var options = DaemonClientOptions(url: url, token: token, firstRetry: 0.05)
        options.mismatchRetry = mismatchRetry
        if let log { options.log = log }
        client = DaemonClient(
            options: options, registry: registry,
            device: {
                DeviceInfo(
                    deviceId: "dev1", installId: "inst1", name: "Test", platform: "ios", protocolVersion: 1,
                    runtime: "ios", loadId: "load1", tools: registry.list())
            })
        await client.start()
        let connection = try await server.accept()
        let hello = try await connection.next()
        return (connection, hello)
    }

    override func tearDown() async throws {
        await client?.stop()
        server?.stop()
    }

    func testHelloCarriesDeviceAndToken() async throws {
        let (_, hello) = try await connect(token: "s3cret-s3cret-s3cret")
        XCTAssertEqual(hello["type"], "hello")
        XCTAssertEqual(hello["protocolVersion"], 1)
        XCTAssertEqual(hello["token"], "s3cret-s3cret-s3cret")
        XCTAssertEqual(hello["device"]?["runtime"], "ios")
        XCTAssertEqual(hello["device"]?["deviceId"], "dev1")
        XCTAssertNotNil(try WireMessage.parse(hello.text, from: .app))
    }

    func testNoTokenFieldWithoutAToken() async throws {
        let (_, hello) = try await connect()
        XCTAssertNil(hello["token"])
    }

    func testEveryCallGetsOneResult() async throws {
        let (connection, _) = try await connect()
        connection.send(#"{"type":"welcome","protocolVersion":1}"#)
        connection.send(#"{"type":"somethingNewer"}"#)
        connection.send("not json")
        connection.send(#"{"type":"call","id":"d1","tool":"echo","args":[1,"a",null]}"#)
        let ok = try await connection.next()
        XCTAssertEqual(ok["type"], "result")
        XCTAssertEqual(ok["id"], "d1")
        XCTAssertEqual(ok["from"], "dev1")
        XCTAssertEqual(ok["ok"], true)
        XCTAssertEqual(ok["value"], [1, "a", .null])
        XCTAssertEqual(ok["loadId"], "load1")

        connection.send(#"{"type":"call","id":"d2","tool":"boom"}"#)
        let failed = try await connection.next()
        XCTAssertEqual(failed["ok"], false)
        XCTAssertEqual(failed["error"], "boom")
        XCTAssertEqual(failed["logs"]?.arrayValue?.first?["message"], "it broke")
        XCTAssertEqual(failed["logs"]?.arrayValue?.first?["during"], "boom")

        connection.send(#"{"type":"call","id":"d3","tool":"nope"}"#)
        let unknown = try await connection.next()
        XCTAssertEqual(unknown["ok"], false)
        XCTAssertTrue(unknown["error"]?.stringValue?.hasPrefix("Unknown tool \"nope\"") == true)

        // Nothing else was queued: the next reply is the next call's.
        connection.send(#"{"type":"call","id":"d4","tool":"bridge.ping"}"#)
        let ping = try await connection.next()
        XCTAssertEqual(ping["id"], "d4")
        XCTAssertEqual(ping["value"]?["pong"], true)
    }

    func testListToolsAndRegisteringLater() async throws {
        let (connection, _) = try await connect()
        connection.send(#"{"type":"welcome","protocolVersion":1}"#)
        connection.send(#"{"type":"listTools"}"#)
        let listed = try await connection.next()
        XCTAssertEqual(listed["type"], "toolsChanged")
        XCTAssertTrue(listed["tools"]!.arrayValue!.contains { $0["name"] == "echo" })

        registry.add("later", Tool(run: .background { _ in nil }))
        let changed = try await connection.next()
        XCTAssertEqual(changed["type"], "toolsChanged")
        XCTAssertTrue(changed["tools"]!.arrayValue!.contains { $0["name"] == "later" })

        connection.send(#"{"type":"call","id":"d1","tool":"later"}"#)
        let result = try await connection.next()
        XCTAssertEqual(result["ok"], true)
        XCTAssertNil(result["value"])
    }

    func testASlowCallDoesNotBlockOthers() async throws {
        let (connection, _) = try await connect()
        registry.add("slow", Tool(run: .background { _ in
            try await Task.sleep(nanoseconds: 500_000_000)
            return "slow"
        }))
        connection.send(#"{"type":"welcome","protocolVersion":1}"#)
        // The registration above may also be announced.
        connection.send(#"{"type":"call","id":"a","tool":"slow"}"#)
        connection.send(#"{"type":"call","id":"b","tool":"bridge.ping"}"#)
        var ids: [JSON] = []
        while ids.count < 2 {
            let message = try await connection.next()
            if message["type"] == "result" { ids.append(message["id"]!) }
        }
        XCTAssertEqual(ids, ["b", "a"])
    }

    func testACallWithBadFieldsStillGetsAResult() async throws {
        let (connection, _) = try await connect()
        connection.send(#"{"type":"welcome","protocolVersion":1}"#)
        for (id, fields) in [("a", #""tool":"echo","args":1"#), ("b", #""tool":"echo","journalAck":2"#),
                             ("c", #""tool":"echo","journalKey":false"#), ("d", #""args":[]"#)] {
            connection.send(#"{"type":"call","id":"\#(id)",\#(fields)}"#)
            let result = try await connection.next()
            XCTAssertEqual(result["type"], "result")
            XCTAssertEqual(result["id"], .string(id))
            XCTAssertEqual(result["ok"], false)
            XCTAssertTrue(result["error"]?.stringValue?.hasPrefix("Invalid message:") == true)
            XCTAssertNotNil(try WireMessage.parse(result.text, from: .app))
        }
    }

    func testAWelcomeWithoutAVersionWarnsEveryTimeAndBacksOff() async throws {
        let warnings = Warnings()
        var (connection, _) = try await connect(mismatchRetry: 0.5, log: warnings.add)
        for round in 1...2 {
            connection.send(#"{"type":"welcome"}"#)
            let sent = Date()
            connection = try await server.accept()
            _ = try await connection.next()
            XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(sent), 0.45)
            XCTAssertEqual(warnings.all.filter { $0.contains("protocol") }.count, round)
        }
    }

    func testListToolsBeforeTheWelcome() async throws {
        let (connection, _) = try await connect()
        connection.send(#"{"type":"listTools"}"#)
        let listed = try await connection.next(2)
        XCTAssertEqual(listed["type"], "toolsChanged")
    }

    func testReconnectKeepsDeviceId() async throws {
        let (first, hello) = try await connect()
        first.send(#"{"type":"welcome","protocolVersion":1}"#)
        first.raw.cancel()
        let second = try await server.accept()
        let again = try await second.next()
        XCTAssertEqual(again["type"], "hello")
        XCTAssertEqual(again["device"]?["deviceId"], hello["device"]?["deviceId"])
    }

    func testRetriesAfterARefusal() async throws {
        let (first, _) = try await connect()
        first.send(#"{"type":"error","code":"unauthorized","message":"wrong or missing token"}"#)
        first.raw.cancel()
        let second = try await server.accept()
        let again = try await second.next()
        XCTAssertEqual(again["type"], "hello")
    }
}

private final class Warnings: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []
    var all: [String] { lock.lock(); defer { lock.unlock() }; return lines }
    @Sendable func add(_ line: String) { lock.lock(); lines.append(line); lock.unlock() }
}
