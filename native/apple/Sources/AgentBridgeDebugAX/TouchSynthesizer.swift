#if DEBUG && canImport(UIKit) && !os(watchOS)
import AgentBridgeCore
import UIKit

/// Touches built the way KIF and EarlGrey build them: a UITouch and a UITouchesEvent with a
/// HID digitizer event, sent through `UIApplication.sendEvent`.
@MainActor
public final class TouchSynthesizer: TouchSynthesizing {
    public init() {}

    public var bounds: ScreenRect {
        let b = targetWindow(nil)?.bounds ?? UIScreen.main.bounds
        return ScreenRect(x: b.minX, y: b.minY, width: b.width, height: b.height)
    }

    public func tap(at point: ScreenPoint) async throws {
        try await drag(along: [point, point], durationMs: 60, fling: true)
    }

    /// Tests turn this off to reach the UITouch path.
    public var usesHID = true

    public func drag(along path: [ScreenPoint], durationMs: Int, fling: Bool) async throws {
        guard let first = path.first, let last = path.last else { return }
        let start = CGPoint(x: first.x, y: first.y)
        guard let window = targetWindow(start) else { throw ToolError("No window is at \(Int(start.x)),\(Int(start.y))") }
        if usesHID, try await dragWithHID(path, in: window, durationMs: durationMs, fling: fling) { return }
        let touch = try makeTouch(at: start, in: window)
        try send(touch, phase: .began, at: start)
        let pause = UInt64(max(1, durationMs) / max(1, path.count - 1)) * 1_000_000
        var current = start
        // Once the finger is down it always comes up, or scroll views keep tracking it.
        do {
            for point in path.dropFirst().dropLast() {
                try await Task.sleep(nanoseconds: pause)
                current = CGPoint(x: point.x, y: point.y)
                try send(touch, phase: .moved, at: current)
            }
            let end = CGPoint(x: last.x, y: last.y)
            if path.count > 2 {
                try await Task.sleep(nanoseconds: pause)
                try send(touch, phase: .moved, at: end)
                current = end
                if !fling { try await Task.sleep(nanoseconds: 120_000_000) }
            } else {
                try await Task.sleep(nanoseconds: 40_000_000)
            }
            try send(touch, phase: .ended, at: end)
        } catch {
            try? send(touch, phase: .cancelled, at: current)
            UIApplication.shared.sendEvent(touchesEvent(of: touch, clear: true))
            throw error
        }
        UIApplication.shared.sendEvent(touchesEvent(of: touch, clear: true))
    }

    private func dragWithHID(_ path: [ScreenPoint], in window: UIWindow, durationMs: Int, fling: Bool) async throws -> Bool {
        func at(_ p: ScreenPoint) -> CGPoint { CGPoint(x: p.x, y: p.y) }
        guard let first = path.first, let last = path.last, enqueue(window, phase: .began, at: at(first)) else { return false }
        let pause = UInt64(max(1, durationMs) / max(1, path.count - 1)) * 1_000_000
        var current = at(first)
        do {
            for point in path.dropFirst() {
                try await Task.sleep(nanoseconds: pause)
                current = at(point)
                _ = enqueue(window, phase: .moved, at: current)
            }
            try await Task.sleep(nanoseconds: path.count > 2 && !fling ? 120_000_000 : 40_000_000)
        } catch {
            _ = enqueue(window, phase: .cancelled, at: current)
            throw error
        }
        _ = enqueue(window, phase: .ended, at: at(last))
        try? await Task.sleep(nanoseconds: 50_000_000)
        return true
    }

    private func targetWindow(_ point: CGPoint?) -> UIWindow? {
        let windows = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
            .flatMap(\.windows)
            .filter { !$0.isHidden && !String(describing: type(of: $0)).contains("Keyboard") }
            .sorted { $0.windowLevel.rawValue < $1.windowLevel.rawValue }
        guard let point else { return windows.first(where: \.isKeyWindow) ?? windows.last }
        return windows.last { $0.bounds.contains(point) && $0.hitTest(point, with: nil) != nil }
    }

    // MARK: private touch API

