// SwiftUI content as its accessibility tree shows it. Needs the automation flag from AgentBridgeDebugAX.
#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import AgentBridgeDebugAX
import UIKit

@MainActor
final class SwiftUIScreenEngine: ScreenEngine {
    private let windows: () -> [UIWindow]
    private var enabled: Bool?

    init(windows: @escaping @MainActor () -> [UIWindow] = UIKitScreenEngine.appWindows) {
        self.windows = windows
    }

    func collect() throws -> ScreenCollection {
        if enabled == nil { enabled = DebugAX.enableAutomation() }
        guard enabled == true else {
            AgentBridge.logWarning("SwiftUI content is not listed: the accessibility automation flag is not available on this iOS version")
            return ScreenCollection(nodes: [], scrollers: [])
        }
        var nodes: [SwiftUINode] = []
        var seen = Set<ObjectIdentifier>()
        for window in windows() where !window.isHidden {
            window.layoutIfNeeded()
            for host in hostingViews(in: window) {
                let hidden = isHidden(host) || isCoveredByModal(host, in: window)
                var order = 0
                func visit(_ object: NSObject, depth: Int) {
                    guard depth < 40 else { return }
                    for child in children(of: object) {
                        // UIKit views are the UIKit engine's.
                        if child is UIView { continue }
                        guard seen.insert(ObjectIdentifier(child)).inserted else { continue }
                        if child.isAccessibilityElement || hasName(child), let node = SwiftUINode(child, host: host, hidden: hidden) {
                            node.order = order
                            order += 1
                            nodes.append(node)
                        }
                        visit(child, depth: depth + 1)
                    }
                }
                visit(host, depth: 0)
            }
        }
        return ScreenCollection(nodes: nodes, scrollers: [])
    }

    func settle() async {
        try? await Task.sleep(nanoseconds: 50_000_000)
    }

    private func hostingViews(in window: UIWindow) -> [UIView] {
        var found: [UIView] = []
        var todo: [UIView] = [window]
        // A ScrollView's content and a toolbar item sit in containers of their own.
        let hosts = ["HostingView", "PlatformGroupContainer", "BarItemHost"]
        while let view = todo.popLast() {
            let name = String(describing: type(of: view))
            if hosts.contains(where: name.contains) { found.append(view) }
            todo += view.subviews.reversed()
        }
        return found
    }

    private func isHidden(_ view: UIView) -> Bool {
        var up: UIView? = view
        while let v = up {
            if v.isHidden || v.alpha < 0.01 || v.accessibilityElementsHidden { return true }
            up = v.superview
        }
        return false
    }

    /// Behind a presented screen, or under a sibling that marks itself modal: the user can't reach it.
    private func isCoveredByModal(_ host: UIView, in window: UIWindow) -> Bool {
        if let root = UIKitScreenEngine.modalRoot(of: window), host !== root, !host.isDescendant(of: root) { return true }
        var child = host
        while let parent = child.superview {
            if let modal = parent.subviews.last(where: { $0.accessibilityViewIsModal && !$0.isHidden }), isCovered(child, by: modal) { return true }
            child = parent
        }
        return false
    }

    private func hasName(_ object: NSObject) -> Bool {
        !(object.accessibilityLabel ?? "").isEmpty || !(identifier(of: object) ?? "").isEmpty
    }

    private func children(of object: NSObject) -> [NSObject] {
        if let elements = object.accessibilityElements, !elements.isEmpty { return elements.compactMap { $0 as? NSObject } }
        let count = object.accessibilityElementCount()
        guard count != NSNotFound, count > 0 else { return [] }
        return (0..<count).compactMap { object.accessibilityElement(at: $0) as? NSObject }
    }
}

@MainActor
func identifier(of object: NSObject) -> String? {
    let selector = NSSelectorFromString("accessibilityIdentifier")
    guard object.responds(to: selector) else { return nil }
    return (object.perform(selector)?.takeUnretainedValue() as? String).flatMap { $0.isEmpty ? nil : $0 }
}
#endif
