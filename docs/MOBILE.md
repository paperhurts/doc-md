# Mobile App Design (Phase 13)

Goal: a doc-md app on Sid's iPhone good enough to **retire Google Keep**. Android follows.
Status: **the MVP is done (2026-12-22); the post-MVP items are open.** M1 (#72) is done (2026-12-10): doc-md runs on Sid's iPhone from TestFlight. M2, the Keep-style shell (#73), is done (2026-12-11). M3 sync (#21) is done (2026-12-12): Mac and iPhone stay in step through `paperhurts/dm-notes` (see "Sync engine"). M4, the Google Keep import (#74), is done (2026-12-21): Sid's own export was imported on the Mac and is on her phone, in Keep's order (see "Google Keep import from Takeout"). M5, photos (#75), is done (2026-12-22). M6, the share extension (#76), is done (2026-12-22): the simulator pass, Sid's iPhone test and the TestFlight build passed, and it merged as pull request #172 (see "Share into doc-md").

## Decisions

| Question | Decision | Why |
|---|---|---|
| Platform | **iOS first**, Android next | Sid's phone is an iPhone; Apple Developer Program is already active (EAS builds for Reader) |
| Framework | **Tauri 2 iOS**, same Svelte frontend | Editor, parser, index, search, kanban, and themes are reused as-is. An Expo/React Native app would rewrite all of it and still run CodeMirror in a WebView |
| Build | **GitHub Actions macOS runner → TestFlight** for everyday installs; **Sid's M1 MacBook Air (2020)** for the dev loop | CI builds don't need the Mac to be on. The Mac gives live reload on the phone plus Safari Web Inspector. EAS can't build Tauri apps |
| Sync | **Private GitHub repo**, via the GitHub API (this is #21) | Free, full history, same code on every platform, no git binary on the phone |
| MVP must-haves | Quick notes, checklists, pins, labels, **share into doc-md**, **photos from camera** | Sid's answers 2026-09-27 |
| Post-MVP | Home-screen widget, reminders, Android | "Nice to have, not MVP" |
| Migration | **Google Takeout import** | Existing Keep notes come along |

### What Tauri costs us vs. Expo (accepted tradeoffs)
- No EAS-style credential management or OTA updates: signing lives in GitHub secrets, and every change ships as a new TestFlight build.
- Native extras (Share Extension, widget) mean hand-editing the generated Xcode project (`gen/apple/project.yml`) and writing small Swift targets. Expo has config plugins for these; Tauri does not.
- The cloud Claude session can't reach Sid's Mac. On-device checks happen when Sid pulls a branch and runs `tauri ios dev` there. For native-heavy work (M1 init, M6 share extension), a local Claude Code session on the Mac can drive Xcode and the simulator directly. UI is still built and verified in browser mock mode first (Playwright screenshots at phone size), and Settings gets an in-app debug log for TestFlight builds.

## Architecture

```
┌──────────────── iPhone ────────────────┐        ┌──── Windows desktop ────┐
│ MobileApp.svelte (Keep-style shell)    │        │ App.svelte (3-pane)     │
│   └─ shared stores/services:           │        │   └─ same stores/       │
│      vault, parser, index, search,     │        │      services           │
│      livepreview editor, themes        │        │                         │
│ sync core (TS, 3-way diff)             │        │ sync core (same TS)     │
│ Rust: file I/O, Keychain, GitHub HTTP  │        │ Rust: same commands     │
│ Vault: the app's Documents folder      │        │ Vault: any folder       │
└──────────────────┬─────────────────────┘        └───────────┬─────────────┘
                   │  GitHub REST (Git Data API)              │
                   └──────────► private notes repo ◄──────────┘
```

- **One frontend, two shells.** `src/main.ts` routes by query param (sticky, capture) and by platform: iOS/Android (or `?mobile=1` in a plain browser) mounts `MobileApp.svelte`, everything else `App.svelte`. All stores and services are shared. Desktop-only init (`initCloseToTray`, `initStickies`, `initScreenshots`, zoom) lives in `App.svelte`, so the phone never runs it.
- **Rust gating.** Tray, global shortcut, screenshot, transcription, and the `notify` watcher are `cfg(desktop)`. On mobile the watcher commands are no-ops, so the phone catches up with the disk when the app returns to the foreground (`vaultStore.refreshFromDisk()`, wired to `visibilitychange` in `MobileApp.svelte`), and after each sync pass (`vaultStore.refreshAfterSync`). The Files app can change notes while doc-md is in the background, so this is not only for sync.
- **Vault on the phone** is the app's Documents folder itself, with no folder picker. (It was `Documents/doc-md` until 2026-12-09, which Files showed as doc-md › doc-md; Sid chose to flatten it.) With `UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` set, the notes show up in the Files app (On My iPhone › doc-md) as plain markdown files.
- **Bundle identifier.** iOS uses `com.paperhurts.docmd` via `src-tauri/tauri.ios.conf.json`, which Tauri merges over `tauri.conf.json` as a JSON Merge Patch. Desktop keeps `com.docmd.app`, because changing it would move the desktop app's config and localStorage (vault path, themes, stickies). Apple App IDs are also permanent and global, and `com.docmd.*` isn't a namespace we own. **Decide this before the first TestFlight upload; it can't change afterwards.**
- **iOS config surfaces** (Tauri 2): `bundle > iOS` (`developmentTeam`, `minimumSystemVersion` default 15.0, `bundleVersion`). `src-tauri/Info.ios.plist` is merged into the generated Info.plist automatically. Entitlements (App Group) have no config key, so they are edited in `gen/apple/doc-md_iOS/doc-md_iOS.entitlements`. That's the main reason `gen/apple` is committed.

## Sync engine (#21)

Files stay the only source of truth (docs/COLLABORATION.md). Sync is just moving files, and it must never lose an edit.

**Status (2026-12-12):** built on `issue-21-github-sync`. Proven against a fake GitHub (unit tests), in browser mock mode on phone and desktop sizes, and against the real `paperhurts/dm-notes` from the Mac desktop app (first connect to the empty repository, edits both ways, merge, conflict copy, deletes, binaries, exact bytes: table in PROJECT_STATUS.md). The iPhone test is the step still open.

### The three layers

| Layer | Where | What it does |
|---|---|---|
| Sync core | `src/lib/sync/` (pure TypeScript: no Tauri, no Svelte) | Decides everything: which files take part, pull / push / merge / keep both, retries, what to remember |
| Host | `src-tauri/src/sync/` (Rust) | The token (OS keychain), HTTPS to GitHub, file bytes (scan, hash, upload, download, guarded atomic writes) |
| Glue | `src/lib/stores/sync.svelte.ts`, `vaultStore.applySynced` | When a pass runs, the status the UI shows, and the hand-off that stops a pull from racing a save |

The core talks to the outside only through the `SyncHost` interface (`src/lib/sync/types.ts`). In the app that is Rust plus the vault store; in tests and in browser mock mode it is an in-memory vault and `FakeGitHub` (`src/lib/sync/fakeGitHub.ts`), a repository in memory with real git blob SHAs.

### One sync pass (`src/lib/sync/engine.ts`)

1. Save everything typed (`vaultStore.flushAll()`).
2. Read the branch: `GET git/ref/heads/<branch>` with the last ETag. An unchanged head answers 304, which does not count against GitHub's rate limit. A head that moved is checked once (`GET compare/<last synced>...<head>`): does it build on the commit this device last synced with? See "A repository that is not what it was" under the rules.
3. Scan the vault (Rust `sync_scan`: path, size, modified time, and the paths it had to leave out, see "What does not sync") and work out each file's **git blob SHA** (SHA-1 of `"blob <len>\0" + bytes`, Rust `sync_hash`). A file whose size and time have not changed since the last scan keeps its cached SHA, unless it was saved within 2.5 s of that scan (see "Rules").
4. If the head did not move, the vault equals the last-synced state and nothing was left over: done. An idle pass is that one free request. It still reports what the repository has and this device cannot hold (names that clash in capitals, `What?.md` on Windows, files over 50 MB): the last full pass wrote it into the record, with the reasons (`cannotHold`, #270).
5. List the repository: `GET git/trees/<head>?recursive=1` gives `path → blob SHA` with no downloads.
   Before anything is compared, both sides are made to spell every name alike ("One spelling for every name" below). If there was anything to do, the pass starts over.
6. For every path, compare three things: what both sides had at the last sync (the **base**), the vault now, the repository now (`plan()` in `plan.ts`):

| vault vs base | repository vs base | action |
|---|---|---|
| same | same | nothing |
| changed / new / deleted | same | push |
| same | changed / new / deleted | pull (write or delete here) |
| both changed to the same content | | nothing; the base catches up |
| both changed differently, a note | | line-level three-way merge; if it merges, write and push the result; if not, keep both |
| both changed differently, any other file, or no base | | keep both |
| deleted on one side, changed on the other | | the edit wins: the file comes back |
| put back from Recently deleted, otherwise the same | deleted | push: the note stays (#174, see "Putting back, and sync") |

7. Apply what comes from the repository (pulls, merges, conflict copies) through `vaultStore.applySynced`, then refresh the tree, index and open notes.
8. Push everything else as **one commit**: notes travel as text inside `POST git/trees` (`content`), other files are uploaded as blobs by Rust; the tree is built on the head's tree (`base_tree`), so whatever else the repository holds stays untouched. The new tree is listed once to check GitHub stored every note byte for byte (a note that was altered is re-sent as a blob). Then `POST git/commits` on the head and `PATCH git/refs/heads/<branch>` without force.
9. If another device pushed in between (422), start over, three attempts at most; then leave it for the next trigger.
10. Remember: the base (every path where both sides now agree), the head commit and its ETag, and the hash cache. Rust writes it atomically to `<app data>/sync/<vault id>.state.json`.

A first push of 1,000 notes is a handful of requests, not 1,000: GitHub's secondary limits allow about 900 points a minute and a write costs 5.

### One spelling for every name (#184, #230)

Some disks (Windows, macOS) do not tell `plan.md` from `Plan.md`; git, GitHub and the phone do. Compared as plain paths, a rename in nothing but capitals is one note deleted and another one made. A computer cannot hold both, so it ended with two notes in the repository, or with none.

- **Who renamed it?** For each folder and file name that the last sync knew, `oneSpelling` (`plan.ts`) looks at how both sides spell it. If the repository still has the old name and this device does not, this device renamed it. Otherwise the repository's name goes. A name that the last sync did not know, or that one side has in two spellings, is left alone: these are two notes (`caseClashes`).
- **Then it is made so** (`spellAlike` in `engine.ts`): here with `respell` (Rust, a plain rename; folders first), in the repository with a commit that moves the entries, and in the base. A pass that is cut short in between finds both sides alike the next time and goes on.
- **Every device follows the rule,** the phone too, although its disk could hold both. Otherwise a note written in `inbox`, which is `Inbox` by now, would start a second folder.
- **What cannot be renamed just now** (a program on Windows has a file in it open) takes no part in the pass under either name, and is listed. The next pass tries again. Until then the base keeps the old name: it is the only sign that this device has not followed yet (#251).
- **Only plain files are moved in the repository.** The backend lets nothing else into a tree (`check_tree_body`), so a file with git's executable bit becomes a plain one, as with any edit, and a link, a submodule or a name that sync would not write stays where it is (#250). The fake GitHub in the tests refuses the same.
- **A folder that holds only a link or a hidden folder here** is renamed like any other, so that new notes find it, also if the last sync did not know it; the link itself is never touched (#253).
- **An empty folder in other capitals** does not keep new notes out: `files::way_in` gives it the wanted name on the way to the file. Only on a plain way down from the vault, not through a link or into a hidden folder.
- **Known limits.** A device with an older doc-md does not follow: on a Mac or Windows PC the note goes from the disk and comes back only with the next change (its folder, not before the update), and on an older phone a note put into the folder's old name starts a second folder. The repository keeps every note. A note edited on the phone at the moment it is renamed on a computer may end as two notes; both are kept. A rename beats a deletion, as it does when more than the capitals change: if another device deletes everything in a folder while it is renamed here, its notes stay, and a note that a third device puts under the old name just then starts a second folder (listed in Settings → Sync).

### Rules that keep edits safe

- **A local file is only replaced or deleted while it is still the version the pass saw.** Every change names the blob SHA expected at that path; Rust re-hashes the file before it writes, and again when the new bytes are on the disk and only the rename is left (`files::replace_expected`), and answers "skipped" otherwise.
- **A look and the write that follows it are one step for every writer of doc-md** (`last_look` in `files.rs`: the main window, sticky notes, sync). A program outside can still come between the two, for well under a millisecond.
- **A note with unsaved text is never touched.** `applySynced` writes notes on the vault store's write queue, so no save can land in the middle; it skips a note that is dirty or has a save pending. Downloads (pictures and whatever else is not text) take turns with each other in a queue of their own: a save must not wait for the network, and the second look before the rename is what protects a file that changes meanwhile (#197).
- **An open note gets the pulled text before the file is written.** Anything typed from that moment sits on top of the pulled text and is saved after it. (The other order loses the pulled change: the editor would save its older text over it.)
- **The base only records agreement.** A path enters the base when both sides hold the same bytes, never because a step was "supposed to" have worked. Anything else is looked at again on the next pass, so a pass may stop anywhere (no network, a rate limit, iOS killing the app) and the next one reads the state correctly. A conflict copy with the same content is not written twice.
- **Deletes need a base.** Without one (first connect, lost state) a file on one side only is new, never a delete. Connecting always starts with an empty base.
- **A repository that is not what it was is never read as "it was all deleted".** The base means "both sides had this" only while the repository still holds the history the base came from. So: a branch that answers "not found" or "empty" after an earlier sync (repository deleted, renamed, emptied, token access lost) stops the pass with "Needs attention" and changes nothing. A head that does not build on the last synced commit (a force push, the branch moved back, the repository recreated) drops the base, and the pass runs as a first connect. A listing that comes back without a tree is an error, not an empty repository. The first version of the engine read a 404 as an empty repository and would have deleted every unchanged local file; the review caught it before any real sync.
- **A pass belongs to one vault.** `sync_status` names the open vault, and every other sync command has to name it back. If another vault was opened meanwhile (desktop), Rust refuses, and the store lets the old pass end before it loads the new vault's connection.
- **Pull writes are atomic** (temporary file beside the target, then rename), so a pass cut short never leaves half a note for the next one to "merge".
- **A freshly saved file is hashed again.** A file saved in the same clock tick as a scan can be saved once more without its size or time changing; a cached SHA would then hide that edit for good. Files modified within 2.5 s of a scan are not cached (git's "racy" rule).
- **The branch only moves forward.** No force push, here or in Rust.

### Token and transport (`src-tauri/src/sync/`)

- **Auth (v1):** a fine-grained personal access token with access to *only* the notes repository and the permission *Contents: Read and write*, pasted once per device. GitHub's device flow could replace this later (#114).
- **Where the token is:** the OS keychain, through `keyring-core` with one store per platform (`credentials.rs`): macOS Keychain, the iOS data-protection keychain (readable after first unlock, this device only), Windows Credential Manager, Linux Secret Service. The all-in-one `keyring` crate has no iOS support, which is why the stores are wired up one by one. Android has none yet (#79).
- **What JavaScript can do with it:** nothing. `sync_connect(repo, token)` is the one way in; no command returns the token. It passes through the webview once, in the password field, and the field is emptied before the request is made. The CSP (`connect-src ipc:`) already keeps the webview off the network.
- **Before anything is stored**, `sync_connect` asks GitHub about the repository with the token: it must exist, be **private** (a public one is refused), and accept a write (an empty blob, which changes nothing visible; an empty repository cannot answer that test and is given the benefit of the doubt). A token that is not fine-grained gets a warning.
- **Then it asks the person**, in a dialog of the operating system's ("Connect this vault to paperhurts/dm-notes?"), not of the page. Where the notes are about to be sent is the one decision a script running in the webview must not be able to make: without this, such a script could connect the vault to a repository of its own with a token of its own, and sync would then upload the notes there.
- **Repository and branch are stored with the token, in the same keychain entry.** They were first kept in a file beside the sync state, but the webview can make any folder "the vault" (#117) and then write files in it, so a file could have been rewritten to send the token to another repository. JavaScript can read the repository and branch (`sync_status`); only `sync_connect` can set them.
- **A keychain that does not answer is not a vault without a connection (#158).** `sync_status` says what the keychain did when it was asked: `ok` (the vault is connected, has no saved connection, or has a damaged entry), `failed` (it could not be read, for a reason that may pass by itself: the computer asleep, the screen locked, no keychain service running yet), `refused` (a person said no to the system's permission prompt) or `waiting` (it has not answered yet). `problem` holds the reason in plain words, from the system's status code where there is one. `hasState` says whether this device holds sync state for the vault, that is, whether it has synced here before.
  - *Why it matters:* the repository name lives in the same entry as the token, so a failed read leaves the app knowing nothing. It used to report that as "not connected", and the Connect form came up. Connecting again works, but it is a first connect: the sync state is dropped, and a note deleted on another device since the last sync comes back.
  - *One read at a time, off the request:* the keychain is asked on a thread of its own, at most once per vault at any moment; whoever asks meanwhile waits for that read. `sync_status` waits three seconds and then answers `waiting`; the read's answer follows as the event `sync-status` to the main window. Before, a permission prompt nobody answered held the webview's request open for a minute, the webview sent it again, and the keychain was asked a second time behind the first prompt.
  - *What the page does:* in all three states Settings → Sync shows the reason and **Try again**, never the Connect form, and `connect()` is refused. Before the backend's first answer about a vault the store's status is `waiting` too ("not known yet"), not "not connected".
  - *Who asks again:* after `failed`, the store itself: on window focus (at the earliest 30 seconds after the last answer, because a prompt that closes hands the focus back to the window), on the five-minute clock, and when the phone app is shown. After `refused`, only Try again: asking unasked would put the prompt back in front of the person who just said no. While the answer is still out (`waiting`), only Try again, and it joins the read that is under way. The page asks one question at a time, and a sync asked for while one is out waits for it.
  - *A late answer* (the `sync-status` event) is taken while the keychain is unread and for the open vault only. When it arrives while a question is on its way back, that question decides: it may still say `waiting`, and it knows which vault it asked about.
  - *Loud only where there is something to lose:* the top bar shows an unread keychain only for a vault with `hasState`, and only then does the screen say that a connection should still be saved. Where there is no keychain to open, every vault is "unread", and someone who never used sync should not get a red badge for it.
  - *When the backend cannot be asked at all* (`sync_status` itself fails), the page calls that `unasked` and says "Sync status unavailable": "could not ask" is never turned into "not connected", and the keychain is not blamed for it.
  - *Also:* a keychain that could not be opened (a Linux session whose Secret Service starts after the app) is opened again the next time it is needed, instead of the failure being kept for the whole run. A connect or disconnect that happens while a read is under way wins over what that read saw. A store that panics ends its read as a failure; left open, the read would have kept every later question about that vault waiting. The Keep import takes the vault's id from the sync store, so that an import does not ask the keychain. An entry that is there but is not one the app wrote (`Damaged`) still leads to the Connect form, with a line saying that connecting again starts over as a first connect.
  - *How it was found:* the app was started while the Mac was asleep. In that state ("dark wake") macOS shows no dialogs, so a keychain read that needs a permission prompt fails with `errSecInDarkWake`.
- **`github_api(method, path, body, etag)`** is how the core talks to GitHub. Three checks, all in `github.rs`:
  1. *Where:* the host is always `api.github.com`, TLS only, redirects off. `path` is relative to the connected repository, so another repository cannot even be named.
  2. *What:* only the shapes a pass uses (`check_api_call`): read the branch, list a tree, read a blob, read history from a commit, create a tree, create a commit, move the branch, and the one set-up commit. A tree may only hold regular files (mode 100644) at paths a vault can produce: no dot-files or dot-folders such as `.github/`, no links, no submodules; `.gitattributes` only with its one fixed line. A commit is a message, a tree and one parent. Moving the branch takes a commit SHA and never `force`.
  3. *In what order:* writes must follow from the repository's state as GitHub reported it in this run (`Session`): list only the current head or a tree made on it, base a tree only on the head's tree or one made on it, commit only such a tree on the current head, move the branch only to such a commit. When GitHub reports a different head, everything built on the old one is forgotten. An ETag from JavaScript is forwarded only if this run knows the head it stands for.
- **Every sync command refuses any window but `main`.** Sticky notes and the capture overlay have no business syncing. This keeps accidents out; it is not a wall between windows, which all run the same app code and today share one set of permissions (#116).
- **File commands** resolve vault-relative paths themselves (`files::resolve` refuses `..`, absolute paths, backslashes, drive letters). `files::inside` then refuses a path that goes through a link, leaves the vault, or is spelled differently on disk than in the request (on Windows `VSCODE~1` is `.vscode`; where capitals do not tell names apart, `Node_Modules` is `node_modules`). `files::way_in` is `inside` for a file about to be written, `files::respell` changes the capitals of a name ("One spelling for every name" above); both look at the way there before they rename anything.
- **State outside the vault:** `<app data>/sync/<vault id>.state.json`; beside it, while the vault must not sync, `<vault id>.unconfirmed` ("First connect" below); the connection is in the keychain. The vault id is the constant `mobile` on a phone (the vault's absolute path changes at every app update) and a hash of the vault path on desktop, so each desktop vault has its own connection and token. If the state is lost, the next pass behaves like a first connect: safe, at worst a deleted note comes back.
- **HTTP:** `ureq` 2 with rustls and bundled roots, on a blocking thread; API version pinned to `2022-11-28`.

The points in 2 and 3 above came out of the security review of the first Rust commit, and the dialog, the keychain entry and the spelling check out of a second, independent one (both recorded in `tasks/lessons.md`).

### "Last edited" survives a pull

Git keeps no per-file times, and a pull rewrites files, so every pulled note would look edited just now and the phone's home grid (sorted by `VaultEntry.modified`) would lose its order.

- Each sync commit's message is `Sync from <device>` plus one line, `doc-md-times: {"<path>": [<modified ms>, "<first 10 characters of the blob SHA>"]}`, for the files it pushes.
- A pulling device reads commit messages from the head backwards (`GET commits`, 100 a page, at most 10 pages) until it has a time for every version it is about to write, or reaches the commit it already synced. A time counts only for the exact version it names, so an edit made on github.com never inherits an older time; it gets the head commit's date instead.
- The pulled file's modified time is set through the atomic write. A merged note gets the later of the two sides' times. `compareCards` and `vaultStore.notes` are unchanged: the file's own time stays the one source for sort order.
- The Keep import (#74) then only has to set file times from Keep's timestamps; sync carries them.

### Conflicts

- This device's text stays in the note. The other version is written beside it as `Name (conflict from <device> YYYY-MM-DD HHmm).md` (`conflictCopyPath`; the device is the one whose sync commit pushed that version, "another device" when unknown). Both are pushed, so every device ends up with both.
- Notes merge line by line first (`merge3.ts`, on `node-diff3`). Two refinements for notes: lines keep their own line endings (CRLF and a missing final newline survive), and a block that both devices changed without adding or removing lines is settled line by line, so ticking two neighbouring checklist items on two devices merges.
- **Sticky notes** (desktop) are their own windows with their own copy of a note. A sticky now follows the file while nothing typed is waiting, and its save goes through `saveNote` (`services/noteSave.ts`), as the main window's does since #203: other lines are merged in, and if the same lines changed, the text typed there is written and the other version is kept as a conflict copy ("from elsewhere": nobody knows who wrote it). Before this, a sticky left open would put its old text back over a pulled change the next time anything was typed in it (#115).
- After such a sync the app shows a notice ("“Groceries” was different here and on GitHub. Both versions were kept.") and Settings → Sync lists every conflict copy still in the vault (found by name). Resolving is: compare, keep what you want, delete the copy. A screen to do that side by side is #113.
- A note renamed on one device and edited on the other between syncs ends up as two notes, because a rename is a delete plus a new file and the edit wins over the delete (#111).

### First connect

The token has to be stored before the preview can run, so a stored token is not a yes. Where the yes is kept, and what goes by it (#180, #182, #186, #187):

- **The backend keeps a mark, `<app data>/sync/<vault id>.unconfirmed`: an empty file that means "must not sync".** It is written before a token is stored and before one is removed. `sync_confirm` takes it away once the person has agreed to the preview, and names the repository and branch they agreed to; if the connection is another one by then, it is refused. After a Disconnect the mark goes when the token has gone. So the app can end between any two steps, and what it leaves behind does not sync.
- **The keychain entry has a yes of its own,** the field `agreed` (`Stored` in `src-tauri/src/sync/mod.rs`), and both have to be right: `agreed` in the entry and no mark beside the sync state. The mark alone was not enough, because the keychain can outlive the app's data: iOS keeps an app's entries when the app is deleted, and the Windows uninstaller can delete the data without them. After a reinstall the mark was gone, the token was not, and a connection nobody had agreed to counted as agreed (#195). The entry alone would not be enough either: a keychain that lets go of nothing cannot be changed. `sync_confirm` writes the entry first and then removes the mark.
- **An entry without that field counts as agreed.** Connections made before it existed carry on without a question.
- **Rust goes by it, not only the page.** For a vault without the yes every request to GitHub that is not a `GET` is refused, and no picture is written. It is looked at last, after the keychain has answered, because a permission prompt can stay open for minutes. A mark that cannot be looked up (a disk error) also refuses; `sync_status` does not report it as `unconfirmed` though, because the page removes the token of a vault that is.
- **Changes to one vault's connection wait for each other** (`SyncHost::turn`), so a connect in the middle of a disconnect cannot store a token and lose its mark.
- **The last word counts.** Every Connect and every Disconnect gets a number per vault, in this run (`SyncHost::decide`, taken before the system's question and before GitHub is asked). A connect whose answer comes late, from a dialog behind the window say, stores nothing once there is a newer number (`save_connection`), also when the page that asked has started over since (`give_up_connects`), and it is taken back only while its own number is the last one (`sync_disconnect` with `decision`). So something that was given up can neither replace nor remove a connection made after it.
- **In the page the question to ask is `syncStore.active`,** not `status.connected`: connected, agreed to, and nobody has just said no. Everything that starts a pass or shows the connected screen goes by it.
- **Connect, Combine and sync, Cancel and Disconnect belong to the vault they were started in.** Opening another vault takes the permit away (`leaveVault`, before the backend has switched), and an answer that arrives afterwards still finishes its work for its own vault: a token stored for a connect that nobody waits for any more is removed again, unless somebody has connected or disconnected that vault since. `sync_disconnect` is the one command that names a vault which may no longer be open.
- **Disconnect stops a running pass too.** Each pass holds a permit that Disconnect replaces; from then on every call of that pass that talks to GitHub or saves the sync state is refused (`whileWanted` in `sync.svelte.ts`), so it ends at its next step. A change to the vault asks for the permit when its turn comes (`vaultStore.applySynced`), because others can stand before it: a slow save, or a long download. Only a request already on its way still arrives at GitHub; a picture that was being downloaded is not written any more (`finish_download` compares the vault's number, see "The last word counts").
- **A token that could not be removed is said out loud** (`syncStore.tokenLeft`), above whatever else Settings → Sync shows, with the reason and a **Remove token** button. The app tries once by itself at each start or opening of that vault, never in a loop: on a Mac each try can bring a permission prompt. `sync_disconnect` answers `gone`, `left` (with the reason, and whether the mark is on the disk) or `superseded`. Only when the mark could not be written either does the page remember the no by itself (`unconfirmed` in `localStorage`, `doc-md-sync`); a second record in the normal case would overrule a yes given later in another build.
- **Nothing asks for the connection before the vault is ready** (`vaultStore.ready`), not even Try again or a click on the window: a pass started then would write notes that the list being made does not have. The Sync screens say "Opening your notes…" until then.
- **What an older version does with the mark:** it does not know it. Going back to 0.3.1-main.475f380 or earlier while a token is left over would sync that vault again. And a vault that is disconnected and connected again in the older version keeps a mark from before, so the newer version disconnects it at its first start. Disconnect before going back; connect again after coming forward. The older version also knows nothing of folders that are left out: at its first sync it takes the notes behind a link, or in a folder it hides, for deleted, and deletes them everywhere.
- **The first sync after the update from there:** the older record does not say what was left out. So the first pass reads the whole list once, even if the record calls itself settled (#262): a note that the older version had dropped for its capitals comes back. The sign of an older record is that `cannotHold` is missing (`leftOut` is not enough: `fb81e8b` adds it to a record that it otherwise takes over). It does not come back if something new has the old name meanwhile, such as a note put into the folder's old spelling: then the two clash, and Settings → Sync lists what is not here. And if the vault holds a hidden folder (`.obsidian`, `.git`), a folder that was deleted or renamed after the older version's last sync comes back once, because nobody can tell whether it became the hidden one. This is on purpose: the other way round, notes could be deleted. Let the older version sync before updating.
- **The protection is each device's own.** A folder that is hidden or replaced by a link on a device with an older doc-md is deleted everywhere, on the updated devices too: from the repository, it looks like any other deletion.

Known gap, filed: **an older copy of the vault put at its path** (a backup, say) counts as the same vault (#293). Most of its files are there, so nothing looks missing: notes made since are deleted everywhere if they are fewer than the limits of the next section, and newer texts are replaced by the old ones. Disconnect first, put it back, connect again. Then nothing is deleted, but the text on this device wins the name: a note changed since the backup has the old text again, on every device, and the newer one is the conflict copy beside it.

On a computer only one copy of doc-md runs at a time (#185): two would both sync the vault, and Disconnect in one would not reach the other. See `docs/TECHNICAL_CONTEXT.md` → "One running copy".

Connecting checks the token, then runs a **preview** (`previewSync`: reads both sides, writes nothing) and shows it:

> **Connect to paperhurts/dm-notes** — This phone has 12 notes (9 KB). paperhurts/dm-notes has 340 files. 10 files only on this phone: uploaded. 338 files only in the repository: downloaded. 2 files in both with different content: both versions are kept. **Nothing is deleted or overwritten.** [Cancel] [Combine and sync]

- Nothing syncs until the button is pressed; until then the app says "Not connected". Cancel removes the token again, and so does closing the app on this screen.
- **Empty repository:** the Git Database API refuses one (409; confirmed against GitHub on 2026-12-12, as was the Contents API accepting the first commit), so the first commit is made through the Contents API: a `.gitattributes` holding `* -text`. That line stops git from converting line endings in a clone of the notes (on Windows it otherwise could, and every note would look edited). It is a dot-file, so it never appears in a vault. A repository that lacks the file gets it with the first push.
- **Empty vault:** everything is pulled. **Both have files:** the union; same path with different content keeps both (there is no base to merge against).
- Desktop adds a warning when the vault folder is itself a git repository.

### When many files are missing, sync asks (`missing.ts`, #188)

A file that both sides had at the last sync and that is not here now was deleted here: that is how a deletion gets to the other devices. But the same is found when another folder is at the vault's path, when the drive with the vault is not connected and its folder is empty, or when a cloud program has emptied it. Until 2027-01-02 a pass then deleted every note from the repository, and every other device followed. Nobody can tell these cases from a clean-up, except the user, so a pass now stops and asks.

**When** (`countMissing`, `mustAsk`). Counted after both sides are read and before anything is changed, over the files of the last sync that the repository still has:
- at least five are missing, and they are half of them or more; or
- more than a hundred are missing; or
- in a vault of fewer than ten files: none is here with the text it had, and at least two are missing. (A file that only shares a name, `README.md`, may be anybody's. In a larger vault this rule would be wrong: a program that tidies notes may have written every one of them anew.)

It also asks when this seems to be **another folder although nothing is missing any more** (`isAnotherFolder`): nothing here is as it was, most of the synced files are gone, and there is something here that would be sent. That happens when another device renames or deletes the missing notes while the question is open. Without this rule the question went away, and the wrong folder was synced over the vault. There is nothing to delete then, so the card has one button only, "Sync this folder".

If the last sync had two files whose names differ only in capitals (a phone can), names are compared as they are written, so that one does not stand for the other.

**What is not counted:**
- What doc-md itself did, in a journal (`sync/ownChanges.ts`; kept by `services/ownChanges.ts` in localStorage, so that it also holds if the app ends in the middle). It holds deletes, renames and moves *in their order*. These rules keep it from vouching for a loss that nobody has agreed to:
  - **Each file is noted with the text it had** (its git hash, taken from the disk right before the delete or move), and the entry only counts for a file that had this text at the last sync. A name alone says nothing. The `README.md` that the user deletes may be that of another folder, which is at the vault's path by now, or one that was written after the synced one had gone. The journal knew names only until the second review on 2027-01-02, and most ways to lose a note that it found came from that.
  - It is noted *file by file*, from what is in the folder on the disk at that moment. The folder's name would also cover the notes that another program had taken out of it before.
  - A rename or move only says where to look. If the file is not there either, it is missing. If what is there has another text, it may have been written in since, or it may be the `README.md` of another folder. So it counts as missing when any other file is missing, or when sync has already asked and nothing here is as it was; otherwise it counts as the same file. The price is an old version too many: "Bring them back" then also brings the note back under its old name.
  - What is put back from Recently deleted is taken off the list, by its id there: the file may be back under another name (`Work 2`).
  - An entry goes when a pass that began after it has ended well, except for files that took no part in that pass (`ownChangesLeft`). All go when the vault is connected (`forgetOwnChanges`), and a vault that has never synced has none.
  - It is kept from the first moment after a start. Sync itself asks which vault is open only when all notes have been read, which takes seconds in a large vault. So the journal remembers what the backend calls each vault (`doc-md-vault-ids`) and names it with its own questions. It does not use the id that sync is bound to, which may be that of the vault before, and it must not change it: a pass that is still running for that one would go on in the new vault. The backend refuses an id that is out of date.
  - What cannot be found out is not noted: a file in iCloud only, a note that another program took a moment before, a list that could not be saved because the storage is full. The price is a question too many, never a note. The same goes for a note that was edited *and* deleted or moved in doc-md before the next pass: its text is not that of the last sync. And for a folder that was put back under another name (`Work 2`) and then deleted again before the next pass.
- What was moved or renamed in another program: its text has arrived under a new name. Each new file accounts for one missing one. An empty file accounts for a missing empty one, but is no sign that this is the right folder.
- What takes no part in the pass (iCloud only, a linked folder, a name this device cannot hold, a second spelling of a folder): it is not deleted either. What is counted has to be what would be deleted, so clashing capitals are judged by the names that `spellAlike` is about to give.

What a pass has lost sight of (`lostSight`, see "What does not sync") does count. Another folder with a `.git` in it would otherwise get no question: the new hidden folder makes every missing note look as if it might be in there.

**While it waits** (`PassStatus` "missing") nothing is sent, fetched, renamed or deleted. Passes go on looking, and if the files are there again, sync carries on by itself. The state remembers that it has asked (`asked`), also over a restart and over an answer that did not get through: from then on *any* missing file is a reason to go on asking. A folder that is being copied back would otherwise slip under the limit when most of it is there, and the rest would be deleted. And once asked, the folder has to show that it is the right one: if none of its files is as it was, a third folder with files of the same names may be there, so it goes on asking as long as something would be sent. If the history of the repository is rewritten while the question is open, the files are still counted over the old record; only then is it forgotten.

**The answers** (`SyncConfig.answer`) are good for one pass, the next one, and are about the question that was on the screen:
- *Bring them back* forgets the record of every file that is not known to be here as it was, and saves the shorter record before the first file is written. What has no record is new on the side that has it, so none of them can be deleted in that pass, and a note of the same name in the other folder becomes a conflict copy instead of replacing anything, also if it can be read only later (in iCloud, locked). What was deleted or moved on purpose (`explained`) keeps its record: that answer does not undo it. So does a note that waits for the new capitals of its folder (#251). If nothing is missing by then and something is as it was, the folder is back, and it is an ordinary pass.
- *Delete them everywhere* covers the files that were shown. The rest is measured by the same rule once more. A note that was edited on another device since the last sync stays and comes back: an edit beats a delete. The card counts these (`stay`), and says so; if it is all of them, it does not offer to delete.
- Both send what is only here (`onlyHere`) and what is different here (`changed`). The card lists the two apart, because the second answer makes the different ones replace the versions on GitHub (unless they were changed there too: then both are kept). Whether a file is different goes by its name alone, also if its text is that of another missing note, as with daily notes from one template. A note that was moved here while another device deleted it is sent as well, so it is among them. If five or more have come that it did not show, this is another folder than the one it was about, and it asks again.
- An answer that does not get through (no network) is used up. The question stays, and says why.

**On the screens:** the card `MissingFiles.svelte` on both Sync screens (its words: `describeMissing`), a notice with "Show" for as long as the question is open (`SyncNotice.svelte`), and on the phone the menu's sync row leads to it. Delete always asks once more. Bring back does so when files would be uploaded, and on a computer always: if the drive is just not connected, files that are brought back into its empty place turn the ones on the drive into an older copy (#293). On a computer the card also names the folder and says what to do when it is the wrong one: nothing, just put the right one back. It does not offer Disconnect, which would cost the right folder its connection.

**What it does not catch:** a loss below the limits still syncs as a deletion, also several in a row; a vault with one note; a folder whose sync record is lost or whose repository was rewritten (that runs as a first connect, which deletes nothing); an older copy of the vault (#293).

**A harmless question too many:** if the app ends right after it has carried out another device's delete of *all* notes, and something new is written before the next pass, sync asks. Either answer is right then.

**Files that come back survive an app that ends in the middle (#292).** What a pass has lost sight of is dropped from the record and comes back as if it were new. That was only done in memory: if the app ended after the first few, the next pass found the rest in its record and not on the disk, and deleted them. The shorter record is saved first now.

### When it runs (`sync.svelte.ts`)

One pass at a time; asking during a pass makes exactly one more follow it.

- **Everywhere:** when the vault is ready at start-up, 20 s after the last change on this device (typing bursts become one commit), and **Sync now**.
- **Phone:** when the app comes to the foreground (after `refreshFromDisk`), and when it is put away (`syncStore.beforeSuspend()`: save what was typed, then a pass, without waiting out the 20 s), so a note jotted down and pocketed reaches the repository. See "Finishing after the app is put away" below for what that takes on iOS.
- **Desktop (main window):** on window focus (at most every 30 s), when 5 minutes have passed since the last pass, and after changes made by other programs (the file watcher). See "A clock that does not live in the page" below for how the waits are kept in a hidden window.
- Offline or "other devices keep pushing" only change the status row; the next trigger tries again. After a rate limit a timer starts the next pass when the pause GitHub asked for is over. A refused token, or a repository that is gone, stops automatic passes until **Sync now** or a new connection.
- The status never says "Synced" when it is not: a file that could not be written here (disk full, read-only) turns the row into "1 file could not be updated" with the reason, and files that are only waiting for the next pass show in the headline ("Synced 2 min ago, 1 waiting").

### A clock that does not live in the page (desktop)

A hidden window's page timers stop. Measured on the Mac (2026-12-12, the "sync test" app, three 5-minute timers running):

| Window | Timers due | Fired |
|---|---|---|
| Behind another app's window | 17:41:15, 17:41:54, 17:42:29 | all three, on time |
| Hidden (⌘H) at 17:43:34 | 17:46:15, 17:46:54, 17:47:30 | none |
| Hidden, with the clock below | a pass due 5 min after 17:48:22 | 17:53:24, and a commit made in the repository meanwhile was fetched |
| Hidden, one clean copy of the app, with the clock below | a pass due 5 min after 18:08:56 | 18:13:57, and nothing in between |

So a note from the phone did not reach a hidden desktop app until its window was used again. That is what had happened earlier the same day: pushed by the phone at 13:34, not on the Mac at 13:41, there at 16:29 once Sid was back at it.

- **The clock is in Rust** (`src-tauri/src/sync/heartbeat.rs`): a thread that sends the main window a `sync-heartbeat` event once a minute. Desktop only.
- **The page decides** (`syncStore.heartbeat()`): start a pass if an edit has waited out its 20 s, or if 5 minutes have passed since the last pass started, whatever started it. Otherwise nothing. The 5 minutes carry half a tick of slack: a pass the clock started begins a few milliseconds after its tick, and the tick five minutes later would otherwise find "4 min 59.98 s" and wait a sixth minute, every time (seen in the first run).
- **Two clocks, one question.** The page's own one-minute timer calls the same `heartbeat()`. It is all there is in a browser, and it is enough while the window can be seen; hidden, the Rust clock carries on. Asking twice does no harm: the answer depends only on the two timestamps. (In the last run the page's one-minute timer kept firing while hidden as well, which it had not done for the 5-minute timers before; being woken once a minute may be what keeps it going. Nothing relies on that.)
- The 20 s timer after an edit stays, so a visible window still pushes on the dot.
- Not covered: a change made by another program while the window is hidden is noticed by the watcher's own debounce timer, which is a page timer too. It is still pushed by the next 5-minute pass, which scans the disk; the file tree on screen catches up when the window is shown.
- Phones do not run this clock. iOS freezes a hidden app whatever its clock says; they sync as the app is hidden and shown.

### Finishing after the app is put away (iOS)

The September design, and the first build, made "one best-effort pass when the app is hidden; iOS may cut it short, which is safe". On the real iPhone (2026-12-12) it was cut short every time. iOS freezes a hidden app's page about a second after it is hidden, and a pass is a chain of page-driven steps (page → Rust → page → …), so it stopped after the first. A note written at 16:38 and pocketed left the phone at 16:47, when the app was next opened.

What it takes, and why each part is needed:

| Part | Where | Why |
|---|---|---|
| A **background task** (`beginBackgroundTask`), taken the moment iOS posts "did enter background" | `src-tauri/src/background.rs` | Keeps the app's own process running for the roughly 30 s iOS grants, and with it the Rust side's network calls |
| The page's hook called with **`callAsyncJavaScript`** | same | WebKit runs the page in a process of its own and freezes it separately. It keeps that process running until the promise of a `callAsyncJavaScript` call settles. A plain script call, or a Tauri event, wakes the page for one turn only |
| The hook, `window.__docmdEnterBackground` | `src/lib/services/background.ts`, registered by `syncStore.start()` | The page decides what the work is: `beforeSuspend()` (everything is saved, `vaultStore.saveAll()`, then a pass). The promise settles when the note is saved and the pass has ended (or given up), and never rejects |
| Ending the task on every path | `background.rs` | When the hook finishes; when iOS says the time is up; when the hook cannot be called. iOS kills an app that holds a task past its time |

- The page's own `visibilitychange` handler still calls `beforeSuspend()` too (it is all there is on other platforms). The two calls make one save and one pass, unless the second save wrote something the pass under way may have missed.
- Still true: a pass that iOS does cut short (no time granted, half a minute not enough for a large upload) is safe, and the next pass picks up where it stopped.
- Checked on the iPhone (2026-12-12, development build): app put away at 17:38:59, the note in the repository at 17:39:02. Only the two native parts together were tried on the device. That each is needed on its own is reasoning from how iOS and WebKit treat the two processes, not something measured; if this is ever simplified, try the simpler form on a phone first.
- Checked on a TestFlight build as well (0.3.0 (7), 2026-12-12), where the page talks to Rust over Tauri's custom protocol instead of the development build's `postMessage` fallback: a note last saved at 20:11:00.9 as the app was put away was in the repository at 20:11:06.
- Android (#79) will need its own answer; nothing calls the hook there.

### What does not sync

Dot-files and dot-folders (`.git`, `.obsidian`), `node_modules`, `target` (the file tree's own rule, shared in `is_skipped_name`), links (symlinks, and folder junctions on Windows) and anything reached through one, files that iCloud Drive has moved off the disk (macOS 13 and older leave a hidden `.<name>.icloud` in their place, #209; from macOS 14 on, files keep their names and are read as usual), files over 50 MB, files nested more than 20 folders deep (as deep as the scan and the file tree read), files and folders that cannot be read at the moment (held by another program, no permission), and names this device cannot hold (Windows: `: ? * < > | "`, reserved names, a trailing dot or space; on Windows and macOS: a second file or folder whose name differs only in capitals, so `Inbox/` beside `inbox/`, where both came to be on their own; a rename from one to the other is followed, see "One spelling for every name"). Such files are left out on *both* sides: never written here, never deleted there. Settings → Sync lists them with the reason. Empty folders do not exist in git and are not carried.

The rule behind that list: **a pull may only write where the next scan will look.** A file written somewhere the scan does not read would be missing from the next pass's view of the vault, and "in the base, not in the vault" means "deleted here": the pass would delete it from the repository and from every other device. So the core leaves out every path the scan cannot see (`pathProblem`, `isIgnoredPath` in `plan.ts`), Rust refuses to write through a link (`files::inside`), and a file that is there but unreadable is reported as such instead of as gone (`files::hash_files`).

**The same holds for the scan itself: whatever it skips although it is there, it has to name** (`Scan::left_out`, #200). Before, a synced folder that was moved to another disk with a link in its place, or whose permissions were gone, was simply not in the list, and the next pass deleted it from the repository and from every other device. Now:
- Only the vault folder itself failing to open fails the scan. Anything below it that is a link, or cannot be looked at, goes into `left_out` with the reason. That includes "not found" for a name the folder had just listed: a drive that is pulled out in the middle answers the same as a deleted file. This reason, `gone`, holds for the one pass only; the next one decides (below).
- The engine leaves out such a path and everything below it, among the files, in the base and in the repository (`insideAny` in `engine.ts`; spelling is compared loosely, because leaving out too much only costs time; only what the scan did list under exactly that spelling is something else, such as a folder `Projects` beside a link `projects` where capitals count). Settings → Sync names the folder, not each file in it.
- What another device changes there meanwhile is remembered as `waiting` in the sync state. When the folder can be read again, the next pass fetches it, even if nothing else has moved. As long as it cannot, an idle pass still costs one free request.
- The state also remembers what was left out (`leftOut`). A link that is then renamed or removed takes its notes out of sight without saying anything about them, so for paths that were in it, "not there" does not mean "deleted here": they are dropped from the base (`lostSight`) and come back from the repository as ordinary notes. Deleting such a link therefore never deletes its notes elsewhere; whoever wants that deletes the notes that came back.
- **Moved out of sight is not deleted either** (`outOfSight` in `engine.ts`; #209, #217). If a note is missing and something is left out that was not there before, under its name or that of a folder it was in, it was moved and then left out. If a whole folder is missing and there is a new hidden folder beside it (another program renamed `Projects` to `target`), it was renamed. In both cases its notes are dropped from the base and come back, and Settings → Sync names the hidden folder. If the folder above has a new name as well, there is no telling where the hidden one was, so every folder that is missing now counts (#252). A name that changed in nothing but capitals is not a new one, and what the last pass itself wrote does not show that a folder is still there.
- **A pass that sees something go leaves the decision to the next one, together with what that needs** (`unsure` in the sync state, #200, #234): what was gone, what had been left out there before, and what had just turned up. Without it, a folder that is moved and linked while a scan runs would look, one pass later, like a deleted one. What a scan found left out is stored before the pass talks to GitHub, because the pass may break off there (#252).
- **Known limit:** a link or hidden folder that appears and goes again between two passes leaves no trace, and what was moved into it counts as deleted. The notes are still in the repository's history.

**Notes repo:** `paperhurts/dm-notes` (private), not the doc-md code repo, which is public. Do not also commit to the synced folder by hand with local git. Cloning the repository elsewhere to browse history is fine.

### Where this differs from the 2026-09-27 design

| Design | Built | Why |
|---|---|---|
| Blob SHAs via WebCrypto in the webview | Hashing and file bytes in Rust; a small SHA-1 in TypeScript for note text and for the fake GitHub | `crypto.subtle` does not exist in the on-device dev build (plain http from the Mac); hashing photos in the webview would block typing; base64-ing a photo through JavaScript costs several times its size |
| Create a blob per file | Notes inline in the tree request, other files as blobs | A big first push stays within GitHub's limits |
| `github_api` allows paths under the repository | Path relative to the repository, shape and content checks, and the order of a pass | Security review of the first commit |
| Repository and branch in a state file | In the keychain entry with the token; connecting asks through a system dialog | Second security review: a file can be rewritten from the webview |
| A changed head is simply compared with the base | First checked to build on the last synced commit | Data-loss review: a rewritten or recreated repository read as mass deletion |
| `keyring` crate | `keyring-core` plus per-platform store crates | `keyring` v4 has no iOS support in its all-in-one mode |
| Conflict copy named after this device | Named after the device the *other* version came from | The copy holds the other version; the name should say whose |
| "Set file times or store `updated:`" (open question) | Edit times in the commit message, file times set on pull | Sid, 2026-12-11. Notes stay untouched |
| Compare API for history | `GET commits` from the head | One fewer endpoint to allow, and it also serves a first connect |

## Mobile shell, Keep-style (#73)

**Home**
- A search bar at the top (tap to open search), with a label-chip row under it (labels = `#tags`).
- **Pinned** section, then **Others**, each in a 2-column masonry grid sorted by last edited. The grid shows **every note in the vault**, not just quick notes (Sid, 2026-09-27).
- Card: title, a light rendered preview (about 8 lines; checklist items show ☐/☑, up to 6), the first image as a thumbnail, and tag chips. There are no per-note colors; the theme sets the look.
- Tap opens the note. Press and hold selects it (#174, see "Selecting notes, and Recently deleted" below; until then it opened a sheet with the same four actions). Questions are in-app dialogs, never native `confirm()`, see tasks/lessons.md.
- Bottom bar: "Take a note…" · new checklist · photo, plus a floating **+** button.
- The drawer has Notes · Archive · Recently deleted · Labels · Folders (the full vault tree) · Settings.

**Note screen**
- Back (saves) · pin toggle · overflow menu (labels, archive, delete).
- A title field (blank means the file is named by timestamp, see below), then the **CodeMirror live-preview editor** already built for desktop, including tappable checkboxes and markdown list continuation on Enter.
- A **keyboard toolbar** stays above the iOS keyboard (via `visualViewport`) with: ☐ checklist · • bullet · H · B · I · `[[` · `#` · 📷 photo · undo/redo.
- An "Edited 3:42 PM" footer.

**Note metadata is frontmatter:** `pinned: true`, `archived: true`. State changes never move files, so wikilinks and sync stay stable, and desktop can read all of it.
**Where quick notes go:** `inbox/` by default (configurable in Settings). The title field sets the filename. Untitled notes are named `YYYY-MM-DD HHmm.md` and the card shows their first line.
**Safe areas:** `viewport-fit=cover` and `env(safe-area-inset-*)`. All 7 themes work, Hot Dog Stand included.
**Deferred on mobile:** graph view, stickies, screenshot capture, transcription, and kanban drag-and-drop (HTML5 DnD doesn't work with touch). Boards open as markdown until a touch interaction exists.

### As built (M2, 2026-12-09)

The shell follows the spec above, with these differences and additions. Code: `src/MobileApp.svelte` and `src/lib/mobile/`.

| Spec | Built | Why |
|---|---|---|
| Photo button on the bottom bar and 📷 on the keyboard toolbar | **Not in M2.** They arrive with M5 (#75) | Sid, 2026-12-09: photos are their own milestone |
| Frontmatter shown as in desktop live preview | **Hidden in the phone editor.** The editor works on the note body; pin, archive and labels change through buttons and menus | Sid, 2026-12-09 |
| Tap the search bar to open search | **Typing in the search bar filters the grid.** From the main view it also finds archived notes | One screen fewer; results are the same cards |
| Title field above the editor | **Title field in the top bar** (Back · title · pin · menu) | Saves a row of a screen that is half keyboard |
| Drawer → Folders (the full vault tree) | **Folders filter the grid** to that folder. No rename/move on the phone | Those stay on desktop and in the Files app |
| — | **New notes are drafts.** "Take a note…" opens the editor at once and the file is written by the first save that has text or a title. An untouched note leaves nothing behind. Deleting one closes it at once, before anything else that is still being written: the next one may get the same name (#255) | iOS only raises the keyboard for a focus made inside the tap, so there is no time to write a file first |
| — | **Checkboxes and bullets stay rendered on the line being typed** (`listWidgetsOnActiveLine`, phone only) | The current checklist item is the one you most want to tick |
| — | **Only a title that somebody typed renames the note** (#254). Until then the field follows the file's name | A name from a computer may have signs that a typed title loses (`C# notes`), or be newer than the field |
| — | **Clearing the title of a named note puts the name back.** Only notes created untitled have timestamp names | A blank field should not rename a note to a date |
| — | **Autocorrect and auto-capitals are on in the note editor** (CodeMirror ships with them off; a Settings switch turns them off) | A notes app typed with thumbs wants them. In the iOS 27.2 simulator, with hardware key presses, Return on a checklist line then wrote two line breaks; on Sid's iPhone with the on-screen keyboard it does not (2026-12-11), so they are on by default. The hardware-keyboard case is #98 |

**How the keyboard is handled.** On iOS the keyboard does not resize the webview; it only shrinks `window.visualViewport`. `services/viewport.ts` mirrors the visible height into `--vv-height` and the shell (`.m-shell`) is sized to it, so the editor ends at the keyboard and the toolbar is simply the last row. It also undoes the page pan iOS applies to chase the caret, and sets `html.kb-open` so bottom bars drop their home-indicator padding. The iOS "Done" bar above the keyboard is turned off (`disableInputAccessoryView` in `tauri.conf.json`); the toolbar has its own hide-keyboard button. Toolbar buttons cancel `mousedown` so the editor keeps focus.

**Status bar.** With `viewport-fit=cover` iOS draws the clock over the page, in a colour chosen by the system's light/dark mode, not by the theme. When the top bar's background disagrees with the system mode, `MobileApp.svelte` puts a `Canvas`-coloured strip behind the status bar.

**Never losing a note.** The phone renames a file whenever its title changes and saves whenever the app is hidden, so M2 hardened the shared store (desktop gets the same protection):
- Auto-save, rename, delete and close run on one write queue in `vaultStore`, so a late save cannot land after a rename or bring back a deleted note.
- Creating or renaming never replaces another file: a taken name gets ` 2`, and Rust `create_file` and `rename_file` refuse an existing target.
- `visibilitychange` → hidden flushes every unsaved note immediately.

**Checked in the iOS simulator (2026-12-09, iPhone 18 Pro Max, iOS 27.2).** Home and note screens clear the status bar and the home indicator. "Take a note…" raises the keyboard by itself. With the keyboard up the toolbar sits flush on it, all buttons fit, and the page does not pan (the app logged `layout=956 visible=636 offsetTop=0`). The ☐ button adds a checkbox and keeps the keyboard. Return continues a checklist. Tapping a checkbox toggles it with the keyboard open (keyboard stays) and closed (keyboard stays away). Screenshots: `.verify/m2-simulator-*.png`. Sid's test on the real iPhone passed on 2026-12-11, including Return in checklists with autocorrect on.

**Debugging a TestFlight build.** Settings → Debug log shows the last 300 console lines and uncaught errors (`services/debugLog.ts`), kept across webview reloads, with a Copy button. It records viewport numbers each time the keyboard opens or closes.

**Open after M2:** following wikilinks and backlinks on the phone (#92); atomic file writes for ordinary saves on the computer (#93; sync's own writes are atomic, and since #174 so are the phone's saves). Sorting after a sync is settled: edit times travel with each sync commit (see "Last edited survives a pull"); the Keep import (#74) sets file times and sync carries them.

## Selecting notes, and Recently deleted (#174)

Sid's choices (2026-12-24): press and hold selects, as in Keep; deleted notes can be put back; the phone first, the computer as a second pull request (see "The computer's file list" below). Until then a delete removed the file at once, so making it easy to delete fifty notes called for a way back first.

**Selecting** (`MobileHome.svelte`, `SelectionBar.svelte`; the rules are pure functions in `selection.ts`)
- The one rule behind it: **only notes the view shows are ever acted on.** While selecting, search, the label chips, the menu and the + button are off, so the view cannot change under the selection. A note that leaves the view by itself (deleted or archived on another device) leaves the selection for good.
- The bars at the top and the bottom are replaced by bars of the same height, and a selected card gets a ring and a check mark that take no room: the grid does not move.
- **Select all** takes every card of the view, also those further down that are not drawn yet. The search is fuzzy, and a near match can even rank above a note that has the word. So in a search Select all takes only notes in which every typed word occurs, and a second tap on "Add 3 near matches" takes the rest.
- Pin and Archive switch off only when every selected note has it already. Labels show a tick (all), a dash (some) or nothing; a `#tag` in the text of every note belongs to the text and cannot be taken off there.
- **Typing in the Labels sheet narrows the list** (#273; `matchingLabels`, `labelToAdd`): labels that contain the text, those that start with it first, whatever the capitals. One box both finds and adds, so three things keep it from making labels nobody wanted:
  - A name that is there in other capitals gives the notes that label, not a second one.
  - The keyboard's done key (a blue ✓ on iOS 27) adds only when no label contains the text, or one is called exactly that. Otherwise it was typed to find one, and the key just puts the keyboard away. **+** always adds.
  - The sheet stands on the bottom edge, so a shorter list would move the box down while one types. From the first tap into the box the sheet keeps its full height (`tall` in `BottomSheet.svelte`).
  - Autocorrect and spell check are off in the box, as in the search bar: what is typed may be half a word.
- What could not be done stays selected, and the app says how many.
- **A hold is judged by the times of the touch as well as by a timer** (`NoteCard.svelte`). When the page is busy (a search in thousands of notes, the grid being drawn again), its half-second timer starts late, and a hold that long opened the note instead. The other way round, a timer that is late waits a moment longer, so that a lift or a scroll the page has not heard of yet still counts.

**One batch is one step** (`vault.svelte.ts`: `deleteNotes`, `restoreNotes`, `editNotes`). Each runs as one step on the write queue; the tree, the indexes and the listeners hear of it once, at the end. The next sync pass then finds all of it and makes one commit (a pass that is already running may take a part, then it is two). An open note's last typing is saved before it is moved, so it is in the kept copy; if that save fails, the note is not deleted. The same goes for a new note that has only a title, also one that is still being typed when Delete is tapped (#213); a new note leaves the screen at once, whatever else is being written (#255). A batch edit writes the oldest note first, so the notes arrive at the top of the grid in the order they had.

**Recently deleted** (`src-tauri/src/deleted.rs`, `stores/deleted.svelte.ts`, `MobileDeleted.svelte`)

```text
<app data>/deleted/<vault id>/<entry id>/info.json      where it was, and when it was deleted
<app data>/deleted/<vault id>/<entry id>/item/<name>    the note itself
```

- Outside the vault, so neither sync nor the Files app sees it. The vault id is the constant `mobile` on a phone, so the list survives app updates. It is per device and per vault; what sync puts into it is under "Notes that another device deleted" below.
- A delete is a rename on the same volume (on a computer it can be another one: see "Another drive" below). `info.json` is written first, so a note is never there without its origin. **A note that cannot be moved stays where it is; it is never deleted outright instead.**
- Putting back never replaces a file (a taken name gets a number) and keeps the note's date. If its old place cannot be used, it goes to the top of the vault.
- **Names that differ only in capitals are one name here, on every disk.** If the note's folder was renamed on another device from `inbox` to `Inbox`, the note goes back into `Inbox`; a second folder beside it would never reach a computer (#184, #206). A phone could hold both, so the backend compares the names itself.
- A note that somebody else took away before its turn (a sync pass that is still running, the Files app) does not count as failed: the answer says `gone`, and the card goes without a message.
- Kept for 30 days by the time in the entry, looked through each time the notes have been opened. `KEPT_DAYS` is in Rust and in `services/deleted.ts`; a test compares the two. An entry goes only when it is found too old **twice, at least a day apart** (the first time is noted in a file `too-old` in the entry, and forgotten if the entry is not too old at a later look): a phone whose clock is wrong for a moment must not empty the list.
- The note in an entry is the file with the name in `info.json`. Another program's file beside it (`.DS_Store`) is never taken for it, and an entry that only looks empty is removed one folder at a time, so nothing in it can go along.
- The page names an entry by its id only (digits and one `-`), and paths must lie in the open vault; links are not followed. Main window only.
- Pictures of a deleted note stay in the attachment folder, as before (#140), so a note put back still has them.

**Notes that another device deleted** (Sid's decision, 2026-12-24 for the phone and 2026-12-26 for the computer). A delete that arrives through sync moves the note to Recently deleted instead of removing it (`sync_delete` with `keep`, decided in `vaultStore.applySynced`). So there is a way back from a slip on a computer too, and from a wrong delete by sync itself.
- If the note cannot be moved there, it stays in the vault, the sync status says why, and the next pass tries again.
- A note renamed or moved on another device arrives as a new file and a delete. It is not listed: the engine sets `moved` when a note with the same text has arrived since the last sync. A note that was there all along does not count, even if it says the same: notes that are only a title are all equally empty, and each is a note of its own. When it cannot be told which of several equal notes was moved and which deleted, or the note was also changed on the other device, the old one is listed: better one too many than one too few.
- Only notes; pictures and other files are removed as before. So a note whose picture was deleted on the other device too comes back without it. A folder deleted on one device arrives on the others as its single notes, because sync knows only files.

**Putting back, and sync** (`services/putBack.ts`). Sync remembers what both sides had at the last pass. If the pass that sent the delete was cut off before it could record that (the connection dropped, the app was closed), its records still say that both sides have the note. The note is then back in the vault and missing in the repository, which looks exactly like a note that another device deleted, and the next pass would take it away here again. The same happens when another device deleted the note too. So the paths that were put back are remembered (localStorage, recorded in the same step as the move back): a pass sends such a note instead of deleting it, and a delete that a running pass had already decided on is refused. Each path is forgotten by itself, when a pass has seen both sides agree on it and has recorded that (`putBackSettled`); after that, a delete on another device counts again. A note the pass could not read, or left for later, stays remembered.
- The list does not look at capitals (`looseKey`): a pass that first renames the note's folder that way, because another device did, still knows the note.
- **What is left:** if the app is killed in the moment between the move back and the remembering, and the pass before that was cut off as well, the next pass can still take the note away. It is then in Recently deleted again.

**Changing one label leaves the others as they are written** (`addTag`, `removeTag` in `frontmatter.ts`): quotes, a `#` in a name and the kind of list stay. The first build rewrote the whole list, and `"mom's recipes"` became `mom s recipes` when another label was added. A list the app cannot take apart for certain (a comment in or after it, a list in a list, a quote or a comma inside quotes) is left alone, and the note counts as one that could not be changed; the notes the app writes itself never look like that. An open note that is changed but cannot be saved (the disk is full) is another matter: the change is on the screen, and the user hears that it, and whatever else was typed there, is not saved yet.

**A save on the phone is one step** (`save_over` in `src-tauri/src/sync/files.rs`, the phone's part of #93; it also writes only over the text last seen, #203): the text goes to a temporary file that then takes the note's place. Before, the note was emptied first and then written, and an app killed in between left it empty or cut short, which sync would have passed on. One tap can now change hundreds of notes, so that moment had become hundreds of times more likely. It costs about 5 ms per note on the Mac. Tried in the iOS simulator: the app was killed 60 notes into pinning 300. Those 60 were pinned, every other note was untouched, none was damaged. One hidden temporary file was left (a copy of the note being saved); once they are an hour old, a sync pass clears those, and since part 2 so does opening the vault (`tidy` in `deleted.rs`), so also without sync.

**The independent review** (2026-12-24, by a reader who did not write it) found the moving out and back sound and one real loss, the one under "Putting back, and sync"; also the clock, the labels, a note put back while the app is still opening (on disk, but not on the grid), stray files in an entry, and slow numbering in very large deletes. Each was fixed with a failing test first. **A second look at those fixes** found that the put-back notes were forgotten all together instead of one by one: one unreadable moment could still lose a note, and one file that can never be synced made a note come back every time it was deleted elsewhere. It also found the label lists above, and an older bug with folders renamed only in their capitals (#184). **A third look**, at the deletes that come from another device, found that a deleted note was not kept when another note said the same, which is every note that is only a title.

**A review of the merge with #260** (2026-12-24, again by a reader who did not write it) found seven more, each fixed with a failing test first. The worst: a new note deleted while something else was being saved, whose planned name had been taken by a note from another device in the same minute, was saved under the next name, which a second new note was going to have, and took that one off the screen, unsaved and without a word. `makeWay` now moves whatever is open under a name aside when a file gets that name, for a first save as for a rename. The others are the points above on capitals, `gone`, unsaved open notes and label lists, and one in the engine: a note that comes back from out of sight (#252) counted as a new arrival and could make another deleted note with the same text pass for a moved one.

**In the simulator after that merge** (iPhone 18 Pro Max, iOS 27.2, development build, 3,000 made-up notes, 2026-12-24), by the steps in `tasks/user.md`:

| Step | Seen |
|---|---|
| + , only a title, back | A card and a file; the title is all there is (#213) |
| + , only a title, ⋮ → Delete right away | "Note deleted"; in Recently deleted under its title. Put back: in its folder, same date |
| Search, hold, Select all, a new label | All 12 hits got it, one that had a label kept it. Among themselves they changed places in the search (#268) |
| Delete the 12, Undo | All 3,051 files as before, dates and contents |
| Delete two, close the app, start it again, Put back | The same |

Taps were answered late there, up to a few seconds, on a Mac that was throttling itself; none was lost. Timed on its own with 3,000 notes, before and after the merge: a new note 3 and 8 ms, its title 3 and 13 ms, opening a note 0.3 and 4.5 ms. So the merge is not where the seconds went.

### The computer's file list (#174, part 2)

Sid's choices (2026-12-26): a computer also keeps notes that another device deleted; Recently deleted opens from the commands and from a line under the file list.

**Selecting** (`services/treeSelection.ts`, pure; `stores/fileTree.svelte.ts` holds what is open and what is selected)
- The one rule behind it: **what goes is always marked.** A selected folder stands for everything in it and marks it, and a selection never holds a folder and something in it.
- A range takes an open folder only if it covers all that is shown of it; one that ends in the middle of a folder means the files it passed. A closed folder is one row and goes whole. Closing a folder takes its contents out of the selection, and what has gone from the vault is not selected if it comes back.
- Taking one item out of a selected folder leaves the others in it selected, and the folder not.
- ⌘-click on a Mac, Ctrl-click elsewhere. On a Mac, Ctrl-click is a right-click and nothing else (`clickMeaning`). WebKit sends both for it: `contextmenu` as the button goes down and `click` as it comes up. The row keeps that click to itself, or it would close the menu that was just opened.
- The menu of a right-click on something marked is for the selection and names it ("Delete 5 items"); on anything else, and on the only marked row, it is for that item, which gets an outline.

**Deleting** (`deletedStore.deleteEntries`) asks once and counts the files, then offers Undo. Open notes close when the delete begins, before their last text is saved: a copy to another drive takes its time, and what is typed meanwhile would be in neither place. One that stays opens again where it was. If something cannot be kept (`forGood` in the answer: too big for a copy, no room, a name that could not be put back, a link where none can be made), a second question gives the reason and asks whether to delete it for good (`vaultStore.deleteForGood`, the only way to that on a computer). What is only in use or protected is not offered that, also not while it is being copied to another drive (`did_not_move` names the few reasons that do not pass; any other counts as "for now"): the same thing would be in the way, and closing a program is enough. That question comes up by itself, so it is a `careful` one (`dialogs.svelte.ts`): Enter does not agree, and its button works only after 0.7 seconds. Otherwise the second half of a double-click could be the yes.

**Moving** (`vaultStore.moveEntries`) is one step on the write queue: what was typed is saved first, open notes go along, the indexes follow without reading anything again. A name that is taken, or a folder into itself, is refused for that item only. Wikilinks go by name, so they keep working; links to pictures are paths and do not follow (as with a rename), so the window says so when there are pictures among the items.

**Folders** (`deleted.rs`): an entry holds a note, another file or a folder. A folder is kept with everything in it, hidden files too, and comes back whole or as "Work 2"; two folders are never mixed. `restore` answers with every file that came back, because sync has to know each one (`putBack.ts`). A link is kept as a link, and the question says that what it leads to is not touched. The list says when a folder holds files that doc-md does not show, so that nobody takes it for empty. Two things stay where they are: an item with a `\` in its name (possible on a Mac and on Linux; no path of ours can have one), and a folder that is partly only in iCloud, where a stand-in would be all that is kept.

**Deleting for good** (`copy_tree::remove_folder`, `deleted::remove_whole`)
- It begins with one rename to a hidden name (`.gone-<id>` in Recently deleted, `.docmd-gone-<id>` in the vault), and only then are files removed. A folder in which something is in use is therefore not touched at all on Windows, instead of losing half of its files.
- Read-only folders and files, and files that are "Locked" on a Mac, are unlocked and removed: the user has said so, and in the app's own folder nobody could ever get at them.
- What still cannot be removed is said ("Part of it is still on the disk"), and tried again whenever the vault is opened. It never comes back into the list or the vault.

**Another drive.** A rename does not reach from the vault on `D:` to the app's data on `C:`. Then (`put_from_another_drive`, `copy_tree.rs`):

```text
1. copy to <entry>/coming/, private to the user, then call that item/: now it is in the list
2. move the original aside, to <its folder>/.docmd-away-<entry id>/<name>
3. compare byte by byte; call that folder .docmd-gone-<entry id>/ and remove it, or give
   the original its name back and drop the entry
```

- Putting back goes the same way, through `.docmd-back-<entry id>/`. The scan for sync passes all three folders by without naming them: a hidden folder beside a missing one would look like a renamed one (#217).
- The app may end at any of these points. When the vault is opened again, `tidy` compares what was left aside with the entry: covered, it is removed; otherwise it gets its name back. What is called "gone" is removed without looking for the entry, which may have been deleted for good since.
- The copy keeps dates, Finder tags and the mark of a downloaded file (`fs::copy`). On ExFAT, macOS keeps those in `._name` files of its own; they are left out of the comparison.
- Above 200 MB nothing is copied, because saving would have to wait for it; the item stays, with the second question above.

**Checked (2026-12-26).** Every backend test of Recently deleted also runs across two real drives (APFS and ExFAT disk images, both ways round; `DOCMD_TEST_OTHER_DRIVE`). An independent reader looked for ways to lose a file and found none, but eight smaller faults: text typed during a slow delete was lost; a removal that stopped halfway was taken for done, so what was deleted for good could come back from another drive or stay on the disk unseen; one file in use led to the offer to delete the whole folder for good, which then stopped halfway; a `\` in a name; "Empty folder" for one with hidden files; Undo after another vault was opened; and a link that was counted as what it leads to. All fixed, a failing test first. Then 84 promises of this part were broken on purpose, one at a time: 78 were caught at once, five more after a test was added. The last one is a second lock on the same door: the entry stays in the list if an original can neither be removed nor get its place back.

**Tried in the real app on a Mac (2026-12-26),** a packaged copy with its own identifier and ten made-up files, with real clicks and keys, and the files on the disk compared after each step: selecting with ⌘ and Shift, moving, Undo, a restart, put back, delete for good, a locked file alone and in a folder, a taken name. All of it worked. It also showed three things that no test in a browser could: the menu closed at once after Ctrl-click; autocorrect in the boxes one types in to find something (#276); and advice that did not fit a locked file. Fixed, and tried again there.

**On Windows (2026-12-28),** in a session on Sid's PC: everything passed but two things. With the notes on another drive, a folder with a file that another program does not share was offered to be deleted for good, because every error of the copy counted as "cannot be kept"; the same was true of a file that is "Locked" on a Mac. And one test held a file open itself, which Windows does not forgive. Both fixed, a failing test first, with one more that only runs on Windows (`a_folder_with_a_file_in_use_stays_and_can_be_kept_afterwards`). Repeated there the same day, all passed: that case, `cargo test`, and everything on a FAT32 stick as well (the backend tests between it and C:, both ways round). A folder with a junction in it, where Windows lets nobody make links, does bring up the question, and what the junction leads to stays. Not covered on the PC: its real mouse and keyboard, the folder picker, exFAT (tested on the Mac). Seen on the way, older than this: #280, the window freezes while the drive with the notes is busy at the start.

**Not in it:** dragging files, the Delete key, Undo for a move, pins or labels for several files at once.

## Google Keep import from Takeout (#74)

A one-time desktop job: **Import from Google Keep…** in the command palette, pick the unzipped `Takeout/Keep/` folder. Sync then carries the notes to the phone, which needs nothing new: it already reads `pinned`, `archived` and `tags`. Steps for a user: README → "Import from Google Keep".

| Keep JSON | doc-md |
|---|---|
| `title` | file name in `keep/`, through `sanitizeTitle`; a taken name gets ` 2`. When the file name had to differ from the title, the exact title is kept as `title: "…"` in frontmatter |
| no title | `YYYY-MM-DD HHmm` from the created time: the name the app gives its own untitled notes, so the phone shows the card without a title, as Keep did |
| `textContent` | body, exactly as typed (line endings normalised, no markdown escaping) |
| `listContent[{text, isChecked}]` | `- [ ] text` / `- [x] text` |
| `labels[{name}]` | frontmatter `tags: [a, b]` (through `cleanLabel`) |
| `isPinned`, `isArchived` | frontmatter `pinned: true`, `archived: true` |
| `isTrashed` | skipped, counted in the report |
| nothing at all (no title, no text, no list item with text, no attachment, no link; `isEmptyKeepNote`) | skipped, counted in the report as "Skipped (empty)": it would be a blank card (Sid, 2026-12-13). Labels, a pin, the archive and a colour do not make a note worth importing; a title does |
| `attachments[{filePath, mimetype}]` | copied to `<attachment folder>/keep/` (default `attachments/keep/`); pictures embedded at the top of the note, audio and other files linked |
| `annotations[{title, url}]` | a `## Links` list at the end |
| `createdTimestampUsec`, `userEditedTimestampUsec` | frontmatter `created`, `updated` (ISO 8601, UTC), **and the file's modified time is set to the edit time** |
| `color`, `sharees`, `textContentHtml` / `textHtml` | ignored: themes replace colours (Sid, 2026-09-27); sharees are other people's e-mail addresses; rich formatting is #125 |

Plus `source: google-keep`.

### As built (2026-12-12)

| Part | Where | Does |
|---|---|---|
| Converter | `src/lib/services/keepImport.ts` (pure) | `parseKeepNote`, `keepStem`, `keepToMarkdown`. Lenient reader: a missing or mistyped field is empty, unknown fields are ignored. Frontmatter is built on an empty document with `setTags` / `setFlag` / `setField` and joined to the body with `composeNote`, so a note whose own text starts with `---` can never be read as frontmatter |
| Run | `src/lib/services/keepImportRun.ts` (pure, file access behind `KeepImportHost`) | `scanExport` reads and parses everything and writes nothing (the preview); `runImport` copies attachments, writes notes, builds the report |
| Wording | `src/lib/services/keepImportText.ts` | The preview's sentences, the report's rows, the clipboard text |
| Backend | `src-tauri/src/keep_import.rs` | Five commands: `keep_import_pick` (opens the system folder dialog), `_read`, `_copy`, `_write`, `_close` |
| Flow | `stores/keepImport.svelte.ts`, `components/KeepImportDialog.svelte` | choose → preview → Import → progress (Stop) → report (Copy report) |
| Browser / tests | `services/keepImportBackend.ts`, `services/mockKeep.ts` | Outside Tauri the "chosen folder" is the invented export in `src/lib/services/__fixtures__/keep-takeout/` |

**What a run guarantees**

- **Nothing in the vault is replaced.** The backend only creates files. `sync::files::write_new` writes a temporary file and *links* it into place: unlike a rename, a link fails when the name is taken, so there is no moment in which another file could be written over, and no reader sees half a note. (On a volume without hard links it creates the file directly, which keeps the same promise.) A taken name is answered with `taken` and the run tries ` 2`, ` 3`….
- **A second run adds nothing that is already there.** A file with the same name and exactly the same bytes is answered with `same` and counted as "already in the vault". So a run that was stopped, or that failed half-way, is finished by running it again. A note edited, renamed or moved since the import is no longer "the same": it is left alone and Keep's version arrives beside it, once. Two Keep notes that are alike in every way stay two notes: a file that an earlier note of the same run was matched to is not matched again.
- **Every file is accounted for:** read = imported + already there + trashed + empty + not imported + not reached. Entries of the folder that cannot be read by name (links, names that are not valid Unicode) are counted and shown as "left out"; the `._name` twins macOS writes on some disks are not notes and are passed by, and so are hidden files that are not notes.
- **One odd note never stops the run.** A note the converter cannot turn into markdown is listed as "could not be converted" and the run goes on. (A time past the year 9999 is read as "no time", which is the one way found so far to trip it.)
- **Folders are spelled as the disk spells them.** If the vault already has `Keep/` or `Attachments/`, the notes and the links inside them use that spelling (`folderAsOnDisk`, which also takes out what doc-md would hide, so that `target` becomes `target_`, #233): on macOS and Windows `keep/x.md` would land in `Keep/` anyway, the backend refuses a path spelled differently from the disk, and a link with the wrong capitals would break on a phone, which does tell them apart.
- **A note is never imported without an attachment that is in the export.** If a copy fails, the note is listed as not imported and comes in whole on a later run. An attachment the export itself lacks is different: the note is imported and listed under "imported with something missing". (Takeout is known to write `.jpeg` in the JSON and `.jpg` on disk; the run finds the one file with the same name before the extension.)
- **After five notes in a row fail to write** (full disk, vault switched), the run stops instead of failing a thousand times.
- **No note text in the report.** Problems are a file name and a fixed phrase. The JSON parser's own message is never passed on: it quotes the text it stopped at.

**Edit times.** The phone's home grid sorts by each file's modified time, so an import that stamped every note "now" would scramble it. Each note's file time is set to Keep's `userEditedTimestampUsec` (the created time when Keep has none) in the same write that creates the file. Sync needs no change: a push records each file's own time in the commit message and the pulling device sets it (see "Last edited survives a pull"). `keepImportRun.test.ts` takes an import through a sync to a second device and checks that its grid is in Keep's order. In the app, `vaultStore.filesAdded()` refreshes the tree and index without marking anything as edited now.

**What the page can and cannot do** (the three questions from the sync review: where, what, what it builds on):

- *Where it reads:* only the folder a person chose in the system's folder dialog, which Rust opens (`blocking_pick_folder`). No command takes a folder path from the page. Inside the folder: only the files that were listed when it was chosen, each by exactly the name it was listed under (`Chosen` in `keep_import.rs`). That is stricter than judging a requested name by its looks, and it has to be, because one file answers to several names: on Windows `.npmrc` is also `NPMRC~1`, `photo.jpg:stream` opens a stream inside a file, and where capitals do not count every file has many spellings. Listed are plain files directly in the folder, no sub-paths and no links, and `Keep` / `Takeout` are only stepped into when they are real folders. Of the hidden files only notes are offered (`.x.json`, for a note whose title starts with a dot); any other dot-file is neither listed nor readable nor copyable, so a home folder picked by mistake does not expose `.npmrc` or a shell history. A folder with no `.json` in it is not a Keep export and is not remembered at all: the app says so and offers to choose again. The folder is forgotten when the import ends and whenever the main window's page reloads (`on_page_load` in `lib.rs`).
- *What it gets back:* directly, the text of `.json` files. But any other visible plain file of that folder can be copied into the vault (that is what importing an attachment is), and the page can read the vault. So what the page really gains, for as long as an import lasts, is **the visible files of that one folder**; the independent review made this point, and the first write-up claimed more. It is why the folder is chosen by a person, in a dialog whose title says what it is for, and why it is forgotten promptly. Of the folder's path the page sees only the last two names (`Takeout/Keep`), so a pasted report does not carry a home folder.
- *Where it writes:* inside the open vault (`sync::files::inside`: no links, no other spelling, no way out), create-only, main window only, and bound to the vault the import started in, like a sync pass.

**Checked against real data:** the fixtures are invented and follow the documented format. `scripts/keep-check.mjs survey <folder>` prints what a real export is made of as counts and JSON key names only (it flags any key the importer does not know); `verify <folder> <vault>` checks an import against the export without sharing code with the importer. Takeout's format drifts, so run the survey before relying on an old importer.

## Photos (#75, MVP)

The 📷 button uses `<input type="file" accept="image/*">`, which on iOS offers Take Photo, Photo Library, or Choose File. Before saving, the photo is downscaled on a canvas to at most 2048 px as JPEG q≈0.85, so a 12 MP photo doesn't bloat the notes repo. It's saved through the existing pasted-image pipeline to `attachments/`. `NSCameraUsageDescription` is in Info.plist (since M1).

### As built (2026-12-22, branch `issue-75-photos`)

Checked: unit and component tests, a real browser in mock mode, and the iOS 27.2 simulator (WebKit, the real picker), all with generated pictures; and Sid's test on her iPhone 16 Pro Max on 2026-12-22 (the camera into a new and an existing note, a library photo, cancel, the toolbar, the home cards, sync to the Mac: she reported that all passed). **Not measured on the real phone:** memory during a 48 MP photo, whether the library photo was a HEIC, and the bytes of the saved files (nobody has read the photos made on her phone).

| Piece | Where | What it does |
|---|---|---|
| Picker | `src/lib/mobile/PhotoPicker.svelte` | One hidden file input kept in the page (`accept="image/*"`, no `capture`, not `multiple`). `open()` must be called inside the tap. Cancelling fires nothing |
| Prepare | `src/lib/services/photos.ts` | `preparePhoto`: decode (EXIF rotation applied) → `fitWithin` 2048 → draw on a white canvas → JPEG 0.85 → `stripJpegMetadata` → `checkJpeg` on the result. The decode and encode steps sit behind `PhotoDeps`, so everything else is unit-tested |
| Save | `src/lib/mobile/photo.ts` | `savePhoto`, `savePastedPicture`, `saveToAttachments`: the attachment folder as the disk spells it (`attachmentDirAsOnDisk`), a name the folder does not have yet (`photo-YYYYMMDD-HHmmss-mmm.jpg`) |
| Insert | `blockInsertion` / `insertBlock` in `src/lib/editor/toolbar.ts` | The link goes on a line of its own, the cursor on the line below. Reached through the editor's `oninsertready` with `{ block: true }` |
| Into the open note | `KeyboardToolbar.svelte` (tenth button), `MobileNote.svelte` | Saves what is typed, opens the picker, then: picture → link at the cursor → note saved at once |
| Into a new note | `MobileHome.svelte` (bottom bar), `MobileApp.svelte` | The picker opens first; a note is created only when a picture comes back |

Rules, and why:

- **No metadata reaches the vault.** A phone photo carries EXIF: the place, the time, the device. The notes go to a GitHub repository. Re-encoding through a canvas drops what the camera wrote, but an encoder may add a block of its own (Apple's tools write the sizes as EXIF; Chromium's canvas writes none, measured). So nothing is taken on trust: `stripJpegMetadata` cuts every segment that is not needed to draw the picture out of the encoded file, and `checkJpeg` then walks the bytes about to be saved, from the first to the last. Kept, as a list: JFIF (APP0), a colour profile (APP2), Adobe's colour-transform note (APP14) and the picture's own tables and data. Everything else goes: EXIF and XMP (APP1), IPTC (APP13), comments, any other application segment, and anything after the end of the picture (where a phone keeps the video of a "live" photo). Only refusing would have been wrong: if the iPhone's encoder adds its own EXIF, every photo would have been refused.
- **Paste is not a way around it.** On the phone a pasted picture goes by its first bytes, never by the type it claims (`sniffImage`): a PNG keeps its pixels and only the chunks needed to draw it (`stripPngMetadata`, a keep-list), a GIF is kept as it is (cameras do not make GIFs, and re-encoding would stop its animation), and everything else is re-encoded like a photo. The default is the re-encode. Desktop paste is unchanged (#153).
- **The picture is written before the note.** A note on disk never points at a picture that is not there. If the note cannot be saved afterwards, the picture stays in the attachment folder and the person is told.
- **Nothing is overwritten.** The file name carries the millisecond and is still checked against the folder's listing.
- **The note is saved before the picker opens** (not waited for: the picker must open inside the tap). The camera is heavy; if iOS reloads the page while it is up, only what is on disk comes back.
- **A note closed while its picture is being prepared still gets it:** the link is appended to the file.
- **Everything becomes a JPEG**, also a PNG chosen through the 📷 button (transparent areas turn white). Small pictures are not enlarged.
- **The toolbar has ten buttons.** At 390 px each is 34.6 px wide and the row does not scroll; narrower phones scroll.

Test pictures are drawn, not taken: `node scripts/make-test-photos.mjs` writes an EXIF-rotated JPEG with a GPS position (a public landmark), a 48 MP JPEG, a transparent PNG and a small JPEG into `.verify/m5-photos/` (macOS only; it uses `sips`).

Measured in a browser (Chromium, mock mode, 390×844), 2026-12-22:

| Picture | Saved as |
|---|---|
| 4000×3000 stored, EXIF "turn a quarter", GPS | 1536×2048, upright, no EXIF |
| 8064×6048 (48 MP) | 2048×1536, no EXIF, about 2 s |
| 1000×600 PNG, transparent | 1000×600 JPEG, white background |
| 640×480 | 640×480 (not enlarged) |
| The rotated JPEG, pasted | 1536×2048 JPEG, no EXIF |
| The same, labelled as a PNG, pasted | re-encoded as a JPEG all the same |
| The PNG, pasted | the same PNG, byte for byte (it had nothing to strip) |
| A text file named `.heic` | a message, nothing saved |

Measured in the iOS simulator (iPhone 18 Pro Max, iOS 27.2, development build, pictures put into its photo library with `xcrun simctl addmedia`), 2026-12-22. The saved files were read from the app's container on the Mac:

| Step | Result |
|---|---|
| 📷 on the home bar | iOS's own menu: Photo Library, Take Photo, Choose File |
| Photo Library | The picker opens; no permission prompt and no crash. It shows "Location Included" by default, so the app is handed the position |
| The rotated JPEG with GPS, into a new note | `photo-….jpg`, 1536×2048, upright, JFIF only: no EXIF, no GPS. The note holds the link and opens |
| The 48 MP JPEG, through the toolbar button into that note | 2048×1536, JFIF only, on its own line under the text. About 6 s from confirming to the file on disk; the page was not reloaded (one "app started" line in the debug log for the whole run) |
| The transparent PNG | 1000×600 JPEG, white background |
| Take Photo, then close | The simulator's stand-in camera opens (no crash, no missing-permission error). Closing it leaves no note and no file |
| Home | The new note's card shows the picture |
| Ten buttons above the keyboard | All visible at this width, no scrolling |

All three saved files hold JFIF and the picture, nothing else. Whether WebKit's encoder wrote more than that before the cut was not measured: the cut runs before the file is written, so only its result can be read from disk. In the iOS 27 picker a tap on a picture selects it and a second tap on the ✓ confirms.

Not in M5: several pictures at once (#156), a full-screen view on tap (#157), the extra height of a picture's line in live preview (#155, older than M5).

## Share into doc-md (#76, MVP, iOS Share Extension)

- A small Swift **Share Extension** target (`com.paperhurts.docmd.share`) is added to `gen/apple/project.yml`. It accepts text, URLs, and images.
- The extension and the app share an **App Group** (`group.com.paperhurts.docmd`). The extension writes an inbox item (JSON plus any image files) into the group container and exits. It never touches the vault directly.
- On launch or foreground, the app drains that inbox and turns each share into a new quick note (URL becomes a link, text becomes the body, an image gets embedded), then syncs.
- This is the most native-heavy piece (XcodeGen + extension + second provisioning profile + App Group), so it lands last in the MVP, after the pipeline is proven.

### As built (2026-12-22, pull request #172)

**Checked so far:** unit and component tests (TypeScript, Rust, Swift), a real browser in mock mode with generated pictures, and the iOS 27.2 simulator with Safari's and Photos' real share sheets (table below: "Checked in the iOS simulator"). Signing for a phone is checked too (2026-12-22): a debug build made on the Mac is signed, app and extension, for the App Group. **Sid's test on her iPhone 16 Pro Max passed** that evening (9:25 pm) on that build: shares from Safari and from Brave became notes. **The TestFlight workflow, run on the branch that evening, built, store-signed and uploaded both programs** (build 0.3.0.9; its check of both signatures passed). Sid installed that build from TestFlight and shared from it the same evening.

```
other app ─ share sheet ─► Share Extension (Swift, com.paperhurts.docmd.share)
                               │ writes  share-inbox/<id>/item.json + picture files
                               ▼          (a temporary folder, then one rename)
                      App Group container  group.com.paperhurts.docmd
                               ▲
   doc-md starts / comes to the front
        Rust share_inbox.rs: list · read · picture bytes · done · set aside
        TS drain ─► pictures made safe ─► note (create-only) ─► item removed ─► sync
```

| Piece | Where | What it does |
|---|---|---|
| The sheet | `src-tauri/ios-share/ShareExtension/ShareViewController.swift` | Apple's standard compose sheet (`SLComposeServiceViewController`): what is shared, a text box, Save and Cancel. Records the text box, what the other app had put there, attached texts, web addresses and pictures. Text that an app attaches instead of putting it into the box is shown in the box, so the box is always what gets saved. One attachment can be offered both as an address and as text (a text file from Files is): both are taken. Pictures are copied as files, never decoded (a share extension gets about 120 MB). If the item cannot be written it says "Not saved" and keeps nothing. Under the title it says "Syncs when you open doc-md" (#164). That line is part of the title view on purpose: the sheet's own place for such a line, a row under the box (`configurationItems`), was tried first in the iOS 27.2 simulator and is cut in half there without the keyboard and out of sight with it, because the sheet comes out too short |
| The writer | `src-tauri/ios-share/ShareInboxKit/` (Swift package, Foundation only) | The item model, the id, and the write: everything goes into `share-inbox/.tmp-<id>/`, `item.json` last, then one rename to `share-inbox/<id>/`. The app never sees half an item. `swift test` |
| The files | `src-tauri/src/share_inbox.rs` | Finds the container by asking iOS (`objc2`, as `background.rs` does) and serves it: `share_inbox_list`, `_read`, `_picture`, `_done`, `_set_aside`, `_retry`, `_discard`, and `_write_note`. An item leaves by one rename (to `.gone-<id>`) and is deleted after that, so a removal that is cut short never leaves half an item. Other platforms answer "nothing waiting" |
| The meaning | `src/lib/services/shareInbox.ts` (pure) | `parseShareItem`, `shareNoteText`, `drainShareInbox`, behind `ShareInboxHost` like the sync engine and the Keep import |
| In the app | `src/lib/stores/shareInbox.svelte.ts`, `ShareIncoming.svelte`, `ShareNotice.svelte`, `MobileSettings.svelte` | Looks at the inbox the moment the app starts or comes to the front, and says on the home screen what is on its way (#170, below); runs the drain when a vault is ready at start-up and whenever the app comes to the front (before the sync pass); the notice; Settings → Shared items |
| Browser / tests | `shareInboxBackend.ts`, `mockShare.ts` | Outside Tauri the inbox is in memory; `window.__docmdMockShare.put(…)` stands in for the share sheet |

**`item.json`, version 1.** The id is the UTC time of the share and eight random hex digits, so a listing by name is oldest first and an id holds only letters, digits and `-`.

```json
{ "version": 1, "id": "20261222T154501123Z-0a1b2c3d", "created": 1797954301123,
  "text": "the text box when Save was tapped",
  "sourceText": "what the other app had put into the box, or null",
  "texts": ["plain texts the other app attached"],
  "urls": ["https://example.com/page"], "pictures": ["1.jpg", "2.png"] }
```

The extension decides nothing; what the note says is worked out in TypeScript, where it is tested. The invented items in `src/lib/services/__fixtures__/share-inbox/` are read by the TypeScript tests of the reader **and** the Swift tests of the writer, so the two sides cannot drift apart.

**What the note says** (`shareNoteText`):

| Shared | Note |
|---|---|
| A web page (one address; the other app put the page's title into the box) | `[Page title](https://…)` |
| The same, with the box changed before Save | the words, then `[Page title](https://…)` |
| An address with nothing else, or several addresses | `<https://…>`, each on its own line. In angle brackets nothing in the address (`_`, `*`, `~`) is read as markup |
| Text | the text as it was, without `U+FFFC` (below). A text that arrives in the box and again as an attachment is kept once, also when the copies differ in what nobody can see |
| Pictures | `![](attachments/shared-<item id>-<n>.<ext>)`, each on its own line, under any words |
| An attached address that is not `http` or `https` (`mailto:`, `tel:`, `file:` …) | shown as inline code, never a link; once, if it came as text as well |

**One text in two forms (#271).** Formatted text holds `U+FFFC` (OBJECT REPLACEMENT CHARACTER) where a picture or a button stood. The sheet's text box drops it, the attachment keeps it; so text from Gemini counted as two texts and stood in the note twice. Two copies are now compared by what one can see (`asSeen`): without `U+FFFC`, `U+200B`, `U+2060`, `U+FEFF` and white space at the ends of lines, with one kind of line ending, and `U+00A0` as a space. This is only for comparing: the note gets the text as it came, without `U+FFFC` and without white space at its start and end. Accents in two spellings count as two texts: bringing them into one takes minutes on a text made for it, and the app would meet that item again at every start. For the same reason a text of more than 10,000 characters is not read as an address.

**What the box showed is not added again (#271).** When an app attaches several texts, the sheet shows them in the box one under the other, and the item holds them one by one as well; another app may put a title above. An attached text of which every line was in the box when the sheet opened counts as shown: it arrives once, and taken out of the box it stays out. Indents, empty lines and the order of the lines do not matter here; the box's version is the one that is kept. One line that the box did not show, and the whole text is added.

**Shared text goes in as it was.** Markdown in it stays markdown, exactly as if it had been pasted into a note: a checklist copied from a page is a checklist, and a link in it is a link. What doc-md builds around it cannot be bent by what was shared: a title is one line of at most 300 characters (anything longer is text), and in it square brackets become round ones and backslashes, angle brackets and backticks are escaped, so it cannot end its own label or bring a second link or a code span with it. In an address, brackets, backticks and backslashes are percent-encoded. So that such a title still reads as it was, the home grid's cards and the live preview show an escaped character as the character (`Vec\<T\>` in the file is `Vec<T>` on screen), and the live preview hides only a link's destination, not an address that is part of its text. Text that starts like a frontmatter block gets a blank line before it, so it stays text: read as frontmatter it would pin, archive or tag the note, and the phone would hide it. The note is untitled, named like any untitled note from the time of the share (`2026-12-22 1045.md`), in the folder for new notes, and its file time is the time of the share, so the grid and sync order it by when it was shared.

**The run** (`drainShareInbox`), oldest item first:

1. Read and parse. Lenient about fields (missing or mistyped is empty, unknown is ignored), strict about the version and about having a time.
2. Make every picture safe, in memory, before anything is written: `makePictureSafe` in `photos.ts`, which is the rule for pasted pictures, moved out of `savePastedPicture` so both use one function. By the file's bytes, never its name: a PNG keeps its pixels and loses every chunk not needed to draw it, a GIF is kept as it is, everything else is re-encoded like a photo (2048 px JPEG, metadata cut out, the result checked).
3. Save the pictures under names made from the item's id.
4. Write the note create-only, through `sync::files::place` (the Keep import's writer, now shared): `written`, or `same` when exactly this note is already there, or `taken` by another note, in which case ` 2` is tried.
5. Remove the item.

What that order guarantees:

- **Nothing is lost.** An item leaves the inbox only after its note is on disk. A write that fails (disk full) ends the run and leaves every remaining item where it is; the next start tries again, and Settings shows how many are waiting.
- **Nothing arrives twice.** The app can be killed at any step. The pictures have the same names on a second attempt and the note has the same text, so the second attempt finds the first one's work (`same`) and only finishes it. `shareInbox.test.ts` stops a run over every kind of share after each single step in turn and starts it again: the result is always the notes and pictures of a run nobody interrupted. Four edges. Two are by design: if the note of a half-finished item was edited, renamed or moved before the next start (or the folder for new notes was changed), the item's note is written once more beside it; and the same text or link shared twice within one minute is one note, because the second is exactly the first. Two need the app to stop just between writing the note and removing the item, and cost one extra note, never a missing one: the phone changes its time zone before the next start (the name is the local time), or the app is updated to a version that words the note differently (as #271 does).
- **A note never points at a picture that is not there:** pictures first, note second.
- **A picture that cannot be made safe keeps its whole item back.** The item is set aside; a note does not arrive without its picture.
- **An item that cannot become a note is set aside, not deleted:** unreadable JSON, a newer version, nothing in it, a picture that is missing or unreadable, an item file over 16 MB, a picture over 50 MB (sync's own limit: a PNG or GIF is kept as it comes, and one that sync leaves behind would be a dead link on every other device). It moves to `share-set-aside/` in the container, the home screen says so once, and Settings → Shared items offers *Try again* (back into the inbox, through the run again) and *Delete…* (after a confirmation; it deletes the items the question was about, not ones set aside while it was up). The debug log says why, by id and a fixed phrase.
- **A picture cannot stop the app for good.** Decoding a very large picture can make the page run out of memory, iOS then reloads it, and the run would meet the same picture again at every start. Each try at an item's pictures is counted in `localStorage` before it begins and uncounted when it ends, however it ends; after two tries that never came back the item is set aside. *Try again* starts the count afresh.
- **One odd item never stops the run.** The item's name and text are worked out before anything is written; whatever goes wrong there sets the item aside as unreadable, and the run goes on. (Found by the automated review: an "address" of hundreds of thousands of backticks made the note builder throw, and the run would have ended at that item at every start.)
- **No shared text in the log.** Ids and fixed phrases only; of an unexpected error only its kind, since its message could quote what was shared.
- **One run at a time.** A call to `shareInboxStore.drain()` while a run is under way makes exactly one more run follow it (the first has already listed the inbox). A run does nothing before the vault's notes are read, and the line on the home screen is taken down when the last of a chain of runs has ended (#170). Its writes take turns with the app's own saves on the vault's write queue.

**While shares are on their way (#170, 2026-12-22).** A run cannot begin at once. At a start it waits until every note has been read ("Opening your notes…"); when the app comes to the front it waits for the folder to be re-read. Until #170 the home screen said nothing in that time, and nothing while pictures were being made smaller, so a share looked lost for as long as it took.

- **The look.** `shareInboxStore.look()` lists the inbox (one command, no file is read) the moment the phone shell starts, and beside the re-read when the app comes to the front. `shareInboxStore.incoming` then holds how many items are waiting to become notes.
- **The line.** `ShareIncoming.svelte` shows "Adding 1 shared item…" (or "Adding 3 shared items…") above the bottom bar while `incoming` is not 0: a small rounded line, `role="status"`, nothing to tap, and taps go through it to the grid. It appears a quarter of a second after it is due, so a run that is over by then shows nothing: the note is simply there. It is not shown over an open note or Settings.
- **When it goes.** A run sets `incoming` from its own listing, and the end of the runs takes it back, however they ended: after the grid has caught up when notes were added, and also when a write failed, an item was set aside or the inbox could not be listed. What could not be taken in is then "waiting" or set aside, and Settings → Shared items says so. "The runs", not each run: when something else was shared while a slow run was at work, one more run follows it, and the line stays up, with the new count, until that one has ended too.
- **What cannot leave it up, or take it down early.** A run that cannot begin yet (the notes are not read) changes nothing, so the line stays for the run at start-up; if the vault cannot be opened at all, no run will ever follow the look made at the start, and what it said is taken back when the opening ends (`startUpEnded`). A look that finds nothing changes nothing, so it cannot take the line down under a run that has emptied the inbox and is still catching the grid up. A look that is answered after a run has ended is ignored: it saw the inbox as it was before that run, and no run would be left to take its word back. (The first build of this made every run wait for the looks instead; the review found the gaps in that, and a run now waits for nothing.)
- **Order unchanged.** The work on the notes is in the order it was: at a start after the first read, on coming to the front after the re-read. So the folder names are the ones the disk has at that moment, and every promise above stands as reviewed. One thing is firmer: the three steps on coming to the front (re-read, shares, sync) were one chain, and a failed re-read ended it; now each step runs whatever became of the one before.
- **Measuring the wait.** The debug log (Settings → Debug log) gets `[app] came to the front`, and the run's line now ends with its times: `[share] 1 added, 0 set aside, 0 left in 19 ms; on the grid 47 ms after the app came to the front` (or `…after the app started`, counted from when the page began to load; what iOS does before that is not in it). The times are taken after the grid has caught up, and the second one is left out when it did not. Each run's wait is its own: counted from the first look since the run before it began, and not at all once the app has been put away in between (iOS can freeze the page between a look and its run, and the hour in the background is not a wait). With `[vault] indexed: … in N ms` from #165, the log shows how a start divides into the first read and the share's own part.
- **Measured (2026-12-22),** from the debug log of the phone that had run the M6 test that evening, read over the cable as times only: for that evening's shares the share's own part of the wait was short, under the half second the plan for #170 had taken as "long", both on coming to the front and after the notes had been read at a start. The larger part of a start is the first read of the notes, which is #168. So nothing was reordered: the alternative (taking shares in beside the first read, and before the re-read) would have changed the reviewed start-up order to save a small part of the wait.
- **The card's slow first appearance.** Read from the code: the extension does nothing before its card shows that could take time. `viewDidLoad` reads the text the other app handed over; attachments are only loaded on Save; there is no storyboard, no library beyond the system's own, and `ShareInboxKit` is compiled into the extension. So there is nothing of ours to make lighter. What was seen: on the phone, once, the card did not seem to appear on the first share after a build was installed, and did on the next; in the simulator the first card is slow as everything is there. The README says what to do. Not measured: how long the first card takes on a phone.
- **Checked:** 28 tests (26 in `MobileApp.share.test.ts`, 2 in `shareInboxText.test.ts`). 18 were written before the fix, and 17 of them failed on `main` (the eighteenth, a device without a share inbox, holds there too). Then each promise was broken on purpose to see a test notice, and a test was added wherever none did. **An independent review** (a second reader, given the change and the claims above as things to break) found no change in what the run writes or when, and six things about the line and the log, each fixed with a failing test first: the line went away between two runs of one chain and the second run's log lost its wait; with no vault to open the line stayed for good; a page frozen between a look and its run logged the time in the background as a wait; a look begun during a run could bring the line back for a moment; the log said "on the grid" when the grid had not caught up; and tests that held something back did not let it go when an earlier expectation failed. In the end twenty deliberate breakages are each caught by a test. In a real browser (Chromium, mock mode, 390×844): with the stand-in slowed down the line shows over the grid and goes when the note is there; a second share put in during that run changes the line to "Adding 2 shared items…" and it stays, as one element, until both notes are on the grid; a share taken in at normal speed was on the grid in under a tenth of a second with the line never visible; the set-aside notice still takes taps. Screenshots: `.verify/issue-170-browser-*.jpg`. **On Sid's iPhone (2026-12-23):** a test build with this and #168, installed over the cable; she ran five steps (a link as the first share after the install, a second share with the app in the background, three photos with the app closed, the debug log) and reported all passed. By the log, a share with the app in the background was on the grid in under half a second after coming to the front; photos after a fresh start took longer, which is what the line is for. She did not say how long the first card took to appear, so that is still not measured.

**What the page can and cannot do with the new commands** (where, what, what it builds on):

- *Where they reach:* the app's own share inbox and set-aside folder. The container is found in Rust; the page never sees or names a path. An item is named by an id of letters, digits and `-`, which must be a real folder directly inside the inbox. A picture is served only when a plain file of exactly that name is in the item's folder at that moment. Links are never followed, at any level.
- *What they hand back:* what the person shared, on its way into the notes anyway.
- *What they change:* an item is removed, set aside, put back, or (set-aside items only, by id) deleted. The page can delete waiting shares by calling "done" for them; it can already delete notes. So "nothing is lost" is a promise about the app's own code, not about a hostile script in the page.
- *The note:* inside the open vault, create-only, bound to the vault the run started in, and only as a `.md` file that is not hidden.
- Main window only.

**Limits.** A share reaches the other devices only once doc-md has been opened on the phone: the extension cannot see the vault or the sync token, by design. The card says so ("Syncs when you open doc-md"), and that is all that is planned: Sid chose it on 2026-12-23 from the five options on #164, where the others (iOS waking the app in the background, the extension pushing by itself) are written down with their costs. The line is the same on a phone without sync connected, because the extension cannot tell. The share sheet offers doc-md for text, one web address and up to ten pictures; not for videos, files or contacts. If the text box was filled by the other app and is then replaced, what it held is not kept: the box is what is saved. Shares that were never finished (the extension stopped while writing) are cleared out after a day. A GIF is kept as it comes, with any comment or XMP block in it, as when one is pasted (#163).

**Independent review (2026-12-22),** before the simulator and the phone: a second reader was given the code and the claims above, to break them. It found no way to replace a note, to leave the two inbox folders through the new commands, or to get a camera's metadata through. It did find, and each is fixed with a failing test first: an item file over the read limit failed at every start and waited in the inbox for good; a page title with an address in angle brackets or a pair of backticks broke its link apart or put a second link inside it; `mailto:` and `ftp:` addresses were written as plain text, which the preview links (the test of "never a link" had only used schemes the renderer refuses anyway); web addresses with square brackets were refused; the extension took an address or a text from one attachment, never both; removing an item deleted its folder in place, which a kill could leave half done; Delete removed whatever was set aside by the time the answer came; a call during a run joined that run's old view of the inbox; and nothing stopped a picture that crashes the page from being tried at every start.

**Checked in the iOS simulator (2026-12-22, iPhone 18 Pro Max, iOS 27.2).** A self-contained debug build (`npx tauri ios build --debug --target aarch64-sim --ci`) installed over the M5 test app, so on test notes only. The pictures were the generated ones (`scripts/make-test-photos.mjs`) and the simulator's stock photos. Items, notes and saved pictures were read from the containers on the Mac.

| What was done | What happened |
|---|---|
| The app with the extension inside it, installed and started | Starts as before and shows its notes. iOS gives the app the group container `group.com.paperhurts.docmd` |
| Safari, a web page → page menu → Share | doc-md is in the row of apps, with its icon |
| Tap doc-md | Apple's small card: Cancel, the title "doc-md", Save. The box holds the page's title, with a preview of the page beside it |
| Save | `share-inbox/<id>/item.json` is in the container and no temporary folder is left. **Safari hands over the page's title as the text and its address as an attachment** |
| doc-md, which was still running, brought to the front | A note `[Example Domain](https://example.com/)` in the quick-notes folder, dated the moment of the share; the inbox is empty |
| Safari: a word selected → Share… → doc-md → Save; then doc-md closed and started | The box holds the selection. **Safari hands over the selected text only, not the page's address.** The text arrives three times in the item (the box, what the app had put there, an attachment) and once in the note |
| Photos: one picture with a GPS position and a sideways camera, while doc-md was closed; a line typed into the box; Save; doc-md started | The sheet says "Location Included". The box is empty with "Add a line of your own". The item holds the file as Photos gave it (4000 × 3000, EXIF with the position). After the start: one note with the typed line and the picture; the saved file is 1536 × 2048, upright, and has no EXIF and no position |
| Photos: six pictures in one share (a 48-megapixel one, a PNG, a small one, three stock photos, one of them stored as HEIC) | One item with six files, about 10 MB. **Photos hands a HEIC picture over as a JPEG** (named `.jpeg`). One note with six pictures. Every JPEG is at most 2048 pixels and has no EXIF, XMP, colour-profile or Photoshop block; the PNG is the same bytes as the original; the small one is not enlarged |
| Five pictures shared; doc-md started and stopped (`SIGKILL`) the moment the first picture was in the attachment folder | At the stop: one of five pictures saved, no note, the item still in the inbox. After the next start: one note with five pictures, the first one not saved twice, the inbox empty, nothing set aside |
| The inbox folder made read-only, then Safari → doc-md → Save | "Not saved: doc-md could not save this, so nothing was kept. Try again." OK goes back to Safari's share sheet; the inbox holds nothing |

**On the phone (2026-12-22).** Sid reported "test passed". Two things she met on the way, neither a fault in what was saved: the first time, doc-md's card did not seem to appear in a browser's sheet (it did on the next try), and a shared note was not on the grid at once when the app was opened (it was a little later). Nothing on the screen said that a share was being taken in; that was #170, fixed since ("While shares are on their way", above). The phone's own log, read later as times only, shows every share of that evening becoming a note at the next start or the next time the app came to the front, with no long wait for any of them; it cannot say which share looked late, or why the first card did not appear. An attempt to look into the phone's group container from the Mac with `xcrun devicectl device info files --domain-type appGroupDataContainer` showed it without `share-inbox` both before and after shares that had arrived, so that listing says nothing about what the app wrote.

Not checked in the simulator: the notice and Settings → Shared items with a real item (unit tests and the browser only), the guard against an item that stops the app twice (unit tests only), sync (the simulator's notes are not connected), that doc-md is absent from the sheet for a video or a file, and Photos' own "Options" switch for the location. In the simulator on this Mac everything is slow (the card takes about ten seconds to appear, a closed app about twenty to its first note), which says nothing about the phone.

**Signing.** Two bundle IDs and the App Group need three steps in Apple's developer portal, once (`RELEASING.md` → Share extension). The TestFlight workflow checks them before building and checks both signatures in the IPA before uploading.

### Where this differs from the September design

| Design | Built | Why |
|---|---|---|
| A tiny Swift Tauri plugin hands the app the container path | No plugin: Rust asks iOS itself (`objc2`), and the page gets item ids, never a path | A Swift plugin is a second Swift package in the Rust build, the part that broke under Xcode 27 in M1. And "the page names no folder" is the rule learned in the sync and Keep reviews |
| The extension's code in `gen/apple` | The target is defined in `gen/apple/project.yml`; the source is in `src-tauri/ios-share/` | `gen/apple` is replaced when a newer Tauri template is taken |
| "Malformed item skipped and reported, not lost" | Set aside in the container, reported once, listed in Settings with Try again and Delete | In the inbox it would be retried and reported at every start; hidden it would pile up unseen |
| "Items are deleted only after the note is written" | Also: a second attempt cannot make a second note | A kill between "note written" and "item removed" would have left a duplicate |
| — | Several pictures in one share become one note | Photos lets you pick several |

## Build & distribution, iOS (#72)

- All `tauri ios` commands run only on macOS hosts. **`gen/apple` is generated once on Sid's Mac** (`npm run tauri ios init`), after the M1 branch has `tauri.ios.conf.json`, because init reads the identifier. From then on it's committed like any source.
- `ios.yml` runs on manual trigger and on version tags, on GitHub's `xcode-27` runner with Xcode pinned to 27.2 (iOS 27 SDK, required for uploads from April 2027; #86).
  1. `rustup target add aarch64-apple-ios`, then `npm ci`.
  2. `npm run tauri ios build -- --export-method app-store-connect --build-number <run number>`, which writes `src-tauri/gen/apple/build/arm64/doc-md.ipa`.
  3. `xcrun altool --upload-app --type ios --file <ipa> --apiKey $APPLE_API_KEY_ID --apiIssuer $APPLE_API_ISSUER`. altool reads the key from `~/private_keys/AuthKey_<KEY_ID>.p8`.
- **Signing is automatic**, driven by the App Store Connect API key. Tauri reads `APPLE_API_ISSUER`, `APPLE_API_KEY` (key ID), `APPLE_API_KEY_PATH` (.p8 path, required on iOS) and `APPLE_DEVELOPMENT_TEAM`. Tauri's docs call for an **Admin** key for automatic signing, because it creates provisioning profiles, including the Share Extension's later. Manual signing (`IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD`, `IOS_MOBILE_PROVISION`) is the fallback.
- **Sid's one-time setup:** create the App Store Connect app record for `com.paperhurts.docmd`, create an Admin App Store Connect API key (or check whether Reader's EAS key has Admin), add GitHub secrets `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY_P8` (base64 of the .p8) and `APPLE_DEVELOPMENT_TEAM`, and add herself as an internal TestFlight tester.
- **TestFlight builds expire after 90 days**, so the plan is a rebuild at least every ~80 days, even without changes.
- **Dev loop (Mac):**
  1. Pull the branch.
  2. Run `npm run tauri ios dev` and pick the iPhone (cable or same Wi-Fi) or a simulator. Vite already honors `TAURI_DEV_HOST` for on-device live reload (vite.config.ts).
  3. Debug in Safari → Develop → <iPhone> → doc-md for the Web Inspector.
- **Everyday installs:** CI → TestFlight, so the phone app doesn't depend on the Mac being on.
- **Mac setup (one time):**
  - Xcode from the App Store: open it once, accept the license, add the iOS platform. Xcode plus a simulator needs roughly 30 GB free.
  - Sign in to the Apple ID in Xcode → Settings → Accounts.
  - Homebrew + `brew install cocoapods`.
  - Rust via rustup, then `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`.
  - Node 18+, clone doc-md, `npm ci`.
  - iPhone: Settings → Privacy & Security → Developer Mode on, and Settings → Safari → Advanced → Web Inspector on.
  - Mac Safari: Settings → Advanced → "Show features for web developers".

## Post-MVP

- **Widget** (#77, WidgetKit extension, same App Group): "New note" / "New checklist" buttons deep-linking to `docmd://new?type=checklist`.
- **Reminders** (#78): frontmatter `remind: 2026-10-01T09:00` scheduled as local notifications (tauri-plugin-notification) and re-armed on launch.
- **Android** (#79): `gen/android`, APK built in CI, signed with a self-generated keystore, installed by sideload plus Obtainium for updates. Share-into becomes an intent filter. The vault stays in app-private storage because sync makes shared-storage permissions unnecessary.
- **macOS desktop signing (#43):** the Apple Developer membership also covers Developer ID signing and notarization for the desktop .dmg, so that half of #43 is unblocked.

## Resolved questions (Sid, 2026-09-27)

1. **Home grid scope:** every note in the vault (recency-sorted, pinned first, filterable by label/folder). On start the file tree is known before the notes have been read; the grid draws no cards until the first index build is done (`vaultStore.indexed`) and says "Opening your notes…" meanwhile, because cards made from the tree alone would show every note as empty (#165). The index reads the notes in batches: one backend call (`read_files`) returns the text of up to 200 notes (`READ_BATCH` in `src/lib/services/indexer.ts`). One call per note, as it was until #168, took about 0.7 to 1.2 s on an iPhone with a large notes folder; in batches it took 458 and 430 ms (two starts of a debug build, 2026-12-23), of which all but about 5 ms was still waiting for the backend. So the round trips were about half of the time; what is left is the backend's own work per note (resolving the path, reading the file) and handing the text over. A release build is no faster (473 ms, of which 464 reading; one start of TestFlight 0.3.0.10), so the time is not our code running unoptimized. Not measured: which of those it is. The debug log line `[vault] indexed: … in N ms (reading R ms)` says how long the build took and how much of it was waiting for the backend.
2. **Notes repo:** `paperhurts/dm-notes`, private.
3. **Mac:** a 2020 MacBook Air (M1) is available. It's used for the dev loop and to generate `gen/apple`; CI still produces the TestFlight builds.
4. **Keep colors:** dropped entirely (no card tints, no color menu, the importer ignores `color`). Themes cover the look.