    private typealias SetObject = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    private typealias SetInt = @convention(c) (AnyObject, Selector, Int) -> Void
    private typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
    private typealias SetDouble = @convention(c) (AnyObject, Selector, Double) -> Void
    private typealias SetPointer = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer?) -> Void
    private typealias SetLocation = @convention(c) (AnyObject, Selector, CGPoint, Bool) -> Void
    private typealias AddTouch = @convention(c) (AnyObject, Selector, AnyObject, Bool) -> Void
    private typealias NoArgs = @convention(c) (AnyObject, Selector) -> Void

    private func call<T>(_ object: NSObject, _ name: String, _ type: T.Type) throws -> T {
        guard let imp = PrivateAPI.method(object, name, as: type) else { throw PrivateAPI.missing("Touch synthesis (\(name))") }
        return imp
    }

    private func makeTouch(at point: CGPoint, in window: UIWindow) throws -> UITouch {
        guard let touchClass = NSClassFromString("UITouch") as? NSObject.Type else { throw PrivateAPI.missing("UITouch") }
        let touch = touchClass.init() as! UITouch
        let object = touch as NSObject
        let view = window.hitTest(point, with: touchesEvent(of: nil, clear: true))
        try call(object, "setWindow:", SetObject.self)(touch, NSSelectorFromString("setWindow:"), window)
        try call(object, "setTapCount:", SetInt.self)(touch, NSSelectorFromString("setTapCount:"), 1)
        try call(object, "_setLocationInWindow:resetPrevious:", SetLocation.self)(
            touch, NSSelectorFromString("_setLocationInWindow:resetPrevious:"), point, true)
        try call(object, "setView:", SetObject.self)(touch, NSSelectorFromString("setView:"), view)
        try call(object, "_setIsFirstTouchForView:", SetBool.self)(touch, NSSelectorFromString("_setIsFirstTouchForView:"), true)
        if let setTap = PrivateAPI.method(object, "setIsTap:", as: SetBool.self) { setTap(touch, NSSelectorFromString("setIsTap:"), true) }
        if let setGesture = PrivateAPI.method(object, "setGestureView:", as: SetObject.self) {
            setGesture(touch, NSSelectorFromString("setGestureView:"), view)
        }
        return touch
    }

    /// UIKit builds the touch from a HID event, which is the only way SwiftUI's own recognizers see it.
    private func enqueue(_ window: UIWindow, phase: UITouch.Phase, at point: CGPoint) -> Bool {
        typealias SetSender = @convention(c) (UnsafeMutableRawPointer, UInt64) -> Void
        // BKSHIDEventSetDigitizerInfo(IOHIDEventRef, uint32_t contextID, uint8_t, uint8_t, CFStringRef displayUUID,
        // CFTimeInterval initialTouchTimestamp, float maxForce), from the BackBoardServices runtime headers.
        typealias SetInfo = @convention(c) (UnsafeMutableRawPointer, UInt32, UInt8, UInt8, UnsafeRawPointer?, Double, Float) -> Void
        typealias Enqueue = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer) -> Void
        let application = UIApplication.shared as NSObject
        guard let sender = PrivateAPI.symbol("IOHIDEventSetSenderID"),
              let info = PrivateAPI.symbol("BKSHIDEventSetDigitizerInfo", in: "/System/Library/PrivateFrameworks/BackBoardServices.framework/BackBoardServices"),
              let enqueue = PrivateAPI.method(application, "_enqueueHIDEvent:", as: Enqueue.self),
              let contextId = PrivateAPI.method(window, "_contextId", as: (@convention(c) (AnyObject, Selector) -> UInt32).self),
              let hid = HIDEvent.make(phase: phase, at: window.convert(point, to: window.screen.coordinateSpace)) else { return false }
        let context = contextId(window, NSSelectorFromString("_contextId"))
        unsafeBitCast(sender, to: SetSender.self)(hid, 0xDEFACEDBEEFFECE5)
        unsafeBitCast(info, to: SetInfo.self)(hid, context, 0, 0, nil, 0, 0)
        enqueue(application, NSSelectorFromString("_enqueueHIDEvent:"), hid)
        HIDEvent.release(hid)
        return true
    }

    private func send(_ touch: UITouch, phase: UITouch.Phase, at point: CGPoint) throws {
        let object = touch as NSObject
        try call(object, "setPhase:", SetInt.self)(touch, NSSelectorFromString("setPhase:"), phase.rawValue)
        try call(object, "setTimestamp:", SetDouble.self)(touch, NSSelectorFromString("setTimestamp:"), ProcessInfo.processInfo.systemUptime)
        try call(object, "_setLocationInWindow:resetPrevious:", SetLocation.self)(
            touch, NSSelectorFromString("_setLocationInWindow:resetPrevious:"), point, false)
        let event = touchesEvent(of: touch, clear: false)
        let screenPoint = touch.window.map { $0.convert(point, to: $0.screen.coordinateSpace) } ?? point
        let hid = HIDEvent.make(phase: phase, at: screenPoint)
        if let hid {
            PrivateAPI.method(touch as NSObject, "_setHidEvent:", as: SetPointer.self)?(touch, NSSelectorFromString("_setHidEvent:"), hid)
            PrivateAPI.method(event as NSObject, "_setHIDEvent:", as: SetPointer.self)?(event, NSSelectorFromString("_setHIDEvent:"), hid)
        }
        UIApplication.shared.sendEvent(event)
        if let hid { HIDEvent.release(hid) }
    }

    private func touchesEvent(of touch: UITouch?, clear: Bool) -> UIEvent {
        let application = UIApplication.shared as NSObject
        let selector = NSSelectorFromString("_touchesEvent")
        guard application.responds(to: selector), let event = application.perform(selector)?.takeUnretainedValue() as? UIEvent else {
            return UIEvent()
        }
        let object = event as NSObject
        PrivateAPI.method(object, "_clearTouches", as: NoArgs.self)?(event, NSSelectorFromString("_clearTouches"))
        if !clear, let touch {
            PrivateAPI.method(object, "_addTouch:forDelayedDelivery:", as: AddTouch.self)?(
                event, NSSelectorFromString("_addTouch:forDelayedDelivery:"), touch, false)
        }
        return event
    }
}

