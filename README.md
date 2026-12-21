# doc-md

A local-first markdown knowledge management app — an Obsidian alternative built with **Tauri 2** (Rust) and **Svelte 5**.

Notes are stored as **plain markdown files** on disk. No proprietary formats, no cloud lock-in. Targets **Windows, macOS, Linux, and iOS** from a single codebase; Android is planned ([#79](https://github.com/paperhurts/doc-md/issues/79)). An iPhone build runs via a private TestFlight beta, with its own Keep-style phone UI (see [On the phone](#on-the-phone)). Notes sync between your devices through a private GitHub repository that you own (see [Sync between devices](#sync-between-devices); design: [docs/MOBILE.md](docs/MOBILE.md); iPhone build and dev loop: [RELEASING.md → iOS](RELEASING.md#ios-testflight)).

**⬇️ [Download the latest release](https://paperhurts.github.io/doc-md/)** — installers for Windows, macOS, and Linux, with install instructions. (Or browse [raw releases](https://github.com/paperhurts/doc-md/releases).)

## Features

- **Markdown editor** — CodeMirror 6 with syntax highlighting, live preview, and split pane editing
- **Preview-edit mode** — Edit formatted text directly (Obsidian-style live preview): markdown syntax hides, headings/bold/checkboxes render inline, the active line reveals its source while you're editing (the whole note renders when the editor is unfocused). Three view modes — MD / Split / Preview — cycle with Ctrl+Shift+E
- **Image paste** — Paste an image from the clipboard: it's saved to `attachments/` in the vault and a markdown link is inserted; images render in the preview
- **Screenshot capture** — Press **Ctrl+Shift+S** anywhere (even with doc-md in the tray, OneNote-style): the screen freezes, drag a region, and the shot lands in `attachments/` with a link inserted at the cursor — or appended to today's daily note when no note is open. Hotkey rebindable in Settings
- **Transcription notes** — A note with `transcription: true` frontmatter gets a recorder bar: it listens to your mic (`[me]`) and/or system audio (`[audio]` — videos, calls) and appends timestamped transcript lines, transcribed **locally** by Whisper (audio never leaves your machine). The editor follows new lines terminal-style: scroll up to read back and it stops tracking; hit **⤓ Scroll to end** in the bar to catch back up
- **Kanban boards** — Any note with `kanban: true` frontmatter opens as a drag & drop board (`## headings` = columns, `- [ ]` items = cards). Boards stay plain markdown: diffable, syncable, editable as text
- **Sticky notes** — Pop any note out as a small always-on-top desktop sticky (📌 Stick button or command palette). Toggle all stickies from the tray; positions persist across restarts. Each sticky keeps the theme that was active when you popped it out — switch themes between pop-outs to build a color-coded desktop mosaic
- **System tray** — Closing the window minimizes to the tray (setting-gated); tray menu: Show, Toggle sticky notes, Quit
- **Sync between devices** — Connect a vault to a private GitHub repository and it stays in step on every device, by itself. Edits to different lines of the same note merge; edits to the same line keep both versions as two notes. See [Sync between devices](#sync-between-devices)
- **Wiki links** — `[[note-name]]` linking with `[[` autocomplete, Ctrl+Click navigation, and backlinks panel
- **Full-text search** — MiniSearch-powered instant search with highlighted snippets (Ctrl+Shift+F)
- **Graph view** — D3 force-directed visualization with current-note highlighting and folder coloring (Ctrl+Shift+G)
- **Tag system** — `#tag` support with tag browser panel, click to filter notes by tag
- **Math rendering** — KaTeX support for `$inline$` and `$$block$$` LaTeX math
- **File explorer** — Tree view sidebar with create, rename, delete, and live external change detection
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
- **Tauri 2 CLI**: installed via npm (`@tauri-apps/cli`)
- **CMake + LLVM** — required by the local-Whisper transcription feature (whisper.cpp builds via CMake, its Rust bindings via libclang). Windows: `winget install Kitware.CMake LLVM.LLVM`. Not needed if you build with `--no-default-features` (below).

## Setup

```bash
# Clone
git clone https://github.com/paperhurts/doc-md.git
cd doc-md

# Install dependencies
npm install

# Run in development mode
cargo tauri dev

# Build for production
cargo tauri build

# Faster dev builds without the Whisper transcription engine
# (skips the whisper.cpp compile; transcription notes show
# "not available in this build" instead)
cargo tauri dev -- --no-default-features
```

## Testing

```bash
# Frontend unit tests (Vitest)
npm test

# Rust unit tests
cd src-tauri && cargo test --lib
```

Running `npm run dev` and opening http://localhost:5420 in a plain browser starts the app in **mock mode**. Add `?mobile=1` (http://localhost:5420/?mobile=1) to get the phone UI instead of the desktop one; a phone-sized window (390×844) shows it as it looks on an iPhone. In mock mode an in-memory demo vault backs all file operations, so the full UI (including kanban, live preview, and image paste) works without Tauri. Sync works there too, against an in-memory stand-in for GitHub: Settings → Sync accepts any repository name and any made-up token of ten characters or more, and nothing leaves the page. This mode powers the screenshot verification in `.verify/` (git-ignored).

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
│   └── src/
│       ├── lib.rs          # App entry, plugin registration
│       ├── watcher.rs      # File system watcher (desktop only)
│       ├── sync/           # Vault sync host: keychain, GitHub transport, file bytes
│       └── commands/       # Tauri command handlers (file I/O, vault)
├── PLAN.md                 # 10-phase implementation plan
├── PROJECT_STATUS.md       # Current project state
└── docs/TECHNICAL_CONTEXT.md  # Architecture and dev setup details
```

## On the phone

The iPhone app is the same notes in a layout made for a thumb. It keeps your vault in the app's own folder, visible in Files → On My iPhone → doc-md as plain `.md` files.

- **Home** is a grid of note cards, newest first, with pinned notes on top. Each card shows the title, the first lines, checklist items, the first image and the note's labels.
- **Search** by typing in the bar at the top; the grid narrows as you type. Tap a **label chip** to see only that label.
- **Take a note…** (or the **+** button) starts a note and opens the keyboard. The checkbox button next to it starts a checklist. A new note is saved once you type something; an empty one is not kept. New notes go to `inbox/` (Settings → New notes go to).
- **In a note:** the field at the top is the title, and it is the note's file name. A note you leave untitled is named by date and time. The toolbar above the keyboard adds checklist items, bullets, headings, bold, italic, `[[` note links, `#` labels, undo and redo.
- **Pin, archive, labels, delete:** the pin and ⋮ buttons in a note, or press and hold a card on the home grid. These are stored in the note's frontmatter (`pinned: true`, `archived: true`, `tags: [a, b]`), so the desktop app sees them too. The phone hides that block while you edit.
- **Menu (☰):** Notes, Archive, your labels, your folders, **Sync now** (once the phone is connected), and Settings (theme, text size, autocorrect, where new notes go, sync).
- The app reopens the note you were in if iOS reloads it in the background.

Not on the phone yet: photos from the camera, following a `[[link]]` by tapping it, graph view, kanban boards as boards (they open as text), and transcription.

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
- Not synced: hidden files and folders (names starting with a dot), `node_modules`, `target`, symlinks, files over 50 MB, files more than 20 folders deep, files another program is holding at that moment, and names a device cannot hold (on Windows: `: ? * < > | "`). They are left alone on both sides; Settings → Sync lists them.
- If the repository is deleted, renamed or emptied, or the token loses its access, sync stops with "Needs attention" and changes nothing on the device. Disconnect and connect again to carry on; that never deletes anything.
- **Disconnect** (Settings → Sync) removes the token from that device. Notes stay where they are, on the device and in the repository. To cut a device off from elsewhere, revoke its token on github.com.
- Don't also commit to the synced folder by hand with git. Cloning the repository somewhere else to browse its history is fine.
- Each computer vault has its own connection; the phone has one vault.

## Keyboard Shortcuts

**On macOS, press ⌘ wherever this table says Ctrl** (⌘K, ⌘D, ⌘Shift+F, and so on). Settings → Keyboard Shortcuts shows the keys for the computer you are on.

- Ctrl also works on a Mac for the app's own shortcuts: command palette, settings, save, daily note, search, graph, view mode and zoom.
- Formatting and following a wikilink need ⌘ on a Mac. Ctrl+B, Ctrl+E and the like keep their usual Mac meaning there (move the cursor), and Ctrl+Click is a right-click.
- Two keys are the same on every platform: the system-wide screenshot hotkey is **Ctrl+Shift+S**, and zooming with the scroll wheel is **Ctrl+Scroll**.

| Shortcut (Windows / Linux) | Action |
|---|---|
| Ctrl+K | Command palette — quick access to all commands |
| Ctrl+, | Settings panel |
| Ctrl+S | Save current file |
| Ctrl+D | Open today's daily note |
| Ctrl+Shift+F | Search all notes |
| Ctrl+Shift+G | Graph view |
| Ctrl+B | Bold selected text |
| Ctrl+I | Italic selected text |
| Ctrl+E | Inline code |
| Ctrl+Shift+S | Strikethrough |
| Ctrl+Shift+H | Cycle heading (H1→H2→H3→none) |
| Ctrl+Shift+W | Wrap in wikilink |
| Ctrl+Click | Navigate to `[[wikilink]]` target in editor |
| Ctrl+Shift+E | Cycle view mode (MD source → Split → Preview-edit) |
| Ctrl+= / Ctrl+- | Zoom the UI in / out (also Ctrl+Scroll; browser-style, persisted) |
| Ctrl+0 | Reset UI zoom to 100% |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo your edits in the current note |
| Escape | Close the command palette, search, Settings, the graph or a dialog; cancel a rename |
| Enter / Escape in a dialog | OK / Cancel |

The command palette, search, Settings, the graph and dialogs take the keyboard while they are open, so nothing you type reaches the note behind them. When one closes, the cursor is back where it was in the note; after opening a note from the palette, search or the graph, it is in that note.

Undo belongs to the note you are in: it never reaches into another tab, and its history starts fresh each time you switch to a tab. Changes that did not come from your typing (another program changing the file, transcript lines) are not undone.

## Writing Notes

### Wiki Links
Link between notes with `[[note-name]]` or `[[note-name|display text]]`. Type `[[` in the editor to get autocomplete suggestions. Click a link in the preview pane or Ctrl+Click in the editor to navigate.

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
The graph (Ctrl+Shift+G) visualizes connections between notes:
- **Active note**: highlighted in a distinct color with larger size
- **Connected notes**: full opacity (notes that link to/from the active note)
- **Unconnected notes**: faded to 25% opacity
- Click any node to open that note. Scroll to zoom, drag to rearrange.

### Daily Notes
Press Ctrl+D to open today's note (`daily/YYYY-MM-DD.md`). If it doesn't exist, it's created from a template. The `daily/` folder is created automatically. "Today" is the date on your computer's clock, in your own time zone.

### Templates
Create `.md` files in a `_templates/` folder in your vault. Use template variables:
- `{{date}}` — today's date (YYYY-MM-DD)
- `{{title}}` — the note's name
- `{{time}}` — current time (HH:MM)
- `{{datetime}}` — date and time together (YYYY-MM-DD HH:MM)
- `{{year}}`, `{{month}}`, `{{day}}` — the parts of today's date (`2026`, `12`, `09`)

Dates and times are in your local time zone.

Use Ctrl+K → "New from template" to create a note from a template.

### View modes & preview editing
Every note has three view modes (toolbar buttons or Ctrl+Shift+E): **MD** (raw source), **Split** (source + rendered preview), and **Preview** — a live-preview editing surface where markdown syntax is hidden and text renders formatted (headings, bold/italic, checkboxes you can click, bullets, quotes, images, shaded code blocks). Move the cursor onto a line to reveal and edit its raw syntax; when the editor loses focus the whole note renders. Selecting text pops up the formatting toolbar in every mode.

### Pasting images
Paste an image from the clipboard directly into the editor. It's saved as `attachments/pasted-<timestamp>.png` inside the vault and `![](attachments/…)` is inserted at the cursor. Images render in the preview. The attachment folder name is configurable in Settings.

### Screenshot capture
Press **Ctrl+Shift+S** anywhere — the hotkey is system-wide and works while doc-md sits in the tray. The monitor under your cursor freezes, you drag a region (Esc cancels), and the shot is saved as `attachments/screenshot-<timestamp>.png`:

- If a note is open in the editor, `![](attachments/…)` is inserted at the cursor.
- Otherwise (window hidden, nothing open, kanban board showing), it's appended to today's daily note — capture always succeeds silently, like OneNote's quick notes.

The hotkey is rebindable under Settings → Screenshot; if another app owns the combo, the conflict is shown there with a prompt to pick another. (Windows reserves Win+Shift+S for its own Snipping Tool, so that one can't be used.) Capture can also be triggered from the command palette.

### Transcription notes
Ctrl+K → "New transcription note" creates a note with `transcription: true` frontmatter and a `## Transcript` section — or use Ctrl+K → "Transcribe in this note" to add the recorder bar to any existing note (it just adds the same frontmatter flag; delete the flag to remove the bar). Opening any such note shows a recorder bar above the editor:

- **● Listen / ■ Stop** with an elapsed timer and a live partial line while speech is being decoded.
- Independent **Mic** and **System audio** toggles — mic lines are attributed `[me]`, system audio (a video you're watching, the other side of a call) `[audio]`.
- Final lines append to the note as `- **[HH:MM:SS] [me]** text` — plain markdown you can edit like anything else.

Transcription runs locally via Whisper (whisper.cpp). Pick a model under Settings → Transcription (tiny 75 MB / base 142 MB / small 466 MB); it downloads on first use with a progress bar. Windows note: mic capture requires desktop apps to be allowed microphone access in Windows Privacy settings.

### Kanban boards
Ctrl+K → "New kanban board" creates a note like:

```markdown
---
kanban: true
---

## To Do
- [ ] A card

## Done
- [x] Another card
```

Notes with `kanban: true` open as a drag & drop board (columns = `## headings`, cards = `- [ ]` items). Drag cards between columns, double-click to edit, use ◀ ▶ to reorder columns — every change writes straight back to the markdown, so boards remain plain text files you can diff, sync, and eventually share with a team (see `docs/COLLABORATION.md`).

### Sticky notes
Click **📌 Stick** in the editor toolbar (or Ctrl+K → "Pop out as sticky note") to pop the current note out as a small always-on-top desktop sticky. Stickies use the live-preview editor and auto-save to the same file. Hide one with **—**, remove it with **✕**, or toggle all stickies from the tray menu / command palette. Positions and the sticky set persist across restarts.

### System tray
Closing the main window minimizes it to the system tray instead of quitting (toggle "Close to tray" in Settings). The tray menu offers **Show doc-md**, **Toggle sticky notes**, and **Quit**; left-clicking the tray icon restores the window.

### Math
KaTeX math is supported:
- Inline: `$E = mc^2$`
- Block: `$$\int_0^1 x^2 dx$$` (on its own lines)

## Themes

7 built-in themes, switchable via Ctrl+K → "Switch theme":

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
