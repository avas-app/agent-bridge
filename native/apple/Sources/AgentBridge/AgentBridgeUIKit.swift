@_exported import AgentBridgeCore
#if canImport(UIKit) && !os(watchOS)
import Foundation
#if DEBUG
import AgentBridgeDebugAX
import UIKit
#endif

extension AgentBridge {
    /// Connects to `agent-bridge daemon`. The default URL, `ws://localhost:8099`,
    /// reaches the Mac from a simulator.
    @MainActor
    public static func start(url: URL? = nil, token: String? = nil, name: String? = nil) {
        #if DEBUG
        if !UIKitSetup.done {
            UIKitSetup.done = true
            addScreenEngine(UIKitScreenEngine())
            addScreenEngine(SwiftUIScreenEngine())
            setTouchSynthesizer(TouchSynthesizer())
            registerLinkTool()
        }
        connect(url: url, token: token, name: name, platform: "ios")
        #endif
    }
}

#if DEBUG
@MainActor
func makeTouchSynthesizer(hid: Bool = true) -> any TouchSynthesizing {
    let synthesizer = TouchSynthesizer()
    synthesizer.usesHID = hid
    return synthesizer
}

@MainActor
private enum UIKitSetup { static var done = false }

private func registerLinkTool() {
    AgentBridge.register("link.open", description: "Open a URL or deep link: [url].") { args in
        guard let text = args.first?.stringValue, let url = URL(string: text), url.scheme != nil else {
            throw ToolError("link.open takes a URL with a scheme")
        }
        let opened: Bool = await withCheckedContinuation { done in
            UIApplication.shared.open(url, options: [:]) { done.resume(returning: $0) }
        }
        if !opened { throw ToolError("iOS could not open \(text)") }
        return ["opened": .string(text)]
    }
}
#endif
#endif
