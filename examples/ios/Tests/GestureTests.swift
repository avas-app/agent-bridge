import SwiftUI
import UIKit
import XCTest

@testable import AgentBridge
@testable import AgentBridgeCore

private struct Probe: View {
    @State var taps = 0
    @State var name = ""
    @State var offset = CGSize.zero
    var body: some View {
        VStack(spacing: 12) {
            Text("Taps: \(taps)").accessibilityIdentifier("taps")
            Button("Add one") { taps += 1 }.accessibilityIdentifier("add")
            Button("Off") { taps += 100 }.disabled(true).accessibilityIdentifier("off")
            TextField("Name", text: $name).textFieldStyle(.roundedBorder).accessibilityIdentifier("name")
            Text("Hello \(name)").accessibilityIdentifier("greeting")
            Color.orange.frame(width: 60, height: 60)
                .accessibilityElement().accessibilityLabel("Box").accessibilityIdentifier("box")
                .gesture(DragGesture().onChanged { offset = $0.translation })
            Text("Drag: \(Int(offset.width)),\(Int(offset.height))").accessibilityIdentifier("drag")
            List(0..<100, id: \.self) { Text("Item \($0)").accessibilityIdentifier("row-\($0)") }
                .listStyle(.plain).accessibilityIdentifier("rows").frame(height: 240)
        }
    }
}

@MainActor
final class GestureTests: XCTestCase {
    private var window: UIWindow!
    private var screen: ScreenTools!

