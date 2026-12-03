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
        .target(name: "AgentBridge", dependencies: ["AgentBridgeCore"], path: "native/apple/Sources/AgentBridge"),
        .testTarget(
            name: "AgentBridgeCoreTests",
            dependencies: ["AgentBridgeCore"],
            path: "native/apple/Tests/AgentBridgeCoreTests"
        ),
    ]
)
