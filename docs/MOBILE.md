# Mobile App Design (Phase 13)

Goal: a doc-md app on Sid's iPhone good enough to **retire Google Keep**. Android follows.
Status: **in progress.** M1 (#72) is done (2026-12-10): doc-md runs on Sid's iPhone from TestFlight. M2, the Keep-style shell (#73), is done (2026-12-11): it passed in the simulator and on Sid's iPhone (see "As built" below). Next: M3 sync (#21).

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
- **Rust gating.** Tray, global shortcut, screenshot, transcription, and the `notify` watcher are `cfg(desktop)`. On mobile the watcher commands are no-ops, so the phone catches up with the disk when the app returns to the foreground (`vaultStore.refreshFromDisk()`, wired to `visibilitychange` in `MobileApp.svelte`), and will do the same after each sync (M3). The Files app can change notes while doc-md is in the background, so this is not only for sync.
- **Vault on the phone** is the app's Documents folder itself, with no folder picker. (It was `Documents/doc-md` until 2026-12-09, which Files showed as doc-md › doc-md; Sid chose to flatten it.) With `UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` set, the notes show up in the Files app (On My iPhone › doc-md) as plain markdown files.
- **Bundle identifier.** iOS uses `com.paperhurts.docmd` via `src-tauri/tauri.ios.conf.json`, which Tauri merges over `tauri.conf.json` as a JSON Merge Patch. Desktop keeps `com.docmd.app`, because changing it would move the desktop app's config and localStorage (vault path, themes, stickies). Apple App IDs are also permanent and global, and `com.docmd.*` isn't a namespace we own. **Decide this before the first TestFlight upload; it can't change afterwards.**
- **iOS config surfaces** (Tauri 2): `bundle > iOS` (`developmentTeam`, `minimumSystemVersion` default 15.0, `bundleVersion`). `src-tauri/Info.ios.plist` is merged into the generated Info.plist automatically. Entitlements (App Group) have no config key, so they are edited in `gen/apple/doc-md_iOS/doc-md_iOS.entitlements`. That's the main reason `gen/apple` is committed.

## Sync engine (#21)

Files stay the only source of truth (docs/COLLABORATION.md). Sync is just moving files, and it must never lose an edit.

**Split:** the *logic* is pure TypeScript (unit-testable with a fake GitHub). The *transport and credential* live in Rust. The token is stored in the OS keychain (Keychain on iOS/macOS, Credential Manager on Windows, via the `keyring` crate). One Rust command, `github_api(method, path, body)`, adds the auth header and only allows paths under `/repos/{configured owner}/{configured repo}/`. **The token never enters JavaScript**, so a malicious note that somehow ran script in the preview still couldn't read it.

**Auth (v1):** a fine-grained personal access token with access to *only* the notes repo and permission *Contents: read & write*. Sid pastes it in once per device. GitHub's OAuth device flow could replace this later.

**State:** `<app data>/sync-state.json`, stored per vault and outside the vault so it never syncs itself. It records `{repo, branch, lastCommitSha, base: {path → blobSha}}`.

**Algorithm (one sync pass):**
1. `GET /git/ref/heads/main` with ETag (a 304 is free against the rate limit). If the head is unchanged and no local file changed, stop.
2. `GET /git/trees/{sha}?recursive=1` gives `remote: {path → blobSha}`.
3. Scan the vault and compute each file's **git blob SHA** locally (SHA-1 of `"blob <len>\0" + bytes`, via WebCrypto), cached by mtime+size. This lets local and remote be compared **without downloading anything**.
4. For every path in base ∪ local ∪ remote:

| local vs base | remote vs base | action |
|---|---|---|
| same | same | nothing |
| changed/new/deleted | same | push |
| same | changed/new/deleted | pull (write or delete locally) |
| both changed to the same SHA | — | nothing |
| both changed differently | — | **conflict** |

5. **Conflicts never lose data.** For `.md` files, try a line-level 3-way merge (diff3). If it merges cleanly, keep the merged result. Otherwise keep the local file in place and write the remote version beside it as `name (conflict iPhone 2026-09-27 1432).md`. An edit beats a delete, so the edited file comes back. For binaries, keep both.
6. Pull: write/delete locally. **Open editor buffers are flushed first**, so a pull never overwrites unsaved typing.
7. Push: create blobs, create a tree on top of the remote tree (`base_tree`), create a commit whose parent is the remote head (message `Sync from iPhone`), then fast-forward the ref. If someone else pushed in between (422), restart from step 1, with a bounded number of retries.
8. Save the resulting tree as the new `base`.

**When it runs:** on app foreground, about 20 s after the last save (debounced), on pull-to-refresh or **Sync now**, and on desktop also on window focus and every few minutes.
**Ignored:** dot-files and dot-dirs (`.git`, `.doc-md`, `.obsidian`), `node_modules`, `target` (same rules as the file tree), and files over 50 MB.
**First connect:** an empty repo gets the vault pushed. An empty vault pulls everything. If both have content, the union is merged and conflicts become conflict copies, so nothing is overwritten.
**Notes repo:** `paperhurts/dm-notes` (private), not the doc-md code repo, which is public. Don't also commit to the synced folder by hand with local git. Cloning the repo elsewhere to browse history is fine.

## Mobile shell, Keep-style (#73)

**Home**
- A search bar at the top (tap to open search), with a label-chip row under it (labels = `#tags`).
- **Pinned** section, then **Others**, each in a 2-column masonry grid sorted by last edited. The grid shows **every note in the vault**, not just quick notes (Sid, 2026-09-27).
- Card: title, a light rendered preview (about 8 lines; checklist items show ☐/☑, up to 6), the first image as a thumbnail, and tag chips. There are no per-note colors; the theme sets the look.
- Tap opens the note. Long-press opens a sheet: Pin/Unpin · Archive · Labels · Delete (in-app confirm dialog, never native `confirm()`, see tasks/lessons.md).
- Bottom bar: "Take a note…" · new checklist · photo, plus a floating **+** button.
- The drawer has Notes · Archive · Labels · Folders (the full vault tree) · Settings.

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
| — | **New notes are drafts.** "Take a note…" opens the editor at once and the file is written by the first save that has text. An untouched note leaves nothing behind | iOS only raises the keyboard for a focus made inside the tap, so there is no time to write a file first |
| — | **Checkboxes and bullets stay rendered on the line being typed** (`listWidgetsOnActiveLine`, phone only) | The current checklist item is the one you most want to tick |
| — | **Clearing the title of a named note puts the name back.** Only notes created untitled have timestamp names | A blank field should not rename a note to a date |
| — | **Autocorrect and auto-capitals are on in the note editor** (CodeMirror ships with them off; a Settings switch turns them off) | A notes app typed with thumbs wants them. In the iOS 27.2 simulator, with hardware key presses, Return on a checklist line then wrote two line breaks; on Sid's iPhone with the on-screen keyboard it does not (2026-12-11), so they are on by default. The hardware-keyboard case is #98 |

**How the keyboard is handled.** On iOS the keyboard does not resize the webview; it only shrinks `window.visualViewport`. `services/viewport.ts` mirrors the visible height into `--vv-height` and the shell (`.m-shell`) is sized to it, so the editor ends at the keyboard and the toolbar is simply the last row. It also undoes the page pan iOS applies to chase the caret, and sets `html.kb-open` so bottom bars drop their home-indicator padding. The iOS "Done" bar above the keyboard is turned off (`disableInputAccessoryView` in `tauri.conf.json`); the toolbar has its own hide-keyboard button. Toolbar buttons cancel `mousedown` so the editor keeps focus.

**Status bar.** With `viewport-fit=cover` iOS draws the clock over the page, in a colour chosen by the system's light/dark mode, not by the theme. When the top bar's background disagrees with the system mode, `MobileApp.svelte` puts a `Canvas`-coloured strip behind the status bar.

**Never losing a note.** The phone renames a file whenever its title changes and saves whenever the app is hidden, so M2 hardened the shared store (desktop gets the same protection):
- Auto-save, rename, delete and close run on one write queue in `vaultStore`, so a late save cannot land after a rename or bring back a deleted note.
- Creating or renaming never replaces another file: a taken name gets ` 2`, and Rust `rename_file` refuses an existing target.
- `visibilitychange` → hidden flushes every unsaved note immediately.

**Checked in the iOS simulator (2026-12-09, iPhone 18 Pro Max, iOS 27.2).** Home and note screens clear the status bar and the home indicator. "Take a note…" raises the keyboard by itself. With the keyboard up the toolbar sits flush on it, all buttons fit, and the page does not pan (the app logged `layout=956 visible=636 offsetTop=0`). The ☐ button adds a checkbox and keeps the keyboard. Return continues a checklist. Tapping a checkbox toggles it with the keyboard open (keyboard stays) and closed (keyboard stays away). Screenshots: `.verify/m2-simulator-*.png`. Sid's test on the real iPhone passed on 2026-12-11, including Return in checklists with autocorrect on.

**Debugging a TestFlight build.** Settings → Debug log shows the last 300 console lines and uncaught errors (`services/debugLog.ts`), kept across webview reloads, with a Copy button. It records viewport numbers each time the keyboard opens or closes.

**Open after M2:** following wikilinks and backlinks on the phone (#92); atomic file writes (#93); a stored "updated" time so sorting survives sync and import (noted on #21 and #74).

## Google Keep import from Takeout (#74)

A one-time desktop job: pick the unzipped `Takeout/Keep/` folder. Sync then carries the notes to the phone.

| Keep JSON | doc-md |
|---|---|
| `title` / first words / `keep-<created>` | filename in `keep/` (sanitized, deduped with ` 2`) |
| `textContent` | body |
| `listContent[{text, isChecked}]` | `- [ ] text` / `- [x] text` |
| `labels[{name}]` | frontmatter `tags:` |
| `isPinned`, `isArchived` | frontmatter `pinned`, `archived` |
| `color` | ignored (doc-md uses themes, not per-note colors) |
| `isTrashed` | skipped (counted in the report) |
| `attachments[{filePath, mimetype}]` | copied to `attachments/keep/`, embedded `![](…)`; audio is linked |
| `annotations[{title, url}]` | a `Links` list at the end |
| `createdTimestampUsec`, `userEditedTimestampUsec` | frontmatter `created`, `updated` |

Plus `source: google-keep` in frontmatter. The importer never overwrites existing files and ends with a report ("Imported N notes, M images, skipped K trashed"). It's a pure-TS converter with fixture tests. **Takeout's format drifts over time, so the fixtures are checked against 2–3 of Sid's real (non-sensitive) exported notes before this ships.**

## Photos (#75, MVP)

The 📷 button uses `<input type="file" accept="image/*">`, which on iOS offers Take Photo, Photo Library, or Choose File. Before saving, the photo is downscaled on a canvas to at most 2048 px as JPEG q≈0.85, so a 12 MP photo doesn't bloat the notes repo. It's saved through the existing pasted-image pipeline to `attachments/`. `NSCameraUsageDescription` is added to Info.plist.

## Share into doc-md (#76, MVP, iOS Share Extension)

- A small Swift **Share Extension** target (`com.paperhurts.docmd.share`) is added to `gen/apple/project.yml`. It accepts text, URLs, and images.
- The extension and the app share an **App Group** (`group.com.paperhurts.docmd`). The extension writes an inbox item (JSON plus any image files) into the group container and exits. It never touches the vault directly.
- On launch or foreground, the app drains that inbox and turns each share into a new quick note (URL becomes a link, text becomes the body, an image gets embedded), then syncs.
- The app needs a tiny Swift Tauri plugin to get the App Group container path (`FileManager.containerURL(forSecurityApplicationGroupIdentifier:)`).
- This is the most native-heavy piece (XcodeGen + extension + second provisioning profile + App Group), so it lands last in the MVP, after the pipeline is proven.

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

1. **Home grid scope:** every note in the vault (recency-sorted, pinned first, filterable by label/folder).
2. **Notes repo:** `paperhurts/dm-notes`, private.
3. **Mac:** a 2020 MacBook Air (M1) is available. It's used for the dev loop and to generate `gen/apple`; CI still produces the TestFlight builds.
4. **Keep colors:** dropped entirely (no card tints, no color menu, the importer ignores `color`). Themes cover the look.
