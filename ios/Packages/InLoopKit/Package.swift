// swift-tools-version: 6.0
import PackageDescription

/// Everything the iOS app knows that isn't a view: the message format, the transports, the
/// reducer, the cache, the outbox and pairing. No SwiftUI here, so the tests run headless and a
/// widget or a watch app can reuse it.
let package = Package(
    name: "InLoopKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "InLoopKit", targets: ["InLoopKit"])],
    targets: [
        .target(name: "InLoopKit", path: "Sources/InLoopKit"),
        .testTarget(
            name: "InLoopKitTests",
            dependencies: ["InLoopKit"],
            path: "Tests/InLoopKitTests"
        ),
    ]
)
