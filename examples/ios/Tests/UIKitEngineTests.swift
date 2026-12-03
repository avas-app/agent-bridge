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
