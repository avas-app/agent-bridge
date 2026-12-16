import Foundation

#if DEBUG
// `net.mock` and friends for URLSession, with the names, arguments and results of src/adapters/network.

struct Mock: Sendable {
    var id: String
    var matchJSON: JSON
    var matcher: MockMatcher
    var responseJSON: JSON
    var times: Int?
    var delayMs: Double
    var priority: Double
    var hits = 0
    var seq: Int
}

struct MockAnswer: Sendable {
    var status: Int
    var headers: [String: String]
    var body: Data
    var offline: Bool
    var delayMs: Double
}

final class MockStore: @unchecked Sendable {
    static let shared = MockStore()
    private let lock = NSLock()
    private var mocks: [Mock] = []
    private var nextSeq = 1

    private static func order(_ a: Mock, _ b: Mock) -> Bool {
        (a.priority, a.seq) > (b.priority, b.seq)
    }

    var isEmpty: Bool { lock.lock(); defer { lock.unlock() }; return mocks.isEmpty }

    func add(match: JSON, response: JSON, options: JSON?) throws -> JSON {
        let matcher = try MockMatcher(match)
        guard let r = response.objectValue else { throw ToolError("response must be an object, e.g. { status: 500 }") }
        if r["offline"] == nil {
            if let s = r["status"], s.intValue == nil { throw ToolError("status must be a whole number") }
            if let h = r["headers"], !(h.objectValue?.values.allSatisfy { $0.stringValue != nil } ?? false) {
                throw ToolError("headers must be an object of strings")
            }
        }
        var times: Int?
        if let t = options?["times"] {
            guard let n = t.intValue, n > 0 else { throw ToolError("times must be a whole number above zero") }
            times = n
        }
        if let p = options?["priority"], p.doubleValue == nil { throw ToolError("priority must be a finite number") }
        lock.lock(); defer { lock.unlock() }
        let seq = nextSeq
        nextSeq += 1
        let mock = Mock(
            id: "agent-\(seq)", matchJSON: match, matcher: matcher, responseJSON: response, times: times,
            delayMs: options?["delayMs"]?.doubleValue ?? 0, priority: options?["priority"]?.doubleValue ?? 0, seq: seq)
        mocks.append(mock)
        return ["id": .string(mock.id), "matches": .string(matcher.words)]
    }

    func list() -> JSON {
        lock.lock(); defer { lock.unlock() }
        return .array(mocks.sorted(by: Self.order).map { m in
            var out: [String: JSON] = [
                "id": .string(m.id), "source": "agent", "match": m.matchJSON, "matches": .string(m.matcher.words),
                "response": m.responseJSON, "hits": JSON(m.hits),
            ]
            if let times = m.times { out["times"] = JSON(times) }
            if m.delayMs != 0 { out["delayMs"] = .number(m.delayMs) }
            if m.priority != 0 { out["priority"] = .number(m.priority) }
            return .object(out)
        })
    }

    func remove(id: String?) -> Int {
        lock.lock(); defer { lock.unlock() }
        let before = mocks.count
        mocks.removeAll { id == nil || $0.id == id }
        let removed = before - mocks.count
        if id == nil { Passthrough.reset() }
        return removed
    }

    /// Whether a request could be answered. A body that is still a stream can't be read twice, so it
    /// counts as a maybe; a body we hold, or none, is matched now.
    func mayAnswer(method: String, url: String, body: Data?, bodyIsStream: Bool) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return mocks.contains {
            $0.matcher.test(method: method, url: url)
                && (!$0.matcher.needsBody || bodyIsStream || $0.matcher.testBody(url: url, body: body))
        }
    }

    /// The first mock that answers, counted against `times`.
    func take(method: String, url: String, body: Data?) -> MockAnswer? {
        lock.lock(); defer { lock.unlock() }
        let candidates = mocks.filter { $0.matcher.test(method: method, url: url) }.sorted(by: Self.order)
        guard let found = candidates.first(where: { !$0.matcher.needsBody || $0.matcher.testBody(url: url, body: body) }),
              let index = mocks.firstIndex(where: { $0.id == found.id }) else { return nil }
        mocks[index].hits += 1
        if let times = found.times, mocks[index].hits >= times { mocks.remove(at: index) }
        return Self.answer(found)
    }

    private static func answer(_ mock: Mock) -> MockAnswer {
        let r = mock.responseJSON
        if r["offline"] != nil { return MockAnswer(status: 0, headers: [:], body: Data(), offline: true, delayMs: mock.delayMs) }
        var headers = r["headers"]?.objectValue?.compactMapValues(\.stringValue) ?? [:]
        var body = Data((r["body"]?.stringValue ?? "").utf8)
        if let json = r["json"] {
            body = Data(json.text.utf8)
            headers = headers.filter { $0.key.lowercased() != "content-type" }
            headers["Content-Type"] = "application/json"
        }
        return MockAnswer(status: r["status"]?.intValue ?? 200, headers: headers, body: body, offline: false, delayMs: mock.delayMs)
    }
}

