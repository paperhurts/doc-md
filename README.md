# doc-md

A local-first markdown knowledge management app — an Obsidian alternative built with **Tauri 2** (Rust) and **Svelte 5**.

Notes are stored as **plain markdown files** on disk. No proprietary formats, no cloud lock-in. Targets **Windows, macOS, Linux, and iOS** from a single codebase; Android is planned ([#79](https://github.com/paperhurts/doc-md/issues/79)). An iPhone build runs via a private TestFlight beta, with its own Keep-style phone UI (see [On the phone](#on-the-phone)). Notes sync between your devices through a private GitHub repository that you own (see [Sync between devices](#sync-between-devices); design: [docs/MOBILE.md](docs/MOBILE.md); iPhone build and dev loop: [RELEASING.md → iOS](RELEASING.md#ios-testflight)).

**⬇️ [Download the latest release](https://paperhurts.dev/doc-md/)** — installers for Windows, macOS, and Linux, with install instructions. (Or browse [raw releases](https://github.com/paperhurts/doc-md/releases).)

## Features

The keys named here are those for Windows and Linux. On a Mac, press ⌘ instead of Ctrl, except for the screenshot hotkey (Ctrl+Shift+S) and Ctrl+Scroll, which use Control there too. All of them: [Keyboard Shortcuts](#keyboard-shortcuts).

- **Markdown editor** — CodeMirror 6 with syntax highlighting, live preview, and split pane editing
- **Preview-edit mode** — Edit formatted text directly (Obsidian-style live preview): markdown syntax hides, headings/bold/checkboxes render inline, the active line reveals its source while you're editing (the whole note renders when the editor is unfocused). Three view modes — MD / Split / Preview — cycle with Ctrl+Shift+E
- **Image paste** — Paste an image from the clipboard: it's saved to `attachments/` in the vault and a markdown link is inserted; images render in the preview
- **Screenshot capture** — Press **Ctrl+Shift+S** anywhere (even with doc-md in the tray, OneNote-style): the screen freezes, drag a region, and the shot lands in `attachments/` with a link inserted at the cursor — or appended to today's daily note when no note is open. Hotkey rebindable in Settings
- **Transcription notes** — A note with `transcription: true` frontmatter gets a recorder bar: it listens to your mic (`[me]`) and/or system audio (`[audio]` — videos, calls) and appends timestamped transcript lines, transcribed **locally** by Whisper (audio never leaves your machine). The editor follows new lines terminal-style: scroll up to read back and it stops tracking; hit **⤓ Scroll to end** in the bar to catch back up
- **Kanban boards** — Any note with `kanban: true` frontmatter opens as a drag & drop board (`## headings` = columns, `- [ ]` items = cards). Boards stay plain markdown: diffable, syncable, editable as text
- **Sticky notes** — Pop any note out as a small always-on-top desktop sticky (📌 Stick button or command palette). Toggle all stickies from the tray; positions persist across restarts. Each sticky keeps the theme that was active when you popped it out — switch themes between pop-outs to build a color-coded desktop mosaic
- **System tray** — Closing the window minimizes to the tray (setting-gated); tray menu: Show, Toggle sticky notes, Quit
- **Sync between devices** — Connect a vault to a private GitHub repository and it stays in step on every device, by itself. Edits to different lines of the same note merge; edits to the same line keep both versions as two notes. See [Sync between devices](#sync-between-devices)
- **Share into doc-md (iPhone)** — doc-md is in the iOS share sheet: a link from Safari, selected text or pictures from Photos become a new note. See [On the phone](#on-the-phone)
- **Import from Google Keep** — Bring your Keep notes in from a Google Takeout export: checklists, labels, pins, archive, pictures, and each note's own date. See [Import from Google Keep](#import-from-google-keep)
- **Wiki links** — `[[note-name]]` linking with `[[` autocomplete, Ctrl+Click navigation, and backlinks panel
- **Full-text search** — MiniSearch-powered instant search with highlighted snippets (Ctrl+Shift+F)
- **Graph view** — D3 force-directed visualization with current-note highlighting and folder coloring (Ctrl+Shift+G)
- **Tag system** — `#tag` support with tag browser panel, click to filter notes by tag
- **Math rendering** — KaTeX support for `$inline$` and `$$block$$` LaTeX math
- **File explorer** — Tree view sidebar with create, rename, move, delete, and live external change detection. Select several files and folders at once; what you delete stays in Recently deleted for 30 days (see [Files and folders on a computer](#files-and-folders-on-a-computer))
- **Tabbed editing** — Multiple open files with dirty indicators
- **Daily notes** — Ctrl+D opens today's note, auto-creates with template in `daily/` folder
- **Templates** — `_templates/` folder with variable substitution (`{{date}}`, `{{title}}`, `{{time}}`)
- **Formatting toolbar** — Select text to get a floating toolbar: Bold, Italic, Strike, Code, Heading, Link, Wikilink, Bullet, Checkbox, Blockquote
- **Command palette** — Ctrl+K for quick access to all commands, file search, and template picker
- **UI zoom** — Browser-style whole-app zoom with Ctrl+Scroll or Ctrl+= / Ctrl+- / Ctrl+0 (50–200%, persisted, also a Settings slider) — handy when a theme's font runs small on your monitor
- **Auto-save** — 1-second debounced auto-save with Ctrl+S manual save
- **Frontmatter** — YAML frontmatter parsing for tags and metadata
- **7 themes** — Midnight, Dark TM, Editorial, Cyberpunk, Studio, All-American, Hot Dog Stand; stickies keep their pop-out theme

## Architecture

```
Svelte 5 Frontend (TypeScript)
  • Editor, UI, search index, link index, parsing
        │ Tauri IPC
Tauri Shell (Rust)
  • File I/O, FS watching, window management, vault config
```

All indexing, search, and parsing runs in the frontend JS layer — no backend processes. This enables cross-platform support including mobile.

## Prerequisites

- **Node.js** 18+
- **Rust** (latest stable)
- **Tauri 2 CLI**: installed via npm (`@tauri-apps/cli`), so `npx tauri …` always runs the version this project pins. A `cargo tauri` you installed yourself can be older (#134); the CLI is also the bundler, so use `npx tauri` here
- **CMake + LLVM** — required by the local-Whisper transcription feature (whisper.cpp builds via CMake, its Rust bindings via libclang). Windows: `winget install Kitware.CMake LLVM.LLVM`. Not needed if you build with `--no-default-features` (below).

## Setup

```bash
# Clone
git clone https://github.com/paperhurts/doc-md.git
cd doc-md

# Install dependencies
npm install

# Run in development mode (quit an installed doc-md first, in the tray:
# only one copy runs at a time)
npx tauri dev

# Build for production (an installer between two releases: see
# "A local installer" in docs/TECHNICAL_CONTEXT.md)
npx tauri build

# Faster dev builds without the Whisper transcription engine
# (skips the whisper.cpp compile; transcription notes show
# "not available in this build" instead)
npx tauri dev -- --no-default-features
```

## Testing

```bash
# Frontend unit tests (Vitest)
npm test

# Type check, the .svelte files too (CI runs it as well)
npm run check

# Rust unit tests
cd src-tauri && cargo test --lib

# The iOS share extension's inbox writer (Swift, on a Mac)
swift test --package-path src-tauri/ios-share/ShareInboxKit
```

Running `npm run dev` and opening http://localhost:5420 in a plain browser starts the app in **mock mode**. Add `?mobile=1` (http://localhost:5420/?mobile=1) to get the phone UI instead of the desktop one; a phone-sized window (390×844) shows it as it looks on an iPhone. In mock mode an in-memory demo vault backs all file operations, so the full UI (including kanban, live preview, and image paste) works without Tauri. Sync works there too, against an in-memory stand-in for GitHub: Settings → Sync accepts any repository name and any made-up token of ten characters or more, and nothing leaves the page. **Import from Google Keep…** imports an invented sample export (no folder dialog in a browser). A browser has no share sheet either: `window.__docmdMockShare.put(id, json, files)` in the browser's console puts an item into the share inbox the way the iOS share extension does, and the phone UI turns it into a note the next time the page becomes visible. This mode powers the screenshot verification in `.verify/` (git-ignored).

## Project Structure

```
doc-md/
├── src/                    # Svelte 5 frontend
│   ├── App.svelte          # Desktop shell (3 panes)
│   ├── MobileApp.svelte    # Phone shell (home grid + one note); picked in main.ts
│   └── lib/
│       ├── components/     # UI components (editor, graph, search, etc.)
│       ├── mobile/         # Phone screens: home grid, note, drawer, sheets, settings
│       ├── editor/         # CodeMirror setup, theme, wikilink plugin, autocomplete
│       ├── services/       # Tauri IPC, parser, indexer, search
│       ├── sync/           # Vault sync core: plan, merge, engine, fake GitHub for tests
│       ├── stores/         # Svelte 5 rune-based state management
│       └── types/          # TypeScript interfaces
├── src-tauri/              # Tauri/Rust backend
│   ├── tauri.ios.conf.json # iOS overrides (bundle ID com.paperhurts.docmd)
│   ├── Info.ios.plist      # Merged into the iOS Info.plist (Files app access, camera)
│   ├── gen/apple/          # The Xcode project (project.yml is its XcodeGen spec)
│   ├── ios-share/          # iOS share extension (Swift): the sheet, and ShareInboxKit with its tests
│   └── src/
│       ├── lib.rs          # App entry, plugin registration
│       ├── watcher.rs      # File system watcher (desktop only)
│       ├── sync/           # Vault sync host: keychain, GitHub transport, file bytes
│       ├── keep_import.rs  # Google Keep import: reads the chosen export folder, creates files
│       ├── share_inbox.rs  # iOS share inbox: what other apps shared, waiting to become notes
│       └── commands/       # Tauri command handlers (file I/O, vault)
├── PLAN.md                 # 10-phase implementation plan
├── PROJECT_STATUS.md       # Current project state
└── docs/TECHNICAL_CONTEXT.md  # Architecture and dev setup details
```

## Files and folders on a computer

The list on the left shows your notes folder as it is on the disk.

- **Select several:** hold Ctrl (⌘ on a Mac) and click to add or remove one; hold Shift and click to take everything from the last one to there. Esc, or a plain click, ends it. **What is marked is what goes:** a selected folder marks everything in it, and closing a folder takes what was in it out of the selection.
- **Right-click** for the menu. On the selection it is about all of it ("Delete 5 items"); on anything else it is about that one item: Rename, Move to…, Delete, and New note for a folder.
- **Move to…** lists your folders; type to narrow the list. Nothing is ever replaced: if the name is taken there, that item stays where it is, and doc-md says which one. Links between notes keep working. If you move a **picture**, notes that show it still look for it in the old place.
- **Delete** asks once and says how many files go. **Undo** shows for about ten seconds.
- **Recently deleted** (the line under the list, or Ctrl+K, ⌘K on a Mac → "Recently deleted") keeps what you deleted for 30 days: notes, other files and whole folders, and notes that you deleted on another device. Put them back, or delete them for good. A folder comes back whole; if there is one with its name by then, it becomes "Work 2" beside it.
- Deleted files take up space until their 30 days are over. They are in the app's own data folder on that computer, outside your notes folder, so they do not sync.
- If your notes are on another drive than the app's data, a deleted item is copied first and compared, and only then removed. Above 200 MB it is not kept. Whenever something cannot be kept, it stays where it is, and doc-md asks whether to delete it for good instead. What is only open in another program stays too: close it there and try again.

## On the phone

The iPhone app is the same notes in a layout made for a thumb. It keeps your vault in the app's own folder, visible in Files → On My iPhone → doc-md as plain `.md` files.

- **Home** is a grid of note cards, newest first, with pinned notes on top. Each card shows the title, the first lines, checklist items, the first image and the note's labels. When the app opens, the screen says "Opening your notes…" until the notes have been read, then shows the grid.
- **Search** by typing in the bar at the top; the grid narrows as you type. Tap a **label chip** to see only that label.
- **Take a note…** (or the **+** button) starts a note and opens the keyboard. The checkbox button next to it starts a checklist, and the camera button starts a note from a photo. A new note is saved once you type something; an empty one is not kept. New notes go to `inbox/` (Settings → New notes go to).
- **In a note:** the field at the top is the title, and it is the note's file name. A note you leave untitled is named by date and time. The toolbar above the keyboard adds checklist items, bullets, headings, bold, italic, `[[` note links, `#` labels, photos, undo and redo.
- **Photos:** the camera button (on the toolbar, for the note you are in; on the home bar, for a new note) lets you take a photo or choose one from your library or Files. One picture per tap. Before it is saved, the picture is made smaller (a JPEG of at most 2048 pixels on its longer side) and **its location, time and camera details are removed**, because your notes go to a GitHub repository. It is saved in the attachment folder (`attachments/photo-<date>-<time>.jpg`) and shown on its own line. A picture you paste into a note on the phone gets the same treatment; a pasted PNG, such as a screenshot, keeps every pixel and loses only its extra data. On a computer, pasted pictures are saved as they come (#153).
- **Share from other apps:** doc-md is in the iPhone's share sheet for text, web links and pictures (up to ten at once). Choose it, add a line of your own if you like, tap **Save**. The next time you open doc-md, each share is a new note in the folder for new notes, dated when you shared it. While that is being done, a small line above the bottom bar says so ("Adding 1 shared item…"); when the app has to read all your notes first, or pictures have to be made smaller, that can take a moment. What arrives: a link carries the page's title, text arrives as it was (text selected in Safari comes without the page's address: Safari does not pass it along), and pictures get the same treatment as photos (made smaller, location and camera details removed). Sharing works while doc-md is closed, but **a share reaches your other devices only once doc-md has been opened on the phone**: the share sheet cannot sync. The card says so under its title ("Syncs when you open doc-md"). The very first share after doc-md was installed or updated can take a moment before its card appears. If nothing appears, choose doc-md again. If something shared cannot be turned into a note (a picture the phone cannot read, say), it is not thrown away: doc-md says so once and keeps it under Settings → Shared items, where you can try again or delete it.
- **Select several notes:** press and hold a card to select it, then tap others to add them; tap one again to take it off, and ✕ ends it. At the bottom: **Pin**, **Labels**, **Archive** and **Delete**, for one note or for many. **Select all** takes everything the screen shows, so search for a word or tap a label chip first to narrow it down. A search also lists near matches (a word with a letter off); Select all leaves those out, and a second tap on "Add 3 near matches" takes them too. In Labels, a tick means that every selected note has the label and a dash that some have it; tapping a dash gives it to all. Type in the box above the list to see only the labels that match; **+** adds what you typed as a new label.
- **Deleted by mistake?** Right after a delete, **Undo** shows for about ten seconds. After that, ☰ → **Recently deleted** has the notes deleted in the last 30 days, on this phone or on another device: put them back, or delete them for good. A note put back has its date and its folder again, and never replaces another note (a taken name gets a number). Put a note back on the phone, and sync brings it back everywhere. A note deleted on another device gets there when the phone syncs; one that was only renamed or moved is not listed. On a computer, there is no such list yet: a delete there is for good on that computer (#174).
- **Pin, archive, labels:** also the pin and ⋮ buttons in a note. They are stored in the note's frontmatter (`pinned: true`, `archived: true`, `tags: [a, b]`), so the desktop app sees them too. The phone hides that block while you edit.
- **Menu (☰):** Notes, Archive, Recently deleted, your labels, your folders, **Sync now** (once the phone is connected), and Settings (theme, text size, autocorrect, where new notes go, sync).
- The app reopens the note you were in if iOS reloads it in the background.

Not on the phone yet: several photos at once (#156), a full-screen view of a picture (#157), following a `[[link]]` by tapping it, graph view, kanban boards as boards (they open as text), and transcription.

## Sync between devices

doc-md can keep a vault in step across your devices through a **private GitHub repository that you own**. Notes stay plain files on every device; GitHub holds a copy and every earlier version. There is no doc-md server.

**Set up, once**

1. On github.com, create a **private** repository for your notes (empty is fine). doc-md refuses to sync to a public one.
2. Create an access token for it: Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token. Under *Repository access* pick **Only select repositories** and choose the notes repository. Under *Permissions → Repository permissions* set **Contents** to **Read and write**. Nothing else is needed. Make one token per device if you like; each can be revoked on its own.
3. On each device: Settings → Sync (on a computer: Ctrl/⌘ + `,`; on the phone: ☰ → Settings → GitHub sync). Type the repository as `owner/name`, paste the token, press **Connect**, and confirm the system dialog that names the repository.
4. The app shows what connecting will do (how many files go up, how many come down, how many exist in both) and does nothing until you press the button. Connecting never deletes or overwrites anything: a note that exists on both sides with different text is kept twice.

The token is stored in the operating system's keychain (Keychain on macOS and iOS, Credential Manager on Windows, Secret Service on Linux), together with the name of the repository it is for; not in the vault and not in the app's settings. The app can use it only for that one repository.

**From then on** sync runs by itself: when the app starts, about 20 seconds after you stop editing, on the phone whenever the app is opened or put away (a note written and pocketed is on its way within seconds), and on a computer whenever its window gets focus and about every 5 minutes, also while the window is hidden. **Sync now** (Settings → Sync, the phone's menu) does it at once. The status reads "Synced 2 min ago", "Offline", and so on; on a computer it is also in the top bar.

**When two devices edit the same note**

- Different lines: the edits are combined (ticking different checklist items on two devices just works).
- The same line: both versions are kept. The note keeps the text of the device that noticed, and the other version is saved beside it as `Name (conflict from <device> <date> <time>).md`. The app tells you, and Settings → Sync lists these copies. Compare, keep what you want, delete the copy.
- Deleted on one device, edited on the other: the edit wins and the note stays.
- A note renamed on one device and edited on another before they sync becomes two notes.

**Good to know**

- A pulled note keeps the time it was last edited on the other device, so the phone's newest-first grid stays in order.
- A note or folder that is renamed in nothing but its capitals (`plan.md` to `Plan.md`) is renamed on every device. A device with an older doc-md cannot follow: an older Mac loses the note from its disk until it is updated, and an older phone may start a second folder. So update them all first.
- Not synced: hidden files and folders (names starting with a dot), `node_modules`, `target`, links to files or folders elsewhere, files over 50 MB, files more than 20 folders deep, files and folders that cannot be read at that moment (or that iCloud has moved off a Mac's disk), and names a device cannot hold (on Windows: `: ? * < > | "`). They are left alone on both sides; Settings → Sync lists them.
- If the repository is deleted, renamed or emptied, or the token loses its access, sync stops with "Needs attention" and changes nothing on the device. Disconnect and connect again to carry on; that never deletes anything.
- **"Keychain could not be read"** or **"Waiting for the keychain"** (Settings → Sync, and the top bar on a computer) means the app could not get its saved connection out of the keychain just then: the computer was asleep when the app started, the system's permission prompt was closed or denied or is still open, or the keychain is locked. The line under it says which. Nothing is lost and nothing has to be set up again: press **Try again**, and allow the prompt if the system shows one. Unless you said no to that prompt yourself, the app also asks again by itself when you come back to its window and every five minutes; after a no it waits for Try again. Either way it carries on syncing where it left off. It does not show the Connect form in that state, on purpose: connecting again would start over as a first connect, and a note you deleted on another device in the meantime could come back.
  - On a computer with no keychain service at all (a Linux session without a Secret Service), Settings → Sync says so in the same place. Sync cannot keep its token there until one is running; the top bar stays quiet for a vault that never synced.
  - On a Mac the prompt can come twice in a row for one Try again. A keychain entry has two lists, the apps that may read it and the signatures of those apps, and **Allow** answers them one after the other; **Always Allow** answers both at once. A development build (`npm run tauri dev`) is asked again after every rebuild, because macOS tells unsigned builds apart by a fingerprint of the program file (#166).
  - If Try again never gets through, the keychain entry itself is the trouble. Remove the entry named `doc-md sync` in Keychain Access (Credential Manager on Windows; there is one per connected vault) and connect again. That is a first connect: nothing is deleted or overwritten.
- **Disconnect** (Settings → Sync) stops syncing at once, also a sync that is already running, and removes the token from that device. If the keychain does not let go of it, Settings → Sync says so with a **Remove token** button; nothing syncs in the meantime, and the app tries again at its next start. Notes stay where they are, on the device and in the repository. To cut a device off from elsewhere, revoke its token on github.com.
- **Many files missing:** if half or more of the synced files are gone from the folder (at least five), or more than a hundred, sync stops and asks before it deletes them anywhere: another drive or folder may be at that place, or a cloud program may have emptied it. Settings → Sync (and a notice) then offers **Bring them back** and **Delete them everywhere**. If you put the right folder back, sync carries on by itself. What you delete in doc-md itself, and what you move, does not count. Smaller losses sync as deletions, as before.
- Do not put an older copy of your notes (a backup) in place of a synced vault: its old texts would replace the newer ones everywhere. Disconnect first, put it back, then connect again.
- Don't also commit to the synced folder by hand with git. Cloning the repository somewhere else to browse its history is fine.
- Each computer vault has its own connection; the phone has one vault.

## Import from Google Keep

A one-time job on a computer (Windows, macOS or Linux). If the vault syncs, the notes reach your phone with the next sync.

1. Go to [takeout.google.com](https://takeout.google.com). Press **Deselect all**, tick **Keep** only, and create the export. Google sends a link when it is ready.
2. Download the `.zip` and unzip it. Inside is `Takeout/Keep/`: one `.json` file per note, with pictures and recordings beside them. Unzip it **outside** your notes folder: a vault that syncs uploads every file in it, and the export holds more than the import brings over (the notes in Keep's trash, and the e-mail addresses of people a note was shared with).
3. In doc-md, open the command palette (Ctrl/⌘ + K) and run **Import from Google Keep…**. Choose the `Keep` folder (choosing `Takeout` works too).
4. doc-md shows what it found: how many notes, how many attachments, how many are in Keep's trash or empty. Nothing is written until you press **Import**.
5. When it is done you get a report: notes imported, pictures, notes skipped (in the trash, or empty), and any file that could not be imported, by name. **Copy report** puts it on the clipboard.

**What comes over**

| In Keep | In doc-md |
|---|---|
| A note | One file in `keep/`, named after its title |
| A note without a title | Named by the date and time it was created (`2021-03-04 1722`), which the phone shows as an untitled note |
| A checklist | `- [ ]` / `- [x]` lines: live checkboxes in Preview mode and on the phone |
| Labels | `tags: [a, b]` in the note's frontmatter |
| Pinned, archived | `pinned: true`, `archived: true` |
| Pictures | Copied to `attachments/keep/` (inside your attachment folder from Settings) and shown at the top of the note |
| Voice recordings | Copied to the same folder and linked, not embedded |
| Link previews | A **Links** list at the end of the note |
| Created and last edited | `created:` and `updated:` in the frontmatter, and the file's own date is set to the last edit, so notes sort the way they did in Keep, on every device |
| Notes in Keep's trash | Skipped, and counted in the report |
| Empty notes (no title, no text, no checklist item with text, nothing attached, no link) | Skipped, and counted in the report: each would be a blank card. A note with only a title is imported |

Every imported note also gets `source: google-keep`. Not brought over: note colours, who a note was shared with, reminders (Takeout does not export them), and bold, italics and headings inside a note (the text comes over plain; [#125](https://github.com/paperhurts/doc-md/issues/125)).

**Good to know**

- **Nothing in your vault is replaced.** If `keep/` already has a note with that name, the imported one gets a number (`Groceries 2`).
- **Running it again is safe.** A note that is already there, unchanged, is not imported again, so an import that was stopped or hit a problem can simply be run again. A note you have edited, renamed or moved since is left alone, and Keep's version comes in beside it once.
- If the vault already has a `Keep` folder under another spelling, the notes go into that one.
- A title that cannot be a file name (`Q3: plan/ideas?`) is tidied for the file name, and the exact title is kept as `title:` in the frontmatter.
- A picture that a note names but that is not in the export is listed in the report; the note is imported without it.
- To try it without an export, the repository has an invented one: choose `src/lib/services/__fixtures__/keep-takeout/Keep`.

## Keyboard Shortcuts

Settings → Keyboard Shortcuts shows the most important ones for the computer you are on.

| Windows / Linux | macOS | Action |
|---|---|---|
| Ctrl+K | ⌘K | Command palette — quick access to all commands |
| Ctrl+, | ⌘, | Settings panel |
| Ctrl+S | ⌘S | Save current file |
| Ctrl+D | ⌘D | Open today's daily note |
| Ctrl+Shift+F | ⌘Shift+F | Search all notes |
| Ctrl+F | ⌘F | Find in the note you are in |
| Ctrl+Shift+G | ⌘Shift+G | Graph view |
| Ctrl+Shift+E | ⌘Shift+E | Cycle view mode (MD source → Split → Preview-edit) |
| Ctrl+Shift+S | Ctrl+Shift+S | Capture a screenshot, from any app (rebindable in Settings) |
| Ctrl+B | ⌘B | Bold selected text |
| Ctrl+I | ⌘I | Italic selected text |
| Ctrl+E | ⌘E | Inline code |
| Ctrl+Shift+S, see below | ⌘Shift+S | Strikethrough |
| Ctrl+Shift+H | ⌘Shift+H | Cycle heading (H1→H2→H3→none) |
| Ctrl+Shift+W | ⌘Shift+W | Wrap in wikilink |
| Ctrl+Click | ⌘Click | Navigate to `[[wikilink]]` target in editor; in the file list, add or remove one |
| Shift+Click | Shift+Click | In the file list, select everything from the last one to here |
| Ctrl+Z | ⌘Z | Undo your edits in the current note |
| Ctrl+Y or Ctrl+Shift+Z | ⌘Shift+Z | Redo them |
| Ctrl+= / Ctrl+- | ⌘= / ⌘- | Zoom the UI in / out (browser-style, persisted) |
| Ctrl+Scroll | Ctrl+Scroll | The same with the mouse wheel |
| Ctrl+0 | ⌘0 | Reset UI zoom to 100% |
| Escape | Escape | Close the command palette, search, Settings, the graph or a dialog; cancel a rename; clear the selection in the file list |
| Enter / Escape | Enter / Escape | OK / Cancel in a dialog |

- **Strikethrough on Windows and Linux:** the screenshot hotkey has the same keys and wins. Give the hotkey another combination (Settings → Screenshot) and Ctrl+Shift+S strikes text through. Or use the toolbar that appears when you select text.
- **On a Mac, Ctrl also works** for the app's own shortcuts: command palette, settings, save, daily note, search, graph, view mode and zoom. Formatting and following a wikilink need ⌘: Ctrl+B, Ctrl+E and the like keep their usual Mac meaning there (move the cursor), and Ctrl+Click is a right-click.
- The app's shortcuts work with Caps Lock on, too.

The command palette, search, Settings, the graph and dialogs take the keyboard while they are open, so nothing you type reaches the note behind them. When one closes, the cursor is back where it was in the note; after opening a note from the palette, search or the graph, it is in that note.

Undo belongs to the note you are in: it never reaches into another tab, and its history starts fresh each time you switch to a tab. Changes that did not come from your typing (another program changing the file, transcript lines) are not undone.

## Writing Notes

### Wiki Links
Link between notes with `[[note-name]]` or `[[note-name|display text]]`. Type `[[` in the editor to get autocomplete suggestions. Click a link in the preview pane or Ctrl+Click (⌘Click on a Mac) in the editor to navigate.

### Tags
Add tags anywhere in your note with `#tagname` (must have a space before the `#`). Tags also work in YAML frontmatter:
```yaml
---
tags: [project, ideas]
---
```
Click a tag in the Tags panel (bottom of sidebar) to see all notes with that tag.

### Backlinks
The right panel shows all notes that link **to** the current note. If `note-a.md` contains `[[note-b]]`, then opening `note-b.md` will show `note-a` in the backlinks panel with surrounding context.

### Graph View
The graph (Ctrl+Shift+G, ⌘Shift+G on a Mac) visualizes connections between notes:
- **Active note**: highlighted in a distinct color with larger size
- **Connected notes**: full opacity (notes that link to/from the active note)
- **Unconnected notes**: faded to 25% opacity
- Click any node to open that note. Scroll to zoom, drag to rearrange.

### Daily Notes
Press Ctrl+D (⌘D on a Mac) to open today's note (`daily/YYYY-MM-DD.md`). If it doesn't exist, it's created from a template. The `daily/` folder is created automatically. "Today" is the date on your computer's clock, in your own time zone.

### Templates
Create `.md` files in a `_templates/` folder in your vault. Use template variables:
- `{{date}}` — today's date (YYYY-MM-DD)
- `{{title}}` — the note's name
- `{{time}}` — current time (HH:MM)
- `{{datetime}}` — date and time together (YYYY-MM-DD HH:MM)
- `{{year}}`, `{{month}}`, `{{day}}` — the parts of today's date (`2026`, `12`, `09`)

Dates and times are in your local time zone.

Use Ctrl+K (⌘K on a Mac) → "New from template" to create a note from a template.

### View modes & preview editing
Every note has three view modes (toolbar buttons or Ctrl+Shift+E, ⌘Shift+E on a Mac): **MD** (raw source), **Split** (source + rendered preview), and **Preview** — a live-preview editing surface where markdown syntax is hidden and text renders formatted (headings, bold/italic, checkboxes you can click, bullets, quotes, images, shaded code blocks). Move the cursor onto a line to reveal and edit its raw syntax; when the editor loses focus the whole note renders. Selecting text pops up the formatting toolbar in every mode. The rendered pane of **Split** shows the note's text only: a frontmatter block at the top (pinned, tags, dates) is left out there, and a task line shows as a checkbox (to tick one, use Preview or the source). A line break in the note is a line break there too, so a note written line by line reads line by line; leave a blank line to start a new paragraph.

### Pasting images
Paste an image from the clipboard directly into the editor. It's saved as `attachments/pasted-<timestamp>.png` inside the vault and `![](attachments/…)` is inserted at the cursor. Images render in the preview. The attachment folder name is configurable in Settings.

### Screenshot capture
Press **Ctrl+Shift+S** anywhere — the hotkey is system-wide, the same on a Mac (Control, not ⌘), and works while doc-md sits in the tray. The monitor under your cursor freezes, you drag a region (Esc cancels), and the shot is saved as `attachments/screenshot-<timestamp>.png`:

- If a note is open in the editor, `![](attachments/…)` is inserted at the cursor.
- Otherwise (window hidden, nothing open, kanban board showing), it's appended to today's daily note — capture always succeeds silently, like OneNote's quick notes.

The hotkey is rebindable under Settings → Screenshot; if another app owns the combo, the conflict is shown there with a prompt to pick another. (Windows reserves Win+Shift+S for its own Snipping Tool, so that one can't be used.) Capture can also be triggered from the command palette.

### Transcription notes
Ctrl+K (⌘K on a Mac) → "New transcription note" creates a note with `transcription: true` frontmatter and a `## Transcript` section — or use Ctrl+K → "Transcribe in this note" to add the recorder bar to any existing note (it just adds the same frontmatter flag; delete the flag to remove the bar). Opening any such note shows a recorder bar above the editor:

- **● Listen / ■ Stop** with an elapsed timer and a live partial line while speech is being decoded.
- Independent **Mic** and **System audio** toggles — mic lines are attributed `[me]`, system audio (a video you're watching, the other side of a call) `[audio]`.
- Final lines append to the note as `- **[HH:MM:SS] [me]** text` — plain markdown you can edit like anything else.
- A recording belongs to its note: it goes on when the note is renamed and ends when you open another one. What was said just before the end still gets into the note; Quit waits up to ten seconds for it.

Transcription runs locally via Whisper (whisper.cpp). Pick a model under Settings → Transcription (tiny 75 MB / base 142 MB / small 466 MB); it downloads on first use with a progress bar. Windows note: mic capture requires desktop apps to be allowed microphone access in Windows Privacy settings.

### Kanban boards
Ctrl+K (⌘K on a Mac) → "New kanban board" creates a note like:

```markdown
---
kanban: true
---

## To Do
- [ ] A card

## Done
- [x] Another card
```

Notes with `kanban: true` open as a drag & drop board (columns = `## headings`, cards = `- [ ]` items). Drag cards between columns, double-click to edit, use ◀ ▶ to reorder columns. A card is one line of the note, so line breaks in its text become spaces. If the note changes on another device while you type on a card, the box stays open. Every change writes straight back to the markdown, so boards remain plain text files you can diff, sync, and eventually share with a team (see `docs/COLLABORATION.md`).

### Sticky notes
Click **📌 Stick** in the editor toolbar (or Ctrl+K, ⌘K on a Mac → "Pop out as sticky note") to pop the current note out as a small always-on-top desktop sticky. Stickies use the live-preview editor and auto-save to the same file. Hide one with **—**, remove it with **✕**, or toggle all stickies from the tray menu / command palette. A sticky that cannot save says "not saved" beside its name and asks before it closes. The same note can be open in the main window too: changes to different lines are brought together, and if both changed the same lines, the other version is kept as a copy next to the note. Positions and the sticky set persist across restarts.

### System tray
Closing the main window minimizes it to the system tray instead of quitting (toggle "Close to tray" in Settings). With that setting off, closing it quits doc-md, unless a sticky note is open: then doc-md stays in the tray until the last sticky is closed. Quitting saves everything first, and asks if a note cannot be saved or saving takes long. On a Mac that goes for ⌘Q, the Dock, and signing out or shutting down as well; signing out of Windows does not wait for it yet ([#196](https://github.com/paperhurts/doc-md/issues/196)). The tray menu offers **Show doc-md**, **Toggle sticky notes**, and **Quit**; left-clicking the tray icon restores the window.

### Math
KaTeX math is supported:
- Inline: `$E = mc^2$`
- Block: `$$\int_0^1 x^2 dx$$` on a line of its own, or spread over several lines with `$$` on the first and the last

## Themes

7 built-in themes, switchable via Ctrl+K (⌘K on a Mac) → "Switch theme":

| Theme | Style |
|---|---|
| **Midnight** (default) | Sleek dark with lavender accents |
| **Dark TM** | Neon cyan/magenta dual accent on dark |
| **Editorial** | Stark white, serif typography, minimal color |
| **Cyberpunk** | Neon green terminal with glow + scanlines |
| **Studio** | Warm amber/cream with soft shadows |
| **All-American** | Red, white & blue |
| **Hot Dog Stand** | Windows 3.1 — pure chaos |

Your theme choice is saved and persists across restarts. Sticky notes keep
the theme they were popped out in, so you can build a color-coded desktop.
If a theme's font runs small on your monitor, Ctrl+Scroll (UI zoom) fixes it.

## License

MIT
