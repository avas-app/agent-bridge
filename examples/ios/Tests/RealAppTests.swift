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
    @Published var selected: String?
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

@available(iOS 17, *)
private struct Sidebar: View {
    @ObservedObject var model: Model
    var body: some View {
        List(selection: $model.selected) {
            ForEach(["Alpha", "Beta", "Gamma"], id: \.self) { Text($0) }
        }
    }
}

private struct FloatingOverlay: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 20) { ForEach(0..<40, id: \.self) { i in Button("Line \(i)") {} } }.frame(maxWidth: .infinity)
        }
        .overlay(alignment: .bottom) {
            // A bar with views of its own: the hit lands on them, not on an ancestor of the rows.
            ScrollView(.horizontal) { Button("Compose") {}.frame(width: 600, height: 200) }
                .frame(height: 200).background(.regularMaterial)
        }
    }
}

private struct Carousel: View {
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                ForEach(0..<8, id: \.self) { i in Button { } label: { Color.orange.frame(width: 100, height: 100) }.accessibilityLabel("Card \(i)") }
            }
        }
        .frame(width: 301)
    }
}

/// A report of a control with a given source, role and frame, for the merge rules.
@MainActor
private final class Fake: ScreenNode {
    var element: ScreenElement
    let onScreen = true
    let isHidden = false
    let canFill = false
    var scroller: (any ScreenScroller)? { nil }
    var identity: ObjectIdentifier { ObjectIdentifier(self) }
    var canPress: Bool { element.kind == .button }
    init(_ source: String, _ name: String, role: String? = "switch", _ x: Double, _ y: Double, _ width: Double, _ height: Double) {
        element = ScreenElement(kind: .button)
        element.source = source
        element.text = name
        element.role = role
        element.rect = ScreenRect(x: x, y: y, width: width, height: height)
    }
    func isInside(_ other: any ScreenNode) -> Bool { false }
    func press(action: String?) throws -> String? { nil }
    func fill(_ text: String, options: FillOptions) async throws -> FillOutcome { FillOutcome(filled: text) }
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

/// Records every delegate call a selection makes, in order.
private final class Tapped: NSObject, UITableViewDataSource, UITableViewDelegate, UICollectionViewDelegate, UICollectionViewDataSource {
    var calls: [String] = []
    var veto = false
    var mayPerform = true
    var redirect = false
    func tableView(_ t: UITableView, numberOfRowsInSection s: Int) -> Int { 2 }
    func tableView(_ t: UITableView, cellForRowAt p: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell()
        cell.textLabel?.text = p.row == 0 ? "Only row" : "Other row"
        return cell
    }
    func tableView(_ t: UITableView, willSelectRowAt p: IndexPath) -> IndexPath? { calls.append("will"); return veto ? nil : redirect ? IndexPath(row: 1, section: 0) : p }
    func tableView(_ t: UITableView, didSelectRowAt p: IndexPath) { calls.append("did \(p.row)") }
    func tableView(_ t: UITableView, canPerformPrimaryActionForRowAt p: IndexPath) -> Bool { mayPerform }
    func tableView(_ t: UITableView, performPrimaryActionForRowAt p: IndexPath) { calls.append(p.count == 2 ? "primary \(p.row)" : "primary, path of \(p.count)") }
    func collectionView(_ c: UICollectionView, numberOfItemsInSection s: Int) -> Int { 2 }
    func collectionView(_ c: UICollectionView, cellForItemAt p: IndexPath) -> UICollectionViewCell {
        let cell = c.dequeueReusableCell(withReuseIdentifier: "cell", for: p)
        cell.accessibilityIdentifier = p.item == 0 ? "Only item" : "Other item"
        return cell
    }
    func collectionView(_ c: UICollectionView, shouldSelectItemAt p: IndexPath) -> Bool { calls.append("should"); return !veto }
    func collectionView(_ c: UICollectionView, didSelectItemAt p: IndexPath) { calls.append("did") }
    func collectionView(_ c: UICollectionView, canPerformPrimaryActionForItemAt p: IndexPath) -> Bool { mayPerform }
    func collectionView(_ c: UICollectionView, performPrimaryActionForItemAt p: IndexPath) { calls.append(p.count == 2 ? "primary \(p.item)" : "primary, path of \(p.count)") }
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

