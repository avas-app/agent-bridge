import XCTest

@testable import AgentBridgeCore

/// The network behind the mocks: answers "real" and records what it was sent.
private final class StubNetwork: URLProtocol {
    nonisolated(unsafe) static var seen: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "net.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.seen.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("real".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class RecordingClient: NSObject, URLProtocolClient, @unchecked Sendable {
    let lock = NSLock()
    var events: [String] = []
    var threads: [Bool] = []
    private func note(_ name: String) { lock.lock(); events.append(name); threads.append(Thread.isMainThread); lock.unlock() }
    func urlProtocol(_ p: URLProtocol, wasRedirectedTo request: URLRequest, redirectResponse: URLResponse) { note("redirect") }
    func urlProtocol(_ p: URLProtocol, cachedResponseIsValid cachedResponse: CachedURLResponse) {}
    func urlProtocol(_ p: URLProtocol, didReceive response: URLResponse, cacheStoragePolicy policy: URLCache.StoragePolicy) { note("response") }
    func urlProtocol(_ p: URLProtocol, didLoad data: Data) { note("data") }
    func urlProtocol(_ p: URLProtocol, didFailWithError error: Error) { note("fail") }
    func urlProtocol(_ p: URLProtocol, didReceive challenge: URLAuthenticationChallenge) {}
    func urlProtocol(_ p: URLProtocol, didCancel challenge: URLAuthenticationChallenge) {}
    func urlProtocolDidFinishLoading(_ p: URLProtocol) { note("finish") }
}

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

    func testAnUnmatchedBodyPassesThroughWithItsHeaders() async throws {
        // Later registrations are asked first: the mock goes in front of the stub network.
        URLProtocol.registerClass(StubNetwork.self)
        URLProtocol.unregisterClass(MockURLProtocol.self)
        URLProtocol.registerClass(MockURLProtocol.self)
        Passthrough.testProtocols = [StubNetwork.self]
        Passthrough.reset()
        defer {
            URLProtocol.unregisterClass(StubNetwork.self)
            Passthrough.testProtocols = []
            Passthrough.reset()
        }
        StubNetwork.seen = []
        _ = try await call("net.mock", ["url": "/graphql", "body": ["a": 1]], ["body": "mocked"])
        var request = URLRequest(url: URL(string: "https://net.invalid/graphql")!)
        request.httpMethod = "POST"
        request.setValue("kept", forHTTPHeaderField: "X-Test")
        request.httpBody = Data(#"{"a":2}"#.utf8)
        // The body is known and doesn't match, so the mock never claims the request.
        XCTAssertFalse(MockURLProtocol.canInit(with: request))
        let (data, _) = try await URLSession.shared.data(for: request)
        XCTAssertEqual(String(decoding: data, as: UTF8.self), "real")

        // A body that is a stream can't be read twice: the mock claims it, finds no match, and the
        // request goes on with its headers and body.
        let stream = request
        var streamed = stream
        streamed.httpBody = nil
        streamed.httpBodyStream = InputStream(data: Data(#"{"a":3}"#.utf8))
        XCTAssertTrue(MockURLProtocol.canInit(with: streamed))
        let (other, _) = try await URLSession.shared.data(for: streamed)
        XCTAssertEqual(String(decoding: other, as: UTF8.self), "real")
        XCTAssertEqual(StubNetwork.seen.last?.value(forHTTPHeaderField: "X-Test"), "kept")

        let hit = try await URLSession.shared.data(for: {
            var r = request
            r.httpBody = Data(#"{"a":1}"#.utf8)
            return r
        }())
        XCTAssertEqual(String(decoding: hit.0, as: UTF8.self), "mocked")
    }

    func testACancelledDelayedMockNeverCallsTheClient() async throws {
        _ = try await call("net.mock", "/slow", ["body": "late"], ["delayMs": 100])
        let client = RecordingClient()
        let cancelled = MockURLProtocol(request: URLRequest(url: URL(string: "https://example.invalid/slow")!), cachedResponse: nil, client: client)
        cancelled.startLoading()
        cancelled.stopLoading()
        _ = try await call("net.mock", "/slow", ["body": "late"], ["delayMs": 50])
        let kept = MockURLProtocol(request: URLRequest(url: URL(string: "https://example.invalid/slow")!), cachedResponse: nil, client: client)
        kept.startLoading()
        try await Task.sleep(nanoseconds: 400_000_000)
        // Only the second load's response, body and finish, and on the thread that started it.
        XCTAssertEqual(client.events, ["response", "data", "finish"])
        XCTAssertEqual(client.threads, [true, true, true])
    }

    func testStoppingTheBridgeClearsMocks() async throws {
        _ = try await call("net.mock", "/x", ["status": 200])
        Bridge.shared.stop()
        XCTAssertNil(tools["net.restore"]!.pending?())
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
