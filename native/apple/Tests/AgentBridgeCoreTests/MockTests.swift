import XCTest

@testable import AgentBridgeCore

@MainActor
final class MockTests: XCTestCase {
    private let tools = networkTools()

    override func setUp() {
        _ = MockStore.shared.remove(id: nil)
        URLProtocol.registerClass(MockURLProtocol.self)
    }

    override func tearDown() { _ = MockStore.shared.remove(id: nil) }

    private func call(_ name: String, _ args: JSON...) async throws -> JSON {
        try await tools[name]!.run(args)!
    }

    func testMatchWordsAndPaths() throws {
        let m = try MockMatcher(["path": "/orders/:id", "method": "get"])
        XCTAssertEqual(m.words, "GET, path /orders/:id (whole path, any host)")
        XCTAssertTrue(m.test(method: "GET", url: "https://api.example.com/orders/5?x=1"))
        XCTAssertTrue(m.test(method: "GET", url: "https://api.example.com/orders/5/"))
        XCTAssertFalse(m.test(method: "GET", url: "https://api.example.com/orders/5/items"))
        XCTAssertFalse(m.test(method: "POST", url: "https://api.example.com/orders/5"))
        let rest = try MockMatcher(["path": "/files/*"])
        XCTAssertTrue(rest.test(method: "GET", url: "https://h/files/a/b.png"))
        let regex = try MockMatcher(["url": ["regex": "^https://h/a$"]])
        XCTAssertTrue(regex.test(method: "GET", url: "https://h/a"))
        XCTAssertFalse(regex.test(method: "GET", url: "https://h/ab"))
    }

    func testBodyAndGraphqlMatch() throws {
        let m = try MockMatcher(["url": "/graphql", "body": ["a": [1, 2]]])
        XCTAssertTrue(m.testBody(url: "/graphql", body: Data(#"{"a":[1,2],"b":3}"#.utf8)))
        XCTAssertFalse(m.testBody(url: "/graphql", body: Data(#"{"a":[1]}"#.utf8)))
        XCTAssertFalse(m.testBody(url: "/graphql", body: nil))
        let g = try MockMatcher(["url": "/graphql", "graphql": "GetUser"])
        XCTAssertTrue(g.testBody(url: "/graphql", body: Data(#"{"operationName":"GetUser"}"#.utf8)))
        XCTAssertTrue(g.testBody(url: "/graphql?operationName=GetUser", body: nil))
    }

    func testBadMatchesAreErrors() {
        XCTAssertThrowsError(try MockMatcher(["method": "GET"]))
        XCTAssertThrowsError(try MockMatcher(["urll": "x"]))
        XCTAssertThrowsError(try MockMatcher(["path": "orders"]))
    }

    func testMockAnswersAndRestoreClearsIt() async throws {
        let added = try await call("net.mock", "/api/plants", ["status": 201, "json": ["name": "Fern"]])
        XCTAssertEqual(added["matches"]?.stringValue, "any method, URL containing \"/api/plants\"")
        XCTAssertEqual(tools["net.restore"]!.pending?(), .bool(true))

        let (data, response) = try await URLSession.shared.data(from: URL(string: "https://example.invalid/api/plants")!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 201)
        XCTAssertEqual(try JSON.parse(String(decoding: data, as: UTF8.self)), ["name": "Fern"])
        let listed = try await call("net.mocks")
        XCTAssertEqual(listed.arrayValue?[0]["hits"], 1)

        let removed = try await call("net.restore")
        XCTAssertEqual(removed, 1)
        XCTAssertNil(tools["net.restore"]!.pending?())
        do {
            _ = try await URLSession.shared.data(from: URL(string: "https://example.invalid/api/plants")!)
            XCTFail("the request should reach the network and fail")
        } catch {}
    }

    func testTimesOfflineAndPriority() async throws {
        _ = try await call("net.mock", "/x", ["body": "low"], ["priority": -1])
        _ = try await call("net.mock", "/x", ["body": "once"], ["times": 1])
        let url = URL(string: "https://example.invalid/x")!
        var text = String(decoding: try await URLSession.shared.data(from: url).0, as: UTF8.self)
        XCTAssertEqual(text, "once")
        text = String(decoding: try await URLSession.shared.data(from: url).0, as: UTF8.self)
        XCTAssertEqual(text, "low")
        let removed = try await call("net.unmock")
        XCTAssertEqual(removed, 1)
        _ = try await call("net.mock", "/y", ["offline": true])
        do {
            _ = try await URLSession.shared.data(from: URL(string: "https://example.invalid/y")!)
            XCTFail("offline mock should fail")
        } catch let error as URLError { XCTAssertEqual(error.code, .notConnectedToInternet) }
    }

    func testConfigureAddsTheProtocolToACustomSession() async throws {
        let config = URLSessionConfiguration.ephemeral
        AgentBridge.configure(config)
        AgentBridge.configure(config)
        XCTAssertEqual(config.protocolClasses?.filter { $0 == MockURLProtocol.self }.count, 1)
        _ = try await call("net.mock", "/custom", ["status": 202])
        let (_, response) = try await URLSession(configuration: config).data(from: URL(string: "https://example.invalid/custom")!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 202)
    }
}