    func testPressingARowsTextSelectsItInASelectionList() async throws {
        guard #available(iOS 17, *) else { return }
        let model = Model()
        try await show(UIHostingController(rootView: Sidebar(model: model)))
        XCTAssertEqual(try named("Beta").count, 1, listed())
        XCTAssertEqual(try named("Beta").first?["kind"], "button", listed())
        let result = try await screen.press(["Beta"])
        XCTAssertEqual(result["via"], "didSelectItem")
        try await pause()
        XCTAssertEqual(model.selected, "Beta", listed())
    }

    func testOneUISwitchMergesWithOneSwiftUISwitch() {
        let row = Fake("swiftui", "Row", 0, 0, 390, 60)
        let toggle = Fake("swiftui", "Alerts", 20, 14, 350, 32)
        let uikit = Fake("uikit", "Alerts", 300, 14, 64, 32)
        let left = mergeDuplicates([row, toggle, uikit])
        XCTAssertEqual(left.map { $0.element.text }, ["Row", "Alerts"])
        XCTAssertTrue(left.last === uikit)
    }

    func testACombinedLabelStillMergesWithItsUIKitView() {
        let uikit = Fake("uikit", "Wi-Fi", role: nil, 0, 0, 390, 44)
        let swiftUI = Fake("swiftui", "Wi-Fi, On", role: nil, 0, 0, 390, 44)
        XCTAssertEqual(mergeDuplicates([uikit, swiftUI]).count, 1)
        let other = Fake("swiftui", "Wi-Fi hotspot", role: nil, 0, 0, 390, 44)
        XCTAssertEqual(mergeDuplicates([uikit, other]).count, 2)
    }

    func testRowsUnderAFloatingOverlayStayOnScreen() async throws {
        try await show(UIHostingController(rootView: FloatingOverlay()))
        let rows = try elements(["all": true]).filter { $0["text"]?.stringValue?.hasPrefix("Line ") == true }
        let bottom = window.bounds.height
        let covered = rows.filter {
            let y = ($0["rect"]?["y"]?.doubleValue ?? 0) + ($0["rect"]?["height"]?.doubleValue ?? 0) / 2
            return y > bottom - 200 && y < bottom - 60
        }
        XCTAssertFalse(covered.isEmpty, listed())
        XCTAssertEqual(covered.filter { $0["onScreen"] == false }.count, 0, listed())
    }

    func testASliverOfACarouselItemIsOffScreen() async throws {
        try await show(UIHostingController(rootView: Carousel()))
        XCTAssertEqual(try named("Card 2").count, 1, listed())
        XCTAssertEqual(try named("Card 3").count, 0, listed())
    }

    func testViewsOverAPlainModalViewStayCovered() async throws {
        let root = UIViewController()
        try await show(root)
        let modal = UIView(frame: CGRect(x: 0, y: 100, width: 390, height: 200))
        modal.accessibilityViewIsModal = true
        for (view, title, y) in [(modal, "Inside", 10.0), (root.view!, "Above", 400.0)] {
            if view === root.view { root.view.addSubview(modal) }
            let button = UIButton(type: .system, primaryAction: UIAction(title: title) { _ in })
            button.frame = CGRect(x: 20, y: y, width: 200, height: 44)
            view.addSubview(button)
        }
        try await pause()
        XCTAssertEqual(try named("Inside").count, 1, listed())
        XCTAssertEqual(try named("Above").count, 0, listed())
    }

