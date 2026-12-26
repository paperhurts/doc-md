# Project Status

**Last updated**: 2026-12-26 (#174 part 1, select several notes on the phone, with Undo and Recently deleted: DONE, merged on Sid's word as pull request #269 (11:36 am). Her tests on her iPhone all passed ("all tests passed", 2026-12-26, TestFlight build 0.3.0.14): the short repeat of #174, #271 (text shared from Gemini arrived twice, pull request #272) and #273 (the Labels sheet shows matching labels while you type), merged on her word as pull request #274 (3:08 pm), #273 closed. Part 2 of #174, the computer, is built on `issue-174-select-files-on-the-computer` and waits for her test on the Mac, `tasks/user.md`). Before that, 2026-12-24: the faults found by the reviews after #182, fixed and merged as pull request #260, an installer with them for the PC, and four small fixes that came up while it was checked, merged as pull request #267 (5:20 pm). Before that, 2026-12-23: #164, the share card says "Syncs when you open doc-md": DONE, passed on Sid's iPhone from TestFlight build 0.3.0.10, merged on her word as pull request #177 (11:19 pm), #164 closed. The same evening two phone fixes, tested together by Sid on her iPhone and merged on her word ("merge both", 2026-12-23) in this order: #168, the wait on "Opening your notes…", about half as long as before: DONE, pull request #176. #170, a shared note looked lost while it was on its way: DONE, pull request #175. The phone has TestFlight build 0.3.0.10, which holds all three. See Current State. Before that, the same day: M6, share into doc-md from other iPhone apps, #76: DONE. The iOS simulator pass, Sid's test on her iPhone, the iOS (TestFlight) workflow on the branch and a share from that TestFlight build all passed; merged on her word as pull request #172 (10:22 pm), #76 closed. **With M6 the phone MVP of #71 is complete (M1 to M6).** Follow-ups filed: #163, #164, #170, #173. Also that day: #165, the phone's home grid showed bare cards on opening: fixed, Sid's look on her phone passed at 7:48 pm, merged on her word as pull request #169 (9:07 pm). Before that: #158, sync looked disconnected after a keychain read failed: DONE: fixed, Sid's check in the real app passed at 7:12 pm, merged on her word as pull request #167; the test setup is removed from her Mac. Before that the same day: M5, photos on the phone, #75: DONE: tests, a real-browser check, the iOS simulator and Sid's iPhone test passed; merged on her word as PR #159, #75 closed. Next in the phone plan: M6, the iOS Share Extension, #76. The merged build reaches her phone through the iOS (TestFlight) workflow on `main`; until that run, the phone carries a test build of the branch. Before that, all merged on the evening of 2026-12-21: M4, the Google Keep import, PR #142; the Split-view preview fixes, PR #143; ⌘Shift+F / G / E on macOS, PR #141. Sid's Keep notes are in doc-md and on her phone. Found right after the merge and fixed: #145, `main` could not be checked out on Windows because the Keep fixtures included a file named `CON.json`. Also that evening, on the Windows PC: the Windows pass follow-ups, nine issues on five branches, fixed, checked twice in the native Windows app and merged as pull request #151, see Current State)
**Release**: v0.3.0 **PUBLISHED** 2026-08-12 (7 artifacts, all platforms, unsigned — #43 on hold). Took 3 tag attempts; release CI hardened: ubuntu-24.04 runner (libspa needs newer pipewire than 22.04; Linux artifacts need glibc ≥ 2.39), macOS 10.15 deployment target (whisper std::filesystem), Apple signing env gated on non-empty credentials (empty GitHub secret = empty env var = tauri-cli tries to sign). Windows attempt-1 failure was only a transient WiX download.

## Current State
- **#174, part 2 (2026-12-26): on the computer, select several files and folders, move them, and get deleted ones back. Built on `issue-174-select-files-on-the-computer`; NOT PUSHED: waits for Sid's word after the test on the Mac (`tasks/user.md`), then a pass on the Windows PC (steps on #174).** Click with ⌘ or Ctrl, or with Shift, then right-click to move or delete all of them. Nothing deleted on a computer is gone at once any more: notes, other files and whole folders stay in Recently deleted for 30 days, with Undo, and so do notes that another device deleted. If the notes are on another drive than the app's data, an item is copied, compared, and only then removed; above 200 MB it stays, and is deleted for good only after a second question. Design and checks: `docs/MOBILE.md` → "The computer's file list". `npm test` 1902 in 90 files, `cargo test` 265, `npm run check` without errors. **Tried in the real app on the Mac** in a packaged test copy, by the session itself on Sid's word (2026-12-26): all steps of the test passed; three small faults found there and fixed (Ctrl-click closed its own menu, autocorrect while looking for a folder (#276), advice for a locked file). **Not checked:** Windows.
- **#277 (2026-12-26): the downloads page named its old address as the official one. Fixed on `issue-277-downloads-address`, merged on Sid's word as pull request #278.** The page is served at https://paperhurts.dev/doc-md/; the github.io address redirects there, so no link was broken. `canonical`, `og:url`, the README, RELEASING.md, the issue template and `pages.yml` now have the new one, and `downloadsPage.test.ts` keeps it so. Merging it publishes the page again, because `site/**` changes. The page still offers v0.3.0, the latest release; builds made on Sid's PC are not on it.
- **#273 (2026-12-26): in the phone's Labels sheet, the list shows the matching labels while you type. Sid's test on her iPhone passed ("all tests passed", 2026-12-26, TestFlight build 0.3.0.14); DONE, merged on her word as pull request #274, #273 closed.** Asked for by Sid during her test of #174. Until now the box only named a new label and the list ignored it. Now it finds and adds: a name that is there in other capitals gives that label, and the keyboard's done key makes no label of half a word (`docs/MOBILE.md` → "Selecting notes"). Tried in the browser and in the iOS simulator. `npm test` 1812 in 86 files, `npm run check` without errors, no Rust change.
- **#271 (2026-12-26): text shared from Gemini on the phone stood in the note twice. Fixed on `issue-271-shared-text-once`, merged on Sid's word as pull request #272; her test on her iPhone passed (2026-12-26, TestFlight build 0.3.0.14).** Found by Sid. iOS hands a shared text over in two copies, and the attached one had an invisible placeholder (`U+FFFC`) at the start of some lines; the two were compared character for character, so both were kept. The history of her two notes shows exactly that and nothing else. Now copies are compared by what one can see (`docs/MOBILE.md` → "Share into doc-md"), and the placeholder stays out of the note. Two reviews found more: the first version could take seconds on odd input, and several texts at once, a text under a title and a `tel:` or `mailto:` address still arrived twice (older than the fix). All corrected. Tests first; 1,666 frontend tests pass, each rule was undone once to see a test fail, and 356,500 made-up shares were put through the old and the new version: no note got longer, and no line is missing that the box had not shown.
- **#174, part 1 (2026-12-24): on the phone, select several notes at once, with Undo and Recently deleted. DONE, merged on Sid's word as pull request #269 (2026-12-26); #174 stays open for part 2, the computer. Her test on her iPhone passed ("174 passed", 2026-12-24, TestFlight build 0.3.0.11), a delete that came from a computer through sync included, and so did the short repeat with everything merged in (2026-12-26, build 0.3.0.14).** Press and hold selects a note; Pin, Labels, Archive and Delete work on all selected notes in one step, and Select all takes what the screen shows. A deleted note is moved to a folder of the app's own (`src-tauri/src/deleted.rs`) and can be put back for 30 days; on Sid's word ("yes for recently deleted", 2026-12-24) that includes notes deleted on another device, when the delete reaches the phone through sync. Also: the phone saves a note in one step (its part of #93), and changing one label leaves the others as written. Tests, with `main` merged in (as of #272; #267 and #272 brought no Rust change): `npm test` 1799 in 86 files, `cargo test --no-default-features` 233 passed and 2 ignored (its sync, file and Recently deleted tests also on a disk where capitals tell names apart, as on an iPhone), `cargo check` for the iPhone clean, `npm run check` no errors; more than 60 deliberate breakages before that merge and 44 after it, all caught in the end. An independent review looked three times, and once more at the merge with #260, where it found seven more faults, one of which could lose a new note; all of them are fixed, failing tests first. iOS 27.2 simulator with 3,000 made-up notes: 300 deleted, undone, deleted again, app restarted, put back, every one with the same text and date; killed in the middle of changing 300, no note damaged; and once more after the merge below, by the steps of the short repeat in `tasks/user.md`. **After the phone test `main` came in, last with pull request #260, which had rewritten the same saving and deleting code.** Deleting and changing many notes now goes by its rules (saved only over the text last seen, a title counts, a deleted new note leaves at once); tests and the simulator cover that, Sid's phone not yet. Found by Sid during the test: #213, a new note with only a title is thrown away (older; fixed by #260). Design: `docs/MOBILE.md` → "Selecting notes, and Recently deleted". Found on the way: #184. Part 2 (the computer) follows as its own pull request.
- **#185 to #239 and #241 to #259 (2026-12-24): what the reviews after #182 found. Fixed on `issue-212-failed-save-keeps-the-note`, all but #188 (Sid decides) and #196 (needs the Mac); merged on Sid's word as pull request #260 (4:04 pm). A local installer of it for the PC is built and checked (next entry); it is installed nowhere yet.** With them the older #104, #154 and #184. Seventy-two faults in several rounds, each round looking at the fixes of the one before. What they are about:
  - *One copy, one yes:* doc-md runs once on a computer (#185); the yes to syncing is kept with the connection and checked by the backend (#186, #187, #195).
  - *Saving:* only over the text last seen, in every window (#199, #203, #204); never half a note (#212); a failed save is said, once, and tried again (#211, #215, #238, #257); Quit, the X, a closed tab and another vault save first and ask when they cannot (#190, #191, #197); on the phone, a new note with only a title is kept (#213), only a typed title renames a note (#254), and a deleted new note goes alone (#255); Windows line endings (#214); #207, #208, #223.
  - *Names and paths:* one file has one path (#189, #193, #206, #219, #222, #224, #232, #242, #243, #256); capitals-only renames, with sync (#184, #220, #230, #241, #250, #251, #253); colons and long names (#202, #210); folders renamed or deleted with a note open (#205); links are links (#218, #231); no note lands in a folder that doc-md hides (#217, #233, #244).
  - *Sync:* moved out of sight is not deleted (#200, #209, #217, #234, #235, #252).
  - *Boards and recordings:* what is typed on a card stays (#216, #225, #226, #236, #239, #245, #246, #249), and so do the last words of a recording (#221, #227, #237, #247, #248, #257).
  - *Reading, links, search:* #192, #194, #198, #201, #229. *Checks:* `npm run check` type-checks the `.svelte` files, also in CI (#228, #104). *Keys:* Ctrl+Shift+Z redoes on Windows (#258), and the README's shortcut table has a column for macOS (#259); it says that the screenshot hotkey wins over strikethrough (part of #102).
  - **Checked:** 1,612 frontend tests and 195 Rust tests pass (Windows), `npm run check` has no errors, the macOS code passes the type check. The rules of the fixes were undone one by one to see a test fail; the few that no test misses are a second lock on the same door or only save work. Sync's rules were run through thousands of made-up histories (renames, links, hidden folders, changes in the middle of a scan). In the real Windows app, in a hidden test copy with its own data: boards, recordings, Quit with a note that cannot be saved, the tray, one running copy, sticky notes, renames in capitals only, folders, daily notes, names with a colon, a linked folder in the scan.
  - **Not checked:** of the newest, #245, #247, #248 and #250 to #253 in the real app (tests only; the phone's #254 and #255 also in a browser, with the demo notes); a Mac (types only) and Linux, the phone, real sync with a real token, iCloud's stand-ins on a Mac that makes them, a disk that is really full, Quit by a click in the tray menu.
  - **#188 is still undecided and still matters:** do not put another folder at a synced vault's path. #174's branch changes the same files and has this merged in (see above). Until every device has the new version, a folder renamed only in its capitals still goes wrong on the old ones.
- **The local installer for the PC, built again from `main` at `085caf1` (2026-12-24, on Sid's word "Build it"), with #267 in it: built and checked; running it is hers.** `doc-md_0.3.2-main.477.085caf1_x64-setup.exe`, not a release, made with the lines of `docs/TECHNICAL_CONTEXT.md` → "A local installer"; steps in `tasks/user.md`. It holds the program as built, with all 180 page files, and counts as newer than the ones before. The update 475f380 → this → 475f380 passed in the hidden test copies: settings and open notes kept, no question, no note touched. New in that run: #263 (the sticky note's page with a real file that changes underneath) and #264. The only errors in the console are the blocked fonts (#261). CI on `main` passed for `085caf1`. Not tried: #262 and #270 against a real repository.
- **A local installer of `main` at `fb81e8b` (2026-12-24, on Sid's word "Build it"): built and checked; replaced by the next one the same day (entry above), never run.** `doc-md_0.3.1-main.fb81e8b_x64-setup.exe`, not a release; steps in `tasks/user.md`. The program in it is the one that was built, with all page files. **The update was tried** with two hidden test copies that share data of their own: 475f380 is used, fb81e8b starts on what it left, then 475f380 again. Settings and open notes are kept, no question, no note touched; the same run passed #244, #246, #249, #256, #257 and #258 in the built program. Not tried: the update of a *connected* vault with a real token (read through by four reviewers and one who tried to refute them: it stays connected, and nothing speaks against installing).
- **Found on the way (2026-12-24), fixed on `issue-262-after-the-update`, merged on Sid's word as pull request #267:** #262 a note that the older version had dropped stays missing under "Synced", #263 a sticky note does not name the copy with the other version, #264 Settings does not say that a folder with a hidden name is not used, #270 the list "Not synced on this computer" was empty again after the next pass: fixed, a failing test first for each. #265 version numbers of local installers and #266 what to avoid until every device is updated: docs. **#261 is open and needs Sid's choice:** the themes' fonts never load in the built app (Google Fonts and jsDelivr, blocked by the app's own policy): ship them, or drop them. An independent review of the pull request (three readers and one who tried to refute them) found that the first fix for #262 did nothing on a PC that had the `fb81e8b` installer in between, that a sticky note closed without naming a copy which its last save made, and five wrong or missing sentences in the docs; all corrected in it. Checked: 1,620 frontend tests, type check and build; the sticky note's line in a browser, down to 200 × 150; no Rust change; not in the real app.
- **#182 (2026-12-24): Disconnect did not stop a sync that was already running. Fixed on `issue-182-disconnect-stops-running-sync`; pushed on Sid's word the same night, and merged with the pull request that closed the issue.** Found by the automatic security review of #181. A pass checked once whether it was allowed and then went on until the token was gone; with a token that was slow to go, or did not go, it uploaded and wrote to its end. Every pass now holds a permit that Disconnect replaces, and each call that sends or writes checks it. What was already written still shows in the editor; no result or "synced" time is kept for the disconnected vault; connecting again starts a fresh pass. **Before the merge an independent review read the whole connect and disconnect code** (four readers, each with one who tried to refute them, and a last look for what all had missed; 29 findings, many of them the same one seen from different sides). It found two more ways past this fix, both closed here: up to three changes that were already waiting for their turn on the vault's write queue were still made, and a picture that was being downloaded was still written (Rust). The rest is filed: #185 to #188. 15 tests that disconnect in the middle of a pass or while the token is being removed, 4 of them failed before their fix, and 1 in Rust; each guard was taken out once to see a test fail (two are doubled by the next one and do not show). `npm test` 1188 in 68 files; `cargo test --no-default-features` 138 passed, 2 ignored; build clean; `tsc` only #104. Not checked: the real app with a real token.
- **#180 (2026-12-24): while the first-connect preview was being worked out, sync counted as connected, and a pass could start before the user had agreed. Fixed on `issue-180-sync-before-agreement`; pushed on Sid's word the same night, and merged with the pull request that closed the issue.** Sid saw it as a flash of the name field on Windows; the same code runs on the phone and the Mac. The token is stored before the preview, so `status.connected` was true with `pending` still null, and Sync now, window focus, the minute clock, an edit and the phone app being put away each uploaded to the test repository in that gap. **The same gap was open after Cancel and Disconnect** (found by an automatic security review of the pull request): the agreement was forgotten before the token was removed, so a slow or failed removal left the vault syncing. The agreement is now a flag of its own (`agreed` in `src/lib/stores/sync.svelte.ts`), set only by Combine and sync or by loading a connection that was agreed to, and taken back first of all; `syncStore.active` needs it, and the store and both Sync screens go by `active`. A token that cannot be removed is reported and removed at the next start. 22 tests, 20 of them failed before; `npm test` 1173 in 68 files; build clean; `tsc` only #104. No Rust change. Not checked: the real app with a real token.
- **Windows check of `main` at `475f380` (2026-12-23, on the PC): passed.** The phone work since #151 (82 commits) had only been through CI, which has no Windows job. `npm test` 1151 in 68 files, `cargo test` 146 passed and 2 ignored, build clean, `npm audit` 0, `tsc` only #104's error. The new `read_files` (#168) resolves both sides of its vault check the same way, so Windows' `\\?\` paths are no problem there. On Sid's word a local installer was built from it (`doc-md_0.3.1-main.475f380_x64-setup.exe`, the version set for that build only with `tauri build --config`; not a release), because the installed 0.3.0 on the PC predates sync and the fixes of 2026-12-21. The built program was started and driven over DevTools: vault listed, note opened, palette and Settings take the keyboard and give the cursor back, no console errors. **Sid ran the installer over 0.3.0 and connected sync from the installed app (2026-12-24): both worked,** the first time for each on Windows. Not checked: #162's screen. Found: #178, #180.
- **#170 (2026-12-22): after a share, nothing on the phone said that the note was on its way. Fixed; Sid's test on her iPhone passed (2026-12-23); merged on her word ("merge both", 2026-12-23) as pull request #175, after #168; #170 closed.** The home screen now says "Adding 1 shared item…" in a small line above the bottom bar, from the moment the app sees something in the share inbox (it looks at once, at a start and on coming to the front) until the note is on the grid; also while it says "Opening your notes…". A run that is over within a quarter of a second shows nothing. **Measured first,** on Sid's word, from the debug log of her phone (times only; the copy was deleted): the share's own part of the wait was short that evening, and the larger part of a start is the first read of the notes (#168). So the order of the work on the notes is unchanged and every promise of the share run stands as reviewed. Also: a failed re-read of the folder on coming to the front no longer skips the shares and the sync; the debug log carries the times (`[app] came to the front`, `[share] … in N ms; on the grid N ms after the app …`). The card's slow first appearance is not in our code (the extension does nothing before its card shows); the README says what to do. TypeScript and Svelte only: no Rust, no Swift. `npm test`: 1142 in 67 files (1114 before); 18 tests written first, 17 of them failed on `main`; an independent review before the phone test found six things about the line and the log (none about what the run writes), each fixed with a failing test first; twenty deliberate breakages, each caught by a test. `npm run build`; `tsc` reports only the old #104 error. Checked in a real browser (Chromium, mock mode, 390×844). **On the iPhone:** a joint test build with #168, five steps, all passed. The steps: `tasks/user.md`, top. As built: `docs/MOBILE.md` → "While shares are on their way".
- **#168 (2026-12-22): the phone's "Opening your notes…" lasted about a second. Now about half as long; Sid's check on her phone passed (2026-12-23); merged on her word ("merge both", 2026-12-23) as pull request #176, #168 closed (`tasks/user.md`).** Measured from her phone's debug log: 1003, 838, 814, 768, 1166, 788 and 665 ms on seven starts before the change, 458 and 430 ms on two starts after it (a debug build that also held #170). Cause: the index asked the backend for each note separately, one after the other, and the backend resolved the vault root again for every call. Now one call (`read_files`, `src-tauri/src/commands/files.rs`) returns the text of up to 200 notes (`READ_BATCH`, `src/lib/services/indexer.ts`), for the full build and for the catch-up when the app returns to the front. Every path in the list is held to the vault by the same rule as `read_file` (`resolve_within`, `src-tauri/src/commands/vault.rs`); a file that cannot be read gets an error entry and the rest are read. A note indexed by a save while a batch was on its way keeps its newer text. The log line now reads `[vault] indexed: … in N ms (reading R ms)`. Checks: `npm test` 1123 in 68 files; `cargo test --no-default-features` 149 passed, 2 ignored; `cargo check --target aarch64-apple-ios` clean; `tsc` only the old #104 error; browser in mock mode at phone size (grid, chips, search) and at desktop size (tree, backlinks), no console errors. In the iOS simulator, with made-up notes, the notes show with their text. All but about 5 ms of the time that is left is still waiting for the backend, so the round trips were about half of the wait, not nearly all of it as first assumed. A release build is no faster: 473 ms (reading 464) on one start of TestFlight build 0.3.0.10 (2026-12-23). **Not measured: where the backend spends the rest.**
- **#164 (2026-12-23): a share reaches the other devices only once doc-md has been opened, and the share card now says so.** Sid chose the first of the five options on the issue: one line under the card's title, "Syncs when you open doc-md" (`makeHeading()` in `src-tauri/ios-share/ShareExtension/ShareViewController.swift`). A row under the text box was tried first and is not visible on iOS 27 (`docs/MOBILE.md`, the table under "As built"). When a share syncs has not changed. Sid's look on her iPhone passed on 2026-12-23 (TestFlight 0.3.0.10, built from branch `issue-164-share-card-says-when`); merged on her word as pull request #177. Not checked: a small iPhone, and VoiceOver. The other options (iOS waking the app in the background, the extension pushing by itself, a reminder) are not planned; their costs stay on the issue.
- **#165 (2026-12-22): on opening, the phone's home grid showed a bare card for every note (a title or "Empty note", no pins, labels or pictures) until the notes had been read. Fixed; Sid's look on her phone passed (7:48 pm); merged on her word as pull request #169 (9:07 pm), and #165 is closed.** Cause: the grid drew its cards from the file tree, which is known before the index has read the notes. The grid now draws no cards until the first index build is done (`vaultStore.indexed`, set after a failed build too, so the notes are still listed) and says "Opening your notes…" meanwhile. Test first: `src/MobileApp.loading.test.ts` holds the file reads back (8 bare cards before the fix, none after). The wait itself is unchanged and not measured; the index time is now logged (`[vault] indexed: … in N ms`, on the phone in Settings → Debug log), and #168 is the follow-up: measure it, and make the first read faster if it is long. The branch holds `main` as of pull request #167; `npm test`: 968 in 63 files. The build Sid looked at was a debug build of that merge installed over the cable (the same code as this branch; only docs changed after it); a TestFlight run after the merge puts it on the phone without the Mac.
- **#158 (2026-12-22): a keychain read that failed once showed the empty Connect form until the app was restarted. Fixed; Sid's check in the real app passed (7:12 pm); merged on her word as pull request #167 (`tasks/user.md`, top).** The app was started while the Mac was asleep, macOS could not show its keychain prompt, and the app took "could not read" for "not connected". Settings → Sync now says "Keychain could not be read" with the reason and a **Try again** button, on the computer and on the phone, and never the Connect form; the app asks again by itself (not after a "no" to the prompt: then it waits for Try again) and carries on without a restart, with its sync state. A prompt that nobody answers shows as "Waiting for the keychain" and is no longer asked for twice. 965 frontend tests (929 before), 123 Rust tests (106 before), the build and the iOS check pass; both screens were looked at in a real browser; an independent review found nine smaller things, all fixed or answered. Not checked: the real macOS prompt in the real app, which is Sid's part. See "Recent Work (2026-12-22, #158)".
- **Windows pass follow-ups (2026-12-21): fixed, checked twice in the native Windows app, merged on Sid's word as pull request #151.** Nine issues on five branches, which travel in that one pull request, each as its own merge commit: keyboard focus in everything that opens over the app (#129, #131, #132, #147); Ctrl+D also running the editor's command (#101, the first case); Windows file-tree paths (#144: a deleted or renamed open note kept its old tab and came back on the next keystroke); one-line `$$…$$` formulas (#135); `npm audit` clean (#133); Tauri 2.13 leftovers on Windows (#134). The nine keyboard steps of `tasks/user.md` passed in the native app before `main` was merged in (about 21:15) and again on the build with `main` and all the branches in it (23:27 to 23:34). That build: 851 frontend tests, 107 Rust tests, build clean. A sixth branch, a fix for #145, was overtaken by pull request #148 and is not pushed. The same pull request fixes #150 (two `tsc` errors that came with #148's test file). What is left for Sid: `tasks/user.md`. See "Recent Work (2026-12-21, Windows pass follow-ups)".
- **#145 (2026-12-21): `main` could not be checked out on Windows. Fixed the same evening, pull request #148.** The Keep import (#142) had added an invented fixture named `CON.json`; Windows keeps `CON` for a device, with any extension, so `git pull` on the PC stopped with "invalid path". The fixture is now `Device name.json` (the title `CON` is still inside it), and `src/lib/services/repoFileNames.test.ts` fails when a project file gets a name Windows cannot hold. 790 frontend tests and the build pass. The checkout on Windows could not be tried from the Mac; **the Windows session checked it the same night:** `main` at `594ce4e` was fetched and merged into the follow-up branches on the PC, and Git wrote every file. After #151 had merged, `git pull` on `main` ran in the main checkout on the PC: up to date, no "invalid path".
- **#137 (2026-12-21): ⌘Shift+F, ⌘Shift+G and ⌘Shift+E did nothing on a Mac. Fixed on `issue-137-mac-cmd-shift-shortcuts`; Sid's check with real keys in the Mac app passed the same evening; merged the same evening as pull request #141, which closed #137.** The branch also fixes the second case of #101 (the find bar behind the graph). See "Recent Work (2026-12-21, #137)".
- **Windows pass (#88, 2026-12-13 → 15): DONE, everything passed.** `main` at `61a35f4` on Windows 11: tests and builds, the Tauri 2.13 list, the M2 desktop changes, the editor keys and sync's Windows-only parts. Found on the way: #129 (Esc in the command palette does not give focus back to the editor). See "Recent Work (2026-12-13 → 15, Windows pass)".
- **Ports (#80, 2026-09-27):** HMR websocket moved off Tauri's default 1421 to **5422**; `vite preview` pinned to **4420** (strictPort). With dev on 5420, doc-md stays in its 5420 block of the machine port registry (`%APPDATA%\server-start\config.toml`).

**Now: Phase 13 (mobile, #71): the MVP is complete. M6, the iOS Share Extension (#76), is DONE (2026-12-22): the simulator pass, Sid's iPhone test and the TestFlight build passed, and it merged on her word as pull request #172.** doc-md is in other apps' share sheet for text, web links and pictures; what is shared becomes a new note the next time doc-md is opened, pictures with M5's treatment, and then syncs. A Swift extension (`src-tauri/ios-share/`) writes each share into an App Group container; Rust serves that folder (`src-tauri/src/share_inbox.rs`); a pure-TypeScript run turns each item into a note, create-only, the item removed last. With `main` merged in (pull request #167): `npm test`: 1111 tests in 66 files (929 before this work and #158); `cargo test --no-default-features`: 142 passed, 2 ignored; `cargo check --target aarch64-apple-ios`: clean; `swift test`: 12; `npm run build`; `tsc` reports only the old #104 error. Checked in a real browser (Chromium, mock mode, 390×844) with generated pictures. `npx tauri ios build --debug --target aarch64-sim` builds the app with `PlugIns/doc-md-share.appex` inside it, the App Group in both. **Checked in the iOS 27.2 simulator (2026-12-22, 8 pm):** doc-md is in Safari's and Photos' share sheets; a link, selected text, one picture and six pictures each became one note, also when shared while the app was closed and when the app was stopped in the middle; saved pictures hold no metadata; "Not saved" shows when the extension cannot write. Sid did the three steps in Apple's developer portal the same evening.  A first build for her phone (8:38 pm, no install) stopped at signing because Xcode had no Apple account signed in; she signed in at 9:03 pm. **The second build (9:09 pm) is signed, app and extension, with the App Group, and is on her iPhone since 9:10 pm**, made from this branch plus the #165 fix (pull request #169, merged at 9:07 pm and merged into this branch since; `npm test` 1114 in 67 files). **Sid's test on the iPhone: "test passed" (9:25 pm).** The iOS (TestFlight) workflow, run on the branch on her word "testflight", passed at 9:44 pm (run 51229290691, build 0.3.0.9): CI builds and store-signs both programs. Build 0.3.0.9 is on her phone (read over the cable at 10:16 pm) and she shared from it: "this is working great". **Every acceptance criterion of #76 is met; merged on her word ("merge", 10:22 pm) as pull request #172.** Next in the phone plan: the post-MVP items (#77 widget, #78 reminders, #79 Android) and the follow-ups from M6 (#163, #164, #173; #170 is done). See "Recent Work (2026-12-22, M6 share extension)".

**Before that: M5, photos from the camera and the photo library (#75), is DONE (2026-12-22): it passed in the iOS simulator and in Sid's test on her iPhone, and was merged on her word as PR #159 (#75 closed). The last milestone of the phone MVP is M6, the iOS Share Extension (#76).** A 📷 button on the keyboard toolbar puts a picture into the open note; one on the home bar starts a new note from a picture. Every picture becomes a JPEG of at most 2048 px with its metadata (location, time, device) removed, and the saved bytes are checked for that. Pictures pasted on the phone get the same treatment. No Rust change. `npm test`: 929 tests in 62 files (850 before); `npm run build`; `tsc` reports only the old #104 error. Checked in a real browser (Chromium, mock mode, 390×844) with generated pictures: an EXIF-rotated one comes out upright, a 48 MP one comes out at 2048×1536, a transparent PNG gets a white background, a small one is not enlarged, none has EXIF. Checked in the iOS 27.2 simulator the same day, with the real picker: the same pictures come out the same way, the saved files hold no metadata, the 48 MP one goes into an open note without the page reloading, cancel leaves nothing. `cargo test --no-default-features` (106 passed) and `cargo check --target aarch64-apple-ios` pass. **Not checked: the iPhone (the real camera, the device's memory with a real 48 MP photo, a HEIC from the library, a photo arriving on the Mac).** Next: Sid's iPhone test (steps in `tasks/user.md`), then push. See "Recent Work (2026-12-22, M5 photos)".

**Before that: M4, the Google Keep import (#74), is DONE (2026-12-21): Sid's test passed.** Her Keep notes were imported into her notes folder on the Mac, synced through `paperhurts/dm-notes`, and are on her phone with Keep's dates, pins, archive and labels. The first sync carried several hundred files up in one commit, whose message holds a time for every file; GitHub accepted it, and no rate limit was met. It was merged on 2026-12-21 as PR #142 (it landed with PR #143, which contained its commits), and #74 is closed. **Found an hour after the merge, on the Windows PC: #145.** One of the invented Keep fixtures was a file named `CON.json`, a name Windows cannot hold, so `main` could not be checked out there. Fixed on `issue-145-windows-fixture-name`: the file is now `Device name.json` (the title `CON` stays inside it), and `src/lib/services/repoFileNames.test.ts` fails when any file under `src`, `src-tauri/src`, `docs`, `scripts` or `tasks` has a name Windows cannot hold. The test was written first and failed on `CON.json`. `npm test`: 790 tests in 54 files; `npm run build`. Not checked: the checkout itself on Windows, which only the PC can show (`tasks/user.md`, top). Next in the phase: M5 photos (#75), M6 share extension (#76). How it got there: built 2026-12-12; everything a machine can check passes. **2026-12-13: Sid's own export is on the Mac (outside the repository) and a rehearsal of the app's import code over it passed: every note imported and checked, no field the importer does not know, a second run wrote nothing.** Nothing about the export is recorded in the repository, by her wish. **2026-12-21: Part 2 passed in the desktop test app** (the real folder dialog and the Rust host): the preview and the report were as rehearsed, what the app wrote is identical to the rehearsal file by file with Keep's date on every note, the check script found every note, a second run imported nothing, and Sid's own checks (a checklist tick, the Split view, ten notes against Keep) held. Empty notes are skipped and counted, by her decision of 2026-12-13. Part 3 (the real notes folder, sync, the phone) passed the same evening. Found on the way and filed: #136 (secret notes kept out of GitHub sync, with a backup to a server the user runs; an idea to brainstorm), #137 (Cmd+Shift+F does not open Search on macOS), #138 (a vault inside iCloud Drive, OneDrive or Dropbox), #140 (deleting a note leaves its pictures behind). See "Recent Work (2026-12-12, M4 Keep import)". While the export was being prepared, the Split-view problems found on the way (#126, #127, and #124 on Sid's yes) were fixed on `issue-126-preview-fixes`, stacked on the import branch; see "Recent Work (2026-12-12, #126, #127 and #124: Split-view preview)". Sid looked at them on her own notes on 2026-12-21; it was merged the same evening as PR #143, which closed #126, #127 and #124.

**Before that: M3 sync (#21) is DONE (2026-12-12), merged with PR #119.** It passed on real devices: the Mac, Sid's iPhone, and the two together (both directions, a same-line conflict, a note written on the phone and put away at once, the Mac with its window hidden). The TestFlight build made from the merge, 0.3.0 (7), is on Sid's phone and passed the put-away check the same evening. Windows passed on 2026-12-15 (#88). Next in the plan: M4, the Google Keep import (#74). See "Recent Work (2026-12-11 → 12, M3 sync)".

**Also 2026-12-12: #100 (Ctrl/Cmd+I did not italicise) is fixed, merged as PR #109.** It is the first pull request from outside (paarthjawalkar, from a fork): `createFormattingKeymap()` in `src/lib/editor/toolbar.ts` is wrapped in `Prec.high`, so the app's formatting keys run before CodeMirror's `defaultKeymap` (`Mod-i` = select parent syntax), with `formattingShortcut.test.ts` (2 tests). Reviewed before merging: the diff is those two files only; the test fails on `main` without the fix and passes with it; `npm test` 616 tests in 45 files, `npm run build` clean; in browser mock mode on macOS, Cmd+I wrapped and unwrapped a selected word and Cmd+B still worked. Not tried in the native app or on Windows. `main` had moved since the PR was opened, so `main` was merged into the PR branch (one import line conflicted) before it went in.

**Before that: M2 (#73) and #84 are DONE (2026-12-11).** The Keep-style phone shell passed in browser mock mode, in the iOS 27.2 simulator, and in Sid's test on her iPhone (dev build from the Mac, 2026-12-11). It ships with the PR from `issue-73-mobile-shell`, which also carries `main` as of 2026-12-11 (#91, #96, #97, #106 fixes). **To get it on the phone without the Mac:** after the PR merges, GitHub → Actions → iOS (TestFlight) → Run workflow on `main`. Next: **M3 sync (#21)**. Phone autocorrect is on by default: the Return-in-checklist problem seen in the simulator (#98) does not happen with the on-screen keyboard on Sid's iPhone. **#88** (Windows re-test after Tauri 2.13) is still open and now also covers this branch's desktop changes. See "Recent Work (2026-12-09, M2 phone shell)".

Phases 1-9 complete; Phase 10 (Plugin System) not started. v0.2.0 shipped the July 2026 wave (user-tested 2026-07-18):
- Preview-edit view mode (#36) — CM6 live preview, 3 view modes, Ctrl+Shift+E
- Clipboard image paste (#39) — attachments/ + asset-protocol rendering (security-hardened)
- Kanban boards (#40) — markdown-backed, drag & drop, share-ready (docs/COLLABORATION.md)
- System tray + close-to-tray (#37)
- Desktop sticky notes (#38) — always-on-top pop-out windows, persisted

Test infrastructure added (#35): Vitest (59 TS tests) + cargo tests (7), browser mock mode for the Tauri layer, screenshot verification into git-ignored .verify/ (all 6 shots evaluated PASS).

## Phase Completion

| Phase | Status | Remaining |
|-------|--------|-----------|
| 1. Scaffolding | **COMPLETE** | — |
| 2. File Management | **COMPLETE** | — |
| 3. Markdown Editor | **COMPLETE** | Synchronized scroll (stretch) |
| 4. Wiki Links | **COMPLETE** | — |
| 5. Search & Tags | **COMPLETE** | — |
| 6. Graph View | **COMPLETE** | Local vs global toggle (stretch) |
| 7. Daily Notes | **COMPLETE** | — |
| 8. Command Palette | **COMPLETE** | — |
| 9. Polish | **COMPLETE** | — |
| 10. Plugin System | **NOT STARTED** | — |
| 13. Mobile (iOS first) | **MVP DONE** (post-MVP open) | M1 done (TestFlight, 2026-12-10); M2 shell #73 + #84 done (2026-12-11); M3 sync #21 done (2026-12-12, PR #119); M4 Keep import #74 done (2026-12-21, Sid's export imported and on her phone); M5 photos #75 done (2026-12-22, PR #159); M6 share extension #76 done (2026-12-22, PR #172). Post-MVP: #77 widget, #78 reminders, #79 Android. See #71 + docs/MOBILE.md |

## What's been built
- **File management**: Open vault, file tree with icons, create/rename/delete notes, FS watcher for live external changes
- **Editor**: CodeMirror 6 with markdown highlighting, `[[wikilink]]` and `#tag` syntax, auto-save, KaTeX math (`$inline$` and `$$block$$`)
- **Preview**: Live markdown preview with wikilinks, tags, task lists, code blocks, tables, math
- **Wiki links**: `[[autocomplete` suggestions, Ctrl+Click navigation in editor, click in preview, backlinks panel with context
- **Search**: MiniSearch full-text search (Ctrl+Shift+F) with highlighted snippets
- **Tags**: Tag parsing from body + frontmatter, tags panel with counts, click to filter notes
- **Graph**: D3 force-directed graph, zoom/pan/drag, click to navigate, current note highlighting with connected nodes
- **Tabs**: Multi-file tabs with dirty indicator
- **Daily notes**: Ctrl+D opens today's note (daily/YYYY-MM-DD.md), auto-creates with template
- **Templates**: `_templates/` folder, template variables ({{date}}, {{title}}, {{time}}), new from template
- **Command palette**: Ctrl+K, fuzzy search commands/files/templates, keyboard navigation
- **Themes**: 7 selectable themes (Midnight, Dark TM, Editorial, Cyberpunk, Studio, All-American, Hot Dog Stand), persisted to localStorage; stickies keep their pop-out theme
- **Settings**: Ctrl+, settings panel — font sizes, tab size, auto-save delay, folder config, keyboard reference
- **Formatting toolbar**: Floating toolbar on text selection — bold, italic, strike, code, heading, link, wikilink, bullet, checkbox, blockquote + keyboard shortcuts

## Architecture
- **Tauri 2** (Rust) — file I/O, FS watcher, window management
- **Svelte 5** (TypeScript) — UI, all indexing/search/parsing (MiniSearch)
- **No backend process** — all logic in frontend JS
- **Target platforms**: Windows, macOS and Linux (installers with every release), iOS (TestFlight). Android is planned (#79), not built yet.

## Recent Work (2026-04-03)
- Code review: 11 issues fixed (PRs #15, #16)
- Architecture refactor: eliminated Python sidecar (PR #18)
- Phase 2 completed: FS watcher (#19), rename/delete UI + file icons (#22)
- Phase 3-6 gaps filled: KaTeX, [[autocomplete, Ctrl+Click nav, tag filter, graph highlights (#24)
- Phase 7-8 complete: daily notes, templates, command palette (#26, #27)
- CI workflow added with GitHub Actions, main branch protected
- Fixed: duplicate backlinks crash, layout overflow on large files
- Phase 9 themes: 5-theme system (Midnight, Dark TM, Editorial, Cyberpunk, Studio)
- Graph view: theme-aware colors, active note highlighting fixed
- Header alignment: all panels on same 40px baseline
- User documentation added to README
- Settings panel: font sizes, tab size, auto-save delay, folder config, shortcuts ref
- Graph highlight: fixed Windows UNC path mismatch
- Floating formatting toolbar with 10 actions + keyboard shortcuts

## Recent Work (2026-07-17)
- #35 test infra: Vitest + jsdom, in-memory mock backend (app fully usable in a plain browser), .verify/ screenshot pipeline
- #36 preview-edit: livepreview.ts decorations (syntax hiding, clickable checkboxes, active-line reveal); MD/Split/Preview modes persisted in settings
- #39 image paste: write_binary_file Rust command, savePastedImage service, preview img resolution; hardened after security review (vault-scoped asset protocol, traversal + scheme guards)
- #40 kanban: kanban.ts lossless parser/serializer + KanbanBoard.svelte with HTML5 drag & drop; "New kanban board" palette command
- #37 tray: Rust tray icon (Show / Toggle sticky notes / Quit), closeToTray setting intercepts window close in frontend
- #38 stickies: sticky-* WebviewWindows running same bundle with ?sticky=<path>, stickies.svelte.ts store persisted in localStorage, geometry tracking
- Ctrl+E collision fixed: view-mode cycle moved to Ctrl+Shift+E (Ctrl+E = inline code)
- #41 (2026-07-18): native prompt/alert/confirm replaced with in-app dialog service (dialogs.svelte.ts + DialogHost) — user reported "localhost:5420 says" popup
- v0.2.0 pushed to main (CI green), issues #35–#41 closed
- #42 release scaffolding: bundle config + icons + tag-triggered release.yml (RELEASING.md documents the process); local Windows build verified; v0.2.0 published on GitHub with 7 artifacts

## Recent Work (2026-07-18, downloads/signing session)
- Recovered cleanly from a Windows/BIOS failure — no work lost
- #45 downloads page: site/index.html (accessible, client-side latest-release fetch, per-OS install walkthroughs, 4 screenshots) + pages.yml Pages deploy. User-tested and approved; merged to main; **live at https://paperhurts.dev/doc-md/** (deploy run green, live URL verified). Future releases appear on the page automatically — no redeploy needed. #45 closed
- #43 signing scaffolding: release.yml signs Windows (Azure Artifact Signing) and macOS (Developer ID + notarization) automatically once credentials exist; docs/SIGNING.md walks through the one-time setup (Azure resources scoped to paperhurts org-wide, not per-project — one $9.99/mo account signs everything). User is holding off on the Azure setup for now — issue stays open, no new release planned until then

## Recent Work (2026-07-30, capture features session)
- Plan approved for OneNote-parity capture: #47 screenshots + #48 audio transcription (plan file: ~/.claude/plans/immutable-shimmying-dongarra.md)
- #47 screenshot capture built on `issue-47-screenshot-capture` (NOT yet merged — awaiting user test, see tasks/user.md):
  - Rust `screenshot.rs`: tauri-plugin-global-shortcut (Ctrl+Shift+S default, rebindable, conflict-safe) + xcap monitor grab + frozen-frame overlay window (`?capture=1`), crop returned as PNG base64
  - Frontend: CaptureOverlay.svelte (drag region, Esc cancels), routing = insert at cursor via new editorBridge, else append to auto-created daily note (window stays hidden)
  - New primitives for #48: `vaultStore.appendToNote/appendToDailyNote`, editor insert-at-cursor bridge
  - Settings → Screenshot section (hotkey rebind + conflict surfacing); palette "Capture screenshot"
  - Tests: 77 vitest (18 new) + 12 cargo (5 new) green; mock-mode flow browser-verified
- #48 Phase 2A built on `issue-48-transcription-notes` (stacked on issue-47 branch — merge #47 first):
  - transcription.ts: note type (`transcription: true`), transcript line formatting, engine command wrappers + full mock engine (canned script, fake downloads)
  - TranscriptionBar.svelte: Listen/Stop, mic+system toggles, live partial line, model download with progress; finals append via appendToNote
  - Palette "New transcription note"; Settings → Transcription (model picker w/ downloaded badges)
  - 87 vitest green (10 new); full flow browser-verified in mock mode
  - Phase 2B (2026-08-01): Rust engine built — src-tauri/src/transcription/ (audio.rs cpal WASAPI-loopback + mic w/ device-switch rebuild, chunker.rs energy-VAD windowing [pure, tested], whisper.rs-in-mod.rs shared WhisperContext + per-source sessions, download.rs .part-atomic model download, models.rs catalog); feature `transcription` default-ON, stubs for mobile/feature-off; CI/release get cmake+libclang steps; 21 cargo tests + 87 vitest green; --no-default-features build verified
  - Toolchain notes: whisper-rs needs CMake + libclang. This machine: CMake via winget; LLVM winget install failed on UAC → libclang via `pip install libclang` + user-level LIBCLANG_PATH env var (set). WHISPER_DONT_GENERATE_BINDINGS does NOT work on Windows (Linux-generated bindings)
  - NOT yet done: real-audio end-to-end test (needs user, see tasks/user.md), whisper accuracy/latency tuning, PRs

## Recent Work (2026-08-09 → 2026-08-11, capture test rounds)
Four rounds of user desktop testing of #47/#48. **User confirmed all tests pass 2026-08-11; MERGED to main** via PR #52 (PR #53 was merged into the stack first — harmless), closing #47–#51. CI needed two Linux-runner fixes for xcap link deps: `libpipewire-0.3-dev`, then `libgbm-dev libegl1-mesa-dev libwayland-dev` (also added to release.yml — first release with these + whisper.cpp builds is unproven, watch #55).
**Next: #54 new app icon (user's candidates in gitignored `tasks/.user-logo-options/`), then #55 release v0.3.0.**
- Round 1: Vite mid-session dep re-optimization reloads (optimizeDeps.include), overlay shown before frame painted (show-after-paint + watchdog), subfolder "New note" context-menu action, watcher filtering of .git/node_modules/target + dot-dirs
- Round 2: editor whole-doc external sync destroyed cursor/scroll + dirty-echo save loop (minimalChange diff + syncingExternal guard, `diff.ts`); watchdog killed slow base64 frame transfer → frame now a temp PNG via asset protocol; capture failures now surface as in-app alerts
- Round 3: `canonicalize_or_parent` only tolerated one missing path level → first screenshot into a vault without `attachments/` failed; rewrite walks to nearest existing ancestor + rejects `..`/`.` in missing tails (closed a Windows vault-escape hole)
- Round 4 (#49 root-caused — it was NOT the stale installed build): Editor-creation $effect tracked `livePreview` → every view-mode switch rebuilt CM from file-open-time content = silent edit loss (untrack fix + component regression test). Live preview: images render (ImageWidget + resolveImage), empty `- [ ]` tasks get checkboxes, prose font, hidden fences + shaded code blocks, focus-aware reveal (unfocused = fully rendered), frontmatter as dimmed metadata. New palette command "Transcribe in this note" (enableTranscription adds frontmatter to any note). README view-mode/toolbar docs fixed
- Tests: 107 vitest + 29 cargo green. `/attachments/` + `/daily/` gitignored (repo doubles as user vault)

## Recent Work (2026-08-12, icon + zoom + follow + release session)
All user-tested on desktop, merged to main via PRs #60/#61/#62/#63:
- #54 app icon: MD monogram w/ cyan down-arrow D-stem; vector master `src-tauri/app-icon.svg` (user-refined in Illustrator); full icon set regenerated; RELEASING.md documents SVG as source of truth
- #56 UI zoom: Ctrl+Scroll / Ctrl+= / Ctrl+- / Ctrl+0 + Settings → Display slider (50–200%), persisted `uiZoom`; native WebView2 setZoom (capability `core:webview:allow-set-webview-zoom`), CSS `--ui-zoom` fallback in browser mode; ZoomIndicator badge; graph exempt via `data-zoom-exempt`; sticky/capture windows deliberately 100% (crop math)
- #59 transcript follow: pins to bottom on pure appends at doc end during a session (direct scrollTop pin — CM scrollIntoView undershoots on estimated line heights, do NOT revert to it); upward-scroll-only break detection; "⤓ Scroll to end" resumes; `{#key file.path}` on TranscriptionBar fixed mid-session retargeting bug
- Stickies keep their pop-out theme — accidental behavior promoted to documented feature (screenshot: tasks/.user-screenshots/thisisafeaturenotabug.png); restart persistence is #58
- #55 release v0.3.0: versions bumped, CHANGELOG written, local Windows bundles verified (MSI+NSIS, ~8MB with whisper), tag pushed
- Tests: 132 vitest + 29 cargo
- New backlog: #57 per-theme font scale (`--theme-font-scale` mechanism sketched in issue), #58 per-sticky theme persistence
- #69 downloads-page refresh (evening): capture/paste + transcription feature bubbles with mock-mode screenshots (site/assets/capture.jpg, transcription.jpg), version-agnostic install text, honest unsigned-release note, hero/meta updated

## Recent Work (2026-09-27, mobile planning session)
Sid wants doc-md on her iPhone to **retire Google Keep**. Planning only; no code yet.
- Decisions:
  - **iOS first** (Apple Developer Program now active; she uses EAS builds for Reader), Android next.
  - **Tauri 2 iOS** reusing the Svelte frontend, not Expo.
  - Builds on a **GitHub Actions macOS runner, shipped via TestFlight**, for everyday installs. The dev loop runs on Sid's Mac (see her answers below).
  - **Sync = private GitHub repo via the GitHub API** (#21 re-scoped as M3).
  - MVP must-haves: quick notes, checklists, pins, labels, **share-into**, **camera photos**. Post-MVP: widget, reminders.
  - **Keep Takeout import**: yes.
- Design spec: `docs/MOBILE.md`. It covers the sync algorithm (git-blob-SHA 3-way diff, conflict copies, token kept in the OS keychain and never exposed to JS), the Keep-style shell, the Takeout mapping, the share extension, and the CI/signing setup.
- Tauri iOS facts checked against the v2 docs:
  - Automatic signing via App Store Connect API key (Admin) + `APPLE_API_ISSUER` / `APPLE_API_KEY` / `APPLE_API_KEY_PATH` / `APPLE_DEVELOPMENT_TEAM`.
  - `tauri.ios.conf.json` merge patch; `src-tauri/Info.ios.plist` auto-merged.
  - Entitlements only via `gen/apple`, which is therefore committed.
  - All `tauri ios` commands are macOS-only; the default minimum iOS is 15.0.
- Issues filed: epic #71, M1 #72, M2 #73, M3 #21 (rewritten), M4 #74, M5 #75, M6 #76, post-MVP #77 widget / #78 reminders / #79 Android. PLAN.md Phase 13 has the dependency graph.
- #43: the macOS half (Developer ID + notarization) is unblocked by the Apple membership (commented).
- Sid's answers (same day):
  - The home grid shows **all notes**.
  - The notes repo is **`paperhurts/dm-notes`** (private).
  - A **2020 M1 MacBook Air** is available. It's the dev loop (`tauri ios dev`, Safari Web Inspector) and generates `gen/apple`, so the planned `ios-init` CI workflow was dropped.
  - **No Keep colors** (themes cover it).
- **Plan approved by Sid 2026-09-27** (PR #81). M1 is native bring-up (`tauri ios init`/`dev`, Xcode, the iPhone), so it runs best in a **local Claude Code session on the Mac** (Claude Desktop app, or `claude remote-control` in the repo folder so it can be driven from the Claude app). Pure-TS work (M2 UI in mock mode, M3 sync core, M4 importer) can run anywhere.
- **Merged to main:**
  - PR #81: the mobile plan (docs/MOBILE.md, PLAN.md Phase 13, status).
  - PR #82: the #80 ports change (HMR 5422, preview 4420) from Sid's server-start session. #80 closed.
- #72 now lists #80 as a prerequisite (done). On-device `tauri ios dev` loads from the Mac on 5420 with HMR on 5422, so node has to be allowed through the macOS firewall on first run. The Mac isn't in the Windows server-start port registry, so the Mac session checks that 5420/5422 are free first.
- Plan page for Sid (private claude.ai artifact) mirrors docs/MOBILE.md. The repo docs remain the source of truth.
- **Session closed 2026-09-27.** No issues completed; this was planning only.
- **Next: M1 (#72) in a local Claude Code session on Sid's Mac.** The session reads this file, then works #72 on an `issue-72-…` branch. Order: Rust/frontend gating + `tauri.ios.conf.json` + `Info.ios.plist` + `ios.yml` → Sid runs `npm run tauri ios init` → commit `gen/apple` → `tauri ios dev` on the iPhone → first TestFlight build.
- **Waiting on Sid:**
  - M1 Apple setup (App Store Connect app record for `com.paperhurts.docmd`, Admin API key, 4 GitHub secrets)
  - Mac toolchain (#72 checklist, including `brew install gh` + `gh auth login`)
  - Create the private repo `paperhurts/dm-notes` (needed by M3)

## Recent Work (2026-09-27, M1 Mac session)
First session on Sid's 2020 M1 MacBook Air, running as a local Claude Code session. Plan: `~/.claude/plans/vast-yawning-clover.md`, with three phases and two PRs.

**Mac state:**
- The disk was 97% full (17.7 GB free), so the Xcode install stalled. Sid approved removing the two Ollama gemma4 models (29 GB) and uninstalled World of Warcraft (104 GB). Now about 145 GB free.
- Installed: Rust 1.98.1 via rustup, with `aarch64-apple-ios` + `-sim` targets.
- Xcode was still installing at the handoff. Pending: CocoaPods, `sudo xcode-select`, license acceptance, Apple ID sign-in in Xcode.

**Phase A: done on `issue-72-ios-foundation`** (4 commits, not pushed):
- `package-lock.json` was out of sync with package.json (version 1.0.0, missing `@emnapi` optional deps), so `npm ci` failed. CI never noticed because it uses `npm install`. Fixed.
- **Rust:**
  - Tray and the notify watcher are `cfg(desktop)`, and the watcher has mobile no-op stubs.
  - The phone vault `<app Documents>/doc-md` is recomputed every launch, because iOS moves the app container on updates. It's canonicalized to match `list_files` (`/var` → `/private/var`).
- **Config:** `tauri.ios.conf.json` (`com.paperhurts.docmd`, iOS 15+) and `Info.ios.plist` (Files app access, camera string, no export-compliance prompt).
- **Frontend:**
  - `platform.ts` (`isIOS`/`isAndroid`/`isMobile`, with a `?mobile=1` override).
  - On mobile: desktop init skipped, palette commands marked `desktopOnly`, and settings sections hidden.
  - M1 layout stopgap: Files toggle, no backlinks.
  - FileExplorer: an open-but-empty vault now shows "No notes yet" instead of "No vault open".
- **CI:**
  - `ci.yml` `ios-check`: `cargo check --target aarch64-apple-ios` on `macos-26`.
  - `ios.yml`: TestFlight. Xcode pinned to 26.6, since App Store Connect has required Xcode 26 since 2026-04-28 and will require the iOS 27 SDK from April 2027. It fails fast if secrets or `gen/apple` are missing.
- **Tests:** 149 vitest (17 new) and 22 cargo `--no-default-features` (2 new), all green. Browser check at `?mobile=1` done.
- **Mock-testing gotcha:** the browser pane's phone viewport fakes an *Android* UA, which swallows automated Enter in CodeMirror. Use `?mobile=1` at a normal width instead (noted on #73).
- **Not yet verified:** the iOS compile. There's no Xcode locally yet, and CI runs only after the push.

**2026-12-09 (session resumed):**
- Xcode 27.2 is installed, with xcode-select and the license done. CocoaPods and XcodeGen are installed.
- The first local iOS compile failed: Xcode 27's SwiftPM swiftbuild engine broke swift-rs 1.0.7's cross-compile of Tauri's Swift package against the macOS SDK. Bumping swift-rs to **1.0.9** (lockfile only) fixed it, and `cargo check --target aarch64-apple-ios` is now clean. Details are on #72.
- `ios.yml` keeps Xcode 26.6: the macos-26 image still defaults to it, and Apple still requires 26+.
- **Blocked on Sid:**
  - `sudo xcodebuild -runFirstLaunch`.
  - An Apple ID in Xcode plus an Apple Development certificate. There are 0 signing identities, so `tauri ios init` can't pick the team.

**Next:** Sid's handoff test → push + PR 1 → Phase B on the Mac (`tauri ios init`, commit `gen/apple`, `tauri ios dev` on the iPhone) → PR 2 → Phase C (Apple setup, TestFlight).

## Recent Work (2026-12-09, M1 on the iPhone)
The Mac session resumed; Xcode 27.2 is installed. **doc-md now runs on Sid's iPhone 16 Pro Max (iOS 27).**
- On the phone: the app launches and stays up; notes can be created and edited, survive a relaunch, and are visible in Files → On My iPhone → doc-md.
- Hit and fixed along the way (details in RELEASING.md → "Mac toolchain notes", and on #72):
  - **swift-rs 1.0.7 → 1.0.9.** Xcode 27's swiftbuild engine compiled Tauri's iOS Swift code against the macOS SDK.
  - **Signing certificate.** The Apple Development cert showed "0 valid identities" until Apple's WWDR G3 intermediate was added to the keychain (with Sid's OK).
  - **Tauri CLI 2.10.1 → 2.13.0** (dev tool and desktop bundler). The old CLI treated Xcode 27 simulators as phones and used the old project template. `gen/apple` was regenerated from the new template.
  - **Tauri runtime 2.10.3 → 2.13.0** (tao 0.38, wry 0.58, plugins dialog 2.9 / global-shortcut 2.4, JS api 2.13). iOS 27 kills apps built with the iOS 27 SDK that don't use the UIScene lifecycle; tao added scenes in 0.35. `Info.ios.plist` opts in with `UIApplicationSceneManifest`. Sid chose the upgrade over installing Xcode 26. **This changes the desktop runtime, so it needs a desktop re-test.**
  - **Team ID** `28673FZ285` is in `tauri.ios.conf.json` (Sid's call); the CI secret is now optional.
  - **First device test (Sid's screenshots):**
    - iOS focus-zoom → fixed via the viewport meta.
    - Desktop "Stick" button showing on the phone → hidden.
    - Files showed doc-md › doc-md → the vault is now the app's Documents folder itself (Sid's call).
- **Not done yet:**
  - The simulator needs the iOS 27.2 runtime (the Mac has 27.0).
  - Phase C TestFlight (Apple setup + 3 secrets).
  - Desktop re-test after the Tauri upgrade, and CI after the push.

## Recent Work (2026-12-10, TestFlight)
- **PR #85 merged:** M1 code, Tauri 2.13, `gen/apple`, CI `ios-check` and `ios.yml`.
- **Phase C setup by Sid:**
  - App ID `com.paperhurts.docmd`
  - App Store Connect app record
  - Admin Team API key
  - 3 secrets: `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY_P8`
  - Internal tester group `Me`
- **First TestFlight upload** (`0.3.0.3`, Xcode 26.6) succeeded after a stale-clipboard Issuer ID secret was fixed. It had Apple warning 90725 (iOS 27 SDK needed from April 2027) and Tauri's default icon.
- **PR #87 merged:**
  - `ios.yml` preflight: an App Store Connect API check, which fails a bad key in about 1 s.
  - Builds on the `xcode-27` image with Xcode 27.2 (#86 closed).
  - Rust cache keyed on `XCODE_APP`: a 26.6 cache had baked in Xcode 26.6 link paths.
  - Real MD app icon: `tauri ios init` doesn't copy `icons/ios`. Icons regenerated with `--ios-color '#12203c'` and flattened to RGB by `scripts/flatten-ios-icons.py`, since Apple rejects alpha (ITMS-90717).
- **TestFlight `0.3.0.5`** (no warnings) installed on Sid's iPhone: MD icon, and notes survived the updates. **M1 (#72) closed.**
- **Filed:** #84 (reopen open notes after reload), #86 (Xcode 27, done), #88 (Windows re-test).
- **Repo settings (Sid's OK):** "Allow auto-merge" turned on, and `ios-check` added next to `build` as a required check on `main`. Merge-after-CI now goes through GitHub auto-merge rather than Claude polling CI, which the desktop app's built-in instructions rule out. See RELEASING.md step 4.
- **Lessons added:**
  - run every handed-off command first
  - check ports by `lsof` output, not exit status
  - key build caches on every toolchain their outputs embed
- **Everyday iPhone builds:** Actions → iOS (TestFlight) → Run workflow on `main`, or a `v*` tag. Each build expires 90 days after upload, so rebuild every ~80 days. This first one expires Mar 9, 2027.

## Recent Work (2026-12-09, M2 phone shell)
Plan approved by Sid: `~/.claude/plans/jolly-churning-bentley-of-af44620e-d5c3-4565-90c2-30b83263278c.md`. Branch `issue-73-mobile-shell`, 5 commits, **not pushed** (handoff first).

**Sid's calls:** install the iOS 27.2 simulator runtime (done, 8.3 GB); hide frontmatter in the phone editor; photo buttons move to M5 (#75).

**Built:**
- **Phone shell** (`src/MobileApp.svelte`, `src/lib/mobile/`), mounted by `main.ts` on iOS/Android or `?mobile=1`. `App.svelte` is back to its pre-M1 form (diff against `64fb793^` is empty).
  - Home: 2-column card grid (Pinned / Others, newest first), search that filters the grid, label chips, drawer (Notes, Archive, Labels, Folders, Settings), long-press sheet (Pin, Archive, Labels, Delete).
  - Note: title field = file name, body-only editing (frontmatter hidden), pin / labels / archive / delete, "Edited …" footer, keyboard toolbar (☐ • H B I `[[` `#` undo redo, hide).
  - Settings: theme, text size, autocorrect, quick-notes folder (`inbox`), sync placeholder, debug log.
- **#84:** open notes restored after a reload or restart, on desktop and phone (`services/session.ts`).
- **Shared plumbing** (changes desktop too): auto-save moved into `vaultStore` on one write queue; create/rename never overwrite another note (TS + Rust `rename_file`); closing a tab writes a pending edit; `VaultEntry.modified` from Rust; `linkIndex.syncWithTree` + `vaultStore.refreshFromDisk` for the phone's foreground refresh; drafts.
- Design decisions and how the iOS keyboard is handled: `docs/MOBILE.md` → "As built".

**Verified:**
- 327 vitest (178 new), 26 cargo `--no-default-features` (4 new), `npm run build`, `cargo check --target aarch64-apple-ios`.
- Browser, mock mode, 390×844: every flow exercised by hand; 10 screenshots in `.verify/` (Midnight and Hot Dog Stand).
- Desktop in the browser: layout unchanged; two tabs survive a reload.

**iOS simulator (iPhone 18 Pro Max, iOS 27.2, late 2026-12-09):** the plan's keyboard go/no-go passed.
- Safe areas and the status-bar strip are right on home and note screens.
- "Take a note…" raises the keyboard by itself; the toolbar sits flush on the keyboard; no page pan.
- The ☐ button, Return continuing a checklist, and checkbox taps with the keyboard open and closed all work.
- **Found and fixed:** the toolbar had no home-indicator padding when shown without a keyboard; the start-up viewport briefly looked like an open keyboard (threshold raised).
- **Found, worked around:** with iOS autocorrect on, Return on a checklist line wrote two line breaks. Autocorrect and auto-capitals are now off by default (CodeMirror's default), with an experimental Settings toggle. Filed as #98.
- The first boot of the new runtime made the 8 GB Mac close to unusable for about 40 minutes (notes in RELEASING.md).

**Sid's iPhone test (2026-12-11, dev build from the Mac):** passed (`tasks/user.md` as of commit `70c18a8` has the steps she ran).

**After the test (2026-12-11):** Sid confirmed Return in checklists works with autocorrect on, on the real keyboard (a new checkbox after an item with text; an empty item ends the list, as intended), so autocorrect and auto-capitals went back to on by default. Sid also ran the desktop check on the Mac. The PR is #110.

**Not verified yet:**
- **Hardware keyboards on iOS** (#98): the double line break was only ever seen with hardware key presses in the simulator.
- **Themes:** only Midnight and Hot Dog Stand were looked at; the other five share the same variables.
- **Windows** (#88): passed 2026-12-15.

**Found in review:** #91, a data-loss bug on desktop that predates this branch: Undo right after switching tabs puts the previous tab's text into the current note and auto-save writes it. Confirmed in mock mode. Not fixed here (separate branch).

**Filed:** #91 (bug; fixed since in its own session and merged as PR #99, see the next section), #92 wikilink taps + backlinks on the phone, #93 atomic note writes, #94 one frontmatter detector, #98 autocorrect breaks Return in lists. Notes left on #21 and #74 (sorting needs a stored "updated" time once sync or import rewrites files) and #75 (photo buttons).

## Recent Work (2026-12-09, #91 undo across tabs)
Branch `issue-91-undo-across-tabs`, merged to `main` as PR #99; #91 closed. Sid's handoff test passed on 2026-12-10, in the desktop app on the Mac.

**The bug** (in v0.3.0 and earlier, desktop): open note A, open note B, press Ctrl+Z in B. B showed A's text and auto-save wrote it to B's file. `EditorPane` reused one CodeMirror view for every tab, so a tab switch was an ordinary change in the undo history.

**Fix:**
- `EditorPane.svelte`: one `<Editor>` per open file (`{#key file}`, keyed on the open-file object, so a rename does not remount it). On a remount it hands keyboard focus to the new editor if the old one had it, and clears the floating toolbar's selection.
- `Editor.svelte`: external content (watcher refresh, transcript append) is dispatched with `addToHistory(false)`. Undo can't revert it, so it can't save out-of-date text over the file.
- Why and how: `docs/TECHNICAL_CONTEXT.md` → "Editor, tabs and undo".

**Behaviour changes to know about:**
- A tab's undo history starts fresh each time you switch to it. (Before, undo across a switch was the bug.) Keeping history, cursor and scroll per tab is #95.
- Transcript lines and changes made by other programs can no longer be undone from the editor.

**Verified:**
- 11 new tests (9 in `EditorPane.svelte.test.ts`, 2 in `Editor.svelte.test.ts`). Six of them fail on `main`, all pass on the branch.
- `npm test` (160 tests, 18 files) and `npm run build`. After `main` (PR #105, the #96 fix) was merged into the branch on 2026-12-10: 177 tests, 19 files, build passes. After `main` (PR #107, the #97 fix) was merged in on 2026-12-11: 193 tests, 20 files, build passes. After PR #108 (#106, palette keys) the same day: 201 tests, 21 files, build passes.
- By hand in browser mock mode (Chromium): the three repro steps; typing in one tab, switching away and back; Ctrl+D from the editor keeps typing in the daily note; the formatting toolbar on a remounted editor; MD / Split / Preview with unsaved edits; a kanban note's source view. No console errors.
- The desktop dev app builds and starts from the fix's worktree on port 5425 (`npx tauri dev --config …` with `devUrl` and `beforeDevCommand` moved to 5425; see the lesson "Port 5420 may be serving another branch").

**Desktop app (WebKit, real file watcher):** not tried by me; Sid ran the handoff steps on 2026-12-10 and they passed. The steps are in `tasks/user.md` as of commit `04ca224`.

**When `issue-73-mobile-shell` meets `main`:** a trial merge of the two branches (2026-12-09) auto-merges every code file (`Editor.svelte`, `EditorPane.svelte`) plus README and TECHNICAL_CONTEXT. The conflicts are in docs both branches edit in the same place: `CHANGELOG.md` (both add `## Unreleased` at the top: keep one heading and both sets of entries), `PROJECT_STATUS.md`, `tasks/user.md`, `tasks/todo.md`. That branch's `PROJECT_STATUS.md` still says #91 is unfixed; update it when the two meet.

**Found on the way and filed:**
- #96: the daily note used the UTC date, so in the evening Ctrl+D opened tomorrow's note. Fixed since and merged as PR #105 (next section).
- #97: on a Mac, Ctrl+D in the editor deleted a character before opening the daily note (Cmd+D was fine). Fixed since and merged as PR #107 (see the #97 section below).
- Already fixed on `issue-73-mobile-shell`, still present on `main`: typing in tab B within the auto-save delay cancels tab A's pending save (one shared timer in `EditorPane`).

## Recent Work (2026-12-10, #96 daily note uses the local date)
Branch `issue-96-daily-note-local-date`, merged to `main` as PR #105; #96 closed. Sid ran the handoff checks on the morning of 2026-12-10 and they passed. At that hour the browser step cannot tell the old code from the new (the two only differ from 7 pm to midnight Eastern); the automated step can, because it sets the clock itself.

**The bug** (v0.3.0 and earlier, every platform): "today" was the UTC date. `templates.ts` built it with `new Date().toISOString()`, which is always UTC. West of UTC the daily-note shortcut opened and created tomorrow's note from early evening on (7 pm Eastern in winter); east of UTC the early morning got yesterday's. A screenshot taken with no note open went to the same wrong note. `{{date}}` and `{{datetime}}` were UTC while `{{time}}`, `{{year}}`, `{{month}}` and `{{day}}` were local, so one template could show two different days.

**Fix** (`src/lib/services/templates.ts` only):
- New `formatLocalDate(date)`: `YYYY-MM-DD` from `getFullYear()`, `getMonth() + 1`, `getDate()`.
- `getDailyNotePath` uses it for the file name and title.
- `getTemplateVars` cuts `date`, `year`, `month` and `day` from that one string, and `datetime` is now `date` + local `time`.

**Behaviour change to know about:** `{{datetime}}` used to be UTC time and is now local time. Nothing in the app's own templates uses it. Existing notes are not renamed or moved.

**Verified:**
- `src/lib/services/templates.test.ts`, 17 new tests: 23:30 in New York, 00:30 in Tokyo, 23:30 on New Year's Eve in Los Angeles, 00:05 on a single-digit day in Berlin summer time, and the Windows path separator. Each pins the time zone (`vi.stubEnv("TZ", …)`) and the clock (`vi.setSystemTime`), and asserts `getTimezoneOffset()` so a platform that ignored `TZ` would fail loudly. All 17 fail on `main`'s `templates.ts`, all pass with the fix.
- `npm test` (166 tests, 18 files) and `npm run build`.
- By hand in browser mock mode (Chromium), with the browser's time zone and clock overridden: at 23:36 New York time the shortcut (Cmd+D and Ctrl+D) opens `daily/2026-12-09.md` headed `# 2026-12-09`, while UTC is already on the 10th; at 00:30 Tokyo time it opens `daily/2026-12-10.md`, while UTC is still on the 9th. No console errors apart from the missing favicon.

**Not verified:** the desktop app and the phone by hand. The changed code is plain date arithmetic shared by every platform, with no Tauri call involved.

**Merging with `issue-73-mobile-shell` and `issue-91-undo-across-tabs`:** neither touches `templates.ts`, and the README edit (Daily Notes and Templates sections) is away from their README hunks. A trial merge with each (`git merge-tree`, nothing written) merges all code and the README cleanly. It conflicts only in the four docs where all three branches add at the same spot: `CHANGELOG.md` (keep one `## Unreleased` heading and every entry), `PROJECT_STATUS.md` (this section), `tasks/user.md` and `tasks/todo.md`. On `issue-91-undo-across-tabs`, `PROJECT_STATUS.md` and `tasks/user.md` still list #96 as filed and not fixed; update them when the branches meet. `issue-97-mac-ctrl-d` (the Ctrl+D key handling, another session's branch) had no commits yet when this was checked.

**Noticed on the way, nothing changed:** the local `main` branch was one merge behind `origin/main` (PR #90, docs only) when this branch was cut, so the branch starts from `origin/main`.

## Recent Work (2026-12-10, #97 Mac Ctrl shortcuts)
On branch `issue-97-mac-ctrl-d` (worktree `.claude/worktrees/nervous-khorana-5783cf`). Sid ran the real-app handoff check on 2026-12-10 and it passed. **Merged to `main` as PR #107 on 2026-12-11; #97 closed.**
- **Bug:** on macOS, Ctrl+D in the editor deleted the next character and then opened the daily note; Ctrl+K deleted the rest of the line and then opened the palette. Auto-save wrote the damaged note. Ctrl+Shift+F and Ctrl+Shift+E grew the selection behind the search box and the view-mode switch. CodeMirror's Mac-only Emacs keys ran before the app's `window` shortcuts.
- **Fix:** `macAppShortcutGuard` in `src/lib/editor/setup.ts`: four `mac:` key bindings ahead of `defaultKeymap` that claim those keys and do nothing, so only the app's shortcut runs. Windows and Linux are untouched. Chosen over making the shortcuts Cmd-only on a Mac because it is one file that neither open branch edits, and Ctrl+D keeps working as the docs have always said.
- **Labels:** Settings → Keyboard Shortcuts shows ⌘ on Apple devices (`shortcutList()` in the settings store, `isApple()` in `platform.ts`). The README says which keys work where.
- **Tests:** 182 vitest on the branch as pushed, rebased onto PR #105 (16 new). `Editor.mac-keys.test.ts` makes CodeMirror load as on macOS under jsdom (`navigator.platform` set in `vi.hoisted`) and starts with a control test that proves it. `npm run build` is green.
- **Checked in the browser pane on this Mac (mock mode):** Ctrl+D, Cmd+D, Ctrl+K, Cmd+K, Ctrl+Shift+F and Ctrl+Shift+E run their shortcut with the note's text and cursor unchanged. With the guard switched off, Ctrl+K cut line 3 of `Welcome.md` down to "This ". The desktop app (WKWebView) was Sid's check: passed.
- **Browser-pane gotcha:** its key tool sends a lowercase `key` for `ctrl+shift+f`, which is not what a keyboard sends, and the app's Shift shortcuts then do not fire. Write the letter in upper case (`ctrl+shift+F`).
- **Merge notes:** `CHANGELOG.md`, `PROJECT_STATUS.md` and `tasks/user.md` will conflict with `issue-73-mobile-shell` and `issue-91-undo-across-tabs` (each adds text at the same spots; keep all of it). No source file overlaps with either branch.
- **Found on the way, filed:** #100 (Ctrl/Cmd+I does not italicise), #101 (app shortcuts also run CodeMirror's `Mod` binding on every platform: Cmd/Ctrl+D leaves a selection in the daily note, Cmd/Ctrl+Shift+G opens the find panel behind the graph), #102 (shortcut hints still say Ctrl on a Mac; two wrong hints), #103 (zoom badge flashes on any settings change), #104 (search ignores its result limit; the repo's one `tsc` error).

## Recent Work (2026-12-10, #106 palette arrow keys)
Sid found it while testing #97. On branch `issue-106-palette-keys`, **stacked on `issue-97-mac-ctrl-d`** in the same worktree. Sid's checks passed in the real app on 2026-12-10. **Merged to `main` as PR #108 on 2026-12-11; #106 closed.**
- **Bug:** in the command palette every key was handled twice. Down and Up moved two rows, so "New note" could not be reached from the keyboard; Enter ran the command twice (Enter on "Open file…" opened the first note straight away); Escape inside a sub-list closed the palette. On `main` too, not from #97.
- **Cause and fix:** `CommandPalette.svelte` bound `handleKeydown` on the text box and on the backdrop around it; the text box's keys bubble to the backdrop. The text box binding is gone.
- **Tests:** `CommandPalette.keys.test.ts`, 8 tests, each written failing first (bar one guard for mouse hover). 190 vitest on the branch as pushed; `npm run build` green. Checked in the browser pane with real key presses.
- **Second report from Sid, same day:** with one row per press, the highlight walked off the bottom of the list and nothing scrolled. Now `revealSelected()` scrolls the highlighted row into view on arrow presses (not on mouse hover), and a new filter or a different list resets the list to the top. 4 more tests (8 in the file); the browser check walks all 17 commands down and back up and compares each highlighted row's box with the list's. #97 passed Sid's real-app check on 2026-12-10.
- `SearchModal.svelte` and `DialogHost.svelte` bind their key handler in the same two places. Left alone: closing or cancelling twice has no visible effect. Noted on #106.
- A spare checkout made by mistake for this fix (`.claude/worktrees/issue-106-palette-keys`, no commits) was deleted on 2026-12-10 with Sid's OK.

## Recent Work (2026-12-11 → 12, M3 sync)
Plan approved by Sid: `~/.claude/plans/cuddly-stirring-hummingbird-of-265dc8bf-d15c-4b1f-b24a-5817c63a2396.md`. Branch `issue-21-github-sync` in the worktree `.claude/worktrees/issue-21-github-sync`. **Merged as PR #119 on 2026-12-12**: Sid's handoff test passed on the Mac and the iPhone, she said to push, and once CI had passed she said to merge. The main checkout was serving Sid's two dev apps, so this work never switched its branch.

**Sid's calls (2026-12-11):** desktop and phone both sync, both automatic; conflicts show a notice plus a list in Settings → Sync; first connect combines both sides after a preview; "last edited" order survives a pull because edit times travel with each sync commit.

**Built** (how and why: `docs/MOBILE.md` → "Sync engine"; where things are: `docs/TECHNICAL_CONTEXT.md` → "Vault sync"):
- **Sync core, pure TypeScript** (`src/lib/sync/`): the base / local / remote table, line-level three-way merge with conflict copies, edit beats delete, ignore and path rules, restart when another device pushed first, state that only records agreement. A fake GitHub (`fakeGitHub.ts`) backs the tests and browser mock mode.
- **Rust host** (`src-tauri/src/sync/`): token in the OS keychain (`keyring-core` + a store per platform), GitHub transport, vault scan, blob SHAs, guarded atomic writes, blob upload and download, per-vault connection and state files outside the vault.
- **In the app:** `stores/sync.svelte.ts` (triggers, connect flow, status), `vaultStore.applySynced` (a pull can never race a save), phone screen `MobileSync.svelte` + a "Sync now" row in the menu, desktop section `SyncSettings.svelte` + a status chip in the top bar, a conflict notice on both.
- **Private repo `paperhurts/dm-notes` created** (empty, so the first connect exercises the empty-repository path).

**Different from the September design, with reasons** (table in `docs/MOBILE.md`): hashing and file bytes in Rust (no `crypto.subtle` over plain http on the phone's dev build); notes pushed inline in the tree request (a big first push stays within GitHub's limits); `keyring-core` + per-platform stores (`keyring` v4 has no iOS mode); conflict copies named after the device the other version came from.

**Security review.** The automated review of the Rust commits found three real gaps in a row, all fixed with tests before going on: tree and commit bodies were unchecked (dot-paths such as `.github/`, links, submodules); a commit could name any existing tree; an earlier head could be built on. `github_api` now checks where a call goes, what a write contains, and that it follows from the current branch head. Lesson recorded.

**Two independent reviews before any real sync (2026-12-12), all findings fixed with tests** (commit `6ac315c`):
- *Data loss.* **Critical:** a branch answering "not found" (repository deleted or renamed, token access lost) was read as an empty repository, and a pass would have deleted every unchanged local note while saying "Synced". Now a vanished branch stops the pass, and a head that does not build on the last synced commit (force push, recreated repository) drops the base so nothing is deleted. Also: a pass could carry on against another vault after a desktop vault switch (every command now names its vault); sticky notes put old text back over pulled changes (a sticky now follows the file and merges on save, #115); a failed write was reported as "Synced".
- *Security.* The repository and branch were in a file the webview could rewrite (they are in the keychain entry with the token now); connecting needed no person (it now asks through a system dialog); 8.3 short names and case variants reached dot-folders on Windows (a path must be spelled as on disk). Two findings are about the app at large, not sync, and are filed: #116 (sticky and capture windows share the main window's permissions) and #117 (`set_current_vault` accepts any folder the webview names).

**Found in my own re-read, fixed with a failing test first** (each would have deleted files from the repository): a file that exists but cannot be read was taken for deleted; a file pulled more than 20 folders deep, or through a symlinked folder, would not be seen by the next scan and so read as deleted. The rule is now written down in `docs/MOBILE.md`: a pull only writes where the next scan will look.

**Verified:**
- `npm test`: 614 tests in 44 files (235 new: 166 for the sync core and its wording, 41 for the sync store, 14 for the two screens, 6 for the background hook, 5 for sticky saves, 3 for device names). `npm run build`.
- `cargo test --no-default-features`: 84 tests (58 new). `cargo check --target aarch64-apple-ios`: clean.
- Two live checks, run by hand (`cargo test --no-default-features live_ -- --ignored`): GitHub refuses a made-up token through the real transport, and the macOS keychain keeps, replaces and forgets a throwaway value.
- Browser mock mode on port 5425, phone (390×844) and desktop: connect, preview, first sync, conflict notice and list, an edit from "the other device", Sync now, disconnect. 8 screenshots in `.verify/m3-*`.
- The desktop dev app builds and starts from the worktree as a separate "sync test" copy with a scratch vault.

**Real round trip on the Mac: PASSED (2026-12-12, 13:00–13:11).** Sid started the "doc-md (sync test)" app (desktop dev build from the worktree, scratch vault `.verify/sync-test-vault`), made a fine-grained token and connected to `paperhurts/dm-notes`; I checked everything else from the shell with `gh api` (its own login) and the file system. The token went from the app's field to the keychain; I never saw it.

| Check | Result |
|---|---|
| First connect to the empty repository | Set-up commit with `.gitattributes`, then one "Sync from Mac" commit with all 7 files |
| Exact bytes | Every file's blob SHA in the repository equals the file on disk: CRLF line endings, a byte-order mark, an accented and emoji file name, a file with no final newline, an empty file, a PNG |
| Edit times | The commit message carries each file's time and version; `Welcome.md` kept "Dec 1 10:30" |
| Local edit (made by another program) → repository | A commit about 15 s later, byte-identical |
| Edit in the repository → vault | Arrived on the next pass (24 s), byte-identical, file time = the commit's time, no commit of our own for a pure pull |
| Both sides, different lines | Merged (a tick here, a sentence changed there), pushed, no conflict copy |
| Both sides, the same line | The note keeps this Mac's line; `Groceries (conflict from another device 2026-12-12 1310).md` holds the repository's; both pushed |
| Delete here / delete there | Both carried over |
| Binary file added here / there | Blob upload and download, byte-identical |
| Keychain | One entry, service "doc-md sync", account = the vault id; state file in app data, `settled: true` |
| Device name | Sid set it to "HK-21" in Settings; later commits read "Sync from HK-21" |

After all of it, every synced file is byte-identical on both sides.

**Real round trip, iPhone ↔ Mac: PASSED with the app open (2026-12-12, 13:34 and 16:47–16:54).** Sid on her iPhone (dev build from the worktree) and the "doc-md (sync test)" Mac app, both connected to `paperhurts/dm-notes`. I checked the repository with `gh api`, the Mac's files and sync state on disk, and the phone's sync state and in-app log copied off the device with `xcrun devicectl`.

| Check | Result |
|---|---|
| First connect on the phone (repository emptied of test files first) | "Sync from iPhone", 13:34:24: her 5 notes pushed with their edit times of the night before. The iOS keychain, the system "Connect?" dialog and the Rust transport all work on the device |
| Phone → Mac | The 5 notes on the Mac byte-identical, each with the phone's edit time, and no commit of the Mac's own. A new phone note (16:38) reached the Mac at 16:48, byte-identical, edit time 16:38:03 |
| Mac → phone | An edit made on the Mac at 16:36 pushed 20 s later; the phone's sync state matched the repository on every note after its next pass |
| The same line edited on both, phone in airplane mode | The phone kept its text, wrote `… (conflict from HK-21 2026-12-12 1653).md` holding exactly the version the Mac had pushed, and pushed both; the Mac pulled both. Sid saw the notice |
| End state | Repository, Mac and phone agree on all 7 notes |

**Found in that test: a note written and put away at once stayed on the phone** until the app was next opened (16:38 written, 16:47 pushed, only because Sid reopened it). The phone's log shows the cause: the pass that starts as the app is hidden never finished. iOS freezes a hidden app's page about a second after it is hidden, and a pass is a chain of page-driven steps. "iOS may cut it short, which is safe" was true and useless: this is the main way a phone is used.

**Fixed (tests first) and checked on the iPhone (2026-12-12, 17:38):** when iOS says the app entered the background, the native side (`src-tauri/src/background.rs`) takes a background task (the half minute iOS grants to finish work) and calls a hook in the page with `callAsyncJavaScript`, which keeps the page's process running until the hook's promise settles. The hook (`services/background.ts`, registered by the sync store) saves what was typed and runs a pass (`syncStore.beforeSuspend()`). On the device: Sid wrote a note and put the app away at 17:38:59; the note was in the repository at 17:39:02, and the phone's sync state had moved on while the app stayed in the background. The same steps with the build before left the note on the phone. Why each part is needed: `docs/MOBILE.md` → "Finishing after the app is put away".

**Also found and fixed that day: a hidden desktop window stopped syncing by itself.** A note pushed by the phone at 13:34 was not on the Mac at 13:41 and arrived at 16:29, once Sid was back at it. Measured in the evening before changing anything (every pass rewrites the sync state file, so its modified time shows when passes run): with the window only behind another app, three 5-minute timers fired on time; hidden with ⌘H, none of the three that were due fired. Page timers stop in a hidden window. Now a thread in Rust (`src-tauri/src/sync/heartbeat.rs`) tells the main window once a minute that a minute has passed, and `syncStore.heartbeat()` starts whatever has come due (an edit older than 20 s, or 5 minutes since the last pass). With that, still hidden: a pass at 17:53:24, five minutes after the one before, and a commit made in the repository meanwhile was fetched; and in a clean run with the app's own log switched on for the occasion, hidden throughout, passes at 18:08:56 and 18:13:57 and nothing in between. That log also showed the first version waiting six minutes instead of five (fixed, with a test). Tests first (7). Table and reasoning: `docs/MOBILE.md` → "A clock that does not live in the page".

**After the merge (2026-12-12, evening):** Sid ran the iOS (TestFlight) workflow on the merge commit and installed build 0.3.0 (7) over the development build; the vault, the connection and the device name carried over. Then the put-away check on that build: a note last saved at 20:11:00.9 as the app was put away was in the repository at 20:11:06. So the fix also holds on a release build, where the page talks to Rust over Tauri's custom protocol instead of the development build's `postMessage` fallback.

**Not verified yet:**
- **The Mac asleep or its lid closed:** nothing runs then, by design; the pass on wake comes from the window getting focus or the first heartbeat.
- **Windows** (Credential Manager, backslash paths, whether a hidden window's timers stop there too): compiles in CI only; added to #88. **Passed on Windows 2026-12-15.**

**#21 acceptance criteria:**
- [x] Sync core unit tests: every row of the table, clean merge, conflict copy, edit-vs-delete, the 422 race, first connect ×3 (`engine.test.ts`, `plan.test.ts`, `merge3.test.ts`)
- [x] Token in the OS keychain, no access from JS (Rust tests, `sync.test.ts`, the review above)
- [x] Desktop: connect to `dm-notes`; edits appear as commits; remote edits appear locally (Mac, 2026-12-12, table above; Windows passed 2026-12-15, #88)
- [x] iPhone ↔ desktop with no manual steps (2026-12-12): a note written on the phone and put away at once was in the repository 3 s later and on the Mac, its window in the background, 56 s after that
- [x] Simulated conflict on two real devices (iPhone in airplane mode against the Mac, 2026-12-12, table above)
- [x] docs/COLLABORATION.md + README updated (set-up: repository, token, connect)

**Filed:** #111 rename on one device + edit on another gives two notes, #112 pull-to-refresh on the phone, #113 side-by-side conflict screen, #114 GitHub device-flow sign-in, #115 sticky windows can save over a pulled change (fixed on this branch; the real sticky window is unchecked), #116 separate permissions for sticky and capture windows, #117 `set_current_vault` accepts any folder. Notes on #88 (Windows sync test) and #79 (Android keystore).

**Changed since Sid chose the first-connect flow:** connecting now shows one extra, small system dialog ("Connect this vault to paperhurts/dm-notes?") before the in-app preview. It is there so that nothing running inside the app can choose where the notes go. Sid has clicked through it on the Mac and on the iPhone (2026-12-12) and has not said anything about it.

## Recent Work (2026-12-12, M4 Keep import)
Plan approved by Sid: `~/.claude/plans/tranquil-puzzling-frost-of-6c5363ca-f5f0-4cea-a33f-dc53830f6f83.md`. Branch `issue-74-keep-import` in the worktree `.claude/worktrees/exciting-rosalind-015603`, cut from `main` at `61a35f4`. Pushed after Sid's "test passed" on 2026-12-21 and merged that evening as PR #142.

**2026-12-13, Sid's decision: a note with nothing in it is skipped.** No title, no text, no checklist item with text, no attachment, no link (`isEmptyKeepNote`): imported, it would be a blank card. The preview says how many will be skipped and the report has a row "Skipped (empty)". A note with only a title is imported. Tests first (nine new: the rule, the run, the wording); a title-only fixture was added. `npm test`: 730 tests on `issue-74-keep-import`, 752 on `issue-126-preview-fixes` (the import branch plus the Split-view fixes); `npm run build` passes on both. Rust is unchanged.

**Decided in the plan (Sid approved it as written):**

| Question | Decision |
|---|---|
| Edit times (the phone's grid sorts by file time) | Each imported file's time is Keep's `userEditedTimestampUsec`. Sync needed no change: a push already records each file's own time and the pulling device sets it |
| Untitled Keep notes | Named `YYYY-MM-DD HHmm` from the created time, the name the phone shows as "no title" (the September table said "first words") |
| Running the import twice | A note already in `keep/` with identical content is skipped ("already in the vault"); a taken name with other content gets ` 2` |
| Before anything is written | A preview of what the folder holds, with Import / Cancel |
| Choosing the folder | The system dialog is opened by Rust; the page cannot name a folder to read (lesson from #117) |
| A title that is not a legal file name | Tidied for the file name; the exact title kept as `title:` in frontmatter |
| Ignored | `color` (Sid, 2026-09-27), `sharees` (other people's addresses), `textContentHtml` (rich formatting, #125) |

**Built** (how and why: `docs/MOBILE.md` → "Google Keep import from Takeout"; where things are: `docs/TECHNICAL_CONTEXT.md` → "Google Keep import"):
- **Converter, pure TypeScript** (`src/lib/services/keepImport.ts`): one Takeout note → markdown with frontmatter (`tags`, `pinned`, `archived`, `title` when needed, `created`, `updated`, `source: google-keep`); pictures embedded, audio linked, link previews as a Links list; trashed notes skipped.
- **The run, pure TypeScript behind an injected host** (`keepImportRun.ts`): scan (writes nothing), copy attachments, write notes, report. Create-only, a second run adds nothing, every file accounted for, stops after five write failures in a row.
- **Rust host** (`src-tauri/src/keep_import.rs`): reads only the folder chosen in the system dialog, by plain file name, `.json` text only; writes inside the vault through sync's path check; `sync::files::write_new` creates a file by linking a finished temporary file into place, so nothing can be replaced.
- **In the app:** "Import from Google Keep…" in the palette (desktop only), `stores/keepImport.svelte.ts`, `components/KeepImportDialog.svelte` (preview, progress with Stop, report with Copy report), `vaultStore.queued` and `filesAdded`.
- **Fixtures are invented** (`src/lib/services/__fixtures__/keep-takeout/`: 30 note files, 6 others). Browser mock mode serves them as the "chosen folder".
- **`scripts/keep-check.mjs`:** `survey` (what a real export is made of, counts and JSON key names only) and `verify` (an import against the export, sharing no code with the importer).
- `/keep/` is git-ignored, next to `/attachments/` and `/daily/` (this repository doubles as a vault).

**Verified:**
- `npm test`: 721 tests in 50 files (105 new: 45 converter, 30 run, 7 wording, 17 flow and dialog, 5 mock backend, 1 folder spelling). `npm run build`.
- `cargo test --no-default-features`: 106 tests (22 new: 18 in `keep_import.rs`, 4 for `write_new`). `cargo check --target aarch64-apple-ios`: clean.
- **Times survive sync** (`keepImportRun.test.ts`): an import into one in-memory vault, a sync to the fake GitHub, a sync down to a second vault; every note there has Keep's edit time and the phone's card order is Keep's.
- **Browser mock mode, port 5426, by hand:** the command from the palette, the preview (27 notes, 4 attachments + 1 missing, 1 in the trash, 2 unreadable), the report (27 / 3 pictures / 1 other / 1 skipped / 2 not imported), the notes in the tree; an imported checklist ticked in Preview mode and on the phone screen (`?mobile=1`), each saved to the file; the phone grid with the imported notes in order of their Keep dates, pinned under Pinned, labels as chips, a picture card, an untitled card, "Edited Feb 11, 2024" under an old note. No console errors. Screenshots: `.verify/m4-*.jpg`.
- **The desktop test app** ("doc-md (import test)", identifier `com.docmd.app.keeptest`, scratch vault `.verify/keep-test-vault`, port 5427) builds and starts from the worktree.
- **`keep-check.mjs`:** `survey` on the fixtures; `verify` on an import of the fixtures written to real files (27 of 27, times included), and on a copy damaged on purpose (changed text, changed tick, deleted note, wrong file time: each reported).
- **Independent review** of the change before any run on real data (a second reader, given the code and the claims, not my conclusions). It found no way to replace or delete a vault file, no way to write outside the vault, and `write_atomic` unchanged. Its findings, all fixed with a failing test first or worded honestly:
  - A vault that already has `Keep/` or `Attachments/` under other capitals made every note fail ("spelled differently on disk"). The run now uses the disk's spelling (`folderAsOnDisk`).
  - A timestamp past the year 9999 threw inside the converter and ended the run without a report. Such a time now reads as "no time", and a note the converter cannot handle is listed and the run goes on.
  - "The page can only read `.json`" was too strong: it can have any plain file of the chosen folder copied into the vault and read it there. The docs now say what is true (the page gains that one folder for the length of an import), and the folder is also forgotten whenever the page reloads.
  - `Keep` / `Takeout` inside the chosen folder were followed even when they were links. Not any more.
  - Hidden `.json` files, links and unreadable names never reached the report. Hidden notes are listed now; links and unreadable names are counted and shown as "left out".
  - The automated review of that fix then caught what it opened: with hidden files allowed, a home folder picked by mistake would have made `.npmrc` and the like copyable. Now only hidden *notes* are offered, a hidden file is never copied, and a folder with no notes in it is not remembered at all.
  - The review of *that* fix caught the next layer: a check on what a name looks like can be walked around, because one file answers to several names (on Windows `.npmrc` is also `NPMRC~1`; `x.jpg:stream`; other capitals). The backend now remembers the listing it took when the folder was chosen and serves only those exact names.
  - Two Keep notes alike in every way were merged into one. Both are kept now.
  - A failed refresh of the file list after a good run cost the report. The report now shows, with a note.
  - "Nothing is imported twice" overpromised for notes edited or moved since: reworded.
  - `sanitizeTitle` let `aux.notes` through, which Windows treats as a device. Fixed in the shared helper (it also covers titles typed on the phone).

**Not verified yet (needs Sid):** *(written 2026-12-12; the first three points were settled on 2026-12-13 and 2026-12-21: Part 1 was skipped by agreement because Part 2 goes through the same dialog and file code, the survey found no field the importer does not know, and Parts 2 and 3 passed. Windows and Linux remain untried.)*
- **The real folder dialog and the Rust commands end to end.** My tools cannot drive a development build's window. `tasks/user.md` Part 1, two minutes, with the invented export.
- **The format of a real export from today.** The fixtures follow the documented format. Part 2: the survey over Sid's export, and the two or three notes she chooses for me to read.
- **Her full export** (#74's third box) and **the first sync to the phone** (Part 3). Nothing on the Mac is connected to `paperhurts/dm-notes` at the moment: the sync test's set-up was removed on Sid's word on 2026-12-12, so Part 3 starts with Sid choosing a folder for her notes on the Mac and connecting it.
- Windows and Linux: the code is the same; untried.

**Risks to watch in the real run:** each attachment is one upload and GitHub allows about 500 an hour, so a large picture collection syncs over hours (sync already carries on by itself); the first sync's commit message holds one time entry per file, which has no documented limit.

**How they turned out (2026-12-21):** the first sync went up as one commit and GitHub accepted its message, which held a time for each of several hundred files; the pictures went up in the same pass with no rate limit. Windows and Linux are still untried for the import.

**Found on the way and filed:** #124 the split preview joins single line breaks (line-by-line Keep notes show it most), #125 Keep's rich formatting comes over as plain text, #126 the split preview shows `[ ]` next to each checkbox, #127 the split preview shows frontmatter as a large heading. #126 and #127 are on `main` and affect every note.

**#74 acceptance criteria:**
- [x] Fixture tests: text, checklist, labels, pinned, archived, trashed, colour ignored, attachments, untitled, duplicate titles, emoji/unicode titles, illegal file-name characters (`keepImport.test.ts`, `keepImportRun.test.ts`)
- [x] Imported checklists render as live checkboxes in both views (Preview mode on desktop and the phone screen, by hand in mock mode; the Split preview's #126 is fixed on the stacked branch)
- [x] Sid's full Keep export imports on desktop with a correct report and no lost notes (spot-check 10): 2026-12-21, in the desktop test app; the check script found every note, and her spot-checks held
- [x] README documents the import steps (Takeout → Keep only → unzip → import)

## Recent Work (2026-12-12, #126, #127 and #124: Split-view preview)
Sid, with the Takeout export under way: "fix bugs found while we pause". Branch `issue-126-preview-fixes` in the same worktree (`.claude/worktrees/exciting-rosalind-015603`), **stacked on `issue-74-keep-import`** (the import's commits, then these). Merged on 2026-12-21 as PR #143, after Sid's test; #126, #127 and #124 are closed.

**Why stacked:** the worktree has to keep the import for Sid's hands-on test, and this session may only write in its own worktree. One checkout now shows both, and Part 1 of the import test covers the preview too. The fix itself is one commit that touches only `src/lib/editor/markdown.ts` and tests; it can be moved onto `main` by itself if it should merge before the import.

**Sid's calls (2026-12-12, 22:24):** yes to #124 (line breaks show as typed in the rendered pane), and yes to removing the unused checkout (below).

**The bugs** (on `main`, in v0.3.0, every platform; the rendered pane of Split view only):
- **#126:** a task line showed its marker beside the checkbox ("☐ [ ] Milk"). `taskListPlugin` cut the marker from the list item's source text while rendering, but the text shown comes from the parsed children.
- **#127:** a note's frontmatter showed as a rule and a large heading. markdown-it reads `key: value` lines followed by `---` as a heading.
- **#124** (filed as an enhancement, decided by Sid): lines with no blank line between them were joined into one paragraph, as plain markdown does.

**Fix** (`src/lib/editor/markdown.ts`):
- The marker is cut from the tokens in a core rule after inline parsing, and the state is kept on the list item; the renderer only draws the box. An empty task is a box too.
- `renderMarkdown` renders `splitFrontmatter(source).body`: the block is left out, decided by the strict detector in `services/frontmatter.ts` (a note that merely opens with a rule keeps every line). The source pane and Preview mode are unchanged.
- `breaks: true` on the renderer: every line break in a paragraph, list item or quote is kept. A blank line still starts a new paragraph; code, headings and tables are as before. **Behaviour change:** lines wrapped by hand inside one paragraph stay separate lines in that pane now.

**Verified:**
- `src/lib/editor/markdown.test.ts`, the renderer's first test file: 22 tests, written first; 14 failed on the old code, 8 are guards that passed before and after (what only looks like a marker, text between rules that is not frontmatter, code and tables without added breaks). `npm test`: 743 tests in 51 files. `npm run build`.
- Browser mock mode, port 5426: `inbox/Groceries.md` in Split, the note that showed both bugs, now shows eight clean checkboxes and no heading; `Welcome.md` (heading, bold, italics in a task, wikilink, tag, quote, code, link) renders as before. The demo vault's two-line note (`inbox/2026-12-08 0915.md`) shows as two lines. No console errors. Before and after: `.verify/preview-126-127-*.jpg`, `.verify/preview-124-lines.jpg`.

**Not verified:** other themes. (The desktop app was the open point when this was written: Sid looked at the Split view on her own imported notes in the desktop test app on 2026-12-21, and it was right.)

**Tidied on Sid's yes:** an unused checkout I had made before learning this session cannot write outside its own worktree (`.claude/worktrees/issue-126-split-preview`, branch `issue-126-split-preview`, both at `main`, no changes) is removed, folder and branch.

## Recent Work (2026-12-13 → 15, Windows pass #88)
First run of anything after v0.3.0 on Windows. `main` at `61a35f4`, Windows 11, app started with `npx tauri dev` (Tauri CLI 2.13.0, full build with Whisper). The checklist is the 2026-12-13 comment on #88; every box is ticked there.

| Section | Result |
|---|---|
| A. Without a person | `npm ci` clean; `npm test` 616 passed in 45 files; `npm run build` clean; `cargo test` 89 passed, 2 ignored (the two `live_` tests, not run); the app builds and opens |
| B. Tauri 2.13 | Tray menu and close-to-tray, file watcher, stickies and their themes, screenshot hotkey and crop, transcription (mic), UI zoom, image paste: all passed by hand. `npx tauri build` made the MSI (8.80 MiB) and the NSIS setup (6.41 MiB); neither was installed or run |
| C. M2 desktop changes | Tabs back after quit and restart; "New note" on a taken name made `Alpha 2`; rename onto a taken name refused, also when only the case differs; auto-save and a tab switch mid-edit lost nothing (checked on disk) |
| D. Editor keys | Ctrl+I / Ctrl+B wrap and unwrap; Ctrl+D made `daily/2026-12-14.md` and left the other note byte-identical; Ctrl+K changed no text; Ctrl+Z after a tab switch left the second note alone |
| E. Sync, Windows-only parts | Scratch vault (`.verify/win-pass-vault`) and a throwaway private repository, `paperhurts/dm-notes-wintest`; the real vault and `dm-notes` were not touched. System dialog, then the upload summary; Credential Manager entry `<vault id>.doc-md sync` present, gone after Disconnect, notes left byte-identical; subfolder paths with forward slashes both ways; CRLF byte for byte both ways (git blob hashes equal); `bad:name?.md` left alone in the repository and not written to disk; with the window in the tray, a repository edit arrived in 4 min 44 s |

**Filed:** #129, Esc in the command palette leaves the editor without focus or a cursor (D3 itself passed).

**Seen, not filed:**
- The global `cargo tauri` on the Windows PC is still 2.10.1; the repository pins 2.13.0 (`npx tauri` / `npm run tauri`). `cargo tauri dev`, as the README and server-start use it, runs the old CLI there until `cargo install tauri-cli --version 2.13.0`.
- The first two commits of one connect were named differently: "Sync from Windows", then "Sync from Minerva".
- `npm ci` reports 12 advisories (8 high); not looked into.

**Not checked on Windows:** stickies coming back after a restart (they had been closed before the quit; #58 covers their themes), the two ignored `live_` Rust tests, the installers actually installing, and the real vault connected to `dm-notes`.

**Left on the PC and on GitHub:** the scratch vault `.verify/win-pass-vault` (git-ignored), the repository `paperhurts/dm-notes-wintest`, and Sid's fine-grained token for it (no longer stored on the PC).

## Recent Work (2026-12-21, Windows pass follow-ups)
Started as "fix #129"; Sid's instruction on the way: file everything you find, and fix it as you find it. In the evening Sid asked for the hands-on test to be run on the Windows PC itself ("can't you test on minerva?"); it was, with computer use, while nobody was at the machine. Nine issues on five branches, tested twice in the native app and pushed late that evening on Sid's word ("test again if you think it is needed, otherwise merge after CI passes"); they went up as one pull request, #151, which merged by itself at 23:56 when CI had passed: the five branches together, each as its own merge commit, on `issue-129-windows-pass-followups`. One and not five because `main` requires a pull request to be up to date with it, and five would have needed five rounds of update and CI. A sixth branch, a fix for #145, was overtaken by `main` (below).

| Branch | Issues | What changed |
|---|---|---|
| `issue-145-windows-reserved-fixture` (local, **not pushed**) | #145 | Overtaken. It renamed the Keep fixture `CON.json` and added a file-name test; the Mac session fixed #145 the same evening and merged first (pull request #148) |
| `issue-129-palette-focus` | #129, #131, #132, #147, #101 | Keyboard focus in the command palette, search, Settings, the graph and the in-app dialogs, taken the moment they appear; Ctrl+D no longer also runs the editor's command |
| `issue-144-windows-tree-paths` | #144 | The file tree's paths lose the `\\?\` prefix where they come in, so a deleted or renamed open note no longer keeps its old tab |
| `issue-135-single-line-block-math` | #135 | `$$…$$` on one line is a block formula |
| `issue-133-npm-advisories` | #133 | `npm audit fix`, and KaTeX 0.16 → 0.19.1; `npm audit` reports 0 |
| `issue-134-tauri-213-windows` | #134 | README and TECHNICAL_CONTEXT use `npx tauri`; `windows-schema.json` as Tauri 2.13 writes it |

**`main` moved the same evening** (Keep import #142, Split-view fixes #143, #137 with the second case of #101), which only showed when the #144 branch was cut at 21:30. Two things followed:
- **`main` could not be checked out on Windows (#145).** The Keep import's fixture for a note titled `CON` was a file called `CON.json`; `CON` is a device name on Windows with any extension, and Git for Windows refuses to write it (`error: invalid path`). No pull, no checkout, no new branch from `main` there. This session fixed it on a local branch (`Reserved name.json`, a test over every tracked path); with that in place `main`'s own tests ran on Windows for the first time: 791 frontend, 107 Rust, all passing.
- **Two branches conflicted with `main`** and contain a merge of it, taken through that local #145 branch (a merge of plain `main` could not be checked out here): `issue-129-palette-focus` and `issue-135-single-line-block-math`. In `src/lib/editor/setup.ts` main's `appShortcutGuard` list stays as it is; this work adds one entry, `Mod-d`. `src/lib/editor/markdown.test.ts`, added on both sides, holds main's preview tests followed by the math tests. The conflicts in the status and hand-off documents kept both sides' text.
- **`main` moved a third time at 23:25, during the second native test:** pull request #148, the Mac session's own fix for #145 (`Device name.json`, `src/lib/services/repoFileNames.test.ts`). Nobody had said on the issue in time that it was being fixed twice. The two branches above now carry main's files in place of this session's (one commit each, before the merge of `main`): a plain merge stopped half-way, because both sides had renamed `CON.json` and Git on Windows will not stage the old name. All five branches contain `main` at `594ce4e`. What is merged differs from the build that was tested only in that fixture's name, the file-name test and docs; the app's code is the same.

**Focus (#129, #131, #132).** #129 was the palette: Esc left the note without a cursor. Looking at the other overlays in a real browser showed the same family everywhere: search and prompts dropped focus the same way; Settings (Ctrl+,), the graph and confirm/alert dialogs never took focus, so typing went into the note behind them and Esc did not close Settings; a prompt handled every key twice and so also answered a dialog queued behind it (#132, the same cause as #106). Fixing only the palette would have made it worse: the palette would hand focus back to the note, and "Settings" or "Graph view" chosen from it would then sit over a live cursor.
- `src/lib/services/focusReturn.ts`, `rememberFocus()`: called by an overlay as it opens, returns the function that gives focus back as it closes. It focuses a CodeMirror editor through `view.focus()` (which restores the cursor), carries what was remembered across one overlay opening another, and sends the cursor to the note now showing when the one that had focus was replaced ("Open file…" on a tab that is already open).
- Settings, the graph and confirm/alert dialogs focus their own panel (`tabindex="-1"`, `role="dialog"`). The phone is not changed (`DialogHost` skips this when `isMobile()`).
- Written up in `docs/TECHNICAL_CONTEXT.md` → "Overlays and keyboard focus".

**Focus without a gap (#147).** The palette, search and the "name this note" prompt focused their text box from a timer (50, 50 and 30 ms). For that long the keyboard was still in the note: a key sent right behind the shortcut was typed into the note, and Esc did not close what had just opened. Found on the combined branch by a browser check that sent the keys without pauses; measured, the palette was on the page after about 4 ms and had the keyboard after about 57. The text box is now focused in the effect that remembers what had focus, right after it. Measured again: 1 to 6 ms, the same moment it appears. The phone keeps its timer for a prompt, as tested there.

**Shortcuts (#101).** `main` fixed the second case the same evening (`Shift-Mod-g`, with #137) and renamed the editor's guard list to `appShortcutGuard`. This work adds the first case to that list: `Mod-d`, so Ctrl+D / ⌘D no longer selects the word under the cursor before the daily note opens. Chosen over the capture-phase listener the issue suggested: one line, no change to how every other key travels.

**Windows file-tree paths (#144).** Found in step 7 of the native test: the note was deleted, its tab stayed, and one typed letter wrote the file back. The Rust side lists a vault from its canonicalized root, so on Windows every tree entry arrived as `\\?\C:\…`, while open notes, saves and watcher events carry `C:\…`, and the store compares paths with `===`. Four symptoms, all seen in the native app before the fix and gone after it: a deleted open note kept its tab (and came back on the next keystroke); a renamed one kept the old name (the next keystroke made a second file); an edited note was in the search results twice; the tree never marked the open note. `listFiles` in `src/lib/services/tauri.ts` now takes the prefix off where the tree comes in (`plainPaths` in `vaultTree.ts`). The mock vault never added the prefix, which is why the tests and the browser saw nothing; `src/lib/stores/vault.windows-paths.test.ts` makes it answer the way Windows does (five of its seven tests failed before the fix). Not from this session's branches: the code is the same on `main`.

**Math (#135).** Found while checking KaTeX 0.19: the app's own block rule only knew the three-line form. `src/lib/editor/markdown.ts` now ends a block at the first line that ends with `$$`, which may be the opening line; `$$…$$` inside a paragraph is a display formula.

**Dependencies (#133).** vite 8.0 → 8.4.5, vitest 4.1.12, undici 7.30.5, svelte 5.55 → 5.63.0, devalue 6.0.4, markdown-it 14.3.4, linkify-it 5.0.4, katex 0.19.1. KaTeX's breaking change is the names of its own CSS classes, which ship with its stylesheet; the app styles only `.math-block`. **The lock file needed one repair after the push:** `npm audit fix` on Windows had dropped two entries (`@emnapi/core`, `@emnapi/runtime`) that `npm ci` on macOS insists on. Nothing on Windows noticed (`npm install`, the tests, the build and even `npm ci --dry-run` pass); the pull request's `ios-check` job, the only place that runs `npm ci` on a Mac, failed on it in 12 seconds. The two entries were put back exactly as `main`'s lock file has them; every other line of the lock file is unchanged.

**Tauri leftovers (#134).** The Windows PC's global `cargo tauri` is now 2.13.0 (`cargo install tauri-cli --version 2.13.0 --locked`), so the machine's server-start entry runs the right CLI too.

**Checked:**
- **Tests, written first and seen failing:** 39 for focus and shortcuts, 5 for #147 (4 failed before), 9 for math, 7 for #144 (5 failed before), 4 for file names. All six branches with current `main`, on the local branch `test-windows-followups-2`: **851** frontend tests in 59 files; `cargo test` **107** passed, 2 ignored (the first run of the Keep import's Rust code on Windows); `npm run build` clean; `npm audit` 0; `tsc --noEmit` reports only #104's error. The frontend runs used the dependency versions of #133.
- **The native Windows app (WebView2), 2026-12-21 about 21:15 to 21:40, real key presses through computer use, scratch vault.** Dev build of the first combination (`test-windows-followups`: the old `main` plus the first four branches). All nine steps of `tasks/user.md` passed: the palette, Settings, search and the graph each closed with Esc and the next letter landed where the cursor had been (checked in the file on disk each time); letters typed while Settings or the graph was open did not reach the note; no find box behind the graph; palette → Settings, → Open file… for a note that was not open and for one that was; New note cancelled with Esc and created with a name; the delete confirmation answered with Enter; Ctrl+D opened the daily note with nothing selected; a one-line and a three-line formula rendered as two block formulas with KaTeX 0.19. The vault's 12 files were byte-identical afterwards (one new file: `daily/2026-12-21.md`, from the Ctrl+D step).
- **#144 in the same native app, after its fix was merged into that build:** renaming an open note in the tree moved its tab and the next letter went into the renamed file; deleting it closed the tab and the file stayed gone; search listed each note once after an edit; the tree marked the open note.
- **A real browser (mock mode, Chromium, real key presses), on the combined branch with `main`:** the same overlay steps, with no pauses between keys; palette → New note → Esc; palette → Open file…; Ctrl+D; the two formulas; no console errors.
- **The native Windows app again, on the combined build** (`test-windows-followups-2`: `main` at `73862b9` plus all the branches), 2026-12-21 23:27 to 23:34, real key presses through computer use, scratch vault. All nine steps passed again, each typed letter read back from the file on disk. Sent with no pause after the shortcut (#147): a letter straight after Ctrl+K landed in the palette's box, letters straight after Ctrl+Shift+F in the search box, a name typed straight after "New note" in the name box; none reached the note. #144 again: renaming an open note moved its tab and the next letter went into the renamed file; deleting it closed the tab, the file stayed gone and a typed letter did not bring it back; search listed each note once; the tree marked the open note. The vault's 13 files were byte-identical before and after. Seen on the way, neither new: after a note is deleted from the tree the keyboard is on nothing until a click (#149, filed), and a tab that is switched back to starts with its cursor at the top (#95).
- **The pushed branch** (`issue-129-windows-pass-followups`: `main` at `594ce4e` plus the five branches and #150's fix): 850 frontend tests in 59 files; `npm run build` clean; `npm audit` 0; `tsc --noEmit` reports only #104's error. No Rust source differs from `main`. Its tree differs from the natively tested build only in #145's files (main's in place of this session's), #150's two comment lines and docs.
- **Not checked:** macOS, for any of this. The Keep import itself was not run on Windows. The second native run was on the build with `main` at `73862b9`; `main` at `594ce4e` (#148) changes no app code.

**Looked into, not a bug:** the two commit names in the Windows pass ("Sync from Windows", then "Sync from Minerva"). Settings → Sync has a "Name of this computer" field; the second commit carries the name typed there after connecting. Nothing in the app reads the host name.

**Traps in checks by machine:**
- The Browser pane's "type" action puts focus back on the element that was last clicked before it types, so it cannot show where the keyboard really is. Single key presses do. A shifted shortcut has to be sent with the capital letter (`ctrl+shift+F`); sent as `ctrl+shift+f` it arrives as key `f` and triggers CodeMirror's Ctrl+F.
- A check that waits a second between keys cannot see a 50 ms gap. Send the keys without pauses as well (#147 was found that way).
- Computer use on Windows: a dev build has to be running before access to it can be asked for (by its file name, `doc-md.exe`); the Start-menu name `doc-md` is the installed app, and `open_application` with that name starts the installed app (it did, once, in the second run; stopped again a minute later, nothing typed in it). Keyboard shortcuts and typing into the editor need full-screen control, which is a second approval. During the first test another project's dev app restarted and took the foreground once; one Esc may have gone to its window.
- A dialog can hold the foreground while minimised. Before the second run Windows' own "Let Claude turn off the screenshot border…" (a `PickerHost` window, waiting since the first screenshot of the evening) counted as the front window, and the tool refused every click. Read the foreground window before asking for the screen. Sid allowed `pickerhost.exe` so a click could go past it; the dialog itself was left for Sid to answer.

**Left on the PC:** the main checkout is back on `main` (`591270e`, level with GitHub; switched after the merge on Sid's word; `git pull`, the 850 tests, the build and `npm audit` pass there). The test branches `test-windows-followups-2` and `test-windows-followups`, the overtaken `issue-145-windows-reserved-fixture`, the five issue branches and `issue-129-windows-pass-followups` still exist. Worktrees under `.claude/worktrees/` for the branches and the merged `issue-88-windows-pass`. The scratch vault `.verify/win-pass-vault` has one more file than before the first test, `daily/2026-12-21.md`, **and since 2026-12-23 a note that Sid made there in the installed app: it must be copied out before that folder is ever deleted.** The Windows dialog about the screenshot border is still waiting for Sid's answer. Deleting any of these waits for Sid's word.

## Recent Work (2026-12-21, #137 ⌘Shift shortcuts on macOS)
On branch `issue-137-mac-cmd-shift-shortcuts` (worktree `.claude/worktrees/epic-newton-7f5050`). **Sid ran the check in the Mac app on 2026-12-21 and it passed ("137 passed"). Merged the same evening as pull request #141: auto-merge was switched on for it from the import session, on what Sid said there, and it went in once `main` had been merged into the branch and CI had passed. #137 is closed.**

- **Bug:** on macOS ⌘Shift+F (search), ⌘Shift+G (graph) and ⌘Shift+E (view mode) did nothing. Only the Ctrl versions worked, although Settings and the README list them with ⌘. Found by Sid on 2026-12-21.
- **Cause, confirmed from the engine's source and the keyboard layout before the fix, and by Sid's check in the app after it:** WebKit takes `KeyboardEvent.key` from `NSEvent.characters`, and from `charactersIgnoringModifiers` only when Control is down (`keyForKeyEvent` in WebKit's `PlatformEventFactoryMac.mm`). Asked directly with `UCKeyTranslate`, this Mac's US layout gives "f" for ⌘Shift+F and "F" for Shift+F. So ⌘Shift+F arrives as `key: "f"` and Ctrl+Shift+F as `"F"`, and the handlers compared with `"F"` exactly. CodeMirror's key library (`w3c-keyname`) carries a workaround for the same thing.
- **Fix:** `isShortcut(e, letter, { shift })` in `src/lib/services/shortcuts.ts`: Ctrl or ⌘, the letter without regard to case, Shift read from `shiftKey` and matching exactly. All six letter comparisons in the app's handlers use it (`App.svelte`: F, G, K, D; `EditorPane.svelte`: E; `Editor.svelte`: S). Ctrl+`,` and the zoom keys compare symbols and are unchanged.
- **Also fixed by it:** the same shortcuts with Caps Lock on, where the letter arrives in the other case (the last point of #102; the rest of #102 is open). This part rests on how browsers report keys and on the tests; Sid's check covers it on the Mac, nobody has tried it on Windows.
- **One behaviour removed, macOS only:** ⌘Shift+K, ⌘Shift+D and ⌘Shift+S used to open the palette, open the daily note and save as well (the same quirk the other way round, on top of the editor's "delete line" and strikethrough). They no longer do: ⌘ behaves as Ctrl always did.
- **Second commit, on Sid's word (2026-12-21): the second case of #101.** With the cursor in a note, Ctrl+Shift+G / ⌘Shift+G also ran CodeMirror's "find previous", which opened the find bar behind the graph; with #137 fixed that became visible on a Mac too. One entry, `Shift-Mod-g`, in the list of keys the editor leaves to the app (`appShortcutGuard` in `src/lib/editor/setup.ts`, renamed from `macAppShortcutGuard` because it is no longer Mac-only). Tests first (2 failed: the Mac harness and the whole app); ⌘F and ⌘G still open the find bar. #101's first case (Ctrl/Cmd+D selects the next occurrence before the daily note opens) is untouched, so #101 stays open.
- **Tests:** 651 vitest in 47 files after both commits (35 new). After the first commit: 646 (30 new). `src/App.shortcuts.test.ts` mounts the desktop `App` in mock mode, a first, and presses each key the way the named platform sends it: 9 of its 15 tests failed before the fix, as did 2 of the 3 new ones in `Editor.svelte.test.ts`. `shortcuts.test.ts` (10) is the rule as a table. `Editor.mac-keys.test.ts` (+2) shows ⌘Shift+F and ⌘Shift+E leave the note alone. `npm run build` clean. `tsc` reports the same two errors as before the change: #104, and `.at()` in `CommandPalette.keys.test.ts`.
- **Checked in the browser pane (mock mode, this worktree's Vite on 5428):** ⌘Shift+F / G / E, the Ctrl versions, Ctrl+K arriving as "K", ⌘F and ⌘Shift+D not answering; no console errors. The pane's key tool sends `key: "f"` for `cmd+shift+f`, which is what a Mac sends. The "browser-pane gotcha" under #97 above was this bug seen from the other side, and no longer applies: either case works now.
- **Seen on the way:** with the cursor in a note, ⌘Shift+G opened the graph *and* the editor's find bar after the first commit (#101's second case; fixed by the second commit, above). Filed #139: the letter shortcuts probably do not fire on non-Latin keyboard layouts.
- **Test window for the check:** the command is in `tasks/user.md` (own identifier `com.docmd.app.keystest`, port 5428, scratch vault `.verify/shortcut-test-vault`). **The first handoff command failed for Sid:** it began with `cd .claude/worktrees/…`, and the terminal beside the conversation starts inside the worktree. It now changes folder only when it is not already on the branch, and was run from the worktree's terminal. First run on 2026-12-21: 50 seconds to the window, at 2 compile jobs, because this worktree's `src-tauri/target/debug` was first seeded with a copy-on-write copy of the main checkout's (`cp -Rcp`: 4 seconds, no disk used until files change). The crates added or updated since that cache was built still compiled; the build ended up taking about 2.5 GB. I could not look at the window, so whether it opens on the scratch vault by itself is unconfirmed; the handoff says what to do if not. **Removed again on Sid's word after the check passed (2026-12-21):** the scratch vault, the test app's settings folder in Application Support, the worktree's `src-tauri/target` and its `.claude/launch.json`.
- **`main` merged into the branch (2026-12-21, after PRs #142 Keep import and #143 Split-view fixes landed):** conflicts in four docs files only (`PROJECT_STATUS.md`, `tasks/lessons.md`, `tasks/todo.md`, `tasks/user.md`), resolved by keeping both sides' text. `src/App.svelte` merged by itself and has both the `isShortcut` calls and the `<KeepImportDialog />` mount. The only key handling `main` brought is an Escape handler, so nothing else needed `isShortcut`. On the merged tree: 787 vitest in 53 files, build clean.

## Recent Work (2026-12-22, M5 photos)

Branch `issue-75-photos`, cut from `main` at `d83a042`. Plan approved by Sid on 2026-12-22. Not pushed.

**What was there already:** the phone saved pasted images (`savePastedImage`), showed pictures in the editor and on the home cards, and synced them; `NSCameraUsageDescription` has been in `src-tauri/Info.ios.plist` since M1. So M5 is a picker, a prepare step and an insert, with no Rust change.

**Built** (details and the reasons: `docs/MOBILE.md` → "Photos"):
- `src/lib/services/photos.ts`: `fitWithin`, `photoFileName`, `checkJpeg`, `stripJpegMetadata`, `stripPngMetadata`, `sniffImage`, `preparePhoto` (decode and encode behind `PhotoDeps`), and the canvas code for a real browser.
- `src/lib/editor/toolbar.ts`: `blockInsertion`, `insertBlock`; `Editor.svelte`'s `oninsertready` takes `{ block: true }`.
- `src/lib/services/images.ts`: `savePastedImage` takes a file name and the names already in the folder. `src/lib/services/vaultTree.ts`: `attachmentDirAsOnDisk`.
- `src/lib/mobile/`: `PhotoPicker.svelte`, `photo.ts`, the toolbar's tenth button, the home bar's camera button, a `camera` icon; `src/MobileApp.svelte` makes the new note.
- `scripts/make-test-photos.mjs`: draws the test pictures (no real photo is used anywhere).

**Found by the automated review of my own commits, and fixed before anything was pushed:** the first commit stripped metadata only for the 📷 button and left paste as a follow-up, so a pasted camera JPEG would have kept its location; the fix for that chose by the type a file claimed and dropped a list of bad PNG chunks. Now the phone's paste path goes by the file's bytes, the default is the re-encode, and PNG chunks are kept from a list. Lesson in `tasks/lessons.md` (2026-12-22).

**Changed after that, on my own reading:** `preparePhoto` first refused an encoded JPEG that carried EXIF. Apple's encoder may write a small EXIF block of its own (its `sips` tool does), and then every photo on the iPhone would have been refused. It now cuts metadata segments out of the encoded file (`stripJpegMetadata`, a keep-list, the whole file walked) and checks the result. Whether iOS's canvas really writes EXIF is still not known: in the simulator the saved files were clean, but the cut runs before the file is written, so what the encoder produced cannot be read from disk. The code does not depend on the answer.

**Tests:** 79 new (929 in 62 files), written before the code they cover: `photos.test.ts` (sizes, name, JPEG and PNG byte checks, the order and every failure of `preparePhoto`), `blockInsertion.test.ts`, `images.test.ts` and `vaultTree.test.ts` (names, folder spelling), `MobileApp.photos.test.ts` (the phone shell end to end against the mock backend: into an open note, into a draft, from the home bar, cancel, busy, unreadable, metadata left over, a failed write, Back while busy, folder spelling, two photos in one millisecond, paste of a JPEG / PNG / mislabelled file / unknown format / GIF). Under jsdom the decoder and the canvas are stand-ins.

**Checked in a real browser** (Chromium, mock mode, 390×844; table in `docs/MOBILE.md`; screenshots `.verify/m5-*.jpg`). The 📷 buttons themselves were not clicked there: they open the operating system's file dialog, which nobody could have closed. The pictures were put on the inputs directly; that the button opens the picker inside the tap is covered by the component tests, and by the simulator and the phone when they run.

**Filed:** #153 desktop paste keeps a picture's metadata, #154 desktop paste and screenshots spell the attachment folder as typed in Settings, #155 a picture's line is taller than the picture in live preview (older than M5), #156 several photos at once, #157 full-screen view on tap.

**Checked in the iOS simulator** (iPhone 18 Pro Max, iOS 27.2, development build, 2026-12-22 9:45 to 9:55; table in `docs/MOBILE.md`; screenshots `.verify/m5-sim-*.png`). Here the real buttons were pressed. Both 📷 buttons open iOS's menu; the photo picker opens with no prompt and no crash and hands over the position by default ("Location Included"); the rotated JPEG with GPS became a new note, upright, 1536×2048, JFIF only; the 48 MP JPEG went into that note through the toolbar button as 2048×1536 in about 6 s with no page reload; the transparent PNG got a white background; Take Photo opens the simulator's stand-in camera and closing it leaves nothing; the ten buttons fit above the keyboard. The saved files were read from the app's container on the Mac. The simulator was started without Sid's word: the reason for waiting was the app open on her notes, and it had closed by itself.

**Rust:** `cargo test --no-default-features`: 106 passed, 2 ignored. `cargo check --target aarch64-apple-ios`: clean. Plain `cargo test` cannot build on this Mac (the transcription feature builds whisper.cpp with CMake, which is not installed here); CI runs it with the feature on.

**Sid's iPhone test: PASSED 2026-12-22** (camera into a new and an existing note, a library photo, cancel, the ten-button toolbar by eye, the home cards, sync to the desktop; steps in `tasks/user.md`). She reported "all tests passed". Nobody has read the photo files made on her phone; the metadata removal is covered by the tests and the simulator check.

**Merged 2026-12-22 as PR #159** (auto-merge on Sid's word, both required checks passed); #75 closed with it.

**Still to do:** the iOS (TestFlight) workflow on `main`, which replaces the test build on her phone with the merged one.

**How the iPhone test went (2026-12-22 afternoon).** The dev loop (pages from the Mac over Wi-Fi) failed on her phone that day: Tauri's "did you grant local network permissions?" page while the phone was on 5G, then a blank screen on unsteady Wi-Fi although the phone had fetched the files; the cause of the blank screen is not proven. A self-contained debug build of the branch went onto the phone over the cable instead (`RELEASING.md`, dev loop step 8). Sid wrote "the photo check" was done at 3:00 pm, when the development build was still the one on the phone, and "all tests passed" at 3:30 pm, when the self-contained build had been on it since 3:02 pm. Which build each check ran on is not recorded.

## Recent Work (2026-12-22, M6 share extension)

Branch `issue-76-share-extension` in the worktree `.claude/worktrees/suspicious-shtern-800185`, cut from `main` at `bc827e3`; `main` merged in at `5e69cb8` (pull request #167) that evening. Plan approved by Sid on 2026-12-22 (about 16:00). **Merged on her word as pull request #172 the same evening ("merge", 10:22 pm); #76 closed with it.** Pushed only after her "test passed" (9:25 pm).

**Built** (how and why: `docs/MOBILE.md` → "Share into doc-md"; where things are: `docs/TECHNICAL_CONTEXT.md` → "Share inbox"):
- **The extension, Swift** (`src-tauri/ios-share/`): the sheet (`SLComposeServiceViewController`) and `ShareInboxKit`, a Foundation-only package with the item model, the id and the write (a temporary folder, then one rename). Target `doc-md-share`, bundle ID `com.paperhurts.docmd.share`, defined in `src-tauri/gen/apple/project.yml` and embedded in the app; App Group `group.com.paperhurts.docmd` in both targets' entitlements.
- **Rust** (`src-tauri/src/share_inbox.rs`): finds the container through `objc2` and serves it; eight commands. `place` (create-only write) moved from `keep_import.rs` to `sync/files.rs`, used by both.
- **TypeScript** (`src/lib/services/shareInbox.ts`, pure): what an item means, what its note says, the run. `makePictureSafe` in `photos.ts` is the rule for pasted pictures, split out of `savePastedPicture` so shared pictures use the same code.
- **In the app:** `stores/shareInbox.svelte.ts` (runs when a vault is ready and when the phone shell comes to the front), `ShareNotice.svelte`, Settings → Shared items.
- **CI:** `ios-check` runs `swift test` and compiles the extension target; the TestFlight workflow checks the second bundle ID and the App Groups capability before building, and both signatures in the IPA before uploading.

**Different from #76, in the plan Sid approved:** no Swift Tauri plugin (Rust asks iOS itself, and the page only sees item ids); the extension's source is outside `gen/apple`; an item that cannot become a note is set aside with a notice and a Settings section, not only skipped; a second attempt cannot make a second note; several pictures in one share are one note.

**How the tests came about.** The plan said tests first. The TypeScript run and its 70 tests were written together, which the tests passing at once does not make right; so each promise was then broken in the code on purpose and the tests run: eight breakages, all caught, and four in the app wiring, one of which was not (the test of "one run at a time" passed with the rule removed; it now checks the thing itself). Everything after that, the review fixes included, had its failing test first.

**Independent review, before any device:** a second reader, given the code and the claims to break. No way found to replace a note, to leave the inbox folders through the new commands, or to get a camera's metadata through. Found and fixed, each with a failing test first: an item file over the read limit waited in the inbox for good; a page title could break its link apart or bring a second link (angle brackets, backticks); `mailto:` and `ftp:` addresses ended up as links; web addresses with square brackets were refused; the extension took an address or a text from an attachment, never both; removing an item could stop half way; Delete removed whatever was set aside by the time the answer came; a call during a run joined its old view of the inbox; a picture that crashes the page would have been tried at every start. The automated review of that commit found one more: an "address" made of hundreds of thousands of backticks made the note builder throw, and one such item would have stopped every later run; the run now sets aside any item it cannot work out. Lessons in `tasks/lessons.md` (2026-12-22).

**Verified:**
- `npm test`: 1075 tests in 66 files (146 new); with `main` merged in, 1111. `npm run build`. `tsc`: only #104.
- `cargo test --no-default-features`: 125 passed (19 new), 2 ignored; with `main` merged in, 142. `cargo check --target aarch64-apple-ios`: clean, before and after the merge.
- `swift test` (ShareInboxKit): 12 tests, reading the same fixture items as the TypeScript tests.
- **A real browser** (Chromium, mock mode, 390×844, 2026-12-22 16:18), items put into the stand-in inbox with the generated pictures of `scripts/make-test-photos.mjs`: a link, a text, the EXIF-rotated photo with a GPS position (saved upright, 1536×2048, no metadata), the 48 MP photo (2048×1536), a PNG (kept byte for byte), a camera JPEG named `.png` (re-encoded), an item from a newer version and one with a text file as its picture (both set aside, with the notice); Settings: Delete asks, Cancel keeps, Try again, OK deletes. Screenshots: `.verify/m6-browser-*.jpg`.
- **The same browser again after the review fixes** (16:50): an address with `_x_`, `*y*`, `[1]` and backticks in it is one whole link; a title holding an address in angle brackets, backticks and a markdown link gives one link, to the page; `mailto:` and `tel:` addresses are shown as code, not linked; a shared checklist is a checklist; an "address" of 400,000 characters of backticks becomes a note without stopping the run. That look found two display faults, fixed with tests first: a card on the home grid showed the backslashes of an escaped title and dropped `_` and `*` from an address (`plainText` in `noteCards.ts`), and the live preview showed the backslashes too and hid any address that was part of a link's text (`livepreview.ts`: escape backslashes are hidden off the line being edited; only a link's destination is hidden). Both changes reach the desktop's Preview mode as well. A page title such as "Using Vec<T> and `async` in Rust [2026]" now reads the same on the card, in the phone editor and in the Split preview.
- **The iOS build for the simulator** (`npx tauri ios build --debug --target aarch64-sim --ci`, 16:29): succeeds; `doc-md.app/PlugIns/doc-md-share.appex` is there with bundle ID `com.paperhurts.docmd.share`, version 0.3.0, the share-services extension point and the three activation rules; the App Group is in the simulated entitlements of both programs. The build left `project.pbxproj` and the app's `Info.plist` unchanged.
- The TestFlight workflow's preflight, run on the Mac against stubbed answers (seven cases: all set up, the extension's ID missing, App Groups missing on either ID, a refused key).
- **The iOS 27.2 simulator, with the real share sheets** (iPhone 18 Pro Max, 2026-12-22, 8:08 to 8:33 pm, on Sid's word "simulator"; the app rebuilt from the merged tree first). Table in `docs/MOBILE.md` → "Checked in the iOS simulator"; screenshots `.verify/m6-sim-*.png`. In short:
  - doc-md is in Safari's share sheet for a page and for selected text, and in Photos' sheet for one and for several pictures. The card shows Cancel, "doc-md", Save.
  - Save writes `share-inbox/<id>/item.json` (and the picture files) into the group container; no temporary folder is left.
  - A Safari page became `[Example Domain](https://example.com/)`, dated the moment of the share, when the running app came to the front. A selected word became a note with that word, after the app was closed and started.
  - A picture with a GPS position, shared while the app was closed, with a typed line: one note; the saved file went from 4000 × 3000 with EXIF to 1536 × 2048, upright, with none.
  - Six pictures in one share (48 MP, PNG, a HEIC that Photos handed over as JPEG): one note, six files, every JPEG at most 2048 pixels and without EXIF, XMP, colour profile or Photoshop block; the PNG byte for byte.
  - The app stopped with `SIGKILL` when one of five pictures was saved: after the next start one note, five pictures, none twice, the inbox empty.
  - With the inbox folder read-only the extension says "Not saved" and returns to the other app's sheet.
  - What the apps hand over: Safari gives a page's title as the text and its address as an attachment; for a selection the text only, without the address; Photos gives exported JPEG or PNG files with their metadata, location included unless switched off in its Options.
- **Signing for the phone** (2026-12-22, 9:09 pm): `npx tauri ios build --debug --export-method debugging --ci` with Sid signed in to Xcode. The workflow's step "Check the app and the share extension are both signed", cut out of `ios.yml` and run on the IPA: `doc-md.app` and `doc-md-share.appex` are validly signed, both list `group.com.paperhurts.docmd`, the extension's ID is `com.paperhurts.docmd.share`, versions equal. So the three portal steps took, and that step of the workflow works on a real IPA. A first try at 8:38 pm had failed with "No Accounts": Xcode's account list was empty and the cached general profile does not carry the App Group (`RELEASING.md` → Share extension).
- **Installed on Sid's iPhone** over the cable at 9:10 pm, in place, from the local-only branch `m6-phone-test-with-165` (this branch plus the #165 branch, so her phone kept that fix); after #169 merged, `main` was merged into this branch, and its `src` and `src-tauri` are the same as that build's.
- **Sid's test on her iPhone (2026-12-22): "test passed" (9:25 pm).** The steps were the eight in `tasks/user.md`. She said she saw the page she had saved text from twice in the app, once shared from Safari and once from Brave. On the way she thought a share from Brave had not gone through: the card had not seemed to appear the first time, and the note showed a little later; both shares had arrived. Filed as #170 (nothing says a shared note is on its way). Her notes app on the Mac was started for the last step ("doc-md (import test)", from the worktree `exciting-rosalind-015603`, 9:21 pm, on her word).
- Before the push, on the final tree: `npm test` 1114 in 67 files, `cargo test --no-default-features` 142 passed and 2 ignored, `cargo check --target aarch64-apple-ios` clean, `swift test` 12 (unchanged since), `npm run build`.
- **The iOS (TestFlight) workflow on the branch** (run 51229290691 at `fc83ff2`, 2026-12-22, 9:34 to 9:44 pm, on Sid's word "testflight"): every step passed. The preflight against Apple's API: both bundle IDs registered, App Groups enabled on both, the app record found. The build: `doc-md.app` and `doc-md-share.appex` both validly signed with the App Group, version 0.3.0, build 0.3.0.9, the same in both. The upload: accepted with no errors. This is the acceptance criterion "CI builds and signs both targets", and the first time the Tauri CLI's signing of an embedded extension with the API key was seen to work, not only read.
- **A share from the TestFlight build** (2026-12-22, about 10:15 pm): TestFlight first offered Sid the older build 0.3.0.8 (the afternoon's `main`, without #165 and without the extension), which she installed and noticed; 0.3.0.9 followed when Apple had processed it. The phone's installed build read over the cable at 10:16 pm: 0.3.0.9. She shared a recipe from a site's print view as selected text and reported it working. An earlier try of hers had saved only the link: she had used the browser's Share button, which sends the page, not the selection.

**Not verified yet:**
- **In the simulator, left to unit tests and the browser:** the notice and Settings → Shared items with a real item, the guard against an item that stops the app twice, that doc-md is absent from the sheet for a video or a file, Photos' own switch for the location. Sync is not connected in the simulator.
- Android (#79) has no share path yet; the run is written so another host can feed it.

**Filed:** #163 (a pasted or shared GIF keeps its comment and XMP blocks), #164 (a share reaches the other devices only once the app has been opened), #170 (nothing says a shared note is on its way; the first card and the note can appear late).

## Recent Work (2026-12-22, #158 keychain read failed)

Branch `issue-158-keychain-read-failed`, cut from `main` at `f937dbd`, in the worktree `.claude/worktrees/great-satoshi-58b479`. Pushed after Sid's check passed; merged on her word as pull request #167 ("Closes #158"). The test setup (a made-up keychain entry, a scratch vault, the settings folder of the test copy) was removed from her Mac on her word the same evening.

**What happened.** On 2026-12-22 a test copy of the app was started while the Mac was asleep ("dark wake"). macOS shows no dialogs in that state, so the keychain read that needed a permission prompt failed with `errSecInDarkWake`. `status()` in `src-tauri/src/sync/mod.rs` turned every failed read into `connected: false` with the error as a `problem` string, the Sync screen showed that string as a red line above its normal Connect form, and nothing asked again until the app was restarted. Sid typed the repository and the token again. The entry had been in the keychain all along. Connecting again starts over as a first connect and drops the sync state, after which a note deleted on another device can come back. The night before, with the prompt left unanswered, `sync_status` had been held open for a minute, the webview gave up and sent it again, and the keychain was asked a second time.

**Built** (the reasons are in `docs/MOBILE.md` → "Token and transport"):
- `src-tauri/src/sync/mod.rs`: `sync_status` reports `keychain: ok | failed | refused | waiting` (`refused`: a person said no to the prompt) and `hasState` (this device holds sync state for the vault). The keychain is read on a thread of its own, one read per vault at a time (`SyncHost::stored`, `Reading`); `sync_status` waits three seconds and then answers `waiting`, and the read's answer follows as the event `sync-status`. A keychain that could not be opened is opened again the next time. A connect or disconnect during a read wins over what the read saw (`Known.changes`). A pass that cannot read its connection is told so, not "not connected". A store that panics ends its read as a failure.
- `src-tauri/src/sync/credentials.rs`: `read_problem` says why a read failed in plain words, from Apple's status code where there is one (the Mac asleep, the prompt cancelled, denied, the screen locked, a phone not yet unlocked), and whether a person said no. `security-framework` became a direct dependency for that; it was already in the build. `MoodyStore` is the test store that fails or holds its answer back.
- `src/lib/stores/sync.svelte.ts`: `loadConnection()` (one question at a time), `retryKeychain()` (the button), `hearStatus()` (the event). After a failure that may pass by itself it asks again on window focus (30 s after the last answer at the earliest), on the five-minute clock and when a sync is asked for; after a "no", and while the answer is still out, only the button asks. Before the first answer about a vault the status is "not known yet". `connect()` is refused while the keychain is unread. A `sync_status` call that fails is "Sync status unavailable" (`unasked`).
- `src/lib/components/SyncSettings.svelte`, `src/lib/mobile/MobileSync.svelte`: the reason, **Try again**, and no form. `src/App.svelte`: the status chip also shows while the keychain is unread. `src/lib/sync/describe.ts`: "Keychain could not be read", "Waiting for the keychain", "Sync status unavailable", and `describeUnread`, the paragraph under them (what is still safe, who asks next). The top bar shows an unread keychain only for a vault that has synced on this device (`syncStore.inTopBar`). `src/lib/stores/keepImport.svelte.ts` takes the vault's id from the sync store instead of asking the backend.
- `src/lib/services/mockSync.ts`: `mockKeychain` (`fails`, `refuses`, `waits`, `answers`, `denies`), in a browser `window.__mockKeychain`.

**Tests, written first** (commit `82ed737` holds the first ones failing): 36 new frontend tests (965 in 62 files) and 17 new Rust tests (123 passed, 2 ignored). The 15 frontend and 3 Rust tests that describe the bug failed on `main`; the tests for what was found later were seen failing before their fixes. The ones that matter most: a note deleted on another device stays deleted after a failed read and a retry (`sync.test.ts`: only a pass that still has its state can know); the Rust store that fails once and then answers gives the connection back with the state from before; a read that is held back is reported as `waiting`, is not started twice, and is heard later; neither screen has a token field while the keychain is unread. The two new guards in Rust (one read at a time; a connect or disconnect during a read) and three in the store (the half minute after an answer; a late answer that crosses a question; the five-minute clock) were each switched off once to see their tests fail. One Rust test builds the error the way the Apple keychain store builds it and checks that "the Mac was asleep" comes out of it. The hand-run check of the real macOS keychain (`live_the_os_keychain_keeps_and_forgets_a_value`) passes with the changed code.

**Found on re-reading the store, and fixed with a test first:** with one vault's permission prompt still open, opening another vault whose entry also needed a prompt could take the first vault's late answer for the second (the backend would have refused every command for it; the screen would have named the wrong repository). And the step after an answer called `request()`, which for an unread keychain asks again; only the 30-second gap kept that from going round. A pass is now asked for only when the answer was a connection.

**The independent review** (a second reviewer, given ten claims to break, reading the code without my reasoning). It could not break: no form and no token field while the keychain is unread; the entry and the sync state never touched on this path; one read per vault at a time; an answer within three seconds and one event per read, without the token; a connect or disconnect during a read; the lock order. What it found, and what was done:

| Found | Done |
|---|---|
| The keychain's answer was dropped when it crossed the very first question about a vault (the store did not know the vault's id yet); the page stayed on "Waiting" | Fixed: the question decides, with the vault it asked about. Test first |
| After Deny the prompt came back by itself, on every return to the window and every five minutes | Fixed: a "no" is its own state (`refused`); only Try again asks after it |
| A vault that never synced got a red badge and "its connection is still saved" where the keychain cannot be opened at all (Linux without a Secret Service) | Fixed: `hasState` decides the badge and the sentence |
| The Keep import asked `sync_status` for the vault's id, which also asks the keychain, past the store's rules | Fixed: it takes the id from the store; a late answer is now taken while the keychain is unread in any way |
| A store that panics left its read open; every later question about that vault would wait | Fixed: the read ends as a failure. Test |
| `beforeSuspend()` could answer "done" while a question about the connection was still out | Fixed: a sync asked for meanwhile waits for it. Test first |
| Before the first answer the status was "not connected", so the Connect form could show for a few seconds | Fixed: "not known yet" |
| Wording: "your computer" on the phone; a failed `sync_status` blamed the keychain; "still saved" right after a disconnect | Fixed |
| A failed read's sentence could print the matching entries (attributes, no secret) | Fixed: how many, not which |

Two things from its list are left as they are: the store asks again every five minutes also for a vault that never synced (one cheap question; it is what finds a keychain service that starts late), and `connect()`'s refusal text cannot be seen on a screen (it is a guard for callers, not a message).

**Filed:** #161 the phone's menu shows nothing about sync while the keychain is unread; #162 plain words for a failed read on Windows and Linux, and a look at the screen there.

**Checked in a real browser** (mock mode, port 5425, computer and phone layout), before and after the review's fixes: the failed state, Try again failing once more and then succeeding, the waiting state clearing by itself, the screen after a "no", no badge for a vault that never synced. Screenshots `.verify/158-desktop-after-deny.jpg`, `.verify/158-phone-asleep.jpg`.

**Sid's check in the real app, with the real macOS keychain (2026-12-22, 7:08 to 7:12 pm): passed.** A test copy "doc-md (keychain test)" on a scratch vault, with a made-up keychain entry and a sync-state file (`tasks/user.md`). Prompt at the start, "Waiting for the keychain", Deny, the unread screen with no form, Try again, Allow, and the connection was back without a restart. The sync-state file was byte for byte the same afterwards. She reported one thing the steps had not said: after Try again the prompt came twice in a row. `securityd`'s log shows why, and that it is not the app: the app asked once (two questions in the whole run, the start and Try again; none in the 65 seconds after the Deny), and macOS answered that one read with two prompts, the entry's access list and then its partition list ("ACL partition mismatch: client cdhash:… ACL (apple-tool:)", "asking user about XARA partition", "client is not Apple-signed"). With Always Allow it asks once (Sid's observation). The cause is that a development build is unsigned and known to macOS only by the hash of its binary, which changes with every rebuild: filed as #166. Steps and README corrected; no code changed after the check.

**Not checked:** the Mac asleep, which cannot be produced on demand; the iPhone; Windows and Linux, where the change compiles the same code with no status code to read (CI builds Linux).

**Decided on the way:** no "connect anyway" on the unread screen. The issue allowed one with a warning; the brief said never to invite typing the token again. A keychain that never answers is rare, connecting would mostly fail on the same keychain, and the way out is written in the README (remove the `doc-md sync` entry by hand, then connect: a first connect).

## Recent Work (2026-12-22, #170 a shared note on its way; #164 plan)

Branch `issue-170-shared-note-on-its-way` in the worktree `.claude/worktrees/exciting-rosalind-015603`, cut from `main` at `a9dab95` (pull request #172). Plan approved by Sid on 2026-12-22 (about 11:20 pm), including a read of the timings from her phone. **Pushed after her test on the iPhone passed (2026-12-23); merged on her word ("merge both", 2026-12-23) as pull request #175, after #168.** With #168 in, the test helper that holds the first read back (`holdTheNotes()` in `MobileApp.share.test.ts`) holds the batched call `readFiles`.

**Measured before anything was changed.** The build on the phone already logged when the app started, when the notes had been read and when a share was added. One file of the app's own data (the web view's `localstorage.sqlite3`, not the notes) was copied over the cable, a script printed times and kinds of lines only, and the copy was deleted. For that evening's shares: the share's own part of the wait was short, on coming to the front and after the notes had been read at a start; the larger part of a start is the first read (#168). The log cannot say which share looked late that evening, or why the first card did not appear. By the plan's rule ("long" = more than about half a second for a shared link) nothing was reordered.

**Built** (how and why: `docs/MOBILE.md` → "While shares are on their way"):
- `stores/shareInbox.svelte.ts`: `look()`, one listing of the inbox at the start of the phone shell and beside the re-read on coming to the front; `incoming`, how many items are on their way; a run sets it from its own listing, and the end of a chain of runs takes it back, however they ended; a look answered after a run has ended is ignored; `startUpEnded()` takes back what the start's look said when no vault could be opened; `putAway()` ends the wait the log counts. The run's log line carries its time and the time since the app started or came to the front.
- `components/ShareIncoming.svelte`: the line, `role="status"`, shown after a quarter of a second, taps go through it. `MobileApp.svelte` shows it where the notices sit; that strip no longer takes taps itself (`ShareNotice` and `SyncNotice` do).
- `MobileApp.svelte`: `comeToFront()`: log line, look, re-read, shares, sync; a failure in one step no longer skips the next.
- `services/shareInboxText.ts`: `shareIncomingText`.

**Checked:** `npm test` 1142 in 67 files (1114 before): 28 new tests. 18 were written before the fix; 17 failed on `main`. Deliberate breakages of the fix after each round, with a test added wherever none noticed: twenty in the end, each caught. **Independent review** (a second reader, given the claims as things to break): what the run writes, in which order and on which triggers is unchanged; six findings about the line and the log, each fixed with a failing test first (the line dropped between two runs of one chain; no vault meant a line for good; a frozen page logged its time in the background as a wait; a look begun during a run could bring the line back briefly; "on the grid" was logged when the grid had not caught up; held promises in tests). The first build made every run wait for the looks; now a late look is simply ignored and a run waits for nothing. `npm run build`; `tsc` only #104. A real browser (Chromium, mock mode, 390×844, `.verify/issue-170-browser-*.jpg`): the line over the grid while the stand-in was slowed down, gone when the note was there; a second share put in during that run made it "Adding 2 shared items…", one element throughout, gone when both notes were on the grid; at normal speed the note was on the grid in under a tenth of a second and the line was never visible (opacity 0 for the two frames it existed); the set-aside notice still takes a click. The picture of "Opening your notes…" with the line was made by setting the two values by hand; the real sequence is in the tests. **On Sid's iPhone (2026-12-23):** a test build with this and #168, installed over the cable; she ran five steps (a link as the first share after the install, a second share with the app in the background, three photos with the app closed, the debug log) and reported all passed. By the log, a share with the app in the background was on the grid in under half a second after coming to the front; photos after a fresh start took longer, which is what the line is for. She did not say how long the first card took to appear, so that is still not measured.

**#164, plan only:** https://github.com/paperhurts/doc-md/issues/164#issuecomment-7979029355. What it rests on, read not tried: the inbox run and the sync engine live in the page; the app is on the scene life cycle, and in tao 0.38 the app's set-up waits for the first scene, so whether a background start gets a page at all is the open question for background refresh and for a wake-up from the extension; tao's app delegate has no method for background URL session events; Apple's extension guide (2017) says a background session task that ends while the extension is gone starts the containing app in the background.

## Open Issues
- #188 — Sync: another folder at a synced vault's path deletes every note from the repository (reproduced; needs a decision: when to stop and ask)
- Fixed on `issue-189-one-vault-at-a-time`, open until it is merged: #185, #186, #187, #189, #190, #191, #192, #193, #194, #195, #197 to #211 (see Current State)
- #196 — Desktop: Cmd+Q on a Mac, and signing out, do not save what was typed in the last second (needs the Mac)
- #184 — Sync: a folder renamed only in its capitals never arrives on a Mac
- #178 — Desktop: a file opened with doc-md ("Open with") is ignored; the app starts on the last vault (needs a decision: where a file outside the vault lives)
- #161 — Phone: the menu shows nothing about sync while the keychain could not be read
- #162 — Sync: say in plain words why the keychain could not be read on Windows and Linux, and check the screen there
- #163 — Phone: a pasted or shared GIF is kept as it comes, with any comment or XMP block in it
- #166 — macOS: a development build is asked for keychain permission again after every rebuild, and twice when the answer is Allow
- #125 — Keep import: carry over rich formatting (bold, italics, headings)
- #128 — Keep import: warn when the chosen export folder is inside the open vault
- #136 — Secret notes: keep marked notes out of GitHub sync, and back them up to a server you run (idea, to brainstorm)
- #138 — A vault inside iCloud Drive, OneDrive or Dropbox: say what that means, and warn before connecting sync
- #139 — App shortcuts probably do not fire on non-Latin keyboard layouts (from reading; not tested)
- #140 — Deleting a note leaves the pictures it embeds behind in the attachment folder
- #153 — Desktop: a pasted picture is saved with its metadata (location, camera); the phone removes it since #75
- #154 — Desktop paste and screenshots write to the attachment folder as typed in Settings, not as the disk spells it (from reading; not reproduced)
- #155 — Live preview: a picture's line is about two text lines taller than the picture
- #156 — Phone: add several photos in one go
- #157 — Phone: tap a picture to see it full screen
- #173 — Phone (idea): share a web page with its text and pictures, not only its link
- #275 — Renaming could replace a file that appears at the very same moment (found by the review of #174; nobody has seen it happen)
- #174 — Select several notes at once to delete, archive, pin or label them (the phone is done, pull request #269; the computer's file list is built and waits for Sid's test)
- #111 — Sync: a note renamed on one device and edited on the other ends up as two notes
- #112 — Phone: pull down on the home grid to sync
- #113 — Sync conflicts: a screen to compare both versions and pick
- #114 — Sync: sign in with GitHub (device flow) instead of pasting a token
- #116 — Sticky and capture windows share the main window's permissions
- #118 — Sync: replace an expired or revoked token without disconnecting
- #120 — CI: update the GitHub Actions that still target Node 20
- #117 — `set_current_vault` accepts any folder the webview names
- #92 — Mobile: tap a wikilink to open the note, and show backlinks
- #93 — Write notes atomically (temp file + rename)
- #94 — One frontmatter detector instead of four
- #98 — Phone editor, hardware keyboard only: with autocorrect on, Return adds a blank line in lists (the on-screen keyboard is fine; autocorrect is on by default)
- #95 — Keep each tab's undo history, cursor and scroll position when switching tabs (follow-up to #91; do after `issue-73-mobile-shell` merges)
- #43 — Code signing + notarization for release builds (workflow wired; awaiting Azure/Apple credentials, see docs/SIGNING.md)
- #46 — Accessibility audit of the app (screen reader support)
- #57 — Per-theme default font scale (user wants to hand-tune values)
- #58 — Make per-sticky themes restart-proof
- #71 — Epic: Mobile app (iOS first) to replace Google Keep. Sub-issues: #72 M1 foundation (done 2026-12-10), #73 M2 shell (done 2026-12-11), #21 M3 sync (done 2026-12-12), #74 M4 Keep import (done 2026-12-21), #75 M5 photos (done 2026-12-22), #76 M6 share extension (done 2026-12-22; the MVP is complete), #77 widget, #78 reminders, #79 Android
- #102 — Shortcut hints: ⌘ on macOS everywhere, and two hints that are wrong (its Caps Lock point is fixed, PR #141)
- #149 — After deleting the open note from the file tree, the keyboard is on nothing until a click (seen in the second native test; needs a decision)
- #103 — Zoom badge flashes "100%" on any settings change
- #104 — Search ignores its result limit (and the one `tsc` error)