final class MockURLProtocol: URLProtocol, @unchecked Sendable {
    fileprivate static let handled = "agent-bridge.passthrough"
    private let state = NSLock()
    private var cancelled = false
    private var runLoop: CFRunLoop?
    private var passthrough: URLSessionDataTask?

    override class func canInit(with request: URLRequest) -> Bool {
        guard URLProtocol.property(forKey: handled, in: request) == nil,
              let url = request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return false }
        return MockStore.shared.mayAnswer(
            method: request.httpMethod ?? "GET", url: url.absoluteString,
            body: request.httpBody, bodyIsStream: request.httpBodyStream != nil)
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    /// The client wants its callbacks on the thread that started the load, and never after a cancel.
    fileprivate func onLoadingThread(_ block: @escaping @Sendable (MockURLProtocol, URLProtocolClient) -> Void) {
        state.lock()
        let loop = runLoop
        state.unlock()
        guard let loop else { return }
        CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) { [self] in
            state.lock()
            let stopped = cancelled
            state.unlock()
            if !stopped, let client { block(self, client) }
        }
        CFRunLoopWakeUp(loop)
    }

    override func startLoading() {
        state.lock()
        runLoop = CFRunLoopGetCurrent()
        state.unlock()
        let request = self.request
        let body = Self.body(of: request)
        guard let url = request.url?.absoluteString,
              let answer = MockStore.shared.take(method: request.httpMethod ?? "GET", url: url, body: body) else {
            passThrough(request, body: body)
            return
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + answer.delayMs / 1000) { [self] in
            onLoadingThread { me, client in
                if answer.offline {
                    client.urlProtocol(me, didFailWithError: URLError(.notConnectedToInternet))
                    return
                }
                let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers)!
                client.urlProtocol(me, didReceive: response, cacheStoragePolicy: .notAllowed)
                client.urlProtocol(me, didLoad: answer.body)
                client.urlProtocolDidFinishLoading(me)
            }
        }
    }

    override func stopLoading() {
        state.lock()
        cancelled = true
        let task = passthrough
        state.unlock()
        task?.cancel()
    }

    /// A request a mock was claimed for but none matched goes on to the network, untouched.
    private func passThrough(_ request: URLRequest, body: Data?) {
        let copy = (request as NSURLRequest).mutableCopy() as! NSMutableURLRequest
        copy.httpBodyStream = nil
        copy.httpBody = body
        URLProtocol.setProperty(true, forKey: Self.handled, in: copy)
        let task = Passthrough.start(copy as URLRequest, for: self)
        state.lock()
        passthrough = task
        state.unlock()
    }

    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 8192)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}