/// IOKit's digitizer events, looked up by name.
private enum HIDEvent {
    private typealias Hand = @convention(c) (
        CFAllocator?, UInt64, UInt32, UInt32, UInt32, UInt32, UInt32, Double, Double, Double, Double, Double, UInt8, UInt8, UInt32
    ) -> UnsafeMutableRawPointer?
    private typealias Finger = @convention(c) (
        CFAllocator?, UInt64, UInt32, UInt32, UInt32, Double, Double, Double, Double, Double, UInt8, UInt8, UInt32
    ) -> UnsafeMutableRawPointer?
    private typealias SetFloat = @convention(c) (UnsafeMutableRawPointer, UInt32, Double) -> Void
    private typealias SetInteger = @convention(c) (UnsafeMutableRawPointer, UInt32, Int) -> Void
    private typealias Append = @convention(c) (UnsafeMutableRawPointer, UnsafeMutableRawPointer, UInt32) -> Void

    static func make(phase: UITouch.Phase, at point: CGPoint) -> UnsafeMutableRawPointer? {
        guard let hand = PrivateAPI.symbol("IOHIDEventCreateDigitizerEvent"),
              let finger = PrivateAPI.symbol("IOHIDEventCreateDigitizerFingerEvent"),
              let setFloat = PrivateAPI.symbol("IOHIDEventSetFloatValue"),
              let setInteger = PrivateAPI.symbol("IOHIDEventSetIntegerValue"),
              let append = PrivateAPI.symbol("IOHIDEventAppendEvent") else { return nil }
        let time = mach_absolute_time()
        guard let parent = unsafeBitCast(hand, to: Hand.self)(nil, time, 3, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0) else { return nil }
        unsafeBitCast(setInteger, to: SetInteger.self)(parent, 0xB0019, 1)
        let moved = phase == .moved
        let touching: UInt8 = phase == .ended || phase == .cancelled ? 0 : 1
        let mask: UInt32 = moved ? 4 : 3
        if let child = unsafeBitCast(finger, to: Finger.self)(
            nil, time, 1, 2, mask, Double(point.x), Double(point.y), 0, 0, 0, touching, touching, 0) {
            unsafeBitCast(setFloat, to: SetFloat.self)(child, 0xB0014, 0.04)
            unsafeBitCast(setFloat, to: SetFloat.self)(child, 0xB0015, 0.04)
            unsafeBitCast(append, to: Append.self)(parent, child, 0)
            release(child)
        }
        return parent
    }

    static func release(_ event: UnsafeMutableRawPointer) {
        Unmanaged<CFTypeRef>.fromOpaque(event).release()
    }
}
#endif
