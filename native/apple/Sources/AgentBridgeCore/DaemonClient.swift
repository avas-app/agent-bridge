#if DEBUG
import Foundation

struct DaemonClientOptions: Sendable {
    var url: URL
    var token: String?
    var firstRetry: TimeInterval = 0.25
    var maxRetry: TimeInterval = 3
    /// How long a welcomed connection must last before the backoff starts over.
    var stableAfter: TimeInterval = 10
    var welcomeTimeout: TimeInterval = 10
    var mismatchRetry: TimeInterval = 30
    var log: @Sendable (String) -> Void = { NSLog("agent-bridge: %@", $0) }
}

/// Dials out to `agent-bridge daemon`, reconnecting with backoff and saying hello again each time.
actor DaemonClient {
    private static let maxFrame = 16 * 1024 * 1024

    private let options: DaemonClientOptions
    private let registry: Registry
    private let device: @Sendable () -> DeviceInfo
    private let session = URLSession(configuration: .ephemeral)
    private var socket: URLSessionWebSocketTask?
    private var welcomed: Date?
    private var listed: [ToolInfo] = []
    private var loop: Task<Void, Never>?
    private var listener: UUID?
    private var warned = false
    private var mismatched = false
    private var stopped = false

    init(options: DaemonClientOptions, registry: Registry, device: @escaping @Sendable () -> DeviceInfo) {
        self.options = options
        self.registry = registry
        self.device = device
    }

    func start() {
        // `stop` can reach the actor before the `start` it follows.
        guard loop == nil, !stopped else { return }
        listener = registry.onChange { [weak self] in
            Task { await self?.sendTools(always: false) }
        }
        loop = Task { await run() }
    }

    func stop() {
        stopped = true
        loop?.cancel()
        loop = nil
        listener.map(registry.removeListener)
        listener = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        session.invalidateAndCancel()
    }

    private func run() async {
        var delay = options.firstRetry
        while !Task.isCancelled {
            await connect()
            if let welcomed, Date().timeIntervalSince(welcomed) >= options.stableAfter {
                delay = options.firstRetry
                warned = false
            }
            if Task.isCancelled { break }
            try? await Task.sleep(nanoseconds: UInt64((mismatched ? options.mismatchRetry : delay) * 1_000_000_000))
            delay = min(delay * 2, options.maxRetry)
        }
    }

    /// One connection, from hello until the socket drops.
    private func connect() async {
        let ws = session.webSocketTask(with: options.url)
        ws.maximumMessageSize = Self.maxFrame
        socket = ws
        welcomed = nil
        mismatched = false
        ws.resume()
        let watchdog = Task { [timeout = options.welcomeTimeout] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            if !Task.isCancelled { ws.cancel(with: .goingAway, reason: nil) }
        }
        defer {
            watchdog.cancel()
            ws.cancel(with: .goingAway, reason: nil)
        }
        do {
            let info = device()
            listed = info.tools
            try await ws.send(.string(
                WireMessage.hello(protocolVersion: protocolVersion, token: options.token, device: info).json.text))
            while !Task.isCancelled {
                let frame = try await ws.receive()
                let text: String
                switch frame {
                case .string(let s): text = s
                case .data(let d): text = String(decoding: d, as: UTF8.self)
                @unknown default: continue
                }
                let message: WireMessage
                do {
                    guard let parsed = try WireMessage.parse(text, from: .daemon) else { continue }
                    message = parsed
                } catch {
                    let fields = try? JSON.parse(text)
                    switch fields?["type"]?.stringValue {
                    case "welcome":
                        return mismatch(errorText(error))
                    case "call":
                        guard let id = fields?["id"]?.stringValue, !id.isEmpty else { continue }
                        var result = ResultMessage(id: id, from: info.deviceId, ok: false, error: errorText(error), ms: 0)
                        result.loadId = registry.loadId
                        send(WireMessage.result(result).json.text, on: ws)
                    default: break
                    }
                    continue
                }
                switch message {
                case .welcome(let version):
                    if version != protocolVersion { return mismatch("it speaks version \(version)") }
                    watchdog.cancel()
                    welcomed = Date()
                    // Tools registered between the hello and now.
                    sendTools(always: false)
                case .error(_, let reason):
                    warn("the daemon at \(options.url.absoluteString) refused this app: \(reason)")
                case .listTools:
                    sendTools(always: true)
                case .call(let call):
                    answer(call, on: ws, from: info.deviceId)
                default:
                    break
                }
            }
        } catch {
            if welcomed == nil, !Task.isCancelled {
                warn("can't reach the daemon at \(options.url.absoluteString): \(error.localizedDescription)")
            }
        }
    }

    /// Replies only on the socket the call came in on: calls in flight at a drop are already failed.
    private func answer(_ call: CallMessage, on ws: URLSessionWebSocketTask, from: String) {
        let registry = registry
        Task {
            var result = await registry.dispatch(call, from: from)
            var text = WireMessage.result(result).json.text
            if text.utf8.count > Self.maxFrame {
                result.value = nil
                result.logs = nil
                result.ok = false
                result.error = "The reply of \(call.tool) is over 16 MiB"
                text = WireMessage.result(result).json.text
            }
            send(text, on: ws)
            sendTools(always: false)
        }
    }

    private func sendTools(always: Bool) {
        guard let socket, always || welcomed != nil else { return }
        let tools = registry.list()
        if !always && tools == listed { return }
        listed = tools
        send(WireMessage.toolsChanged(tools).json.text, on: socket)
    }

    private func send(_ text: String, on ws: URLSessionWebSocketTask) {
        guard ws === socket else { return }
        ws.send(.string(text)) { _ in }
    }

    private func warn(_ text: String) {
        if warned { return }
        warned = true
        options.log(text)
    }

    /// Not rate-limited: retries are slow, and only an update of either side fixes it.
    private func mismatch(_ why: String) {
        mismatched = true
        options.log("protocol mismatch with the daemon at \(options.url.absoluteString): \(why), this app speaks \(protocolVersion). Update the agent-bridge CLI or this package.")
    }
}
#endif
