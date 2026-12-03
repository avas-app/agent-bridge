import XCTest

@testable import AgentBridgeCore

private let fixtures = URL(fileURLWithPath: #filePath)
    .appendingPathComponent("../../../../../protocol/fixtures").standardized

private func fixture(_ name: String) throws -> JSON {
    try JSON.parse(String(contentsOf: fixtures.appendingPathComponent(name), encoding: .utf8))
}

final class WireTests: XCTestCase {
    func testGoldenFixtures() throws {
        let files = try FileManager.default.contentsOfDirectory(atPath: fixtures.path)
            .filter { $0.hasSuffix(".json") && $0 != "frames.json" }
        XCTAssertGreaterThanOrEqual(files.count, 8)
        for file in files {
            let data = try fixture(file)
            let sender: Sender = data["from"]?.stringValue == "app" ? .app : .daemon
            for entry in try XCTUnwrap(data["valid"]?.arrayValue) {
                let name = "\(file): \(entry["name"]?.stringValue ?? "")"
                let message = try XCTUnwrap(entry["message"], name)
                let parsed = try XCTUnwrap(try WireMessage.parse(message.text, from: sender), name)
                XCTAssertEqual(parsed.json, message, name)
                XCTAssertEqual(try WireMessage.parse(parsed.json.text, from: sender), parsed, name)
            }
            for entry in try XCTUnwrap(data["invalid"]?.arrayValue) {
                let message = try XCTUnwrap(entry["message"])
                XCTAssertThrowsError(
                    try WireMessage.parse(message.text, from: sender), "\(file): \(entry["name"]?.stringValue ?? "")")
            }
        }
    }

    func testRawFrames() throws {
        let data = try fixture("frames.json")
        for sender in [Sender.app, .daemon] {
            for frame in try XCTUnwrap(data["invalid"]?.arrayValue) {
                XCTAssertThrowsError(try WireMessage.parse(try XCTUnwrap(frame.stringValue), from: sender), frame.text)
            }
            for frame in try XCTUnwrap(data["unknown"]?.arrayValue) {
                XCTAssertNil(try WireMessage.parse(try XCTUnwrap(frame.stringValue), from: sender), frame.text)
            }
        }
    }

    func testNumbersAndBooleansKeepTheirKind() throws {
        XCTAssertEqual(try JSON.parse("[1,true,0.4,null]").text, "[1,true,0.4,null]")
    }
}
