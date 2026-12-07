import XCTest

@testable import AgentBridgeCore

@MainActor
private final class FakeNode: ScreenNode {
    var element: ScreenElement
    var onScreen: Bool
    var isHidden: Bool
    var pressed = 0
    let canPress: Bool
    var canFill: Bool { element.kind == .input }
    var scroller: (any ScreenScroller)? { nil }

    init(_ kind: ElementKind, testID: String? = nil, text: String? = nil, y: Double = 0, onScreen: Bool = true, hidden: Bool = false) {
        element = ScreenElement(kind: kind)
        element.testID = testID
        element.text = text
        element.rect = ScreenRect(x: 0, y: y, width: 100, height: 40)
        canPress = kind == .button
        self.onScreen = onScreen
        isHidden = hidden
    }

    var identity: ObjectIdentifier { ObjectIdentifier(self) }
    func isInside(_ other: any ScreenNode) -> Bool { false }
    func press(action: String?) throws -> String? { pressed += 1; return nil }
    func fill(_ text: String, options: FillOptions) async throws -> FillOutcome { FillOutcome(filled: text) }
}

@MainActor
private final class FakeEngine: ScreenEngine {
    let nodes: [FakeNode]
    init(_ nodes: [FakeNode]) { self.nodes = nodes }
    func collect() throws -> ScreenCollection { ScreenCollection(nodes: nodes, scrollers: []) }
    func settle() async {}
}

@MainActor
final class ScreenTests: XCTestCase {
    private func tools(_ nodes: [FakeNode]) -> ScreenTools {
        let tools = ScreenTools()
        tools.engines = [FakeEngine(nodes)]
        return tools
    }

    func testSnapshotTextMatchesTheJSFormat() throws {
        let save = FakeNode(.button, testID: "save", text: "Save \"it\"")
        save.element.disabled = true
        let a = FakeNode(.button, text: "Delete", y: 50)
        let b = FakeNode(.button, text: "Delete", y: 100)
        let bare = FakeNode(.view, y: 200)
        let hidden = FakeNode(.text, text: "Behind", hidden: true)
        let screen = tools([save, a, b, bare, hidden])
        XCTAssertEqual(
            try screen.snapshot(["format": "text"]).stringValue,
            """
            button #save "Save \\"it\\"" disabled
            button "Delete" index=0
            button "Delete" index=1
            view @50,220
            (1 hidden: on screens not in front; {all:true} lists them)
            """)
        XCTAssertEqual(try tools([save]).snapshot(["kinds": ["input"], "format": "text"]).stringValue, "(no input elements)")
    }

    func testSnapshotJSON() throws {
        let value = try tools([FakeNode(.button, testID: "go")]).snapshot(nil)
        XCTAssertEqual(value["elements"]?.arrayValue?.first?["testID"], "go")
        XCTAssertEqual(value["elements"]?.arrayValue?.first?["rect"]?["width"], 100)
        XCTAssertNil(value["hidden"])
    }

    func testTargets() async throws {
        let label = FakeNode(.view)
        label.element.label = "Save"
        let button = FakeNode(.button, text: "Save", y: 50)
        let other = FakeNode(.button, text: "Save all", y: 100)
        let screen = tools([label, button, other])
        _ = try await screen.press(["Save"])
        XCTAssertEqual(button.pressed, 1)
        _ = try await screen.press([["at": [10, 120]]])
        XCTAssertEqual(other.pressed, 1)
        _ = try await screen.press([["text": "Sav"], ["index": 1]])
        XCTAssertEqual(other.pressed, 2)
        await assertFails("matches 2 elements") { try await screen.press([["text": "Sav"]]) }
        await assertFails("Unknown target key \"id\"") { try await screen.press([["id": "x"]]) }
        await assertFails("Nothing on screen matches") { try await screen.press(["gone"]) }
    }

    func testDisabledAndHiddenAreRefused() async throws {
        let off = FakeNode(.button, testID: "off")
        off.element.disabled = true
        let behind = FakeNode(.button, testID: "behind", hidden: true)
        let screen = tools([off, behind])
        await assertFails("is disabled") { try await screen.press(["off"]) }
        _ = try await screen.press(["off", ["force": true]])
        XCTAssertEqual(off.pressed, 1)
        await assertFails("not in front") { try await screen.press(["behind"]) }
    }

    private func assertFails(_ part: String, _ run: () async throws -> JSON) async {
        do {
            _ = try await run()
            XCTFail("expected a failure: \(part)")
        } catch {
            XCTAssertTrue(errorText(error).contains(part), errorText(error))
        }
    }
}