/// One shared session for requests a mock was claimed for but didn't answer. The protocol has no way
/// to reach the caller's own session, so it reuses what the request itself carries (headers, timeout,
/// cookies). Redirects go back to the caller, which follows them; client-certificate and
/// pinning challenges get the system's default handling, not the caller's delegate.
final class Passthrough: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private static let lock = NSLock()
    private static var current: Passthrough?

    /// Tests stand in for the network here; registered protocols don't reach a session of its own.
    nonisolated(unsafe) static var testProtocols: [AnyClass] = []

    private let lock = NSLock()
    private var owners: [Int: MockURLProtocol] = [:]
    private var session: URLSession!

    static func start(_ request: URLRequest, for owner: MockURLProtocol) -> URLSessionDataTask {
        lock.lock()
        let shared = current ?? Passthrough()
        current = shared
        lock.unlock()
        return shared.begin(request, owner)
    }

    /// In-flight requests finish; the next one gets a new session.
    static func reset() {
        lock.lock()
        let old = current
        current = nil
        lock.unlock()
        old?.session.finishTasksAndInvalidate()
    }

    private override init() {
        super.init()
        let config = URLSessionConfiguration.default
        if !Self.testProtocols.isEmpty { config.protocolClasses = Self.testProtocols + (config.protocolClasses ?? []) }
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    private func begin(_ request: URLRequest, _ owner: MockURLProtocol) -> URLSessionDataTask {
        let task = session.dataTask(with: request)
        lock.lock()
        owners[task.taskIdentifier] = owner
        lock.unlock()
        task.resume()
        return task
    }

    private func owner(_ task: URLSessionTask) -> MockURLProtocol? {
        lock.lock(); defer { lock.unlock() }
        return owners[task.taskIdentifier]
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let next = (request as NSURLRequest).mutableCopy() as! NSMutableURLRequest
        URLProtocol.removeProperty(forKey: MockURLProtocol.handled, in: next)
        let redirected = next as URLRequest
        owner(task)?.onLoadingThread { me, client in
            client.urlProtocol(me, wasRedirectedTo: redirected, redirectResponse: response)
        }
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.performDefaultHandling, nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        owner(dataTask)?.onLoadingThread { me, client in
            client.urlProtocol(me, didReceive: response, cacheStoragePolicy: .notAllowed)
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        owner(dataTask)?.onLoadingThread { me, client in client.urlProtocol(me, didLoad: data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let mine = owner(task)
        lock.lock()
        owners[task.taskIdentifier] = nil
        lock.unlock()
        mine?.onLoadingThread { me, client in
            if let error { client.urlProtocol(me, didFailWithError: error) } else { client.urlProtocolDidFinishLoading(me) }
        }
    }
}

func networkTools() -> [String: Tool] {
    let store = MockStore.shared
    return [
        "net.mock": Tool(
            description: "Answer matching requests with a canned response until unmocked. match: \"/path\" (any URL containing it) or { url?: string | { regex, flags? }, path?: \"/orders/:id\" (the whole path on any host, query ignored; :name is one segment, * the rest), method?, body?: JSON subset the JSON request body must contain, graphql?: \"OperationName\" }. response: { status?: 200, json?, body?, headers? } or { offline: true }. Options: { times?, delayMs?, priority? }. Returns { id, matches }. Requests nothing matches go to the network.",
            maxArgs: 3,
            run: .background { args in
                guard args.count >= 2 else { throw ToolError("net.mock takes a match and a response: [match, response, options?]") }
                return try store.add(match: args[0], response: args[1], options: args.count > 2 ? args[2] : nil)
            }),
        "net.mocks": Tool(
            description: "Active mocks in the order they are tried, each with `matches` in words.",
            maxArgs: 1, run: .background { _ in store.list() }),
        "net.unmock": Tool(
            description: "Remove one mock by id, or every mock when no id. Returns how many.",
            maxArgs: 1,
            run: .background { args in
                if let id = args.first, id != .null, id.stringValue == nil { throw ToolError("net.unmock takes a mock id") }
                return JSON(store.remove(id: args.first?.stringValue))
            }),
        "net.restore": Tool(
            description: "Undo the agent's network changes: remove its mocks. Returns how many were removed.",
            run: .background { _ in JSON(store.remove(id: nil)) },
            pending: { store.isEmpty ? nil : true }),
    ]
}
#endif

extension AgentBridge {
    /// Lets `net.mock` answer requests made with a session built from this configuration.
    /// `URLSession.shared` needs nothing. Does nothing in Release.
    public static func configure(_ config: URLSessionConfiguration) {
        #if DEBUG
        var classes = config.protocolClasses ?? []
        if !classes.contains(where: { $0 == MockURLProtocol.self }) { classes.insert(MockURLProtocol.self, at: 0) }
        config.protocolClasses = classes
        #endif
    }
}
