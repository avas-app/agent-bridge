import Foundation
import Network
import XCTest

@testable import AgentBridgeCore

/// A WebSocket server on a free loopback port, standing in for the daemon.
final class TestServer: @unchecked Sendable {
    final class Connection: @unchecked Sendable {
        let raw: NWConnection
        private let lock = NSLock()
        private var inbox: [JSON] = []

        init(_ raw: NWConnection) { self.raw = raw }

        func receive() {
            raw.receiveMessage { [weak self] data, _, _, error in
                guard let self, error == nil, let data else { return }
                if !data.isEmpty, let json = try? JSON.parse(String(decoding: data, as: UTF8.self)) {
                    self.lock.lock()
                    self.inbox.append(json)
                    self.lock.unlock()
                }
                self.receive()
            }
        }

        func send(_ text: String) {
            let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
            raw.send(
                content: Data(text.utf8), contentContext: .init(identifier: "text", metadata: [metadata]),
                isComplete: true, completion: .idempotent)
        }

        func next(_ timeout: TimeInterval = 5) async throws -> JSON {
            try await waitFor(timeout) {
                self.lock.lock()
                defer { self.lock.unlock() }
                return self.inbox.isEmpty ? nil : self.inbox.removeFirst()
            }
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "test-server")
    private let lock = NSLock()
    private var waiting: [Connection] = []

    init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let options = NWProtocolWebSocket.Options()
        options.autoReplyPing = true
        parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
        listener = try NWListener(using: parameters)
    }

    func start() async throws -> URL {
        listener.newConnectionHandler = { [weak self] raw in
            guard let self else { return }
            let connection = Connection(raw)
            raw.start(queue: self.queue)
            connection.receive()
            self.lock.lock()
            self.waiting.append(connection)
            self.lock.unlock()
        }
        listener.start(queue: queue)
        let port = try await waitFor(5) { self.listener.port.flatMap { $0.rawValue == 0 ? nil : $0.rawValue } }
        return URL(string: "ws://127.0.0.1:\(port)")!
    }

    func accept() async throws -> Connection {
        try await waitFor(5) {
            self.lock.lock()
            defer { self.lock.unlock() }
            return self.waiting.isEmpty ? nil : self.waiting.removeFirst()
        }
    }

    func stop() { listener.cancel() }
}

func waitFor<T>(_ timeout: TimeInterval, _ check: () -> T?) async throws -> T {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let value = check() { return value }
        try await Task.sleep(nanoseconds: 10_000_000)
    }
    throw ToolError("timed out")
}
