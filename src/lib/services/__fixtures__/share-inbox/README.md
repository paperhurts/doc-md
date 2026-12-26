# Invented share-inbox items

Each file is one `item.json` as the iOS Share Extension writes it into the App Group container (`share-inbox/<id>/item.json`, version 1; format: `docs/MOBILE.md` → "Share into doc-md"). **Every value here is invented.** Nothing that was really shared belongs in this repository, which is public.

They are read by both sides of the format, so the writer and the reader cannot drift apart:

- the TypeScript tests of the reader (`src/lib/services/shareInbox.test.ts`), and browser mock mode;
- the Swift tests of the writer (`src-tauri/ios-share/ShareInboxKit/Tests`), which decode every well-formed file with the extension's own model.

| File | What it covers |
|---|---|
| `link-with-title` | a web page: the other app put its title into the text box |
| `link-bare` | an address with nothing else; spaces, brackets and `<>` in it |
| `link-with-own-words` | the text box was changed before Save: both the words and the title are kept |
| `text` | selected text, which arrives both in the box and as an attachment (one copy is kept) |
| `text-with-placeholders` | the same from an app with formatted text: iOS leaves `U+FFFC` in the attachment where pictures or buttons stood, and drops it from the box (one copy is kept, without them; #271) |
| `picture`, `pictures-with-caption` | one picture; three of different kinds with a typed line |
| `everything` | words, an attached text, a link and two pictures |
| `title-with-markup` | a page title made of markdown and HTML: it must stay a title |
| `looks-like-frontmatter` | text that starts like a note's settings block: it must stay text |
| `address-not-web` | addresses that are not `http` / `https`: never links |
| `malformed-version`, `malformed-empty`, `malformed-no-time`, `malformed-not-json` | items that cannot become notes: set aside, kept and reported |

The picture files themselves are not here: the tests make their own bytes.

Compared with what the extension really wrote in the iOS 27.2 simulator (2026-12-22): the shapes are the same, with one difference. The extension leaves `sourceText` out when the other app put nothing into the box (a share from Photos); the files here write it as `null`. The reader treats a missing key and `null` alike (`shareInbox.test.ts` → "treats a missing or mistyped field as empty").