    override func setUp() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.makeKeyAndVisible()
        let window = window!
        screen = ScreenTools()
        screen.engines = [UIKitScreenEngine(windows: { [window] }), SwiftUIScreenEngine(windows: { [window] })]
        screen.touch = makeTouchSynthesizer()
    }

    override func tearDown() async throws {
        window.isHidden = true
        window = nil
    }

    private func show(_ controller: UIViewController) async {
        window.rootViewController = controller
        controller.view.layoutIfNeeded()
        try? await Task.sleep(nanoseconds: 400_000_000)
    }

    private func eventually(_ what: String, _ condition: () throws -> Bool) async throws {
        for _ in 0..<60 {
            if try condition() { return }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTFail("Timed out: \(what)")
    }

    private func element(_ id: String) throws -> JSON {
        try XCTUnwrap(try XCTUnwrap(screen.snapshot(["all": true])["elements"]?.arrayValue).first { $0["testID"] == .string(id) }, id)
    }

    // MARK: SwiftUI engine

    func testSwiftUISnapshotPressFillScroll() async throws {
        await show(UIHostingController(rootView: Probe()))
        let add = try element("add")
        XCTAssertEqual(add["source"], "swiftui")
        XCTAssertEqual(add["kind"], "button")
        XCTAssertEqual(add["text"], "Add one")
        XCTAssertEqual(try element("taps")["text"], "Taps: 0")
        XCTAssertEqual(try element("off")["disabled"], true)

        let pressed = try await screen.press(["add"])
        XCTAssertEqual(pressed["via"], "accessibilityActivate")
        try await eventually("taps changes") { try element("taps")["text"] == "Taps: 1" }

        do {
            _ = try await screen.press(["off"])
            XCTFail("a disabled button is refused")
        } catch let error as ToolError { XCTAssertTrue(error.message.contains("disabled")) }

        let filled = try await screen.fill(["name", "Fern"])
        XCTAssertEqual(filled["filled"], "Fern")
        try await eventually("greeting changes") { try element("greeting")["text"] == "Hello Fern" }

    }

    func testSwiftUIScrollTo() async throws {
        await show(UIHostingController(rootView: Probe()))
        let result = try await screen.press(["Item 60", ["scroll": true]])
        XCTAssertEqual(result["text"], "Item 60")
        XCTAssertEqual(try element("row-60")["onScreen"], true)
    }

    // MARK: touches

    func testSwipeScrollsAScrollView() async throws {
        let controller = UIViewController()
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 100, width: 390, height: 500))
        scroll.contentSize = CGSize(width: 390, height: 3000)
        scroll.accessibilityIdentifier = "scroll"
        controller.view.addSubview(scroll)
        await show(controller)
        let result = try await screen.swipe([["direction": "up", "distance": 200]])
        XCTAssertEqual(result["steps"], 16)
        try await eventually("scrolled") { scroll.contentOffset.y > 150 }
    }

    func testSwipeTurnsAPage() async throws {
        let pages = (1...3).map { number -> UIViewController in
            let page = UIViewController()
            page.view.backgroundColor = .systemBackground
            page.title = "P\(number)"
            return page
        }
        final class Source: NSObject, UIPageViewControllerDataSource {
            let pages: [UIViewController]
            init(_ pages: [UIViewController]) { self.pages = pages }
            func pageViewController(_ c: UIPageViewController, viewControllerBefore v: UIViewController) -> UIViewController? {
                pages.firstIndex(of: v).flatMap { $0 > 0 ? pages[$0 - 1] : nil }
            }
            func pageViewController(_ c: UIPageViewController, viewControllerAfter v: UIViewController) -> UIViewController? {
                pages.firstIndex(of: v).flatMap { $0 + 1 < pages.count ? pages[$0 + 1] : nil }
            }
        }
        let source = Source(pages)
        let pager = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal)
        pager.dataSource = source
        pager.setViewControllers([pages[0]], direction: .forward, animated: false)
        await show(pager)
        _ = try await screen.swipe(["left"])
        try await eventually("page 2") { pager.viewControllers?.first === pages[1] }
        _ = try await screen.swipe(["right"])
        try await eventually("page 1") { pager.viewControllers?.first === pages[0] }
        withExtendedLifetime(source) {}
    }

    func testPanMovesARecognizerView() async throws {
        final class Target: NSObject {
            var box: UIView!
            var start = CGPoint.zero
            @objc func pan(_ g: UIPanGestureRecognizer) {
                if g.state == .began { start = box.center }
                let t = g.translation(in: box.superview)
                box.center = CGPoint(x: start.x + t.x, y: start.y + t.y)
            }
        }
        let target = Target()
        let controller = UIViewController()
        let box = UIView(frame: CGRect(x: 50, y: 200, width: 80, height: 80))
        box.accessibilityIdentifier = "pan-box"
        box.backgroundColor = .red
        box.addGestureRecognizer(UIPanGestureRecognizer(target: target, action: #selector(Target.pan)))
        target.box = box
        controller.view.addSubview(box)
        await show(controller)
        let before = box.center
        let result = try await screen.pan([["from": "pan-box", "by": [60, 40]]])
        XCTAssertNotNil(result["from"])
        try await eventually("moved") { abs(box.center.x - before.x - 60) < 12 && abs(box.center.y - before.y - 40) < 12 }
        withExtendedLifetime(target) {}
    }

    func testPanMovesADragGestureView() async throws {
        await show(UIHostingController(rootView: Probe()))
        _ = try await screen.pan([["from": "box", "by": [50, 30]]])
        try await eventually("drag text") {
            let text = try element("drag")["text"]?.stringValue ?? ""
            return text.hasPrefix("Drag: ") && text != "Drag: 0,0"
        }
    }

    func testPressFallsBackToATouchForATapRecognizer() async throws {
        final class Target: NSObject {
            var taps = 0
            @objc func tap() { taps += 1 }
        }
        let target = Target()
        let controller = UIViewController()
        let box = UIView(frame: CGRect(x: 50, y: 200, width: 80, height: 80))
        box.accessibilityIdentifier = "tap-box"
        box.addGestureRecognizer(UITapGestureRecognizer(target: target, action: #selector(Target.tap)))
        controller.view.addSubview(box)
        await show(controller)
        let result = try await screen.press(["tap-box"])
        XCTAssertEqual(result["via"], "touch")
        try await eventually("tapped") { target.taps == 1 }
    }

    func testACancelledDragLetsGo() async throws {
        screen.touch = makeTouchSynthesizer(hid: false)
        let controller = UIViewController()
        let scroll = UIScrollView(frame: CGRect(x: 0, y: 100, width: 390, height: 500))
        scroll.contentSize = CGSize(width: 390, height: 3000)
        controller.view.addSubview(scroll)
        await show(controller)
        let drag = Task { @MainActor in
            try await screen.touch!.drag(along: [ScreenPoint(x: 200, y: 500), ScreenPoint(x: 200, y: 400), ScreenPoint(x: 200, y: 300)], durationMs: 2000, fling: false)
        }
        try await eventually("finger is down") { scroll.isTracking || scroll.isDragging }
        drag.cancel()
        _ = await drag.result
        try await eventually("the touch is gone") { !scroll.isTracking && !scroll.isDragging }
    }

    func testAWindowThatIsNotFullScreenGetsTheTapWhereItIs() async throws {
        final class Target: NSObject {
            var taps = 0
            @objc func tap() { taps += 1 }
        }
        for hid in [true, false] {
            screen.touch = makeTouchSynthesizer(hid: hid)
            let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let inset = UIWindow(windowScene: scene)
            inset.frame = CGRect(x: 40, y: 120, width: 250, height: 400)
            inset.windowLevel = .alert + 5
            let target = Target()
            let controller = UIViewController()
            let box = UIView(frame: CGRect(x: 100, y: 150, width: 80, height: 80))
            box.accessibilityIdentifier = "inset-box"
            box.addGestureRecognizer(UITapGestureRecognizer(target: target, action: #selector(Target.tap)))
            controller.view.addSubview(box)
            inset.rootViewController = controller
            inset.isHidden = false
            controller.view.layoutIfNeeded()
            screen.engines = [UIKitScreenEngine(windows: { [inset] }), SwiftUIScreenEngine(windows: { [inset] })]
            try await Task.sleep(nanoseconds: 300_000_000)
            let result = try await screen.press(["inset-box"])
            XCTAssertEqual(result["via"], "touch")
            try await eventually("tapped (hid: \(hid))") { target.taps == 1 }
            inset.isHidden = true
        }
    }

    func testPressRefusesAValueControlAndACoveredView() async throws {
        final class Target: NSObject {
            var taps = 0
            @objc func tap() { taps += 1 }
        }
        let target = Target()
        let controller = UIViewController()
        let slider = UISlider(frame: CGRect(x: 20, y: 120, width: 300, height: 40))
        slider.value = 0.1
        slider.accessibilityIdentifier = "slider"
        let under = UIView(frame: CGRect(x: 50, y: 300, width: 80, height: 80))
        under.accessibilityIdentifier = "under"
        under.addGestureRecognizer(UITapGestureRecognizer(target: target, action: #selector(Target.tap)))
        let cover = UIView(frame: CGRect(x: 0, y: 280, width: 300, height: 120))
        cover.addGestureRecognizer(UITapGestureRecognizer(target: nil, action: nil))
        controller.view.addSubview(slider)
        controller.view.addSubview(under)
        controller.view.addSubview(cover)
        await show(controller)
        do { _ = try await screen.press(["slider"]); XCTFail("a slider is not pressed") }
        catch let error as ToolError { XCTAssertTrue(error.message.contains("holds a value"), error.message) }
        XCTAssertEqual(slider.value, 0.1, accuracy: 0.001)
        do { _ = try await screen.press(["under"]); XCTFail("a covered view is not tapped") }
        catch let error as ToolError { XCTAssertTrue(error.message.contains("covered"), error.message) }
        XCTAssertEqual(target.taps, 0)
    }

    func testSwiftUIBehindAPresentedScreenIsNotListed() async throws {
        let root = UIHostingController(rootView: Probe())
        await show(root)
        XCTAssertEqual(try element("add")["onScreen"], true)
        let sheet = UIViewController()
        sheet.view.backgroundColor = .systemBackground
        sheet.modalPresentationStyle = .fullScreen
        root.present(sheet, animated: false)
        try await Task.sleep(nanoseconds: 400_000_000)
        let listed = try XCTUnwrap(screen.snapshot(nil)["elements"]?.arrayValue)
        XCTAssertFalse(listed.contains { $0["testID"] == "add" })
    }

    // MARK: mocks

    func testMockedRequestAnswersAndRestoreClearsIt() async throws {
        URLProtocol.registerClass(MockURLProtocol.self)
        let tools = networkTools()
        _ = try await tools["net.mock"]!.run(["/api/plants", ["json": [["name": "Fern"]]]])
        let url = URL(string: "https://plants.example.invalid/api/plants")!
        let (data, _) = try await URLSession.shared.data(from: url)
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"[{"name":"Fern"}]"#)
        let removed = try await tools["net.restore"]!.run([])
        XCTAssertEqual(removed, 1)
        do {
            _ = try await URLSession.shared.data(from: url)
            XCTFail("with no mock the request goes to the network")
        } catch {}
    }
}
