#if DEBUG
import Foundation

/// The bridge's own files, where neither the app's UserDefaults calls nor `defaults.*` reach.
struct BridgeStorage: Sendable {
    var directory: URL

    static var standard: BridgeStorage {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        // Unsandboxed Mac processes share Application Support.
        let owner = Bundle.main.bundleIdentifier ?? ProcessInfo.processInfo.processName
        return BridgeStorage(directory: support.appendingPathComponent("dev.agentbridge/\(owner)"))
    }

    func installId() -> String {
        let file = directory.appendingPathComponent("install-id")
        if let id = try? String(contentsOf: file, encoding: .utf8), !id.isEmpty { return id }
        let id = randomId() + randomId()
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try id.write(to: file, atomically: true, encoding: .utf8)
        } catch {
            NSLog("agent-bridge: can't save the install id: %@", error.localizedDescription)
        }
        return id
    }
}

func appVersion() -> String {
    let info = Bundle.main.infoDictionary ?? [:]
    return "\(info["CFBundleShortVersionString"] as? String ?? "") (\(info["CFBundleVersion"] as? String ?? ""))"
}
#endif
