#if DEBUG
internal import Darwin
internal import Foundation
internal import ObjectiveC
internal import UIKit

/// Drags a finger with HID events, the same ones as TouchSynthesizer in native/apple, so UIKit builds the touches itself.
/// Every private name is looked up at runtime, and a missing one makes `swipe` return false.
enum TouchDriver {
  private typealias SetSender = @convention(c) (UnsafeMutableRawPointer, UInt64) -> Void
  // BKSHIDEventSetDigitizerInfo(event, contextID, systemGestureIsPossible, isSystemGestureStateChangeEvent,
  // displayUUID, initialTouchTimestamp, maxForce)
  private typealias SetInfo = @convention(c) (UnsafeMutableRawPointer, UInt32, UInt8, UInt8, UnsafeRawPointer?, Double, Float) -> Void
  private typealias Enqueue = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer) -> Void
  private typealias ContextId = @convention(c) (AnyObject, Selector) -> UInt32
  private typealias Hand = @convention(c) (
    CFAllocator?, UInt64, UInt32, UInt32, UInt32, UInt32, UInt32, Double, Double, Double, Double, Double, UInt8, UInt8, UInt32
  ) -> UnsafeMutableRawPointer?
  private typealias Finger = @convention(c) (
    CFAllocator?, UInt64, UInt32, UInt32, UInt32, Double, Double, Double, Double, Double, UInt8, UInt8, UInt32
  ) -> UnsafeMutableRawPointer?
  private typealias SetFloat = @convention(c) (UnsafeMutableRawPointer, UInt32, Double) -> Void
  private typealias SetInteger = @convention(c) (UnsafeMutableRawPointer, UInt32, Int) -> Void
  private typealias Append = @convention(c) (UnsafeMutableRawPointer, UnsafeMutableRawPointer, UInt32) -> Void

  /// There is one finger, so a second drag would pull the first one off its path.
  private(set) static var busy = false

  /// Points are in the window's coordinates. Starts the drag and calls `done` after the finger is up. False, with nothing sent, when iOS lacks the private API.
  static func swipe(
    in window: UIWindow, from: CGPoint, to: CGPoint, duration: TimeInterval, steps: Int, done: @escaping () -> Void
  ) -> Bool {
    guard send(.began, at: from, in: window) else { return false }
    busy = true
    let interval = duration / Double(steps)
    for i in 1...steps {
      DispatchQueue.main.asyncAfter(deadline: .now() + interval * Double(i)) {
        let t = CGFloat(i) / CGFloat(steps)
        _ = send(.moved, at: CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t), in: window)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + duration + 0.016) {
      _ = send(.ended, at: to, in: window)
      // The app gets the events on a later turn of the run loop.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
        busy = false
        done()
      }
    }
    return true
  }

  private static func symbol<T>(_ name: String, as type: T.Type, in library: String? = nil) -> T? {
    if let library { _ = dlopen(library, RTLD_NOW) }
    let everyImage = UnsafeMutableRawPointer(bitPattern: -2)  // RTLD_DEFAULT
    return dlsym(everyImage, name).map { unsafeBitCast($0, to: type) }
  }

  private static func method<T>(_ object: NSObject, _ name: String, as type: T.Type) -> T? {
    let selector = NSSelectorFromString(name)
    guard object.responds(to: selector) else { return nil }
    return unsafeBitCast(object.method(for: selector), to: type)
  }

  private static func send(_ phase: UITouch.Phase, at point: CGPoint, in window: UIWindow) -> Bool {
    let application = UIApplication.shared
    guard let setSender = symbol("IOHIDEventSetSenderID", as: SetSender.self),
      let setInfo = symbol(
        "BKSHIDEventSetDigitizerInfo", as: SetInfo.self,
        in: "/System/Library/PrivateFrameworks/BackBoardServices.framework/BackBoardServices"),
      let enqueue = method(application, "_enqueueHIDEvent:", as: Enqueue.self),
      let contextId = method(window, "_contextId", as: ContextId.self),
      let event = makeEvent(phase, at: window.convert(point, to: window.screen.coordinateSpace))
    else { return false }
    setSender(event, 0xDEFA_CEDB_EEFF_ECE5)
    setInfo(event, contextId(window, NSSelectorFromString("_contextId")), 0, 0, nil, 0, 0)
    enqueue(application, NSSelectorFromString("_enqueueHIDEvent:"), event)
    release(event)
    return true
  }

  private static func makeEvent(_ phase: UITouch.Phase, at point: CGPoint) -> UnsafeMutableRawPointer? {
    guard let hand = symbol("IOHIDEventCreateDigitizerEvent", as: Hand.self),
      let finger = symbol("IOHIDEventCreateDigitizerFingerEvent", as: Finger.self),
      let setFloat = symbol("IOHIDEventSetFloatValue", as: SetFloat.self),
      let setInteger = symbol("IOHIDEventSetIntegerValue", as: SetInteger.self),
      let append = symbol("IOHIDEventAppendEvent", as: Append.self)
    else { return nil }
    let time = mach_absolute_time()
    let touching: UInt8 = phase == .ended ? 0 : 1
    let mask: UInt32 = phase == .moved ? 4 : 3  // position, or range | touch
    guard let parent = hand(nil, time, 3, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0) else { return nil }
    guard let child = finger(nil, time, 1, 2, mask, point.x, point.y, 0, 0, 0, touching, touching, 0) else {
      release(parent)
      return nil
    }
    setInteger(parent, 0xB0019, 1)  // is display integrated
    setFloat(child, 0xB0014, 0.04)  // major radius
    setFloat(child, 0xB0015, 0.04)  // minor radius
    append(parent, child, 0)
    release(child)
    return parent
  }

  private static func release(_ event: UnsafeMutableRawPointer) {
    Unmanaged<CFTypeRef>.fromOpaque(event).release()
  }
}
#endif
