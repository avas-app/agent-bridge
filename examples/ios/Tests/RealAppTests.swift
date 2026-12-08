// What real apps showed: sheets, SwiftUI scroll views and lists, bar buttons, primary actions.
import SwiftUI
import UIKit
import XCTest

@testable import AgentBridge
@testable import AgentBridgeCore

private final class Model: ObservableObject {
    @Published var sync = true
    @Published var about = 0
    @Published var settings = 0
    @Published var opened = 0
}

private struct LongScroll: View {
    @ObservedObject var model: Model
    var body: some View {
        VStack {
            Text("Header")
            ScrollView {
                VStack { ForEach(0..<60, id: \.self) { i in Button("Entry \(i)") { model.about = i } } }
            }
            .frame(height: 400)
            Spacer()
        }
    }
}

@available(iOS 16, *)
private struct SettingsList: View {
    @ObservedObject var model: Model
    @State var name = ""
    var body: some View {
        NavigationStack {
            List {
                Toggle("Sync", isOn: $model.sync).accessibilityIdentifier("sync")
                Button("About") { model.about += 1 }
                TextField("Name", text: $name).accessibilityIdentifier("field")
            }
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) { Button("Options") { model.settings += 1 } }
            }
        }
    }
}

/// The toggle's accessibility frame is 2 pt narrower than the UISwitch it draws.
private struct BareToggle: View {
    @ObservedObject var model: Model
    var body: some View {
        HStack {
            Text("Languages")
            Spacer()
            Toggle("Languages", isOn: $model.sync).labelsHidden()
        }
        .padding()
    }
}

private struct TallRows: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 0) { ForEach(0..<4, id: \.self) { i in
                Color.orange.frame(width: 300, height: 600).accessibilityElement().accessibilityLabel("Tall \(i)")
            } }
        }
        .frame(height: 400)
    }
}

private struct Posts: View {
    @ObservedObject var model: Model
    var body: some View {
        List {
            VStack {
                Text("Ann")
                Text("Hello post")
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text(""))
            .accessibilityAction { model.opened += 1 }
        }
    }
}

private final class Rows: NSObject, UICollectionViewDelegate, UITableViewDataSource, UITableViewDelegate {
    var opened: [Int] = []
    func collectionView(_ c: UICollectionView, performPrimaryActionForItemAt p: IndexPath) { opened.append(p.item) }
    func tableView(_ t: UITableView, numberOfRowsInSection s: Int) -> Int { 3 }
    func tableView(_ t: UITableView, cellForRowAt p: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell()
        cell.textLabel?.text = "Table \(p.row)"
        return cell
    }
    func tableView(_ t: UITableView, performPrimaryActionForRowAt p: IndexPath) { opened.append(p.row) }
}

@MainActor
final class RealAppTests: XCTestCase {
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

