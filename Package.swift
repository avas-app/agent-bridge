// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "AgentBridge",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [
        .library(name: "AgentBridge", targets: ["AgentBridge"]),
        .library(name: "AgentBridgeCore", targets: ["AgentBridgeCore"]),
    ],
    targets: [
        .target(name: "AgentBridgeCore", path: "native/apple/Sources/AgentBridgeCore"),
        // Private-API code, empty outside DEBUG: every symbol is looked up at runtime.
        .target(name: "AgentBridgeDebugAX", dependencies: ["AgentBridgeCore"], path: "native/apple/Sources/AgentBridgeDebugAX"),
        .target(
            name: "AgentBridge", dependencies: ["AgentBridgeCore", "AgentBridgeDebugAX"],
            path: "native/apple/Sources/AgentBridge"),
        .testTarget(
            name: "AgentBridgeCoreTests",
            dependencies: ["AgentBridgeCore"],
            path: "native/apple/Tests/AgentBridgeCoreTests"
        ),
    ]
)
