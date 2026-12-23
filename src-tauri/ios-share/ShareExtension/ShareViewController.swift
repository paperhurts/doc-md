import Social
import UIKit
import UniformTypeIdentifiers

/// The sheet iOS shows when "doc-md" is chosen in another app's share sheet
/// (#76): what is being shared, a text box for a line of one's own, Save and
/// Cancel.
///
/// This is a separate program from the app. It cannot see the notes folder
/// and does not try to: Save writes one item into the share inbox, a folder
/// the two programs have in common (`ShareInbox`), and the app turns it into
/// a note the next time it starts or comes to the front
/// (`src/lib/services/shareInbox.ts`).
///
/// It records what it was given and decides nothing. Pictures are copied as
/// files, never decoded: a share extension has little memory, and the app
/// makes every picture safe (smaller, no location) before it reaches the
/// notes. If the item cannot be written, the sheet says so; nothing is kept
/// by halves.
final class ShareViewController: SLComposeServiceViewController {
    /// What the other app put into the text box, before the person touched it:
    /// a page's title, or the selected text.
    private var sourceText: String?
    private var saving = false

    private var extensionItems: [NSExtensionItem] {
        (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    }

    private var attachments: [NSItemProvider] {
        extensionItems.flatMap { $0.attachments ?? [] }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "doc-md"
        placeholder = "Add a line of your own"
        let given = extensionItems.compactMap { $0.attributedContentText?.string }.joined(separator: "\n")
        sourceText = given.isEmpty ? nil : given
        if sourceText == nil { showAttachedText() }
    }

    /// The card's title, and under it what happens after Save (#164). This
    /// program cannot sync: it sees neither the notes folder nor the sync
    /// token, by design. Without the line, a share that has not reached the
    /// computer yet looks lost.
    ///
    /// It stands here because it is always seen here. A row under the text
    /// box (`configurationItems`) is the sheet's own place for such a line,
    /// but on iOS 27 the card is too short for it: cut in half without the
    /// keyboard, out of sight with it.
    private static func makeHeading() -> UIView {
        let name = UILabel()
        name.text = "doc-md"
        name.font = .systemFont(ofSize: 17, weight: .semibold)
        let line = UILabel()
        line.text = "Syncs when you open doc-md"
        line.font = .systemFont(ofSize: 12)
        line.textColor = .secondaryLabel
        // Between Cancel and Save on a narrow phone: smaller, not cut off
        line.adjustsFontSizeToFitWidth = true
        line.minimumScaleFactor = 0.7
        let both = UIStackView(arrangedSubviews: [name, line])
        both.axis = .vertical
        both.alignment = .center
        // VoiceOver reads the two as one heading
        both.isAccessibilityElement = true
        both.accessibilityLabel = "doc-md. Syncs when you open doc-md"
        both.accessibilityTraits = .header
        return both
    }

    /// Some apps attach the text they share instead of putting it into the
    /// box. The box is what the person sees and what gets saved, so that
    /// text is shown there, to be read, changed or removed like any other.
    private func showAttachedText() {
        let providers = attachments.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
                && !$0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
                && !$0.hasItemConformingToTypeIdentifier(UTType.url.identifier)
        }
        guard !providers.isEmpty else { return }
        Task { @MainActor in
            var parts: [String] = []
            for provider in providers {
                let text = try? await loadString(from: provider, as: .plainText, reading: Self.plainText)
                if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    parts.append(text)
                }
            }
            // Not over what the person has typed in the meantime
            guard !parts.isEmpty, !saving, (contentText ?? "").isEmpty else { return }
            let attached = parts.joined(separator: "\n")
            textView.text = attached
            sourceText = attached
            validateContent()
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        nameTheBar()
    }

    override func presentationAnimationDidFinish() {
        super.presentationAnimationDidFinish()
        nameTheBar()
    }

    private lazy var heading = Self.makeHeading()

    /// The sheet's button says "Post", a word for social networks; and its
    /// title gets a second line. Both go on the item the bar shows, which is
    /// the sheet's own: what this controller's `navigationItem` holds is not
    /// taken over.
    private func nameTheBar() {
        guard let shown = navigationController?.navigationBar.topItem else { return }
        shown.rightBarButtonItem?.title = "Save"
        if shown.titleView !== heading { shown.titleView = heading }
    }

