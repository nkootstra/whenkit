// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "WhenkitBridge",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "Whenkit"),
        .testTarget(name: "WhenkitTests", dependencies: ["Whenkit"])
    ]
)
