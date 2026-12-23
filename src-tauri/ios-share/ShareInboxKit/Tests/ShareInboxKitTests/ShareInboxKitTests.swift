import XCTest
@testable import ShareInboxKit

/// The writing side of the share inbox (#76). The reading side is tested in
/// `src/lib/services/shareInbox.test.ts` and `src-tauri/src/share_inbox.rs`;
/// the invented items in `src/lib/services/__fixtures__/share-inbox/` are
/// read here as well, so the two sides cannot drift apart.
final class ShareInboxKitTests: XCTestCase {
    private var container: URL!

    override func setUpWithError() throws {
        container = FileManager.default.temporaryDirectory
            .appendingPathComponent("docmd-share-kit-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: container)
    }

    private var inbox: URL { container.appendingPathComponent(ShareInbox.inboxFolder) }

    private func names(in folder: URL) throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
    }

    /// 2026-12-22 15:45:01.123 UTC
    private let moment = Date(timeIntervalSince1970: 1_797_954_301.123)

    // MARK: - ids

    func testAnIdIsItsTimeInUTCAndEightHexDigits() {
        XCTAssertEqual(
            ShareInbox.makeID(milliseconds: 1_797_954_301_123, random: 0x0a1b_2c3d),
            "20261222T154501123Z-0a1b2c3d"
        )
        XCTAssertEqual(ShareInbox.makeID(milliseconds: 0, random: 0), "19700101T000000000Z-00000000")
        XCTAssertEqual(
            ShareInbox.makeID(milliseconds: 1_797_954_301_007, random: UInt32.max),
            "20261222T154501007Z-ffffffff"
        )
    }

    func testIdsHoldOnlyWhatTheAppAcceptsAndSortByTime() {
        let allowed = CharacterSet(charactersIn: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-")
        var ids: [String] = []
        for step in 0..<50 {
            let id = ShareInbox.makeID(milliseconds: 1_797_954_301_123 + Int64(step) * 37_001, random: UInt32.random(in: 0...UInt32.max))
            XCTAssertTrue(id.unicodeScalars.allSatisfy(allowed.contains), id)
            XCTAssertLessThanOrEqual(id.count, 80)
            ids.append(id)
        }
        XCTAssertEqual(ids, ids.sorted(), "a listing by name is oldest first")
    }

    // MARK: - the format, against the shared fixtures

    private func fixtures() throws -> [(name: String, data: Data)] {
        // …/src-tauri/ios-share/ShareInboxKit/Tests/ShareInboxKitTests/<this file>
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let folder = root.appendingPathComponent("src/lib/services/__fixtures__/share-inbox", isDirectory: true)
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasSuffix(".json") }.sorted()
        XCTAssertGreaterThan(files.count, 10, "the fixtures were not found at \(folder.path)")
        return try files.map { ($0, try Data(contentsOf: folder.appendingPathComponent($0))) }
    }

    func testEveryWellFormedFixtureIsAnItemThisCodeCanWrite() throws {
        let known: Set<String> = ["version", "id", "created", "text", "sourceText", "texts", "urls", "pictures"]
        var checked = 0
        for (name, data) in try fixtures() where !name.hasPrefix("malformed-") {
            let item = try JSONDecoder().decode(ShareItem.self, from: data)
            XCTAssertEqual(item.version, ShareItem.currentVersion, name)
            // Written again and read again, it is the same item
            let again = try JSONDecoder().decode(ShareItem.self, from: try item.encoded())
            XCTAssertEqual(again, item, name)
            // And it writes no key the reader does not know
            let keys = try XCTUnwrap(JSONSerialization.jsonObject(with: try item.encoded()) as? [String: Any], name).keys
            XCTAssertTrue(Set(keys).isSubset(of: known), "\(name): \(keys)")
            XCTAssertFalse(item.isEmpty, name)
            checked += 1
        }
        XCTAssertGreaterThanOrEqual(checked, 10)
    }

