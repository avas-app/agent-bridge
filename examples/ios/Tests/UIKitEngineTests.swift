import UIKit
import XCTest

@testable import AgentBridge
@testable import AgentBridgeCore

@MainActor
final class UIKitEngineTests: XCTestCase {
    private var window: UIWindow!
    private var screen: ScreenTools!
    private var root: UIViewController!

    override func setUp() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        root = UIViewController()
        root.view.backgroundColor = .systemBackground
        window.rootViewController = root
        window.makeKeyAndVisible()
        let window = window!
        screen = ScreenTools()
        screen.engines = [UIKitScreenEngine(windows: { [window] })]
    }

    override func tearDown() async throws {
        window.isHidden = true
        window = nil
    }

    private func add<V: UIView>(_ view: V, y: CGFloat, height: CGFloat = 44, id: String? = nil) -> V {
        view.frame = CGRect(x: 20, y: y, width: 300, height: height)
        view.accessibilityIdentifier = id
        root.view.addSubview(view)
        return view
    }

    private func elements(_ options: JSON? = nil) throws -> [JSON] {
        try XCTUnwrap(screen.snapshot(options)["elements"]?.arrayValue)
    }

    private func element(_ id: String, _ options: JSON? = nil) throws -> JSON {
        try XCTUnwrap(try elements(options).first { $0["testID"] == .string(id) }, id)
    }

    private func text(_ options: [String: JSON] = [:]) throws -> String {
        var options = options
        options["format"] = "text"
        return try XCTUnwrap(screen.snapshot(.object(options)).stringValue)
    }

    func testSnapshotShape() throws {
        let label = add(UILabel(), y: 100, id: "title")
        label.text = "Hello"
        let button = add(UIButton(type: .system), y: 150, id: "go")
        button.setTitle("Go", for: .normal)
        button.isEnabled = false
        let field = add(UITextField(), y: 200, id: "name")
        field.placeholder = "Name"
        let secret = add(UITextField(), y: 250, id: "secret")
        secret.isSecureTextEntry = true
        secret.text = "abc"
        _ = add(UISwitch(), y: 300, id: "flag")
        let gone = add(UILabel(), y: 350, id: "gone")
        gone.text = "Gone"
        gone.isHidden = true

        let title = try element("title")
        XCTAssertEqual(title["kind"], "text")
        XCTAssertEqual(title["text"], "Hello")
        XCTAssertEqual(title["source"], "uikit")
        XCTAssertEqual(title["native"], "UILabel")
        XCTAssertEqual(title["rect"], ["x": 20, "y": 100, "width": 300, "height": 44])
        XCTAssertEqual(try element("go")["kind"], "button")
        XCTAssertEqual(try element("go")["text"], "Go")
        XCTAssertEqual(try element("go")["disabled"], true)
        XCTAssertEqual(try element("name")["kind"], "input")
        XCTAssertEqual(try element("name")["placeholder"], "Name")
        XCTAssertEqual(try element("secret")["value"], "•••")
        XCTAssertEqual(try element("flag")["checked"], false)

        let shown = try text()
        XCTAssertTrue(shown.contains(#"button #go "Go" disabled"#), shown)
        XCTAssertTrue(shown.contains("switch #flag unchecked"), shown)
        XCTAssertFalse(shown.contains("#gone"), shown)
        XCTAssertTrue(shown.contains("1 hidden"), shown)
        XCTAssertEqual(try element("gone", ["all": true])["hidden"], true)
    }

    func testPress() async throws {
        var taps = 0
        let button = add(UIButton(type: .system, primaryAction: UIAction(title: "Add") { _ in taps += 1 }), y: 100, id: "add")
        _ = try await screen.press(["add"])
        XCTAssertEqual(taps, 1)
        _ = try await screen.press(["Add"])
        XCTAssertEqual(taps, 2)
        button.isEnabled = false
        do {
            _ = try await screen.press(["add"])
            XCTFail("a disabled button was pressed")
        } catch {}
        XCTAssertEqual(taps, 2)

        let toggle = add(UISwitch(), y: 200, id: "flag")
        var changes = 0
        toggle.addAction(UIAction { _ in changes += 1 }, for: .valueChanged)
        let result = try await screen.press(["flag"])
        XCTAssertTrue(toggle.isOn)
        XCTAssertEqual(changes, 1)
        XCTAssertEqual(result["via"], "valueChanged")
    }

    func testFill() async throws {
        final class Delegate: NSObject, UITextFieldDelegate {
            var returned = 0
            func textFieldShouldReturn(_ textField: UITextField) -> Bool { returned += 1; return true }
        }
        let delegate = Delegate()
        let field = add(UITextField(), y: 100, id: "name")
        field.delegate = delegate
        field.autocorrectionType = .no
        field.text = "old"
        var edits = 0
        field.addAction(UIAction { _ in edits += 1 }, for: .editingChanged)
        let result = try await screen.fill(["name", "new value"])
        XCTAssertEqual(field.text, "new value")
        XCTAssertEqual(result["element"]?["value"], "new value")
        XCTAssertGreaterThanOrEqual(edits, 1)
        _ = try await screen.fill(["name", "", ["submit": true]])
        XCTAssertEqual(field.text, "")
        XCTAssertEqual(delegate.returned, 1)
        _ = try await screen.fill(["name", "ab", ["type": true]])
        XCTAssertEqual(field.text, "ab")

        let area = add(UITextView(), y: 200, height: 100, id: "notes")
        _ = try await screen.fill(["notes", "line"])
        XCTAssertEqual(area.text, "line")
    }

    func testScrollAndSelectRows() async throws {
        final class Source: NSObject, UITableViewDataSource, UITableViewDelegate {
            var selected: [Int] = []
            func tableView(_ t: UITableView, numberOfRowsInSection s: Int) -> Int { 100 }
            func tableView(_ t: UITableView, cellForRowAt p: IndexPath) -> UITableViewCell {
                let cell = UITableViewCell()
                cell.textLabel?.text = "Row \(p.row)"
                cell.accessibilityIdentifier = "row-\(p.row)"
                return cell
            }
            func tableView(_ t: UITableView, didSelectRowAt p: IndexPath) { selected.append(p.row) }
        }
        let source = Source()
        let table = add(UITableView(), y: 100, height: 400, id: "list")
        table.dataSource = source
        table.delegate = source
        table.reloadData()
        table.layoutIfNeeded()

        XCTAssertEqual(try element("row-0")["kind"], "button")
        XCTAssertEqual(try element("row-0")["text"], "Row 0")
        let rows = try elements(["kinds": ["button"]]).compactMap { $0["testID"]?.stringValue }
        XCTAssertEqual(Array(rows.prefix(3)), ["row-0", "row-1", "row-2"])
        _ = try await screen.press(["Row 2"])
        XCTAssertEqual(source.selected, [2])

        var result = try await screen.scroll([["by": 200]])
        XCTAssertEqual(result["offset"], 200)
        result = try await screen.scroll([["toStart": true]])
        XCTAssertEqual(result["offset"], 0)
        _ = try await screen.press(["row-60", ["scroll": true]])
        XCTAssertEqual(source.selected, [2, 60])
        result = try await screen.scroll([["toEnd": true]])
        XCTAssertEqual(result["offset"], result["max"])
        XCTAssertNoThrow(try element("row-99"))
        result = try await screen.scroll(["row-93", ["within": "list"]])
        XCTAssertEqual(result["onScreen"], true)
    }

    private func refusal(_ args: [JSON]) async -> String? {
        do {
            _ = try await screen.press(args)
            return nil
        } catch {
            return (error as? ToolError)?.message ?? "\(error)"
        }
    }

    func testPressFiresTheEventTheControlListensTo() async throws {
        var fired: [String] = []
        func listen(_ control: UIControl, _ name: String, _ event: UIControl.Event) {
            control.addAction(UIAction { _ in fired.append(name) }, for: event)
        }
        let primary = add(UIButton(configuration: .filled(), primaryAction: UIAction(title: "P") { _ in fired.append("init") }), y: 100, id: "init")
        _ = primary
        listen(add(UIButton(type: .system), y: 150, id: "primary"), "primary", .primaryActionTriggered)
        listen(add(UIButton(type: .system), y: 200, id: "touch"), "touch", .touchUpInside)
        let both = add(UIButton(type: .system), y: 250, id: "both")
        listen(both, "both.touch", .touchUpInside)
        listen(both, "both.primary", .primaryActionTriggered)
        listen(add(UIControl(), y: 300, id: "plain"), "plain", .primaryActionTriggered)
        let plainBoth = add(UIControl(), y: 350, id: "plainBoth")
        listen(plainBoth, "plainBoth.touch", .touchUpInside)
        listen(plainBoth, "plainBoth.primary", .primaryActionTriggered)

        for (id, expected) in [("init", ["init"]), ("primary", ["primary"]), ("touch", ["touch"]),
                               ("both", ["both.primary", "both.touch"]), ("plain", ["plain"]),
                               ("plainBoth", ["plainBoth.touch"])] {
            fired = []
            _ = try await screen.press([.string(id)])
            XCTAssertEqual(fired.sorted(), expected, id)
        }
        _ = add(UIControl(), y: 400, id: "silent")
        let error = await refusal(["silent"])
        XCTAssertNotNil(error, "a control nobody listens to was reported as pressed")
    }

    func testPressUIKitsOwnButtons() async throws {
        var done = 0
        let first = UIViewController()
        let second = UIViewController()
        first.tabBarItem = UITabBarItem(title: "Alpha", image: nil, tag: 0)
        second.tabBarItem = UITabBarItem(title: "Beta", image: nil, tag: 1)
        second.navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Done", primaryAction: UIAction(title: "Done") { _ in done += 1 })
        let tabs = UITabBarController()
        tabs.viewControllers = [first, UINavigationController(rootViewController: second)]
        window.rootViewController = tabs
        await screen.engines[0].settle()
        // The unselected tab has no text in a window this fresh.
        let other = try XCTUnwrap(try elements(["kinds": ["button"]]).first { $0["text"] == nil }?["rect"])
        let x = other["x"]!.doubleValue! + other["width"]!.doubleValue! / 2
        let y = other["y"]!.doubleValue! + other["height"]!.doubleValue! / 2
        _ = try await screen.press([["at": [.number(x), .number(y)]]])
        XCTAssertEqual(tabs.selectedIndex, 1)
        await screen.engines[0].settle()
        _ = try await screen.press(["Done"])
        XCTAssertEqual(done, 1)
    }

    func testPressALabelInANonInteractiveStackInsideAControl() async throws {
        var taps = 0
        let control = add(UIControl(), y: 100)
        control.addAction(UIAction { _ in taps += 1 }, for: .touchUpInside)
        let label = UILabel(frame: CGRect(x: 0, y: 0, width: 100, height: 30))
        label.text = "Card"
        label.accessibilityIdentifier = "card"
        let content = UIView(frame: control.bounds)
        content.isUserInteractionEnabled = false
        content.addSubview(label)
        control.addSubview(content)
        XCTAssertNil(try element("card")["disabled"])
        _ = try await screen.press(["card"])
        XCTAssertEqual(taps, 1)
    }

    func testPressRefusesValueControls() async throws {
        let segmented = add(UISegmentedControl(items: ["A", "B"]), y: 100, id: "segments")
        segmented.selectedSegmentIndex = 0
        var changes = 0
        segmented.addAction(UIAction { _ in changes += 1 }, for: .valueChanged)
        _ = add(UIStepper(), y: 160, id: "stepper")
        _ = add(UISlider(), y: 220, id: "slider")
        _ = add(UIDatePicker(), y: 280, id: "date")
        for id in ["segments", "stepper", "slider", "date"] {
            let error = await refusal([.string(id)])
            XCTAssertTrue(error?.contains("value") == true, "\(id): \(error ?? "pressed")")
        }
        XCTAssertEqual(changes, 0)
    }

    func testPressRefusesDisabledAndNonInteractiveAncestors() async throws {
        var taps = 0
        func container(y: CGFloat, _ view: UIView, in parent: UIView) -> UIView {
            _ = add(parent, y: y, height: 50)
            view.frame = CGRect(x: 0, y: 0, width: 200, height: 44)
            parent.addSubview(view)
            return view
        }
        let covered = UIButton(type: .system, primaryAction: UIAction(title: "Covered") { _ in taps += 1 })
        let off = UIView()
        off.isUserInteractionEnabled = false
        covered.accessibilityIdentifier = "covered"
        _ = container(y: 100, covered, in: off)

        let toggle = UISwitch()
        toggle.accessibilityIdentifier = "toggle"
        let offToo = UIView()
        offToo.isUserInteractionEnabled = false
        _ = container(y: 160, toggle, in: offToo)

        let inside = UILabel()
        inside.text = "Inside"
        inside.accessibilityIdentifier = "inside"
        let control = UIControl()
        control.isEnabled = false
        control.addAction(UIAction { _ in taps += 1 }, for: .touchUpInside)
        _ = container(y: 220, inside, in: control)

        let dead = add(UISwitch(), y: 280, id: "dead")
        dead.isEnabled = false

        let free = add(UILabel(), y: 340, id: "free")
        free.text = "Free"

        for id in ["covered", "toggle", "inside", "dead"] {
            XCTAssertEqual(try element(id)["disabled"], true, id)
            let error = await refusal([.string(id)])
            XCTAssertTrue(error?.contains("disabled") == true, "\(id): \(error ?? "pressed")")
        }
        XCTAssertNil(try element("free")["disabled"])
        XCTAssertEqual(taps, 0)
        XCTAssertFalse(toggle.isOn)
        XCTAssertFalse(dead.isOn)
        _ = try await screen.press(["covered", ["force": true]])
        XCTAssertEqual(taps, 1)
    }

    func testFillReportsWhatTheFieldShows() async throws {
        final class Delegate: NSObject, UITextFieldDelegate, UITextViewDelegate {
            var asked = 0
            var mode = "accept"
            func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
                asked += 1
                if mode == "upper" { field.text = string.uppercased() }
                return mode == "accept"
            }
            func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
                asked += 1
                return mode == "accept"
            }
            func textFieldShouldReturn(_ field: UITextField) -> Bool {
                field.text = ""
                return false
            }
        }
        let delegate = Delegate()
        let field = add(UITextField(), y: 100, id: "name")
        field.delegate = delegate
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        let area = add(UITextView(), y: 200, height: 100, id: "notes")
        area.delegate = delegate
        area.autocorrectionType = .no
        area.autocapitalizationType = .none

        for (id, input) in [("name", field as UIView), ("notes", area)] {
            func shown() -> String { (input as? UITextField)?.text ?? (input as? UITextView)?.text ?? "" }
            delegate.asked = 0
            var result = try await screen.fill([.string(id), "old"])
            XCTAssertEqual(delegate.asked, 1, id)
            XCTAssertEqual(result["filled"], "old", id)
            XCTAssertNil(result["warning"], id)
            delegate.asked = 0
            _ = try await screen.fill([.string(id), ""])
            XCTAssertEqual(delegate.asked, 1, "\(id) delete")
            XCTAssertEqual(shown(), "", id)
            _ = try await screen.fill([.string(id), "old"])
            delegate.mode = "reject"
            result = try await screen.fill([.string(id), "new"])
            XCTAssertEqual(shown(), "old", id)
            XCTAssertEqual(result["filled"], "old", id)
            XCTAssertTrue(result["warning"]?.stringValue?.contains("rejected") == true, id)
            delegate.mode = "accept"
        }

        delegate.mode = "upper"
        var result = try await screen.fill(["name", "abc"])
        XCTAssertEqual(result["filled"], "ABC")
        XCTAssertTrue(result["warning"]?.stringValue?.contains("changed") == true)

        delegate.mode = "accept"
        result = try await screen.fill(["name", "sent", ["submit": true]])
        XCTAssertEqual(result["filled"], "sent")
        XCTAssertNil(result["warning"])

        field.isSecureTextEntry = true
        result = try await screen.fill(["name", "pw"])
        XCTAssertEqual(result["filled"], "••")
        XCTAssertNil(result["warning"])
    }

    func testDefaultsJournalWithTheStandardDomain() throws {
        let storage = BridgeStorage(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        defer { UserDefaults.standard.removeObject(forKey: "journal-test") }
        UserDefaults.standard.set(1.5, forKey: "journal-test")
        try DefaultsStore(storage: storage).set("journal-test", ["a": [1, true, "x"]])
        let relaunched = DefaultsStore(storage: storage)
        XCTAssertEqual(relaunched.changed, ["journal-test"])
        XCTAssertEqual(try relaunched.restore().restored, ["journal-test"])
        XCTAssertEqual(UserDefaults.standard.double(forKey: "journal-test"), 1.5)
    }

    func testCoveredByAPresentedController() async throws {
        let button = add(UIButton(type: .system), y: 100, id: "under")
        button.setTitle("Under", for: .normal)
        let sheet = UIViewController()
        let label = UILabel(frame: CGRect(x: 20, y: 60, width: 200, height: 30))
        label.text = "Sheet"
        sheet.view.addSubview(label)
        sheet.modalPresentationStyle = .overFullScreen
        await withCheckedContinuation { done in root.present(sheet, animated: false) { done.resume() } }
        let shown = try text()
        XCTAssertTrue(shown.contains("\"Sheet\""), shown)
        XCTAssertFalse(shown.contains("#under"), shown)
    }
}
