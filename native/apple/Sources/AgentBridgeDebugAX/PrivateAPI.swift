// The only place private symbols are named. Each one is looked up at runtime and a missing one
// fails soft; nothing here is linked, and the whole module is empty outside DEBUG.
#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import Foundation
import ObjectiveC

enum PrivateAPI {
    static func symbol(_ name: String, in library: String? = nil) -> UnsafeMutableRawPointer? {
        if let library { _ = dlopen(library, RTLD_NOW) }
        return dlsym(UnsafeMutableRawPointer(bitPattern: -2), name)  // RTLD_DEFAULT
    }

    /// A method's implementation as a typed C function, or nil when the object doesn't answer it.
    static func method<T>(_ object: NSObject, _ name: String, as type: T.Type) -> T? {
        let selector = NSSelectorFromString(name)
        guard object.responds(to: selector) else { return nil }
        return unsafeBitCast(object.method(for: selector), to: type)
    }

    static func missing(_ what: String) -> ToolError {
        ToolError("\(what) is not available on this iOS version (it needs a private API that was not found); use another way to drive the app")
    }
}

public enum DebugAX {
    private static var enabled = false

    /// Turns on the accessibility automation flag, so SwiftUI builds its accessibility tree.
    /// Returns false when the system doesn't have it.
    @MainActor
    public static func enableAutomation() -> Bool {
        if enabled { return true }
        typealias Setter = @convention(c) (Int32) -> Void
        guard let pointer = PrivateAPI.symbol("_AXSSetAutomationEnabled", in: "/usr/lib/libAccessibility.dylib") else {
            return false
        }
        unsafeBitCast(pointer, to: Setter.self)(1)
        enabled = true
        return true
    }
}
#endif