    private func show(_ controller: UIViewController) async throws {
        window.rootViewController = controller
        controller.view.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 700_000_000)
    }

    private func pause() async throws { try await Task.sleep(nanoseconds: 500_000_000) }

    private func elements(_ options: JSON? = nil) throws -> [JSON] {
        try XCTUnwrap(screen.snapshot(options)["elements"]?.arrayValue)
    }

    private func named(_ name: String, _ options: JSON? = nil) throws -> [JSON] {
        try elements(options).filter { e in ["testID", "text", "label"].contains { e[$0] == .string(name) } }
    }

    private func listed() -> String { (try? screen.snapshot(["format": "text"]))?.stringValue ?? "" }

    func testAMediumSheetListsItsContent() async throws {
        let root = UIViewController()
        try await show(root)
        var taps = 0
        let sheet = UIViewController()
        sheet.view.backgroundColor = .systemBackground
        let button = UIButton(type: .system, primaryAction: UIAction(title: "In sheet") { _ in taps += 1 })
        button.frame = CGRect(x: 20, y: 40, width: 200, height: 44)
        sheet.view.addSubview(button)
        if #available(iOS 15, *) { sheet.sheetPresentationController?.detents = [.medium()] }
        root.present(sheet, animated: false)
        try await pause()
        XCTAssertEqual(try named("In sheet").count, 1, listed())
        _ = try await screen.press(["In sheet"])
        XCTAssertEqual(taps, 1)
    }

    func testASwiftUIScrollViewListsAndScrollsToItsItems() async throws {
        let model = Model()
        try await show(UIHostingController(rootView: LongScroll(model: model)))
        XCTAssertEqual(try named("Entry 1").count, 1, listed())
        XCTAssertEqual(try named("Entry 50").count, 0, "below the scroll view's fold")
        XCTAssertEqual(try named("Entry 50", ["all": true]).first?["onScreen"], false)
        let result = try await screen.scroll(["Entry 50"])
        XCTAssertEqual(result["onScreen"], true)
        _ = try await screen.press(["Entry 3", ["scroll": true]])
        try await pause()
        XCTAssertEqual(model.about, 3)
    }

    func testARowScrolledPartlyAwayIsStillOnScreen() async throws {
        try await show(UIHostingController(rootView: TallRows()))
        _ = try await screen.scroll([["by": 450]])
        try await pause()
        XCTAssertEqual(try named("Tall 0").count, 1, listed())
    }

    func testASwiftUIListHasOneNodePerControl() async throws {
        guard #available(iOS 16, *) else { return }
        let model = Model()
        try await show(UIHostingController(rootView: SettingsList(model: model)))

        // The first snapshot of the screen already has the UIKit-backed field's testID.
        XCTAssertEqual(try named("field").first?["kind"], "input", listed())
        XCTAssertEqual(try elements().filter { $0["role"] == "switch" }.count, 1, listed())
        XCTAssertEqual(try named("sync").first?["text"], "Sync", listed())
        XCTAssertEqual(try named("About").count, 1, listed())
        let blank = try elements().filter { $0["testID"] == nil && $0["text"] == nil && $0["label"] == nil && $0["kind"] == "button" }
        XCTAssertEqual(blank.count, 0, listed())
        XCTAssertEqual(try named("Options").count, 1, listed())
        XCTAssertEqual(try named("Toolbar").count, 0, listed())

        _ = try await screen.press(["Sync"])
        try await pause()
        XCTAssertFalse(model.sync)
        XCTAssertEqual(try named("sync").first?["checked"], false)
        model.sync = true
        try await pause()
        XCTAssertEqual(try named("sync").first?["checked"], true)

        let rect = try XCTUnwrap(try named("About").first?["rect"])
        let x = try XCTUnwrap(rect["x"]?.doubleValue), y = try XCTUnwrap(rect["y"]?.doubleValue)
        _ = try await screen.press([["at": [.number(x + 10), .number(y + 10)]]])
        try await pause()
        XCTAssertEqual(model.about, 1)
        _ = try await screen.press(["Options"])
        try await pause()
        XCTAssertEqual(model.settings, 1)
    }

    func testABareToggleIsOneSwitchThatFollowsItsState() async throws {
        let model = Model()
        try await show(UIHostingController(rootView: BareToggle(model: model)))
        XCTAssertEqual(try elements().filter { $0["role"] == "switch" }.count, 1, listed())
        _ = try await screen.press([["text": "Languages", "index": 0]])
        try await pause()
        XCTAssertFalse(model.sync)
        XCTAssertEqual(try elements().first { $0["role"] == "switch" }?["checked"], false)
    }

    func testBarButtonsAreListedOnce() async throws {
        var fired: [String] = []
        let first = UIViewController()
        first.title = "Home"
        first.navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "Settings", image: nil, primaryAction: UIAction(title: "Settings") { _ in fired.append("settings") })
        first.navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .done, primaryAction: UIAction { _ in fired.append("done") })
        let nav = UINavigationController(rootViewController: first)
        try await show(nav)
        XCTAssertEqual(try named("Settings").count, 1, listed())
        XCTAssertEqual(try named("Done").count, 1, listed())
        XCTAssertEqual(try named("Toolbar").count, 0, listed())
        _ = try await screen.press(["Settings"])
        _ = try await screen.press(["Done"])
        try await pause()
        XCTAssertEqual(fired, ["settings", "done"])

        let second = UIViewController()
        second.view.backgroundColor = .systemBackground
        nav.pushViewController(second, animated: false)
        try await pause()
        XCTAssertEqual(try named("BackButton").count, 1, listed())
        _ = try await screen.press(["Back"])
        try await pause()
        XCTAssertTrue(nav.topViewController === first)
    }

    func testACombinedElementHasItsText() async throws {
        let model = Model()
        try await show(UIHostingController(rootView: Posts(model: model)))
        let rows = try elements().filter { $0["text"]?.stringValue?.contains("Hello post") == true }
        XCTAssertEqual(rows.first?["text"], "Ann, Hello post", listed())
        XCTAssertEqual(try elements().count, 1, listed())
        _ = try await screen.press(["Hello post"])
        try await pause()
        XCTAssertEqual(model.opened, 1)
    }

    func testCellPressPerformsThePrimaryAction() async throws {
        guard #available(iOS 16, *) else { return }
        let rows = Rows()
        let controller = UIViewController()
        let list = UICollectionView(
            frame: CGRect(x: 0, y: 100, width: 390, height: 250),
            collectionViewLayout: UICollectionViewCompositionalLayout.list(using: .init(appearance: .plain)))
        let registration = UICollectionView.CellRegistration<UICollectionViewListCell, Int> { cell, _, item in
            var content = cell.defaultContentConfiguration()
            content.text = "Item \(item)"
            cell.contentConfiguration = content
        }
        let source = UICollectionViewDiffableDataSource<Int, Int>(collectionView: list) { view, path, item in
            view.dequeueConfiguredReusableCell(using: registration, for: path, item: item)
        }
        var snapshot = NSDiffableDataSourceSnapshot<Int, Int>()
        snapshot.appendSections([0])
        snapshot.appendItems([0, 1, 2])
        await source.apply(snapshot, animatingDifferences: false)
        list.delegate = rows
        let table = UITableView(frame: CGRect(x: 0, y: 400, width: 390, height: 250))
        table.dataSource = rows
        table.delegate = rows
        controller.view.addSubview(list)
        controller.view.addSubview(table)
        try await show(controller)
        _ = try await screen.press(["Item 1"])
        XCTAssertEqual(rows.opened, [1])
        _ = try await screen.press(["Table 2"])
        XCTAssertEqual(rows.opened, [1, 2])
        withExtendedLifetime(source) {}
    }
}
