// swift-tools-version:5.9
// The part of the iOS Share Extension (#76) that needs no iPhone to run: what
// an inbox item is, how its id is made, and how it is written so that the app
// never sees half of one. Foundation only.
//
// The extension target in src-tauri/gen/apple/project.yml compiles these same
// source files; this package exists so they can be tested with `swift test`
// on a Mac and in CI.
import PackageDescription

let package = Package(
    name: "ShareInboxKit",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "ShareInboxKit", targets: ["ShareInboxKit"])],
    targets: [
        .target(name: "ShareInboxKit"),
        .testTarget(name: "ShareInboxKitTests", dependencies: ["ShareInboxKit"]),
    ]
)
