// swift-tools-version:6.0
import PackageDescription

// The SwiftUI shell spike (ADR-013): a native Mac window around InLoopService, which it runs as
// a helper process over stdio. Build the app bundle with ./build.sh.
let package = Package(
  name: "InLoop",
  platforms: [.macOS(.v14)],
  targets: [
    .executableTarget(name: "InLoop", path: "Sources/InLoop")
  ],
  swiftLanguageModes: [.v5]
)