    /// Taps one list with a finger and presses its twin with `screen.press`: the delegate hears the same.
    private func assertPressMatchesTap(
        table: Bool, _ name: String, editing: Bool = false, multiple: Bool = false, selected: Bool = false, selectableWhileEditing: Bool = true,
        configure: (Tapped) -> Void = { _ in }, file: StaticString = #filePath, line: UInt = #line
    ) async throws {
        var heard: [[String]] = []
        for press in [false, true] {
            let delegate = Tapped()
            configure(delegate)
            let controller = UIViewController()
            let frame = CGRect(x: 0, y: 100, width: 390, height: 300)
            if table {
                let view = UITableView(frame: frame)
                view.dataSource = delegate
                view.delegate = delegate
                view.allowsSelectionDuringEditing = selectableWhileEditing
                view.allowsMultipleSelection = multiple
                view.allowsMultipleSelectionDuringEditing = multiple
                view.isEditing = editing
                controller.view.addSubview(view)
            } else {
                let layout = UICollectionViewFlowLayout()
                layout.itemSize = CGSize(width: 390, height: 60)
                let view = UICollectionView(frame: frame, collectionViewLayout: layout)
                view.register(UICollectionViewCell.self, forCellWithReuseIdentifier: "cell")
                view.dataSource = delegate
                view.delegate = delegate
                view.allowsSelectionDuringEditing = selectableWhileEditing
                view.allowsMultipleSelection = multiple
                view.isEditing = editing
                controller.view.addSubview(view)
            }
            try await show(controller)
            if selected {
                let other = IndexPath(row: 1, section: 0)
                (controller.view.subviews.first as? UITableView)?.selectRow(at: other, animated: false, scrollPosition: .none)
                (controller.view.subviews.first as? UICollectionView)?.selectItem(at: other, animated: false, scrollPosition: [])
                try await pause()
            }
            let target = table ? "Only row" : "Only item"
            if press {
                // A row a finger can't reach is refused instead of pressed.
                do { _ = try await screen.press([.string(target)]) } catch where !selectableWhileEditing {}
            } else {
                let rect = try XCTUnwrap(try named(target).first?["rect"], listed())
                let x = try XCTUnwrap(rect["x"]?.doubleValue) + 100
                let y = try XCTUnwrap(rect["y"]?.doubleValue) + XCTUnwrap(rect["height"]?.doubleValue) / 2
                try await XCTUnwrap(screen.touch).tap(at: ScreenPoint(x: x, y: y))
            }
            try await pause()
            heard.append(delegate.calls)
        }
        print("TAPPED \(table ? "table" : "collection") \(name): tap \(heard[0]) press \(heard[1])")
        XCTAssertFalse(selectableWhileEditing && heard[0].isEmpty, "the tap did not arrive (\(name))", file: file, line: line)
        // After a table veto UIKit still calls the primary action, with an empty index path no press should copy.
        XCTAssertEqual(heard[1], heard[0].filter { $0 != "primary, path of 0" }, name, file: file, line: line)
    }

    func testATableRowPressIsHeardLikeATap() async throws {
        guard #available(iOS 16, *) else { return }
        try await assertPressMatchesTap(table: true, "plain")
        try await assertPressMatchesTap(table: true, "vetoed") { $0.veto = true }
        try await assertPressMatchesTap(table: true, "redirected") { $0.redirect = true }
        try await assertPressMatchesTap(table: true, "no primary") { $0.mayPerform = false }
        try await assertPressMatchesTap(table: true, "editing", editing: true)
        try await assertPressMatchesTap(table: true, "multiple", multiple: true)
        try await assertPressMatchesTap(table: true, "extending a selection", multiple: true, selected: true)
        try await assertPressMatchesTap(table: true, "single with another selected", selected: true)
        try await assertPressMatchesTap(table: true, "editing multiple", editing: true, multiple: true)
        try await assertPressMatchesTap(table: true, "editing, not selectable", editing: true, selectableWhileEditing: false)
    }

    func testACollectionItemPressIsHeardLikeATap() async throws {
        guard #available(iOS 16, *) else { return }
        try await assertPressMatchesTap(table: false, "plain")
        try await assertPressMatchesTap(table: false, "vetoed") { $0.veto = true }
        try await assertPressMatchesTap(table: false, "no primary") { $0.mayPerform = false }
        try await assertPressMatchesTap(table: false, "editing", editing: true)
        try await assertPressMatchesTap(table: false, "multiple", multiple: true)
        try await assertPressMatchesTap(table: false, "extending a selection", multiple: true, selected: true)
        try await assertPressMatchesTap(table: false, "single with another selected", selected: true)
        try await assertPressMatchesTap(table: false, "editing multiple", editing: true, multiple: true)
        try await assertPressMatchesTap(table: false, "editing, not selectable", editing: true, selectableWhileEditing: false)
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
