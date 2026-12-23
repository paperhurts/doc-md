import Foundation

/// One share, as it is written to `item.json` (version 1).
///
/// The extension records what it was given and decides nothing: what the
/// note says is worked out by the app (`src/lib/services/shareInbox.ts`),
/// where it is unit-tested. The invented items in
/// `src/lib/services/__fixtures__/share-inbox/` are read by the tests of
/// both sides, so the two cannot drift apart.
public struct ShareItem: Codable, Equatable {
    /// The version of the format this code writes.
    public static let currentVersion = 1

    public var version: Int
    /// The item's folder name: a UTC time and eight random hex digits.
    public var id: String
    /// When Save was tapped, in milliseconds since 1970.
    public var created: Int64
    /// The sheet's text box when Save was tapped.
    public var text: String
    /// What the other app had put into the box (a page title, a selection).
    public var sourceText: String?
    /// Plain texts the other app attached.
    public var texts: [String]
    /// Addresses the other app attached, as it gave them.
    public var urls: [String]
    /// File names of the pictures in the item's folder, in order.
    public var pictures: [String]

    public init(
        id: String,
        created: Int64,
        text: String,
        sourceText: String?,
        texts: [String],
        urls: [String],
        pictures: [String]
    ) {
        self.version = ShareItem.currentVersion
        self.id = id
        self.created = created
        self.text = text
        self.sourceText = sourceText
        self.texts = texts
        self.urls = urls
        self.pictures = pictures
    }

    /// True when there is nothing in it that could become a note.
    public var isEmpty: Bool {
        let blank: (String) -> Bool = { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return blank(text) && texts.allSatisfy(blank) && urls.allSatisfy(blank) && pictures.isEmpty
    }

    /// The bytes of `item.json`: keys in a fixed order, addresses readable.
    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }
}
