# Synthetic Google Keep export

`Keep/` is laid out the way Google Takeout writes a Keep export: one `.json` (and, in a real export, one `.html`) per note, attachments beside them, and `Labels.txt`. **Every note here is invented.** Nothing from a real export belongs in this repository, which is public.

It is used three ways:

- the converter and import tests (`src/lib/services/keepImport*.test.ts`) read the `.json` files;
- browser mock mode serves it as the folder "picked" by **Import from Google Keep…** (`src/lib/services/mockKeep.ts`);
- by hand: pick this `Keep/` folder in the desktop app to try an import without a real export.

Importing it gives 27 notes, 3 pictures and 1 other file, 1 note skipped from Keep's trash, 1 skipped because it is empty, 2 files that are not readable notes, and 1 picture that is missing from the export (`keepImportRun.test.ts` asserts these numbers).

| File | What it covers |
|---|---|
| `Dinner plans` | plain text note (its `.html` twin is ignored, like `Labels.txt`) |
| `Groceries` | checklist with ticked and unticked items, two labels |
| `Pinned idea`, `Old receipts` | pinned; archived |
| `Deleted thing` | in Keep's trash: skipped |
| `Paint colours` | a colour, which is ignored |
| `Trip photo` | a JPEG, a PNG and an audio recording |
| `Scanned ticket` | the JSON says `.jpeg`, the file on disk is `.jpg` (a known Takeout quirk); no text |
| `Lost picture` | its attachment is not in the export |
| `2021-03-04T17_22_10…`, `…17_22_45…` | two untitled notes created in the same minute |
| `2020-11-02T08_00_00…` | untitled and empty: skipped, and counted |
| `Remember the milk` | a title and nothing else: imported |
| `Ideas`, `Ideas(1)` | two notes with the same title |
| `Summer party` | emoji, accents and Japanese in the title |
| `Q3_ plan_ideas_`, `Device name`, `Ends with dots`, `Long title` | titles that are not legal file names (`Device name` holds the title `CON`) |
| `Reading list` | link previews (annotations), one without a title, one with brackets in the URL |
| `Looks like frontmatter` | text that starts with `---`, with Windows line endings |
| `Shared list` | `sharees` (never written to the note) |
| `Tricky labels` | labels with `,` `[` `#` and a space |
| `Formatted` | `textContentHtml` differs from `textContent` (the plain text is used) |
| `Packing` | list items that are empty, contain a line break, or have spaces around them |
| `Mixed` | text and a list in one note |
| `No edit time`, `String times` | no edit time; times written as text |
| `Not a note`, `Broken` | JSON that is not a note; a file cut off mid-way |

When Takeout's format changes, add a note here that has the new shape, with made-up content.

**A fixture's own file name must be one every system can hold.** A note that tests an awkward title keeps the title inside the JSON and gets a plain file name: a file called `CON.json` cannot be checked out on Windows (#145). `repoFileNames.test.ts` fails on such a name.
