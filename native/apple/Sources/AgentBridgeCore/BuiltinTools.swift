#if DEBUG
import Foundation

func bridgeTools(_ registry: Registry) -> [String: Tool] {
    [
        "bridge.ping": Tool(
            description: "Round-trip check. Returns the app clock.",
            run: .background { _ in ["pong": true, "at": .number((Date().timeIntervalSince1970 * 1000).rounded())] }),
        "bridge.tools": Tool(
            description: "Every tool this app exposes.",
            run: .background { [weak registry] _ in .array((registry?.list() ?? []).map(\.json)) }),
        "bridge.logs": Tool(
            description: "Errors and warnings the app logged, newest last. Options: {level: \"error\"|\"warn\"|\"all\", limit, clear}.",
            run: .background { [weak registry] args in
                guard let registry else { return [] }
                let options = args.first
                let entries = registry.logs.read(
                    level: options?["level"]?.stringValue ?? "all", limit: options?["limit"]?.intValue)
                if options?["clear"]?.boolValue == true { registry.logs.clear() }
                return .array(entries.map(\.json))
            }),
        "bridge.pending": Tool(
            description: "What bridge.restore would undo right now, per area: the value is true or detail. Empty when nothing is pending. Changes nothing.",
            maxArgs: 0,
            run: .main { [weak registry] _ in .object(registry?.pendingByArea() ?? [:]) }),
        "bridge.restore": Tool(
            description: "Undo what the agent changed: runs every *.restore tool in name order and returns each result or error.",
            run: .background { [weak registry] _ in
                guard let registry else { return [:] }
                var results: [String: JSON] = [:]
                // One at a time, so restorers never race each other on shared state.
                for (name, tool) in registry.all() where name.hasSuffix(".restore") && name != "bridge.restore" {
                    do { results[name] = try await tool.run([]) ?? .null }
                    catch { results[name] = ["error": .string(errorText(error))] }
                }
                return .object(results)
            }),
    ]
}

func appInfoTool(platform: String) -> Tool {
    Tool(
        description: "The app's name, bundle id, version, build, OS and process.",
        run: .background { _ in
            let info = Bundle.main.infoDictionary ?? [:]
            func field(_ key: String) -> JSON { (info[key] as? String).map(JSON.string) ?? .null }
            return [
                "name": .string(appName()),
                "bundleId": Bundle.main.bundleIdentifier.map(JSON.string) ?? .null,
                "version": field("CFBundleShortVersionString"),
                "build": field("CFBundleVersion"),
                "platform": .string(platform),
                "os": .string(ProcessInfo.processInfo.operatingSystemVersionString),
                "pid": JSON(Int(ProcessInfo.processInfo.processIdentifier)),
            ]
        })
}

func appName() -> String {
    let info = Bundle.main.infoDictionary ?? [:]
    for key in ["CFBundleDisplayName", "CFBundleName"] {
        if let name = info[key] as? String, !name.isEmpty { return name }
    }
    return ProcessInfo.processInfo.processName
}
#endif
