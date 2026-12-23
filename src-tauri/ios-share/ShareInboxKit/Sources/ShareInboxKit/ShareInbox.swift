import Foundation

/// The share inbox: a folder in the container the extension and the app
/// have in common (an App Group). The extension only ever writes here; the
/// app reads and removes (`src-tauri/src/share_inbox.rs`).
///
///     <container>/share-inbox/<id>/item.json     what was shared
///     <container>/share-inbox/<id>/1.jpg …       its pictures, as they came
///     <container>/share-inbox/.tmp-<id>/         a share still being written
///
/// An item appears by one rename of its finished folder, so the app never
/// sees half of one, however the extension ends.
public enum ShareInbox {
    /// Keep these four in step with `share_inbox.rs`
    /// (`src/lib/services/shareExtensionProject.test.ts` checks).
    public static let appGroup = "group.com.paperhurts.docmd"
    public static let inboxFolder = "share-inbox"
    public static let itemFile = "item.json"
    public static let unfinishedPrefix = ".tmp-"

    public enum Failure: Error, Equatable {
        /// No text, no address, no picture.
        case nothingToSave
        /// The share was already finished or discarded.
        case closed
    }

    /// An id for a share made at `milliseconds` since 1970:
    /// `20261222T154501123Z-0a1b2c3d`. It starts with its time, so a listing
    /// by name is oldest first, and holds only letters, digits and `-`.
    public static func makeID(milliseconds: Int64, random: UInt32) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let date = Date(timeIntervalSince1970: TimeInterval(milliseconds / 1000))
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        return String(
            format: "%04d%02d%02dT%02d%02d%02d%03dZ-%08x",
            c.year ?? 0, c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0, c.second ?? 0,
            Int(milliseconds % 1000), random
        )
    }

    /// A file extension as it may go into a file name: lower-case letters
    /// and digits, at most five of them; anything else becomes `img`. What a
    /// picture is gets decided by its bytes, in the app; this is only a name.
    public static func cleanExtension(_ raw: String) -> String {
        let lowered = raw.lowercased()
        let plain = lowered.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) }
        return plain && (1...5).contains(lowered.count) ? lowered : "img"
    }

    /// Start a share: an empty folder that the app does not look at yet.
    public static func begin(
        in container: URL,
        now: Date = Date(),
        random: UInt32 = UInt32.random(in: 0...UInt32.max)
    ) throws -> Draft {
        let milliseconds = Int64((now.timeIntervalSince1970 * 1000).rounded())
        let id = makeID(milliseconds: milliseconds, random: random)
        let inbox = container.appendingPathComponent(inboxFolder, isDirectory: true)
        let folder = inbox.appendingPathComponent(unfinishedPrefix + id, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return Draft(id: id, created: milliseconds, inbox: inbox, folder: folder)
    }

    /// A share that is being written. Add its pictures, then `finish`; or
    /// `discard` it, which leaves nothing behind.
    public final class Draft {
        public let id: String
        public let created: Int64
        private let inbox: URL
        private let folder: URL
        private var pictures: [String] = []
        private var open = true

        init(id: String, created: Int64, inbox: URL, folder: URL) {
            self.id = id
            self.created = created
            self.inbox = inbox
            self.folder = folder
        }

        private func nextPicture(ext: String) throws -> URL {
            guard open else { throw Failure.closed }
            let name = "\(pictures.count + 1).\(ShareInbox.cleanExtension(ext))"
            pictures.append(name)
            return folder.appendingPathComponent(name, isDirectory: false)
        }

        /// Add a picture by copying its file as it is. Nothing is decoded:
        /// a share extension has little memory, and the app makes every
        /// picture safe before it reaches the notes.
        public func addPicture(copying file: URL, ext: String) throws {
            let target = try nextPicture(ext: ext)
            do {
                try FileManager.default.copyItem(at: file, to: target)
            } catch {
                pictures.removeLast()
                throw error
            }
        }

        /// Add a picture that only exists as bytes.
        public func addPicture(data: Data, ext: String) throws {
            let target = try nextPicture(ext: ext)
            do {
                try data.write(to: target)
            } catch {
                pictures.removeLast()
                throw error
            }
        }

        /// Write `item.json` and hand the item to the app by renaming its
        /// folder. Until the rename, the app sees nothing; after it,
        /// everything.
        @discardableResult
        public func finish(text: String, sourceText: String?, texts: [String], urls: [String]) throws -> ShareItem {
            guard open else { throw Failure.closed }
            let item = ShareItem(
                id: id, created: created, text: text, sourceText: sourceText,
                texts: texts, urls: urls, pictures: pictures
            )
            guard !item.isEmpty else { throw Failure.nothingToSave }
            try item.encoded().write(to: folder.appendingPathComponent(ShareInbox.itemFile), options: .atomic)
            try FileManager.default.moveItem(at: folder, to: inbox.appendingPathComponent(id, isDirectory: true))
            open = false
            return item
        }

        /// Give up: remove what was written so far.
        public func discard() {
            guard open else { return }
            open = false
            try? FileManager.default.removeItem(at: folder)
        }
    }
}
