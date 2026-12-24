# Technical Context

## Environment Setup

### Prerequisites
- **Node.js** 18+ (for frontend build)
- **Rust** (stable toolchain, for Tauri backend)
- **Tauri CLI**: `npx tauri …` or `npm run tauri …` (the `@tauri-apps/cli` devDependency). Use these and not a globally installed `cargo tauri`: that one is whatever version was installed on the machine (the Windows PC still had 2.10.1 after the project moved to 2.13.0, #134), and the CLI is also the bundler

### Development
```bash
npx tauri dev            # Full app with hot reload
npm run dev              # Frontend only (no Tauri shell)
npm run build            # Frontend production build
cargo build              # Rust backend only (from src-tauri/)
```

**Type-checking the macOS code on another system.** CI builds no Mac app outside a release, so an error in `cfg(target_os = "macos")` code would only show then. `cargo check` finds it without a Mac: `rustup target add aarch64-apple-darwin`, then from `src-tauri/` `cargo check --target aarch64-apple-darwin --no-default-features --lib`. Some crates call a C compiler for that target; since nothing is linked, any program that does nothing and ends with success will do (`CC_aarch64_apple_darwin`, `AR_aarch64_apple_darwin`, and `SDKROOT` set to any folder). It checks types, not behaviour.

### One running copy
On a computer a second start of doc-md ends at once and brings the running window forward, out of the tray if need be (`tauri-plugin-single-instance`, the first plugin in `run()`, `src-tauri/src/lib.rs`; #185). "The same app" goes by the identifier, in every build, so:
- **`npx tauri dev` while the installed doc-md is running** (the tray counts) shows the installed app's window and ends. Quit that one first: tray icon → **Quit doc-md**.
- **To run both side by side,** give the development build an identifier of its own: `npx tauri dev --config '{"identifier":"com.docmd.app.try"}'`. It then has its own settings, its own vault choice and its own sync files, and its own tokens too: the keychain service is `doc-md sync (com.docmd.app.try)` instead of `doc-md sync` (`service_for` in `src-tauri/src/sync/credentials.rs`). It cannot find the installed app's token, so it cannot sync a vault nobody connected in it. Pointing both at the same vault folder is still two programs writing the same notes. The folders it makes stay until somebody deletes them (on Windows `%LOCALAPPDATA%\com.docmd.app.try`, and the same name under `%APPDATA%` once a vault is chosen).
- **Renaming the service `doc-md sync`, or a shipped identifier, would lose every token that is stored;** a test compares both with `tauri.conf.json` and `tauri.ios.conf.json`.
- **The main window is never built a second time.** Its page is where sync, the tray's sticky toggle, screenshots and transcription are looked after, so it exists as long as doc-md runs, if only hidden. A first fix for #190 rebuilt a closed window instead, and got two of them when a second start came while the first was still starting. The callback can be called before the setup hook has run: state it needs is managed on the builder, not in `setup`.
- **On a Mac** the Dock, Finder and Spotlight start no second copy; macOS tells the running one (`RunEvent::Reopen`), which does the same.
- Tried on Windows, also with three starts at once at seven different distances. The macOS part is only type-checked, and Linux uses the same plugin; neither has been tried yet.

### How doc-md ends
Everything typed in the last second is still in the pages (the main window's and each sticky note's), so nothing calls `app.exit` directly; `src-tauri/src/quit.rs` does it (#190, #191):
- **Quit in the tray menu** emits `quitting`. Every window saves and answers with `ready_to_quit` and the names of the notes it could not save (`answerQuit` in `src/lib/services/appWindow.ts`). With the last answer doc-md ends, or asks if something could not be saved. If a window has not answered after ten seconds, the person is asked as well, never decided for: it may hang, or be saving to a slow drive. Answers still count while that question is on the screen, so doc-md ends by itself when the last one says that all is saved. One attempt at a time (`Attempt`): a second click on Quit joins it, and "Go back", or anything else that shows the main window, drops it and emits `staying`. **From the question to `staying`, a page takes no typing and no clicks** (`inert` on the body): its answer has to stay true while another window takes its time. A page that was loading when it was asked finds out with `is_quitting`. "Quit anyway" is good only for what the question said (`insist`): if more notes turned out not to be saved, it asks again, and if doc-md had gone on meanwhile, it starts over.
- **The main window's X** never closes the window by itself: with "Close to tray" it is hidden; without, `close_main_window` quits as above, or, while there is a sticky note, hides the window and quits when the last sticky note is gone.
- **A page that starts over** (F5, Reload in the right-click menu, or a reload in development) asks first while something is unsaved, and saves it while the question is there (`askBeforeReload`, on `beforeunload`). Saving on `pagehide` came too late: it takes more than one trip to the backend. Closing or ending does not raise that question, because no window is closed by its page. `on_page_load` in `lib.rs` ends what only the page before could have looked after: an import, a recording, a connect waiting for its answer.
- **Not covered:** Cmd+Q on a Mac, and signing out of the system (#196).

### Port
Vite dev server runs on port **5420** (configured in `vite.config.ts`). With `TAURI_DEV_HOST` set (mobile/remote dev), the HMR websocket is on **5422**. `vite preview` is on **4420**. All three are strict, so a busy port is an error rather than a silent hop. They're doc-md's block in the machine port registry (`%APPDATA%\server-start\config.toml`). If you get "port in use" errors, kill stale node processes:
```bash
# PowerShell
Get-NetTCPConnection -LocalPort 5420 | Select-Object -ExpandProperty OwningProcess | ForEach-Object { Stop-Process -Id $_ -Force }
```
On the Mac (the iOS dev loop; the Windows port registry doesn't exist there), check before starting a dev server:
```bash
lsof -i :5420 -i :5422   # no output = free
```

### iOS
All `tauri ios` commands need macOS with Xcode. The dev loop, the one-time `gen/apple` generation and the TestFlight pipeline are in RELEASING.md → iOS.

## Architecture Overview

### Two-layer architecture
1. **Rust (Tauri)**: Thin layer for file I/O, vault management, FS watching, window management
2. **TypeScript (Svelte)**: All application logic — indexing, search, parsing, UI

### Why no backend processing?
The Python sidecar was eliminated in PR #18 because:
- iOS/Android cannot spawn child processes
- Simpler architecture (no IPC protocol, no process management)
- Faster startup (no sidecar boot time)
- All Python logic was simple enough to port to TypeScript

### Desktop vs mobile
One codebase; desktop-only features are gated on both sides.
- **Rust**: `cfg(desktop)` covers the tray (`lib.rs`), the `notify` vault watcher (`watcher.rs`), screenshot capture (`screenshot.rs`) and transcription (`transcription/`, also behind the `transcription` feature). Their crates sit in the desktop-target dependency block of `Cargo.toml`. On iOS/Android the same commands exist as stubs (watcher: no-ops; capture/transcription: return an error), so `generate_handler!` stays unconditional. CI's `ios-check` job runs `cargo check --target aarch64-apple-ios` on every PR.
- **Phone vault**: always the app's Documents folder itself, named "doc-md" (`VaultState::new`, `commands/vault.rs`), **recomputed every launch**, never read from `vault-config.json`. iOS moves the app container (new UUID in the absolute path) when the app updates, so a stored path would break. The path is canonicalized to match `list_files` output (`/var` → `/private/var`). `Info.ios.plist` makes the folder visible in Files → On My iPhone → doc-md.
- **Frontend**: `src/lib/services/platform.ts` (`isIOS` / `isAndroid` / `isMobile`) detects the platform from the user agent, synchronously so the shell can be chosen before mount. `?mobile=1` forces the mobile path in a plain browser (mock mode). `src/main.ts` then mounts **`MobileApp.svelte`** (the phone shell, screens in `src/lib/mobile/`) instead of `App.svelte`; both use the same stores and services. `App.svelte` has no mobile branches. The `isMobile()` checks that M1 added to `CommandPalette` (`desktopOnly` commands), `SettingsPanel` and `FileExplorer` are still there but the phone shell does not mount those components.
- **Phone shell specifics** (design and rationale: `docs/MOBILE.md` → "As built"):
  - **One note at a time** (`vaultStore.openOnly`). `MobileNote` is keyed on the open-file object, so each note gets a fresh editor and undo history, and a rename does not remount it.
  - **Body-only editing.** `services/frontmatter.ts` splits the note once when it opens; the editor gets the body, and `composeNote(block, body)` puts them back on every change. Pin, archive and labels are frontmatter edits through `vaultStore.editNote`.
  - **Drafts.** `vaultStore.createDraft` adds an open file with `draft: true` synchronously (iOS needs the editor focused inside the tap); `persist()` writes it on the first save that has text.
  - **Keyboard.** `services/viewport.ts` mirrors `window.visualViewport` into `--vv-height` / `--kb-inset` and `html.kb-open`; `.m-shell` is sized to the visible area. `tauri.conf.json` sets `disableInputAccessoryView` (iOS only).
  - **No watcher.** `visibilitychange` → hidden calls `syncStore.beforeSuspend()` (`vaultStore.flushAll()`, then a sync pass if connected); → visible calls `vaultStore.refreshFromDisk()`, which re-reads only notes whose `modified` time moved (`linkIndex.syncWithTree`), then empties the share inbox, then syncs (`comeToFront` in `MobileApp.svelte`; a failure in one step does not skip the next).
  - **Debug log.** `services/debugLog.ts`, installed from `main.ts` on mobile only; viewed in the phone's Settings. Times worth reading there: `[vault] indexed: … in N ms` (the first read of the notes), `[app] came to the front`, and `[share] 1 added, … in N ms; on the grid N ms after the app started` (or `came to the front`), which is the wait for a shared note (#170).
  - **Old Safari.** The iOS minimum is 15.0: no regex lookbehind (a syntax error before Safari 16.4 would stop the whole bundle), no `Array.prototype.at`, no `dvh` units in new code.
- **Generated-file churn**: tauri-build rewrites `src-tauri/gen/schemas/acl-manifests.json` for whichever target built last. An iOS build drops the desktop-only `global-shortcut` plugin from it. Don't commit that variant: `git checkout -- src-tauri/gen/schemas/acl-manifests.json`, or run a desktop `cargo check` before committing. The per-platform schemas next to it (`windows-schema.json`, `macOS-schema.json`, `iOS-schema.json`) are each written only by a build on that platform: after a Tauri upgrade, build once on each and commit the result (the Windows one stayed at 2.10 until #134).

### Data flow
```
User action → Svelte component → VaultStore → Tauri IPC (file I/O only) → Rust → Filesystem
                                     ↓
                               JS Services (parser, indexer, search)
                                     ↓
                               UI updates via $state reactivity
```

### Key services (`src/lib/services/`)
- **tauri.ts** — Tauri IPC wrappers (file read/write/list/delete, vault commands). `readFiles` returns the text of many files in one call (`read_files` in `src-tauri/src/commands/files.rs`); use it wherever more than a few files are read in a row, because every call is a round trip between the page and the backend. The index does, in batches of 200 (#168)
- **parser.ts** — Extract wikilinks, tags, frontmatter from markdown content
- **indexer.ts** — `LinkIndex` class: backlinks, forward links, tags, graph data, content cache
- **search.ts** — `SearchIndex` class: MiniSearch wrapper with snippet highlighting; `searchPaths` for filtering a list
- **frontmatter.ts** — strict, lossless frontmatter split; set/remove keys; `pinned` / `archived` / `tags`
- **noteCards.ts** — plain-text card previews for the phone's home grid, masonry column split
- **noteNames.ts** — title → legal file name (`sanitizeTitle`), a typed name that may have folders in front (`legalPath`: only what no file name can have is taken out), timestamp names for untitled notes, collision-free names. The backend refuses a `:` on Windows by itself (`canonicalize_or_parent`): `a: b.md` is a hidden stream of a file `a` there, and writing it succeeds (#202)
- **noteSave.ts** — how a window saves a note: only over the text last seen in it, merging or keeping both (see "State management")
- **paths.ts**, **vaultTree.ts** — path helpers that keep the vault's separator; walks over the file tree. **One spelling per path (#144):** on Windows the backend lists a vault as `\\?\C:\…` (it canonicalizes the root), while open notes, saves and watcher events say `C:\…`. `listFiles` in `tauri.ts` takes the prefix off (`plainPaths`) where the tree comes in, so everything after it can compare paths with `===`. A new backend command that hands paths to the page needs the same. The mock vault adds no prefix by itself; `src/lib/stores/vault.windows-paths.test.ts` makes it answer the way Windows does.
- **session.ts** — open notes remembered in localStorage (vault-relative), restored at start-up
- **syncBackend.ts**, **mockSync.ts** — the sync commands of the Rust backend, and the same surface in memory (a fake GitHub seeded as "the Mac") for the browser and for tests
- **screenshot.ts** — Screenshot capture wrappers, save + routing (insert at cursor vs daily note)
- **transcription.ts** — Transcription note type (template, `isTranscriptionContent`, `formatTranscriptLine`), engine command wrappers, and a full mock engine (canned script on an interval)

### Transcription notes (`src/lib/services/transcription.ts` + `TranscriptionBar.svelte`)
- Typed-note pattern like kanban: `transcription: true` frontmatter → `EditorPane` mounts `TranscriptionBar` above the (normal, editable) editor.
- Event contract (Rust → JS, also emitted by the mock engine):
  - `transcription-line` `{session, source: "mic"|"system", text, tMs, kind: "partial"|"final"}` — partials only update the bar; finals are appended to the note via `vaultStore.appendToNote()` as `- **[HH:MM:SS] [me|audio]** text`
  - `transcription-status` `{session, state: "listening"|"stopped"|"error", message?}` — `error` means one source is lost (the other may go on); `stopped` comes when nothing more follows, after the last words, which are transcribed after Stop. `session` is chosen by the bar, so late words go into their own note (#227)
  - `transcription-model-progress` `{model, downloaded, total, done?, error?}`
- Commands: `start_transcription {session, mic, system, model}`, `stop_transcription`, `get_transcription_models`, `download_transcription_model {model}`. On mobile or `--no-default-features` builds these are stubs returning an error the bar surfaces as its error state — degradation is by design.
- Mock engine: `startTranscription()` outside Tauri runs a 1.2 s interval over a canned script, alternating sources, each line partial-then-final; model downloads emit fake progress. Fully drives the UI at :5420 and in Vitest (fake timers).

### Transcription engine (`src-tauri/src/transcription/`, Cargo feature `transcription`, default-ON)
- **Feature gate**: `all(desktop, feature = "transcription")`; deps (`whisper-rs`, `cpal`, `ureq`) are optional + desktop-target-gated. Default-ON so CI/release always build it; `npx tauri dev -- --no-default-features` for lean dev builds. **Build toolchain: CMake + LLVM/libclang** (whisper.cpp via CMake, bindgen needs libclang — the `WHISPER_DONT_GENERATE_BINDINGS` shortcut does NOT work on Windows: the shipped bindings are Linux-generated and their glibc struct-size asserts fail under MSVC).
- **audio.rs**: mic = default input device; system audio = WASAPI loopback — `build_input_stream` on the default *output* device using `default_output_config()` (input-config calls fail on render devices). Callbacks downmix + linear-resample to 16 kHz mono (`chunker::to_mono_16k`) and send over mpsc. Streams die on default-device switch: capture loop rebuilds with 1 s backoff, gives up with a status event after 5 straight failures (mic failure message includes the Windows privacy-settings hint).
- **chunker.rs** (pure, unit-tested): energy-based VAD. Finals flush at a >= 700 ms trailing-silence boundary (natural pause = clean cut — the plan's overlap+dedup was dropped for v1 simplicity; hard cap 12 s can clip mid-word, documented tradeoff) or at the 12 s cap; partial snapshots of the growing buffer every >= 2.5 s (throttled to 3x the last inference cost so slow machines don't fall behind); all-silent audio is discarded. Timestamps derive from consumed-sample counts.
- **Silence synthesis**: WASAPI loopback emits nothing while the machine is quiet — the engine thread synthesizes zero-samples from wall-clock gaps (> 400 ms) for the system source so pause-flushes fire and timestamps track real time.
- **mod.rs**: one capture thread + one engine thread per enabled source; both share one `WhisperContext` (per-call states), giving [me]/[audio] attribution for free. Whisper non-speech markers ([BLANK_AUDIO], (music)) are filtered. Session teardown = drop → stop flag → engine threads drain a last final chunk; the bar ignores post-stop events.
- **download.rs**: worker thread streams to `<model>.part`, progress events every ~4 MB, size-verified, atomic rename — a half-written file can never be mistaken for a model. Models live in `app_data_dir()/models/ggml-<id>.bin` (catalog in models.rs, ids validated against it).

### Screenshot capture (`src-tauri/src/screenshot.rs` + `src/lib/services/screenshot.ts`)
- Global hotkey via `tauri-plugin-global-shortcut` (registered Rust-side in `setup()`; failure is stored, surfaced in Settings, never fatal). Screen grab via `xcap` (GDI path — the `wgc` feature is deliberately off to avoid Windows' capture border).
- Flow: hotkey → hide main window if visible (+150 ms DWM settle) → capture monitor under cursor → frozen frame into `CaptureState` → frameless always-on-top overlay window at `index.html?capture=1` (routed in `src/main.ts`, label `capture` in `capabilities/default.json`) sized/positioned with **Physical** units post-creation.
- **DPI convention: the overlay converts CSS px → physical px via `devicePixelRatio`; Rust only clamps** (`clamp_rect`). Keep it that way — one conversion point.
- The cropped PNG returns to the frontend as base64 and is saved through the existing `write_binary_file` vault-validated pipeline. The overlay emits `screenshot-captured {relPath, markdown}`; the main window's listener inserts at the cursor (via `stores/editorBridge.svelte.ts`) or falls back to `vaultStore.appendToDailyNote()` — which never shows a hidden window.
- The overlay's `Destroyed` window event is the cleanup safety net (drops the frame, restores main-window visibility) no matter how the overlay dies.
- Mobile builds compile stub commands that return an error; desktop-only deps are target-gated in `Cargo.toml`.
- Mock mode: `triggerCapture()` skips the overlay, saves a synthetic 1×1 PNG, and emits the same event — the full routing path runs in browser/Vitest.

### State management
Single `VaultStore` class (`src/lib/stores/vault.svelte.ts`) using Svelte 5 runes (`$state`, `$derived`). Holds: vault config, file tree, open files, active file, backlinks, note names, error state.

- **Writes go through one queue.** `scheduleSave` (debounced auto-save), `flush`, `flushAll`, rename, delete and the notes that sync pulls all run in order on `writeQueue`. Nothing that waits for the network belongs on it (#197). Components never keep their own save timers for vault notes: a timer that captured a path would save to the wrong place after a rename, or bring back a deleted note.
- **A note is read with `readNote`, not `readFile`,** unless the reader stands on the write queue itself (it would wait for itself). It waits for what we are still writing to that note (`lastWrite`) and reads again if something was handed in meanwhile. Otherwise a note closed and opened again at once shows the text from before, and the next key saves that over the newer one (#197).
- **A note is saved only over the text last seen in it** (#203). `save_file` gets the new text and `seen`, the text the page last read or wrote (`OpenFile.lastSynced`), compares and writes in one step (`save_over` in `src-tauri/src/sync/files.rs`, under the same lock as sync's own writes), and answers `saved`, `changed` with the text that is there, or `gone`; a file that cannot be read as text is an error. There is no command that simply writes a note. `saveNote` (`services/noteSave.ts`) is what windows use: it merges with `lastSeen` as the common ground, keeps a conflict copy if the same lines changed, and creates a note that is gone. **The common ground is what was typed on, not what the file holds:** if a key falls into a save that merged something, `lastSynced` becomes the text that was sent, not the merged one; otherwise the next save takes the other side's lines for deleted here (#199). Notes that are not open are changed through `rewrite`, which hands the edit the new text if somebody was quicker.
- **Take something away only after it has worked** (#205, #208). `deleteNote` and `renameNote` do the file operation and the change to the open notes in one task on the write queue: every note at or below the path is closed (`deleted`, so that a save still waiting does nothing) or gets its new path, together with its auto-save timer. Look up the note inside the task: the first save of a new note may have given it another name.
- **What was listed or read off the queue is old by the time it is used** (#207). `refreshFromDisk` only learns from it which open notes to look at again, on the queue (`updateOpenNotes`). A note is closed as "gone" only if a second listing, made there, does not have it either.
- **One spelling for typed folders** (#206): settings and names with a folder in front go through `dirAsOnDisk` (`vaultTree.ts`), and open notes are found with `openAt` (`pathKey`), never by comparing paths.
- **Which note is in front** is the one asked for last (`asked`), not the one read last. Notes of the last session open behind it.
- **Nothing is overwritten by accident.** `createNote`, new notes and the daily note are made with Rust `create_file`, which looks for the name and takes it in one step and answers `false` if it is in use; the name then gets a number. "Could not be read" is not "is not there": that mistake replaced a daily note in another encoding with the template (#198). `renameToTitle` picks a free name; Rust `rename_file` refuses an existing target. `openFile` tells the user when a note cannot be read (#201). `saveFile` skips the write when the text has not changed.
- **`tree` entries carry `modified`** (ms, from `list_files`). `vaultStore.notes` is every markdown file with that time, with our own writes overlaid so it is right before the next listing.
- **`indexVersion`** is bumped whenever `linkIndex` changes. `linkIndex` is plain Maps, so anything that renders from it reads `indexVersion` to stay reactive.
- **Open notes are restored at start-up** (`services/session.ts`, #84): `init()` and `openVault()` reopen what was open, after the tree loads and before the index builds.
- **Opening a vault can be overtaken by opening another** (#189). `load()` watches, lists, restores and indexes; after every step that waits it looks whether its vault is still `this.vault`, and stops if not. Whatever else waits for the disk (`refreshTree`, `openFile`, the watcher's changes, `refreshFromDisk`) does the same before it touches the store, and `LinkIndex` drops reads from before it was emptied (`generation`). New code that waits for something of a vault needs the same look. `ready` is true once the open vault is indexed; sync does not start before.
- **Watch first, then read** (#192). The watcher starts before the vault is listed, and its changes are gathered until the notes are open again (`gathering`). The other way round, a change in between is neither in what was read nor reported. Each `fs-change` names its vault, because one can still be on its way when the next vault is opened.
- **Leaving a vault** (`handOver`, #191): save until nothing typed is left, also in notes that were just closed (`saveAll`), lock the editor (`handingOver`, `inert` in `EditorPane`), and only then tell the backend, which takes no more writes for the old vault from that moment. The open notes stay in the list until it has agreed. A first version took them away before that, and everything that looks at the list in between went wrong: the remembered tabs, a change by another program, a note that was just being opened. If anything cannot be saved, or the backend refuses, everything stays as it was, and `openVault` resolves to the reason in words for the user.
- **An empty tree means an empty vault only once `listed` is true** (#193). Until then, and if the listing failed (`error`), the remembered tabs are not written over. `build_tree` leaves out a subfolder it may not read; any other failure fails the whole listing, because a folder that is out of reach for a moment must not look like one whose notes are gone. When a later listing works, or with **Try again** (`listAgain`), the vault is loaded once more, with a new object for the same folder. So "is it still the same load?" compares `this.vault` itself, and "is it still the same folder?" (a note being opened, a save that failed) uses `isOpen`.

### Vault sync (#21)
The design, the rules and the reasons are in `docs/MOBILE.md` → "Sync engine". Where things are:

- **`src/lib/sync/`** (pure TypeScript, no Tauri or Svelte imports):
  - `types.ts` — `SyncHost` (everything a pass needs from outside), `SyncState`, `PassResult`
  - `plan.ts` — which paths take part, the base / local / remote table (`plan()`), conflict-copy names
  - `merge3.ts` — line-level three-way merge (`node-diff3`) with a line-by-line pass for neighbouring edits
  - `engine.ts` — `syncPass()` (never throws; returns a status) and `previewSync()` (first-connect preview, writes nothing)
  - `github.ts` — the REST calls, error classification, `NetworkError`, the commit message that carries edit times
  - `gitBlob.ts` — SHA-1 and git blob SHAs in TypeScript, base64, strict UTF-8
  - `describe.ts` — every word of the status row, the preview and the conflict notice
  - `fakeGitHub.ts` — an in-memory repository answering the same calls (real blob SHAs, ETag/304, 409 when empty, 422 on a non-fast-forward); `testHost.ts` — an in-memory vault for tests
- **`src-tauri/src/sync/`**: `mod.rs` (commands, connect, per-vault connection and state files; the yes to the preview, without which nothing is sent: `Stored::agreed` in the keychain entry and no mark `<vault id>.unconfirmed`, `save_connection`, `confirm_connection`, `forget_connection`, `agreed`, #186; `SyncHost::stored` reads the keychain on a thread of its own, one read per vault at a time, and `sync_status` reports `keychain: ok | failed | refused | waiting` and `hasState`, #158), `credentials.rs` (keychain per platform behind `TokenStore`; `read_problem` says in plain words why a read failed and whether a person said no; `MoodyStore` is the test store that fails, refuses, panics or holds its answer back; on macOS one read can bring two prompts, the entry's access list and then its partition list, which `securityd` logs as "ACL partition mismatch … asking user about XARA partition": count the app's reads there, `/usr/bin/log show --info --debug --predicate 'process == "securityd"'`, before blaming the app, #166), `github.rs` (`check_api_call`, `Session`, `send`), `files.rs` (`scan`, `git_blob_sha`, `resolve` / `inside`, `matches_expected`, `replace_expected`, `delete_expected`, `save_over`, `write_new`, `write_atomic`; `only_in_icloud`)
- **`src/lib/stores/sync.svelte.ts`**: the app's `SyncHost` (`createHost`), triggers, the connect flow (`connect` → `pending` → `confirmConnect`; `active` is "connected and agreed to", and is what starts and screens go by, not `status.connected`, #180; the yes itself is kept by the backend, `docs/MOBILE.md` → "First connect"; `stop()` takes the permit away from everything under way, `inTurn` keeps the changes to one vault's connection in order, `tokenLeft` is a token that could not be removed, #187), status (`summary`), the conflict notice and list. `loadConnection()` asks the backend for the connection, one question at a time; `retryKeychain()` is the "Try again" button; the event `sync-status` (`hearStatus`) brings the answer of a keychain read that outlasted `sync_status`. `status.keychain !== "ok"` means the connection is not known, which is never shown as "not connected" (#158); the words for it are `describeSync` and `describeUnread` in `sync/describe.ts`, and `inTopBar` says whether the computer's top bar shows it. Started by each shell with `syncStore.start()`; sticky and capture windows never start it.
- **`src-tauri/src/sync/heartbeat.rs`** (desktop): one `sync-heartbeat` event a minute to the main window; `syncStore.heartbeat()` starts whatever pass has come due (an edit older than 20 s, or 5 minutes since the last pass). It exists because a hidden window's page timers stop; the measurement is in `docs/MOBILE.md` → "A clock that does not live in the page". The page's own one-minute timer calls the same method.
- **`src-tauri/src/background.rs` + `src/lib/services/background.ts`** (iOS): when the app is put away, the native side takes a background task and calls the page's hook `window.__docmdEnterBackground` with `callAsyncJavaScript`, which keeps the page running until the hook's promise settles; the sync store registers `beforeSuspend()` (save, then a pass) as that hook. The hook's name lives in both files; a Rust test reads the TypeScript file to keep them in step. Why it is built this way: `docs/MOBILE.md` → "Finishing after the app is put away".
- **Sticky notes** save through `saveNote` (`services/noteSave.ts`), as the main window does, so neither writes old text over a pulled change or over the other's.
- **`vaultStore`** gained `applySynced` (a guarded change from a pass), `refreshAfterSync`, `onLocalChange` and `onVaultReady`.
- **Testing sync without GitHub:** engine scenarios go in `src/lib/sync/engine.test.ts` with two `MemoryVault`s on one `FakeGitHub` (two devices, one repository); `github.intercept` plays outages, rate limits and "another device pushed just now". App-level behaviour (typing during a pass, triggers, the connect flow) goes in `src/lib/stores/sync.test.ts` against `mockSync`. In a browser, `window.__mockGitHub.commitFiles({ "Ideas.md": "…" }, "Sync from Mac")` plays the other device, and `window.__mockKeychain` plays a keychain on a bad day: `fails(reason?, times?)` makes the next reads of the saved connection fail, `refuses(reason?, times?)` fails them as a "no" from a person, `waits()` holds the answer back like an open permission prompt, `answers()` lets it through and `denies()` ends it with a no (in tests: `mockKeychain` from `services/mockSync.ts`).
- **One live check** exists for the real transport: `cargo test --no-default-features live_ -- --ignored` asks api.github.com with a made-up token and expects the refusal.

### Google Keep import (#74)
What is mapped to what, and what a run guarantees: `docs/MOBILE.md` → "Google Keep import from Takeout". Where things are:

- **`src/lib/services/keepImport.ts`** (pure): one Takeout note → markdown. `parseKeepNote` (lenient, never repeats note text in an error), `isEmptyKeepNote` (nothing in it: the scan skips and counts these), `keepStem` (file name), `keepToMarkdown`.
- **`src/lib/services/keepImportRun.ts`** (pure; files behind `KeepImportHost`): `scanExport` (reads, writes nothing) and `runImport` (copy attachments, write notes, report). Create-only writes answer `written` / `same` / `taken`; `taken` moves on to the next numbered name.
- **`src/lib/services/keepImportText.ts`**: the preview's sentences and the report's rows and clipboard text.
- **`src-tauri/src/keep_import.rs`**: `keep_import_pick` opens the system folder dialog and remembers the folder (`KeepImportState`); `keep_import_read` returns one `.json`; `keep_import_copy` and `keep_import_write` create one file in the vault through `place()`; `keep_import_close` forgets the folder. `place()` uses `sync::files::inside` (path check) and `sync::files::write_new` (create-only, with a modified time).
- **`src/lib/services/keepImportBackend.ts`** wraps the commands; outside Tauri it loads **`mockKeep.ts`** on demand, which serves the invented export in `src/lib/services/__fixtures__/keep-takeout/` (one lazy chunk in the build).
- **`src/lib/stores/keepImport.svelte.ts`** + **`components/KeepImportDialog.svelte`**: the flow (scanning → preview → importing → report). Writes go through `vaultStore.queued()`, so they take turns with saves; `vaultStore.filesAdded()` then refreshes the tree, index and search and tells sync, without counting anything as edited now. The target folders come from `folderAsOnDisk` (`services/vaultTree.ts`), so an existing `Keep/` or `Attachments/` is used under its own spelling.
- **Tests:** `keepImport.test.ts` (converter, per fixture), `keepImportRun.test.ts` (run against an in-memory export and vault, and one import taken through sync to a second `MemoryVault`), `KeepImportDialog.svelte.test.ts` (the flow against the mock backend), Rust tests in `keep_import.rs` and `sync/files.rs`.
- **A real export:** `node scripts/keep-check.mjs survey <Takeout/Keep>` (counts and key names only) and `verify <Takeout/Keep> <vault>` (checks an import against the export, sharing no code with the importer). Never commit anything from a real export; fixtures are invented.

### Share inbox (#76, iOS)
What a share becomes, and what a run guarantees: `docs/MOBILE.md` → "Share into doc-md". Where things are:

- **`src-tauri/ios-share/ShareExtension/ShareViewController.swift`**: the sheet iOS shows for "doc-md" in another app's share sheet. A separate program, pure Swift, no Rust; it writes one item into the App Group container and exits.
- **`src-tauri/ios-share/ShareInboxKit/`** (Swift package, Foundation only): `ShareItem` (the `item.json` model) and `ShareInbox` (the id, and the write into a `.tmp-` folder that is renamed when finished). The extension target compiles these files directly; the package exists for `swift test`.
- **`src-tauri/gen/apple/project.yml`**: the `doc-md-share` target, embedded in the app, and the App Group in both targets' entitlements. After changing it: `RELEASING.md` → The Xcode project.
- **`src-tauri/src/share_inbox.rs`**: the container lookup (`objc2`, iOS only) and the commands over it. The inbox functions take a root folder, so they are tested with temporary folders on any platform. The note is written with `sync::files::place` (create-only: `written` / `same` / `taken`), which the Keep import uses too.
- **`src/lib/services/shareInbox.ts`** (pure; files behind `ShareInboxHost`): `parseShareItem`, `shareNoteText`, `drainShareInbox`. **`shareInboxText.ts`**: the wording.
- **`src/lib/services/shareInboxBackend.ts`** wraps the commands; outside Tauri it loads **`mockShare.ts`**, an inbox in memory (`window.__docmdMockShare.put(id, json, files)` stands in for the share sheet).
- **`src/lib/stores/shareInbox.svelte.ts`**: runs the drain when a vault is ready and when the phone shell comes to the front, one run at a time; pictures through `makePictureSafe` (`photos.ts`), writes through `vaultStore.queued()`, then `vaultStore.filesAdded()`. Counts tries at an item's pictures in `localStorage` (`doc-md-share-attempts`). **`components/ShareNotice.svelte`** and the "Shared items" section of `mobile/MobileSettings.svelte` show what was set aside.
- **Tests:** `shareInbox.test.ts` (reading, note text, the run against an in-memory phone, including a stop after every single step), `MobileApp.share.test.ts` (the phone shell in mock mode), `shareExtensionProject.test.ts` (the names shared by the Xcode spec, the entitlements, Swift, Rust and the Info.plist), Rust tests in `share_inbox.rs`, Swift tests in `ShareInboxKit/Tests`. The invented items in `src/lib/services/__fixtures__/share-inbox/` are read by the TypeScript and the Swift tests.

### Security
- All file commands validate paths are within the vault boundary (path traversal protection). The rule is one function, `resolve_within` in `src-tauri/src/commands/vault.rs`: single-path commands reach it through `VaultState::validate_path`, and `read_files` applies it to every path in its list, so a path outside the vault gets an error entry instead of text
- CSP enabled in `tauri.conf.json`; `connect-src ipc:` means the webview itself cannot reach the network
- HTML escaped before rendering in markdown preview and search snippets (XSS protection)
- Shell plugin removed (no process spawning capability)
- **The sync token** (review record for #21; details in `docs/MOBILE.md` → "Token and transport"):
  - It is stored in the OS keychain by `sync_connect` and read only inside Rust. No command or event returns it (the `sync-status` event carries the same fields as `sync_status`); it is in no file, log, error string or `localStorage` (tests in `src-tauri/src/sync/mod.rs` and `src/lib/stores/sync.test.ts` check this). It passes through the webview once, in a password field that is emptied before the request is made.
  - It is sent only to `https://api.github.com` (no redirects), only for the connected repository. Repository and branch are part of the same keychain entry as the token: JavaScript can read them but not change them, and no file holds them (the webview can write files in any folder it makes the vault, #117).
  - Connecting needs a person: after its checks, `sync_connect` asks through an operating-system dialog. A script cannot connect the vault to a repository of its own.
  - `github_api` accepts only the calls a sync pass makes, checks what a write contains (regular files at vault paths: no dot-paths such as `.github/`, no links, no submodules, no force), and requires writes to follow from the current branch head as GitHub reported it in this run (`github::Session`). A script running in the webview therefore gains nothing from the token that the vault's own file commands do not already give it.
  - `sync_connect` refuses a public repository and a token that cannot write.
  - Sync commands answer only the `main` window (a guard against accidents, not a wall: windows share one capability set, #116), and only for the vault the pass started on (`bound_vault`).
  - Paths from the repository are untrusted: the core drops unsafe ones (`pathProblem`), Rust resolves and contains every path again and refuses one that goes through a link or is spelled differently on disk (`files::inside`), and sync never writes a dot-file.

### Editor, tabs and undo (#91)
- **One editor per open file.** `EditorPane` wraps `<Editor>` in `{#key file}`, keyed on the open-file object from `vaultStore.activeFile`. Switching tabs destroys the CodeMirror view and creates a new one, so a tab's undo history only holds edits made since that tab was last shown. A rename changes the same object in place, so it does not remount the editor.
- **Don't reuse one CodeMirror view for several files.** Pushing another file's text through the `content` prop is an ordinary document change: it lands in the undo history, and Undo then puts the previous file's text into the current file, which auto-save writes to disk. That was #91.
- **External content is not undoable.** A watcher refresh or a transcript append reaches the view through the sync effect in `Editor.svelte`, dispatched with `Transaction.addToHistory.of(false)`. CodeMirror rebases the user's own earlier edits over it, so those stay undoable.
- **What a remount would otherwise drop**, `EditorPane` carries over in an `$effect.pre`: keyboard focus goes to the new editor if the old one had it (Ctrl+D, Ctrl+click on a wikilink), and the floating toolbar's selection is cleared. The format / insert / scroll handlers (`onformatready`, `editorBridge`) are re-registered by every new editor.
- Not kept across a tab switch: cursor position, scroll position and undo history. Keeping them means storing an `EditorState` per open file (see the follow-up issue linked from #91).

### Overlays and keyboard focus (#129, #131, #147)
- **Everything that opens over the app takes keyboard focus while it is up and gives it back when it closes**: the command palette, search, Settings, the graph, the in-app dialogs. The palette, search and a prompt focus their text box; Settings, the graph and a confirm or alert focus their own panel (`tabindex="-1"`), so no control is triggered by a stray key. An overlay that leaves focus in the note lets typing change a note nobody can see, and its own Esc handler never runs (that was Settings, opened with Ctrl+,).
- **`rememberFocus()` in `src/lib/services/focusReturn.ts`** is the one place that knows how to give focus back. An overlay calls it as it opens, before focusing anything of its own, and calls the function it returns as it closes. It handles the three cases a plain "focus the element again" gets wrong:
  - *A CodeMirror editor* is focused through `view.focus()`, which also restores the cursor. Focusing `.cm-content` directly lets the browser place the cursor, and the editor adopts that.
  - *One overlay opening another* (the palette's "Search notes", "Settings", "New note"): the second takes over what the first remembered, whichever of the two Svelte tells first.
  - *The note was replaced while the overlay was up* ("Open file…" on a tab that is already open, a search result, a graph node): the cursor goes to the editor that is showing now. A note that is not open yet needs nothing: focus returns to the old editor and `EditorPane` carries it to the new one.
- **Focus moves in the effect that opens the overlay, with no timer** (#147): `rememberFocus()` first, then `focus()` on the text box or the panel, in that order and in the same effect. An effect runs once the overlay is on the page, so the element is there. The palette, search and a prompt used to focus from a `setTimeout` of 30 to 50 ms; for that long the keyboard was still in the note, and a key sent right behind the shortcut was typed into it.
- **Focus is left alone when it has already moved on** to something outside the overlay, so a command that opens a dialog keeps its focus.
- **A new overlay needs** the same few lines as `SearchModal.svelte` (an `$effect` on `open`, or `onMount` for a component that is mounted only while open, as `GraphView.svelte` is).
- **The phone is not changed**: `DialogHost` skips this when `isMobile()`. A focus made outside a tap does not raise the iOS keyboard, so handing focus back to a note would leave it focused with no keyboard.
- **Keys in an overlay are handled in one place**, on its outer element. A second binding on the text box handles every key twice (#106 in the palette, #132 in the dialogs).
- **Testing:** `services/focusReturn.test.ts` (the rules), `components/CommandPalette.focus.svelte.test.ts`, `components/overlayFocus.svelte.test.ts` (the real components, wired as `App.svelte` wires them). jsdom proves the logic, not the browser: check a change here in the real app or in browser mock mode with real key presses. Send the keys once without pauses as well: a check that waits between keys cannot see a 50 ms gap.

## File conventions
- Rust commands in `src-tauri/src/commands/` with `#[tauri::command]`
- Svelte components in `src/lib/components/`
- Types in `src/lib/types/index.ts`
- State management in `src/lib/stores/`
- CodeMirror extensions in `src/lib/editor/`

## Keyboard shortcuts
- **App shortcuts** (palette, daily note, search, graph, settings, zoom, view mode) are `window` keydown listeners in `src/App.svelte` and `src/lib/components/EditorPane.svelte`. They accept Ctrl or Cmd. **Formatting shortcuts** are a CodeMirror keymap (`createFormattingKeymap()` in `src/lib/editor/toolbar.ts`) bound with `Mod`, so they are Ctrl on Windows/Linux and Cmd only on macOS.
- **The editor sees a key before `window` does**, and it runs its own binding for that key first. `appShortcutGuard` in `src/lib/editor/setup.ts` lists the keys the editor leaves to the app: each entry claims a key and does nothing, so only the app's shortcut runs. Two kinds are in it. On macOS CodeMirror's `defaultKeymap` adds the Emacs-style Ctrl keys (`emacsStyleKeymap` in `@codemirror/commands`: Ctrl-d delete, Ctrl-k delete to end of line, and so on); the ones that are also app shortcuts are claimed with `mac:` entries (#97). On every platform CodeMirror binds keys with `Mod` (Ctrl, or Cmd on a Mac); two of those are app shortcuts and are claimed: `Mod-d`, its "select next occurrence", for the daily note, and `Shift-Mod-g`, its "find previous", for the graph (#101). **When adding a `window` shortcut, check it against `emacsStyleKeymap` (Shift variants included) and against the `Mod` bindings of the editor's keymaps, and add it to the guard if the editor's binding would get in its way.** Still open in #101: Ctrl/Cmd+D also runs CodeMirror's "select next occurrence" before the daily note opens.
- **Never compare `e.key` with a letter; use `isShortcut()`** from `src/lib/services/shortcuts.ts` (`isShortcut(e, "f", { shift: true })`, `isShortcut(e, "k")`). The case of `key` does not tell you whether Shift is held: with ⌘ down, macOS leaves Shift out of the letter (⌘Shift+F arrives as `"f"`; with Control it is `"F"`), and Caps Lock turns the letter around (Ctrl+K as `"K"`; on Windows and Linux Ctrl+Shift+F as `"f"`). `isShortcut` ignores the letter's case and takes Shift from `shiftKey`, which has to match exactly, so Ctrl+Shift+K is not Ctrl+K. That was #137. Shortcuts on a symbol (Ctrl+`,`, the zoom keys in `zoom.ts`) compare `key` directly: a symbol has no case, and on some layouts Shift is part of typing it.
- **A test's key event has to be the one a keyboard sends.** `src/App.shortcuts.test.ts` mounts the whole desktop app in mock mode and names, for each case, the platform whose event it copies. A test that presses Ctrl+Shift+F as `key: "F"` says nothing about ⌘Shift+F on a Mac.
- **Shortcut labels:** `isApple()` in `src/lib/services/platform.ts` picks ⌘ or Ctrl; `shortcutList()` in `src/lib/stores/settings.svelte.ts` builds the Settings list.
- **Testing Mac key handling under jsdom:** CodeMirror decides "mac" once, from `navigator.platform`, when its module loads. `src/lib/components/Editor.mac-keys.test.ts` sets the platform in `vi.hoisted` (which runs before the file's imports) and starts with a control test that proves the Mac keymap is active.