    func testTheFixtureKeysAreTheKeysOfTheModel() throws {
        let item = ShareItem(id: "x", created: 1, text: "t", sourceText: "s", texts: ["a"], urls: ["u"], pictures: ["1.jpg"])
        let written = try XCTUnwrap(JSONSerialization.jsonObject(with: try item.encoded()) as? [String: Any])
        let fixture = try XCTUnwrap(fixtures().first { $0.name == "everything.json" })
        let read = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture.data) as? [String: Any])
        XCTAssertEqual(Set(written.keys), Set(read.keys))
    }

    func testAddressesAreWrittenReadably() throws {
        let item = ShareItem(id: "x", created: 1, text: "", sourceText: nil, texts: [], urls: ["https://example.com/a/b"], pictures: [])
        let json = try XCTUnwrap(String(data: try item.encoded(), encoding: .utf8))
        XCTAssertTrue(json.contains("https://example.com/a/b"), json)
    }

    // MARK: - writing a share

    func testAFinishedShareIsOneFolderWithItsItemAndPictures() throws {
        let source = container.appendingPathComponent("IMG_0001.HEIC")
        try Data([1, 2, 3]).write(to: source)

        let draft = try ShareInbox.begin(in: container, now: moment, random: 0x0a1b_2c3d)
        try draft.addPicture(copying: source, ext: "HEIC")
        try draft.addPicture(data: Data([4, 5]), ext: "png")
        let item = try draft.finish(
            text: "Example Domain", sourceText: "Example Domain", texts: [], urls: ["https://example.com/"]
        )

        XCTAssertEqual(item.id, "20261222T154501123Z-0a1b2c3d")
        XCTAssertEqual(item.created, 1_797_954_301_123)
        XCTAssertEqual(item.pictures, ["1.heic", "2.png"])
        XCTAssertEqual(try names(in: inbox), [item.id], "nothing unfinished is left beside it")
        let folder = inbox.appendingPathComponent(item.id)
        XCTAssertEqual(try names(in: folder), ["1.heic", "2.png", "item.json"])
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("1.heic")), Data([1, 2, 3]))
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("2.png")), Data([4, 5]))
        let stored = try JSONDecoder().decode(ShareItem.self, from: Data(contentsOf: folder.appendingPathComponent("item.json")))
        XCTAssertEqual(stored, item)
    }

    func testUntilItIsFinishedTheAppSeesOnlyAnUnfinishedFolder() throws {
        let draft = try ShareInbox.begin(in: container, now: moment, random: 1)
        try draft.addPicture(data: Data([1]), ext: "jpg")

        let before = try names(in: inbox)
        XCTAssertEqual(before.count, 1)
        XCTAssertTrue(before[0].hasPrefix(ShareInbox.unfinishedPrefix), before[0])

        try draft.finish(text: "", sourceText: nil, texts: [], urls: [])
        XCTAssertEqual(try names(in: inbox), [draft.id])
    }

    func testAShareWithNothingInItIsNotWritten() throws {
        let draft = try ShareInbox.begin(in: container, now: moment, random: 2)
        XCTAssertThrowsError(try draft.finish(text: "  \n", sourceText: "A title nobody kept", texts: [""], urls: [])) {
            XCTAssertEqual($0 as? ShareInbox.Failure, .nothingToSave)
        }
        draft.discard()
        XCTAssertEqual(try names(in: inbox), [])
    }

    func testDiscardLeavesNothingBehind() throws {
        let draft = try ShareInbox.begin(in: container, now: moment, random: 3)
        try draft.addPicture(data: Data([1, 2, 3]), ext: "jpg")
        draft.discard()
        XCTAssertEqual(try names(in: inbox), [])
        XCTAssertThrowsError(try draft.addPicture(data: Data([1]), ext: "jpg"))
        XCTAssertThrowsError(try draft.finish(text: "late", sourceText: nil, texts: [], urls: []))
    }

    func testAPictureThatCannotBeCopiedIsNotNamedInTheItem() throws {
        let draft = try ShareInbox.begin(in: container, now: moment, random: 4)
        XCTAssertThrowsError(try draft.addPicture(copying: container.appendingPathComponent("not-there.jpg"), ext: "jpg"))
        try draft.addPicture(data: Data([9]), ext: "jpg")
        let item = try draft.finish(text: "", sourceText: nil, texts: [], urls: [])
        XCTAssertEqual(item.pictures, ["1.jpg"])
        XCTAssertEqual(try names(in: inbox.appendingPathComponent(item.id)), ["1.jpg", "item.json"])
    }

    func testAPictureNameCannotLeaveTheFolder() {
        XCTAssertEqual(ShareInbox.cleanExtension("JPG"), "jpg")
        XCTAssertEqual(ShareInbox.cleanExtension("heic"), "heic")
        for odd in ["", "../x", "a/b", "jp g", "tar.gz", "toolong", "jpé", ".", "j\u{0}"] {
            XCTAssertEqual(ShareInbox.cleanExtension(odd), "img", odd)
        }
    }

    func testTwoSharesInTheSameMillisecondAreTwoItems() throws {
        let first = try ShareInbox.begin(in: container, now: moment, random: 10)
        let second = try ShareInbox.begin(in: container, now: moment, random: 11)
        try first.finish(text: "one", sourceText: nil, texts: [], urls: [])
        try second.finish(text: "two", sourceText: nil, texts: [], urls: [])
        XCTAssertEqual(try names(in: inbox).count, 2)
    }
}
