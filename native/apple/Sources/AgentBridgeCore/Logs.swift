#if DEBUG
import Foundation

final class LogCapture: @unchecked Sendable {
    private let lock = NSLock()
    private var buffer: [(seq: Int, entry: LogEntry)] = []
    private var running: [String] = []
    private var seq = 0
    private var sent = 0
    private var lastTool: String?

    func record(_ level: String, _ message: String) {
        lock.lock(); defer { lock.unlock() }
        var entry = LogEntry(
            level: level, message: message.count > 2000 ? String(message.prefix(2000)) + "..." : message,
            at: (Date().timeIntervalSince1970 * 1000).rounded())
        if let during = running.last { entry.during = during } else { entry.after = lastTool }
        seq += 1
        buffer.append((seq, entry))
        if buffer.count > 200 { buffer.removeFirst() }
    }

    func begin(_ tool: String) {
        lock.lock(); defer { lock.unlock() }
        running.append(tool)
    }

    func end(_ tool: String) {
        lock.lock(); defer { lock.unlock() }
        if let i = running.lastIndex(of: tool) { running.remove(at: i) }
        lastTool = tool
    }

    /// Errors recorded since the last time this was called.
    func takeErrors() -> [LogEntry] {
        lock.lock(); defer { lock.unlock() }
        let since = sent
        sent = seq
        return buffer.filter { $0.seq > since && $0.entry.level == "error" }.map(\.entry)
    }

    func read(level: String = "all", limit: Int? = nil) -> [LogEntry] {
        lock.lock(); defer { lock.unlock() }
        let entries = buffer.map(\.entry).filter { level == "all" || $0.level == level }
        return limit.map { Array(entries.suffix(max(0, $0))) } ?? entries
    }

    func clear() {
        lock.lock(); defer { lock.unlock() }
        buffer.removeAll()
    }
}
#endif
