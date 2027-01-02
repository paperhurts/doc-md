# doc-md: Obsidian Replacement App — Implementation Plan

## Overview

A full-featured, local-first markdown knowledge management app built with **Tauri 2** (Rust desktop shell) and a **Svelte 5** web frontend. Notes are stored as plain markdown files on disk. All indexing, search, and parsing runs in the frontend TypeScript layer.

**Target platforms**: Windows, macOS, Linux, iOS (via Tauri 2); Android is planned (#79). Mobile design: `docs/MOBILE.md` (Phase 13).

---

## Architecture

```
┌──────────────────────────────────────────┐
│            Tauri Shell (Rust)             │
│  ┌─────────────────┐  ┌───────────────┐  │
│  │ Svelte Frontend  │  │ Rust Commands │  │
│  │ ───────────────  │  │ ──────────── │  │
│  │ • Editor (CM6)   │  │ • File I/O    │  │
│  │ • File Explorer  │  │ • FS Watcher  │  │
│  │ • Graph View     │  │ • Window Mgmt │  │
│  │ • Search Index   │  │ • Vault Mgmt  │  │
│  │ • Link Index     │  │               │  │
│  │ • Tag Index      │  │               │  │
│  │ • Command Palette│  │               │  │
│  │ • Backlinks      │  │               │  │
│  └─────────────────┘  └───────────────┘  │
│          Tauri IPC (invoke/emit)          │
└──────────────────────────────────────────┘
```

### Communication Flow
- **Frontend ↔ Rust**: Tauri's built-in IPC (`invoke` / `emit`)
- **File watching**: Rust's `notify` crate watches the vault directory and pushes change events to the frontend
- **All indexing/search/parsing**: Runs in the frontend JS layer (no backend processing)

### Key Design Decisions

1. **No Python sidecar**: All logic runs in the frontend TypeScript layer. This enables iOS/Android support since mobile platforms cannot spawn child processes.
2. **Plain files on disk**: No database for note storage. The frontend builds in-memory indexes on vault open and keeps them updated via file change events.
3. **MiniSearch for full-text search**: Lightweight (~7KB) client-side search library replacing Whoosh.
4. **CodeMirror 6 for editing**: Best-in-class extensible editor.
5. **Svelte 5 for UI**: Lightweight, fast, compiles to minimal JS.
6. **Tauri 2 for cross-platform**: Single codebase for desktop and mobile.

---

## Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Desktop/Mobile shell | Tauri 2.x (Rust) | Window management, native OS integration, file I/O |
| Frontend | Svelte 5 + TypeScript | UI framework |
| Editor | CodeMirror 6 | Markdown editing with syntax highlighting |
| Markdown preview | markdown-it | Rendering markdown to HTML with plugin support |
| Full-text search | MiniSearch | Client-side search indexing |
| Graph visualization | D3.js | Interactive knowledge graph |
| Styling | Tailwind CSS 4 | Utility-first CSS framework |
| Math rendering | KaTeX | LaTeX math in notes |

---

## Directory Structure

```
doc-md/
├── src-tauri/                  # Rust/Tauri backend
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── src/
│   │   ├── main.rs             # Tauri app entry
│   │   ├── lib.rs              # Plugin setup, command registration
│   │   ├── commands/           # Tauri command handlers
│   │   │   ├── mod.rs
│   │   │   ├── files.rs        # File read/write/list/delete (vault-scoped)
│   │   │   └── vault.rs        # Vault open/switch/persist
│   │   ├── deleted.rs          # Recently deleted (#174): put, list, restore, remove, expire
│   │   ├── copy_tree.rs        # Copy and compare files and folders, for a vault on another drive (#174)
│   │   └── watcher.rs          # FS watcher (notify crate)
│   └── capabilities/
│       └── default.json        # Tauri permissions
│
├── src/                        # Svelte frontend
│   ├── App.svelte              # Desktop shell (3 panes)
│   ├── MobileApp.svelte        # Phone shell (home grid + one note), see docs/MOBILE.md
│   ├── main.ts                 # Entry point; picks the shell by platform
│   ├── app.css                 # Global styles + theme variables
│   ├── lib/
│   │   ├── components/
│   │   │   ├── Editor.svelte           # CodeMirror wrapper
│   │   │   ├── EditorPane.svelte       # Editor + preview split
│   │   │   ├── MarkdownPreview.svelte  # Live preview pane
│   │   │   ├── FileExplorer.svelte     # Vault sidebar + tree
│   │   │   ├── FileTreeNode.svelte     # Recursive tree node
│   │   │   ├── FileTreeMenu.svelte     # Its right-click menu, for one item or the selection (#174)
│   │   │   ├── MoveDialog.svelte       # "Move to…": choose a folder (#174)
│   │   │   ├── RecentlyDeleted.svelte  # What was deleted in the last 30 days (#174)
│   │   │   ├── GraphView.svelte        # D3 knowledge graph
│   │   │   ├── BacklinksPanel.svelte   # Incoming links panel
│   │   │   ├── TagsPanel.svelte        # Tag browser
│   │   │   ├── TabBar.svelte           # Open file tabs
│   │   │   └── SearchModal.svelte      # Full-text search UI
│   │   ├── mobile/             # Phone screens: MobileHome, MobileNote, NoteCard,
│   │   │                       #   SelectionBar, Drawer, BottomSheet, LabelsSheet,
│   │   │                       #   KeyboardToolbar, MobileDeleted, MobileSettings
│   │   ├── services/
│   │   │   ├── tauri.ts        # Tauri IPC wrappers (file I/O only)
│   │   │   ├── parser.ts       # Markdown link/tag/frontmatter extraction
│   │   │   ├── indexer.ts      # LinkIndex (backlinks, tags, graph)
│   │   │   └── search.ts       # MiniSearch full-text search
│   │   ├── stores/
│   │   │   └── vault.svelte.ts # Vault state (open files, tree, index)
│   │   ├── editor/
│   │   │   ├── setup.ts        # CodeMirror extensions
│   │   │   ├── markdown.ts     # markdown-it plugins (wikilinks, tasks)
│   │   │   ├── wikilink.ts     # CodeMirror wikilink/tag highlighting
│   │   │   └── theme.ts        # CodeMirror theme
│   │   └── types/
│   │       └── index.ts        # TypeScript type definitions
│   └── styles/
│       └── themes/             # Light/dark theme definitions
│
├── package.json                # Frontend dependencies
├── svelte.config.js
├── vite.config.ts
├── PLAN.md                     # This file
├── PROJECT_STATUS.md           # Current state tracker
├── CLAUDE.md                   # AI assistant behavioral rules
└── tasks/                      # Session tracking
    ├── todo.md                 # Current session scratchpad
    ├── lessons.md              # Persistent learnings
    └── user.md                 # Handoff testing instructions
```

---

## Implementation Phases

### Phase 1: Project Scaffolding & Core Shell — COMPLETE
1. Initialize Tauri 2 project with Svelte 5 + TypeScript
2. Set up IPC between frontend and Rust
3. Verify end-to-end communication

### Phase 2: File Management & Vault — COMPLETE
4. Vault management (open, switch, persist last vault) ✅
5. File explorer (tree view, create/rename/delete, file icons) ✅
6. File system watcher (live external change detection) ✅

### Phase 3: Markdown Editor — COMPLETE
7. CodeMirror 6 integration (markdown highlighting, wikilink syntax, auto-save) ✅
8. Live preview (wikilinks, tags, task lists, code blocks, tables, KaTeX math) ✅
9. Tab system (multi-file, dirty indicator) ✅

### Phase 4: Wiki Links & Backlinks — COMPLETE
10. Link extraction (wikilinks, aliases) ✅
11. Link navigation (click in preview, Ctrl+Click in editor, `[[` autocomplete) ✅
12. Backlinks panel (context paragraphs, click to navigate) ✅

### Phase 5: Search, Tags & Frontmatter — COMPLETE
13. Full-text search (MiniSearch, Ctrl+Shift+F, snippets) ✅
14. YAML frontmatter parsing ✅
15. Tag system (body + frontmatter parsing, tags panel, click to filter) ✅

### Phase 6: Graph View — COMPLETE
16. Graph data computation ✅
17. D3 force-directed graph (zoom, pan, drag, click to open, current note highlight, folder coloring) ✅

### Phase 7: Daily Notes & Templates — COMPLETE
18. Daily notes (Ctrl+D, daily/ folder, YYYY-MM-DD.md, template on create) ✅
19. Templates (_templates/ folder, {{date}}/{{title}}/{{time}} variables, new from template) ✅

### Phase 8: Command Palette — COMPLETE
20. Command palette (Ctrl+K, fuzzy search commands/files/templates, keyboard navigation) ✅
    - **Remaining**: split panes (deprioritized)

### Phase 9: Polish & Settings — COMPLETE
21. 5 themes: Midnight (default), Dark TM, Editorial, Cyberpunk, Studio ✅
22. Settings panel (Ctrl+,): font sizes, tab size, auto-save, folders, shortcuts ✅
23. Keyboard shortcuts reference in settings ✅

### Phase 10: Plugin System — NOT STARTED
24. Plugin architecture (JS plugins in `.doc-md/plugins/`)
25. Plugin manager UI

### Phase 11: Desktop & Boards Wave (July 2026) — COMPLETE (shipped in v0.2.0)
26. Test infrastructure: Vitest + browser mock backend (#35) ✅ — prerequisite for 27–31 test coverage
27. Preview-edit view mode: CM6 live preview, 3 view modes (#36) ✅
28. Clipboard image paste + asset-protocol rendering (#39) ✅ — depends on 26 (mock binary FS)
29. Kanban boards, markdown-backed (#40) ✅ — data model designed for Phase 12
30. System tray + close-to-tray (#37) ✅
31. Desktop sticky notes via multi-window (#38) ✅ — depends on 30 (tray toggle entry)

### Phase 12: Team Sharing — NOT STARTED
32. Git/GitHub vault sync (#21) — **pulled forward into Phase 13 as M3** and built there (GitHub API sync engine, see docs/MOBILE.md)
33. Conflict surfacing UI — v1 shipped with #21: conflict copies, a notice, and a list in Settings → Sync. A side-by-side "this one / the other" screen is #113
34. Attribution via git history

### Phase 13: Mobile — iOS first, replace Google Keep (#71) — MVP DONE 2026-12-22 (M1 2026-12-10; M2 2026-12-11; M3 2026-12-12; M4 2026-12-21; M5 and M6 2026-12-22); post-MVP open
Design + rationale: `docs/MOBILE.md`. Tauri 2 iOS reusing the Svelte frontend; CI-built on macOS runners and shipped via TestFlight; dev loop (`tauri ios dev` + Safari Web Inspector) on Sid's M1 MacBook Air. Notes sync to the private `paperhurts/dm-notes` repo.

**MVP**
35. M1 iOS foundation (#72): **DONE 2026-12-10** (PRs #85, #87). cfg(desktop) gating, phone vault (the app's Documents folder), `tauri.ios.conf.json` (`com.paperhurts.docmd`), `gen/apple`, Tauri 2.13 + UIScene, `ios.yml` → TestFlight on Xcode 27. Windows re-test split out as #88
36. M2 Mobile shell (#73): **DONE 2026-12-11** (built 2026-12-09; passed the simulator check and Sid's iPhone test). Keep-style home grid, full-screen live-preview editor, keyboard toolbar, drawer, long-press sheet, phone settings with a debug log. Photo buttons moved to 39 (M5). What was built and why it differs from the spec: `docs/MOBILE.md` → "As built"
    - 36a. Reopen open notes after a reload or restart (#84): **DONE with 36.** Desktop tabs + the phone's open note, stored vault-relative in localStorage
    - 36b. Follow-ups filed from 36: #91 desktop undo after a tab switch overwrites the note (fixed, PR #99), #98 Return in lists adds a blank line with autocorrect on and a hardware keyboard (fine with the on-screen keyboard), #92 wikilink taps + backlinks on the phone, #93 atomic note writes (the phone's part is done, with #174; the computer's is open), #94 one frontmatter detector
    - 36c. #165, the phone's home grid showed bare cards (a title or "Empty note") on opening, until the notes had been read: **done 2026-12-22**: Sid's look on her phone passed, merged as pull request #169, #165 closed. The grid now waits for the first index build (`vaultStore.indexed`) and says "Opening your notes…". Depends on nothing. Follow-up filed: #168 measure the first read on the phone, and make it faster if it is long (depends on nothing; #112 touches the same screen).
    - 36d. #168, the wait on "Opening your notes…": **DONE 2026-12-23, merged as pull request #176; Sid's check on her phone passed.** Measured from her phone's debug log: about 0.7 to 1.2 s before, 458 and 430 ms after (a debug build), 473 ms in a release build (one start). The index read one note per backend call; it now reads up to 200 per call (`read_files`). Depends on nothing. If the time after is still noticeable, the next step is keeping the cards' data between starts (option 3 in #168).
37. M3 Sync via private GitHub repo (#21): **DONE 2026-12-12** (PR #119). Passed on the Mac and on Sid's iPhone; still to check: the put-away fix on a TestFlight build, and Windows (#88). Pure-TS sync core (`src/lib/sync/`: three-way plan, line merge, conflict copies, edit times in commit messages) tested against a fake GitHub; Rust host (`src-tauri/src/sync/`: token in the OS keychain, GitHub calls checked for shape, content and order, guarded atomic writes); phone and desktop screens, automatic on both. As built: `docs/MOBILE.md` → "Sync engine"
    - 37b. #158, a keychain read that fails once showed the empty Connect form until restart: **done 2026-12-22**: Sid's check in the real app passed, merged as pull request #167. Follow-up from the check: #166 (a development build is a new app to the macOS keychain after every rebuild; depends on nothing). Depends on nothing; #118 (replace a token without disconnecting) and #114 (device-flow sign-in) touch the same screens and come after it. Follow-ups filed: #161 the phone's menu shows nothing while the keychain is unread, #162 plain words and a check on Windows and Linux
    - 37c. From the review of the connect and disconnect code (2026-12-24, before pull request #183): #188 another folder at a synced vault's path empties the repository: built 2027-01-02 on `issue-188-folder-replaced`, on Sid's decision (ask when half or more of the files are missing, or more than 100), with #292 (sync stopped while it brings notes back). Next after it: #293 an older copy of the vault in its place (same files, builds on it), then #294 error texts that are hard to read in three themes (`app.css`, depends on nothing), #295 a settled conflict whose text can disappear (`engine.ts`, after #188, first of the three because a text is lost), #296 a renamed note that is not noticed because size and time are those of the deleted one (uses the journal of #188), #297 the file list after the vault's folder was replaced (`watcher.rs`, `refreshTree`; on its own, best after #188, whose question is what the list stands beside). #186 the record of the yes belongs with the connection (before #118 and #114, which both change how a connection is made): built 2026-12-24, #187 what is said about a token that stayed (after #186): built with it, #185 one running copy on the desktop (on its own; #178 can use the same plugin's callback, which is handed the second start's arguments): built 2026-12-24. Its review found two older ones, built the same day: #190 the main window cannot always be brought back (with #185), #189 opening a second vault while the first is loading mixes the two (before #186's last part, which waits for the vault to be ready). A second review found six more, filed as #191 to #196: #191 text lost when a vault is switched, a tab closed or doc-md ended (with #190, whose first fix was replaced), #192 changes missed while a vault opens and #193 a vault that cannot be listed (both in the same function as #191 and #189), #194 deleted notes in the links, #195 the yes after a reinstall (completes #186): built the same day. A third found gaps in #191's fix and four older ones, #197 to #200 (a note closed and opened again, an unreadable daily note, the sticky note's merge, a synced folder that becomes a link), and #201 came up on the way: built the same day too. The review of those found ten more, #202 to #211, built the same day: #202 a colon in a name, with #210 very long names; #203 saving over somebody else's text, with #204 and #211; #205 and #208 renaming and deleting, #206 the daily note's folder, #207 reading the vault again (all in the store); #209 iCloud's stand-ins (follows #200). #196, Cmd+Q and signing out, needs the Mac and comes after them. The reviews of those found eighteen, #212 to #229 (saving, paths and links, the board, recordings, search, and that nothing checked the `.svelte` files), and the reviews of these twenty-seven more, #230 to #239 and #241 to #257 (a rename of only the capitals, with the older #184; folders that move while sync looks; what is typed or said at the very end); all built the same day, with the older #104 and #154. #185 to #187, #189 to #195, #197 to #239 (but #188 and #196) and #241 to #257 are pull request #260, with #258 (redo with Ctrl+Shift+Z on Windows) and #259 (the README's keys for a Mac); merged 2026-12-24. From checking its installer the same day: #262 to #264 and #270 built on `issue-262-after-the-update` with the docs of #265 and #266 (pull request #267, merged 2026-12-24); #261, the themes' fonts never load in the built app, needs Sid's choice before #57 (font size per theme) makes sense. #174 (select several notes, branch `issue-174-select-several`) changes some of the same files and has it merged in; its delete asks the store whether a new note is empty (`isNothing`), because a title counts now (#213).
    - 37a. Follow-ups filed from 37: #111 rename on one device + edit on another gives two notes, #112 pull-to-refresh on the phone, #113 side-by-side conflict screen, #114 GitHub device-flow sign-in, #115 sticky windows can save over a pulled change; Windows test added to #88, Android keystore noted on #79
38. M4 Google Keep import from Takeout (#74): **DONE 2026-12-21, merged as PR #142** (built 2026-12-12; Sid's own export imported, synced, and on her phone; her test passed). Pure-TS converter and run (`src/lib/services/keepImport.ts`, `keepImportRun.ts`), Rust host that reads only the folder chosen in the system dialog and only creates files (`src-tauri/src/keep_import.rs`), desktop command "Import from Google Keep…" with a preview and a report. Notes keep their Keep edit time as the file time, which 37 carries to the phone
    - 38a. Follow-ups filed from 38: #124 the split preview joins single line breaks (Sid: turn it on; **done 2026-12-12** on `issue-126-preview-fixes`), #125 Keep's rich formatting comes over as plain text, #126 the split preview shows `[ ]` next to each checkbox, #127 the split preview shows frontmatter as a heading (126 and 127 are on `main`, found while checking the import; both **fixed 2026-12-12** on `issue-126-preview-fixes`, stacked on 38's branch, waiting for the same test); #128 warn when the export sits inside the vault; #137 Cmd+Shift+F on macOS; #138 a vault inside a cloud-synced folder; #140 deleting a note leaves its pictures behind
39. M5 Photos from camera/library (#75): **DONE 2026-12-22, merged as PR #159.** Tests, a real-browser check, the iOS 27.2 simulator and Sid's iPhone test passed. A 📷 button on the keyboard toolbar (into the open note) and on the home bar (into a new note); every picture becomes a JPEG of at most 2048 px without metadata; pictures pasted on the phone get the same treatment. No Rust change. As built: `docs/MOBILE.md` → "Photos"
    - 39a. Follow-ups filed from 39: #153 desktop paste keeps a picture's metadata, #154 desktop paste and screenshots spell the attachment folder as typed in Settings, #155 a picture's line is taller than the picture in live preview, #156 several photos at once, #157 full-screen view on tap
40. M6 iOS Share Extension (#76): **DONE 2026-12-22, merged as pull request #172.** The iOS simulator pass, Sid's iPhone test and the TestFlight workflow on the branch passed (both programs built, store-signed and uploaded as build 0.3.0.9; a share from that build works on her phone). Depends on 35 (committed gen/apple, signing). A Swift extension target (`src-tauri/ios-share/`, defined in `gen/apple/project.yml`) writes each share into an App Group container; Rust serves that folder (`src-tauri/src/share_inbox.rs`, no Swift plugin); a pure-TS run (`src/lib/services/shareInbox.ts`) turns each item into a note, pictures through M5's rule, create-only, the item removed last. Tests in TypeScript, Rust and Swift; an independent review before any device. As built: `docs/MOBILE.md` → "Share into doc-md"
    - 40a. Follow-ups filed from 40: #163 a pasted or shared GIF keeps its comment and XMP blocks, #164 a share reaches the other devices only once the app has been opened (decided by Sid 2026-12-23: the share card says "Syncs when you open doc-md", nothing more; done 2026-12-23, pull request #177; the other options and their costs stay written down on the issue), #170 nothing says a shared note is on its way (40b), #173 (idea) share a web page with its text and pictures, not only its link
    - 40c. #271, text shared from Gemini stood in the note twice (found by Sid 2026-12-25): **done 2026-12-26**, merged on Sid's word as pull request #272; her test on the phone passed (TestFlight build 0.3.0.14). Depends on nothing
    - 40b. #170, nothing says a shared note is on its way: **DONE 2026-12-23, merged as pull request #175, after #168; Sid's test on her iPhone passed.** The home screen says "Adding 1 shared item…" from the moment the app sees a share until its note is on the grid, also while it says "Opening your notes…". The wait was measured from the phone's debug log first: the share's own part is short, the larger part of a start is the first read of the notes (#168), so the order of the work stayed as reviewed. The debug log now carries the times. The card's slow first appearance is not in our code; the README says what to do. As built: `docs/MOBILE.md` → "While shares are on their way"

**Post-MVP**
41. Home-screen widget (#77) — depends on 40 (App Group plumbing)
42. Reminders via local notifications (#78)
43. Android build + share intent (#79) — reuses 36–39; APK sideload via CI
44. Secret notes (#136): notes marked secret stay out of the GitHub sync and are backed up to a server the user runs. An idea to brainstorm, not designed. Depends on 37 (sync). Could ship in two parts: "leave out of sync" (small), "own-server backup" (large)
45. Select several notes at once to delete, archive, pin or label them (#174): phone home grid and the file tree. Depends on 36 (home grid, press and hold). Related: #140 (pictures a deleted note leaves behind). Asked for by Sid while tidying up after the Keep import. **Part 1, the phone: done 2026-12-26**, merged as pull request #269. Part 2, the computer (file list, moving, Recently deleted for files and folders): built 2026-12-26 on `issue-174-select-files-on-the-computer`, tested on the Mac and on Windows; **done 2026-12-28**, merged on Sid's word as pull request #279
46. Sync: a folder renamed only in its capitals never arrives on a Mac (#184). Older bug, found by the review of #174; depends on 37 (sync)
47. Phone: in a search, notes that match equally well change places after a label or pin change (#268). Small; depends on 45
48. Phone: the Labels sheet shows matching labels while you type (#273). Small; depends on 45 (merged). **Done 2026-12-26**, Sid's test passed, merged as pull request #274
49. The downloads page and the docs name the page's new address, paperhurts.dev/doc-md (#277). Small; depends on nothing. **Done 2026-12-26**, merged on Sid's word as pull request #278
50. Renaming could replace a file that appears at the very same moment (#275). Small and rare; found by the review of 45, the rename part is older. Depends on 45, part 2 (the same function for moving folders)
51. Mac: no autocorrect where one types to find something (#276). Small; found in the test of 45 on the Mac, fixed on its branch
52. Desktop: the window stays empty and frozen while the drive with the notes is busy at the start (#280). Found by the Windows pass of 45, older than it. Depends on nothing. **Done 2026-12-28**, Sid's test passed, merged as pull request #283
53. Tests: `cargo test` leaves its folders in the temp folder (#281). Small; depends on nothing. **Done 2026-12-28**, merged as pull request #284
54. Windows: pictures stored with the notes never show (#282). Small; depends on nothing. **Done 2026-12-28**, Sid's test passed, merged as pull request #285
55. Windows: a build without compiler warnings (#286). Small; depends on nothing. **Done 2026-12-28**, merged as pull request #287
56. Desktop: ⌘Q on a Mac, and signing out, save what was typed last (#196). Depends on #191 (merged). In two parts:
    - 56a. The Mac: built and tried in the real app 2027-01-01 on `issue-196-save-before-quitting`; Sid's test passed the same day; merged on her word as pull request #290 (2027-01-02)
    - 56b. Signing out of Windows (`WM_QUERYENDSESSION`): open, needs a session on the PC. Depends on 56a (the same change in `quit.rs`). The steps are on the issue
    - 56c. Found on the way, both small and older than 56: #288 the question stays on the screen after doc-md has ended by itself (Mac), #289 a page can stay locked when two things happen in the same millisecond. Depend on 56a (the same file)

```
35 M1 foundation ──┬──► 39 M5 photos
                   ├──► 40 M6 share ──► 41 widget
                   └──► on-device test of 36, 37
36 M2 shell ───────────► 39
37 M3 sync  ◄── 38 M4 import (needs sync to reach phone)
36+37+38+39 ──► 43 Android
```

---

## Dependencies

### Rust (Cargo.toml)
- `tauri` 2.x — desktop/mobile framework
- `tauri-plugin-dialog` — native file picker
- `notify` 7 — file system watcher
- `serde` / `serde_json` — serialization
- `tokio` — async runtime

### Frontend (package.json)
- `@tauri-apps/api` — Tauri IPC
- `@tauri-apps/plugin-dialog` — dialog API
- `svelte` 5.x — UI framework
- `@codemirror/*` — editor (view, state, lang-markdown, commands, search, autocomplete)
- `markdown-it` — markdown rendering
- `minisearch` — full-text search (~7KB)
- `d3` — graph visualization
- `tailwindcss` 4 — styling
- `katex` — math rendering