    /// Save is on while there is something to save: words in the box, a
    /// picture, or an address. Text that another app shared is in the box
    /// (see `showAttachedText`); an emptied box then means "not this".
    override func isContentValid() -> Bool {
        let typed = !(contentText ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let carries = attachments.contains {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
                || $0.hasItemConformingToTypeIdentifier(UTType.url.identifier)
        }
        return !saving && (typed || carries)
    }

    override func configurationItems() -> [Any]! {
        []
    }

    override func didSelectPost() {
        saving = true
        let text = contentText ?? ""
        Task { @MainActor in
            do {
                try await save(text: text)
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch {
                sayItFailed()
            }
        }
    }

    private enum SaveError: Error {
        /// The app is not signed for the App Group: there is no shared folder.
        case noContainer
        case noPicture
        case notSaved
    }

    /// Write the item. Either all of it arrives in the inbox, or nothing does.
    private func save(text: String) async throws {
        guard
            let container = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: ShareInbox.appGroup)
        else {
            throw SaveError.noContainer
        }
        let draft = try ShareInbox.begin(in: container)
        do {
            var texts: [String] = []
            var urls: [String] = []
            for provider in attachments {
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    try await addPicture(from: provider, to: draft)
                    continue
                }
                // One attachment can be offered both as an address and as
                // text (a text file from Files is): take what each gives,
                // or the text would be dropped for an address that is none
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                    let url = try await loadString(from: provider, as: .url, reading: Self.address)
                {
                    urls.append(url)
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                    let attached = try await loadString(from: provider, as: .plainText, reading: Self.plainText)
                {
                    texts.append(attached)
                }
            }
            try draft.finish(text: text, sourceText: sourceText, texts: texts, urls: urls)
        } catch {
            draft.discard()
            throw error
        }
    }

    /// An attached address as text. A file's address says nothing to a note.
    private static func address(_ item: NSSecureCoding?) -> String? {
        if let url = item as? URL { return url.isFileURL ? nil : url.absoluteString }
        if let text = item as? String { return text }
        if let data = item as? Data { return String(data: data, encoding: .utf8) }
        return nil
    }

    /// A text file larger than this is not taken in as a note's text.
    private static let largestTextFile = 1_000_000

    private static func plainText(_ item: NSSecureCoding?) -> String? {
        if let text = item as? String { return text }
        if let text = item as? NSAttributedString { return text.string }
        if let data = item as? Data { return String(data: data, encoding: .utf8) }
        // A text file: its text
        if let url = item as? URL, url.isFileURL,
            let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= largestTextFile
        {
            return try? String(contentsOf: url, encoding: .utf8)
        }
        return nil
    }

    private func loadString(
        from provider: NSItemProvider,
        as type: UTType,
        reading read: @escaping (NSSecureCoding?) -> String?
    ) async throws -> String? {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<String?, Error>) in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: read(item))
                }
            }
        }
    }

    /// Copy a picture into the item as the other app has it.
    private func addPicture(from provider: NSItemProvider, to draft: ShareInbox.Draft) async throws {
        // The format it is offered in, most widely readable first
        let offered: [UTType] = [.jpeg, .png, .heic, .gif, .webP, .image]
        let type = offered.first { provider.hasItemConformingToTypeIdentifier($0.identifier) } ?? .image
        do {
            let copy: URL = try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                    // The file is gone when this block returns: keep a copy of
                    // our own (on the phone's disk a copy is a clone: no time,
                    // no space)
                    do {
                        guard let url else { throw error ?? SaveError.noPicture }
                        let own = FileManager.default.temporaryDirectory.appendingPathComponent(
                            "\(UUID().uuidString).\(ShareInbox.cleanExtension(url.pathExtension))")
                        try FileManager.default.copyItem(at: url, to: own)
                        continuation.resume(returning: own)
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
            }
            defer { try? FileManager.default.removeItem(at: copy) }
            try draft.addPicture(copying: copy, ext: copy.pathExtension)
        } catch {
            // Some apps hand over a picture that is not a file: take its bytes
            let data: Data = try await withCheckedThrowingContinuation { continuation in
                provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, error in
                    if let data {
                        continuation.resume(returning: data)
                    } else {
                        continuation.resume(throwing: error ?? SaveError.noPicture)
                    }
                }
            }
            try draft.addPicture(data: data, ext: type.preferredFilenameExtension ?? "img")
        }
    }

    /// Nothing was saved: say so, then give the share back to the other app.
    private func sayItFailed() {
        let alert = UIAlertController(
            title: "Not saved",
            message: "doc-md could not save this, so nothing was kept. Try again.",
            preferredStyle: .alert
        )
        alert.addAction(
            UIAlertAction(title: "OK", style: .default) { [weak self] _ in
                self?.extensionContext?.cancelRequest(withError: SaveError.notSaved)
            })
        present(alert, animated: true)
    }
}
