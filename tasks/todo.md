# Session scratchpad

## 2027-01-02: #188, sync asks before it deletes a large part of the notes

Plan approved by Sid 2027-01-02. Branch `issue-188-folder-replaced` from `main` at `5560ad3`. No Rust. Includes #292 (one line, same place).

**When it asks** (one pass, counted over the synced files that the repository still has; the final rules, after the reviews, are in `docs/MOBILE.md`):
- in a vault of fewer than 10 files: none of them is here with the text it had, and at least 2 are missing; or
- at least 5 are missing, and they are half or more; or
- more than 100 are missing.
- Once asked, it goes on asking while any of those is still missing, however few are left and also after a restart (a folder that is being copied back must not slip under the limit).
- Not counted: what was deleted in doc-md itself since the last sync (it has asked already, and they are in Recently deleted), what was moved or renamed (same text under a new name), what is left out (links, iCloud).
- Counted: what sync "lost sight of". Otherwise another folder with a `.git` in it gets no question.

**While it waits:** nothing is uploaded, downloaded or deleted. The passes go on looking, so if the right folder is back, sync carries on by itself.

**The answers** (each is good for one pass, the one that starts next):
- "Bring them back": forgets the record of every missing file, shown or not, and of every file here with another text. So nothing is deleted, and a note of the same name in the other folder becomes a conflict copy and replaces nothing. The shorter record is saved before the first file is written (#292).
- "Delete them everywhere": only for the files that were shown, after one more careful question. The rule is then applied to the rest.
- Files that are only here are uploaded by both. The card says how many; if there are some that it did not show, it asks again.

**On the screens:** a card in both Sync screens, what each button does under it; the strip with "Show" for as long as the question is open; the phone's menu row leads to the card. On a computer also: wrong drive or folder? Put the right one back, no need to choose. Disconnect is not offered: it would cost the right folder its token.

**Left out on purpose, goes into `docs/MOBILE.md`:** a loss below the limits still syncs as a deletion; a vault with a single note; a lost sync record; an older copy of the vault (#293, next).

- [x] 1. Read the sync core, the store, both screens
- [x] 2. Failing tests (`src/lib/sync/missing.test.ts`): another folder with 30 and with 2 notes, an emptied folder
- [x] 3. Design checked by five independent readers; their findings are in the rules above
- [x] 4. The sync core: count, stop, remember the question, both answers; #292
- [x] 5. The store: the question, the answer, deletes made in doc-md
- [x] 6. Words (`describe.ts`), both screens, the strip, the phone's menu
- [x] 7a. First independent review (four readers, each finding checked by another one; 110 rules undone): three ways to lose notes without a question, fixed with failing tests first: an emptied folder that is then deleted in doc-md, a delete from before the vault was connected, missing notes that another device renames while the question is open. Also: the list of deletes became a journal in order, renames and moves included
- [x] 7b. The automatic security check of the commits: with a folder in two spellings on GitHub, what was counted was not what was deleted. Fixed, failing test first
- [x] 7c. Second independent review, of the new rules only (about 153,000 random runs, the app side, 18 rules that no test missed): 39 findings. Most ways to lose a note had one cause, the journal knew names only. It knows each file's text now. All fixed or, where it costs only a question too many, written down in `docs/MOBILE.md`
- [x] 7d. Third independent check, of the reworked journal and rules: about 270,000 random runs with and without the fixes, the app side, and the rules undone. Found and fixed: a renamed note that another folder's file of the new name stood for, a file that was not shown as different, deletes forgotten when their folder could not be read, and the vault's id in the first seconds after a start. Older faults filed as #295 and #296
- [x] 8. Docs (README, CHANGELOG, MOBILE.md, PLAN, PROJECT_STATUS, `tasks/user.md`; also two stale lines there from 2026-12-26)
- [x] 9. The test with the real GitHub: Sid connected the test copy ("Connected"), the steps were run in it and passed; #297 filed on the way
- [x] 10. Pushed on Sid's word ("Push it"), pull request opened
- [ ] 11. Merge on her word; then clean up the test copy, its folders and its token on her word

## 2027-01-01: #196, ⌘Q and signing out save what was typed last (the Mac half)

Plan approved by Sid 2027-01-01. Branch `issue-196-save-before-quitting` from `main` at `7a36ef9`. Windows sign-out is a part of its own, for a session on the PC; #196 stays open for it.

- [x] 1. Measured in the real app, in a test copy with made-up notes: the word typed last was lost with a Quit from the Dock and with the signal of a sign-out, in a sticky note and with the window hidden too
- [x] 2. Failing tests for `QuitState`: macOS is answered once, yes or no
- [x] 3. The fix: `quit_mac.rs` (`applicationShouldTerminate:`), `quit.rs`, `lib.rs`, `Cargo.toml`
- [x] 4. The same runs again in the real app, and the harder ones (sticky note, hidden window, a note that cannot be saved, two quits, while starting, "signing out")
- [x] 5. Independent review: one real gap (a sign-out during the question of a ⌘Q never heard the "no"), seen in the real app and fixed; two moments in which a decision could be taken back, fixed, failing tests first; #288 and #289 filed
- [x] 6. Docs, `tasks/user.md`, the Windows steps on #196
- [x] Checked: 1,915 frontend and 269 Rust tests; no warnings for Windows or the iPhone; seven rules undone one by one: six caught, the seventh was not needed and is gone
- [x] Sid's test, in the test copy with made-up notes ("Test passed", 2027-01-01), the two buttons of the question included; pushed and opened as a pull request on her word
- [x] Merged on her word as pull request #290 (2027-01-02); the test copy and its made-up notes deleted on her word. #196 stays open for signing out of Windows

## 2026-12-26: #174, part 2: select several files on the computer, with Recently deleted

Plan approved by Sid 2026-12-26. Her choices that day: the computer also keeps notes that were deleted on another device, as the phone does; Recently deleted opens from Commands and from a line at the bottom of the file list. Branch `issue-174-select-files-on-the-computer` from `main` at `e31087c`; baseline `npm test` 1812 in 86 files.

- [x] 1. Backend (`deleted.rs`): folders and other files, another drive (copy, compare, then remove), the clean-up when the notes have been opened (also #93's leftover temporary files)
- [x] 2. Page side: `tauri.ts`, `mock.ts`, `types` (`mockSync.ts` needed nothing)
- [x] 3. Store: `deleteNotes` for folders, `deleteForGood`, `moveEntries`, sync's deletes kept on a computer too
- [x] 4. Selecting: `treeSelection.ts` (rules), `fileTree.svelte.ts` (what is open, what is selected)
- [x] 5. Screens: `RecentlyDeleted.svelte`, `MoveDialog.svelte`, the menu, the notice, the line in the file list, the command
- [x] 6. Independent review: no way found to lose a file; eight smaller faults, all fixed, failing tests first (`docs/MOBILE.md` → "The computer's file list")
- [x] 7. Docs, `tasks/user.md`, comments on #174 and #93; one older gap filed as #275
- [x] Checked: `npm test` 1902 in 90 files, `cargo test` 265, 48 of them also on two real drives (APFS and ExFAT, both ways); `npm run check` without errors, the iPhone build passes its check; sync with the fake GitHub; 84 deliberate breakages; the browser with real clicks
- [x] Found while trying it: Esc did nothing after "Put back", and "Delete" was red on red in the Hot Dog Stand theme. Fixed
- [x] The test on the Mac, by me on Sid's word ("Can you screen test?", 2026-12-26), in a packaged copy: all steps passed; three small faults found, fixed (failing tests first) and tried again there (#276 and two in this branch)
- [x] `main` merged in (pull request #278, the downloads page): conflicts only in the docs, both sides kept; `npm test` 1908 in 91 files after it
- [x] Pushed and opened as a pull request on Sid's word ("yes, push it and open the PR", 2026-12-26)
- [ ] Sid's look, if she wants one
- [x] The Windows pass (2026-12-28, a session on Sid's PC, result on the pull request): all passed but two things
- [x] Fixed, failing tests first: a folder with a file in use on another drive was offered to be deleted for good (`did_not_move`), and a test that held its own file open. `cargo test` 265, the 48 tests of Recently deleted also across two drives, both ways
- [x] Repeated on Windows at `84dd405`: that case, `cargo test`, and all of it on a FAT32 stick too. All passed. Filed there: #280 (the window freezes while the drive with the notes is busy at the start), older than this
- [x] Merged on her word as pull request #279 (2026-12-28); #174 and #276 are closed

## 2026-12-26: #273, the Labels sheet shows matching labels while you type

Asked for by Sid during her test of #174. Branch `issue-273-labels-match-while-typing`, made from `issue-174-select-several` (the sheet for several notes is only there), so that the build under test stays as it is.

- [x] Failing tests first (rules in `selection.test.ts`, the sheet in `MobileApp.select.test.ts`), then the change
- [x] Found while trying it: the keyboard's done key would have made a label of the half word typed to find one. Fixed, failing test first
- [x] Browser at phone size with real clicks and keys
- [x] 17 deliberate breakages of the new rules: 15 caught, 2 not (the order, the `#tag` rows at the bottom); the tests made stronger, then all caught
- [x] iOS simulator with the made-up notes: the sheet ends at the keyboard, `tes` leaves only `testing`, the ✓ key makes no label, one tap on a match with the keyboard up ticks it. Found: autocorrect was on in the box; switched off, failing test first (that last change is tested, not seen in the simulator)
- [x] `npm test` 1812 in 86 files, `npm run check` without errors
- [x] Pushed, and TestFlight build 0.3.0.14 started from this branch, on her word ("yes, push it and start testflight", 2026-12-26). It is 0.3.0.13 plus this
- [x] Her test (`tasks/user.md`): "all tests passed" (2026-12-26, TestFlight 0.3.0.14)
- [x] Pull request #269 (#174) merged first, on her word ("merge it", 2026-12-26); `main` merged in here, no conflict
- [x] Pull request #274, merged on her word ("Yes", 2026-12-26)

## 2026-12-24: #174, select several notes, part 1 (the phone). DONE, merged as pull request #269 (2026-12-26)

Plan approved by Sid 2026-12-24. Her choices: press and hold selects; Recently deleted + Undo; the phone first, the computer as a second pull request. Branch from `main` at `d7ad684`; baseline `npm test` 1151 in 68 files, `cargo test` 149.

- [x] 0. Branch; her choices as a comment on #174; a comment on #140 (pictures it deletes must go to Recently deleted too)
- [x] 1. Backend `src-tauri/src/deleted.rs`; `cargo check` for the iPhone passes. Code and tests were written together, not tests first
- [x] 2. Page side: wrappers, the mock, the words. Tests first
- [x] 3. Store: `deleteNotes`, `restoreNotes`, `editNotes`. Tests first
- [x] 4. Selecting: `selection.ts`, the bars, the labels sheet for many notes. Tests first
- [x] 5. Undo, the Recently deleted screen, the 30 days. Tests first, the small store behind them written with its tests
- [x] Sync tests: three deletes are one commit; Undo before a pass sends nothing; Undo after it brings the notes back; an edit on another device wins over the delete
- [x] 30 deliberate breakages: 27 caught, 3 not; the three tests made stronger, then all 30 caught
- [x] Browser at phone size, dark and light: nothing moves when selecting starts, each action, the list, 3,000 made-up notes. Found: small red "Delete" letters are hard to read in the light themes; fixed
- [x] Found on the way: the live preview tests failed now and then on a busy machine (a 20 ms parse limit); the test helper is fixed
- [x] 6. Independent review: moving out and back is sound; one real loss (a note put back after a sync that was cut short was deleted for good by the next one), and smaller findings. Fixed, failing tests first
- [x] 15 more deliberate breakages, of the fixes: 13 caught, 2 not; a test added for each, then all caught
- [x] 6b. The same reviewer's second look, at the fixes: the losses are closed, two gaps left in how put-back notes are settled with sync; odd label lists; saves on the phone in one step (#93, the phone's part). Fixed, failing tests first; 9 more breakages (7 caught, 2 not, tests added, then all caught)
- [x] Older bug found on the way, own issue: #184 (a folder renamed only in its capitals never arrives on a Mac)
- [x] Sid's decision: notes deleted on another device go to the phone's Recently deleted too ("yes for recently deleted", 2026-12-24). Built, tests first; 5 breakages of it on the page side and 2 in the backend, all caught
- [x] iOS simulator with 3,000 made-up notes: quick scroll, hold, Select all in a search (300 of them), Delete, Undo, delete again, app closed and reopened, Put back: every note back with the same text and date. Killed in the middle of pinning 300: no note damaged. Found: a hold opened the note when the page was busy; fixed, failing test first, 3 breakages caught
- [x] Not tried in the simulator, which is not connected to sync: a delete that arrives from another device. Step 8 of Sid's test, passed
- [x] The reviewer's third look, at these two changes: a deleted note was not kept when another note said the same (every note that is only a title); on a busy page a tap or a scroll could count as a hold. Fixed, failing tests first; 7 more breakages: 5 caught, 2 not; a test added for each, then all caught
- [x] 7. Docs; the hand-over in `tasks/user.md`
- [x] `main` merged in (#181); `npm test` 1284 in 73 files
- [x] Pushed, and TestFlight build 0.3.0.11 started, on her word ("yes, push it and start testflight", 2026-12-24)
- [x] Sid's test on her iPhone (`tasks/user.md`): "174 passed" (2026-12-24, TestFlight 0.3.0.11)
- [x] Found by Sid in step 2 of that test: a new note with only a title is thrown away (#213, older than #174). Fixed by pull request #260, which is merged in here
- [x] `main` merged in again (#183, Disconnect stops a running sync): both sides kept in `runOnePass`; `npm test` 1299 in 73 files
- [x] `main` merged in once more, with pull request #260 (the Windows stack), which had rewritten the same saving and deleting code. `editNotes` saves only over the text last seen, `deleteNotes` keeps a new note with only a title (#213) and lets a new note leave the screen at once (#255), a kept synced delete holds the same lock as one that is not kept. Tests first for each; one of #260's own tests failed on the way (#255) and showed the gap
- [x] Independent review of that merge: seven findings, one of which could lose a new note without a word. All fixed, failing tests first (`docs/MOBILE.md`, "A review of the merge with #260"); `npm test` 1745 in 86 files, `cargo test` 233
- [x] 44 deliberate breakages of the merged and the fixed places: 36 on the page side (7 not caught at first, one of them only because the run had left out its test file), 8 in the backend (1 is only caught where capitals tell names apart: an iPhone, the Linux of the GitHub checks, a disk image made for it here). Tests added, then all caught
- [x] The iOS simulator, by the steps of the short repeat, on 2026-12-24 with the 3,000 made-up notes (`docs/MOBILE.md`, "In the simulator after that merge"). Seen there: cards that match a search equally well change places after a label change (#268, only looks)
- [x] Pull request #269 (2026-12-24)
- [x] `main` merged in again with pull request #267 (conflicts in documents only). Its rules meet this branch's at one place, the sync pass that has nothing to do: read, and four deliberate breakages there, all caught; `npm test` 1753 in 86 files. Build 0.3.0.12 does not have #267; on the phone it changes a line in Settings and a rare leftover of the older version (#262), so the short repeat holds without a new build
- [x] `main` merged in again with pull request #272 (2026-12-26; conflicts in documents only, the share code and this branch do not touch): `npm test` 1799 in 86 files. Build 0.3.0.12 does not have #271 either: its test needs one more build
- [x] The short repeat in `tasks/user.md` with everything merged in: passed ("all tests passed, merge it", 2026-12-26, build 0.3.0.14). Merged on her word
- [x] TestFlight build 0.3.0.12 started from `bcef5f0`, with the merge in it, now that the review, the deliberate breakages and the simulator are through; her word: "i want it when ready" (2026-12-24)
- [x] TestFlight build 0.3.0.13 started, with #267 and #272 in it too, so that the short repeat and the test of #271 go together; her word: "Yes" (2026-12-26)
- [ ] Part 2: the computer (file list, folders, moving, Recently deleted from the palette)

## 2026-12-23: #164, the share card says when a share syncs. DONE: passed on Sid's iPhone (TestFlight 0.3.0.10), merges on her word ("automerge after ci") as pull request #177

Sid chose option A of the options on #164 ("A.", 2026-12-23, 5:59 pm): the card says "Syncs when you open doc-md", nothing else changes. Branch from `main` at `01563f6`.

- [x] Decision recorded on #164; the options not chosen stay there with their costs
- [x] First try, the sheet's own row under the text box (`configurationItems`): cut in half without the keyboard, out of sight with it (iOS 27.2 simulator). Dropped
- [x] Second try, `navigationItem.titleView`: the sheet ignores it. The bar shows an item of the sheet's own
- [x] As built: a two-line title on the item the bar shows, set where "Post" becomes "Save" (`nameTheBar`)
- [x] iOS 27.2 simulator, Safari's real share sheet: the line is there with the keyboard, without it, and in dark mode; Save writes one whole item. Test share removed, simulator shut down
- [x] No automated test: the card is drawn by iOS and this repository has no way to test it. `swift test` 12, `npm test` 1151 in 68 files (neither covers the line)
- [ ] Not checked: a narrow phone (the line is set to shrink to 70 % before it is cut off), and VoiceOver
- [x] Docs: `README.md`, `CHANGELOG.md`, `docs/MOBILE.md`, `PLAN.md` (40a), `PROJECT_STATUS.md`, `tasks/user.md`
- [x] Branch pushed and TestFlight build 0.3.0.10 uploaded on her word (2026-12-23, 8:32 pm)
- [x] Sid's look: "164 passed" (2026-12-23, 11:16 pm). The opening time she read out from the same build: 473 ms (reading 464), one start; the first release-build number for #168, noted there and in the docs
- [x] Pull request #177 ("Closes #164"), set to merge once CI has passed, on her word

## 2026-12-22 (late): #170, a shared note on its way; #164, plan only. DONE: Sid's iPhone test passed, merged on her word ("merge both", 2026-12-23) as pull request #175 (2026-12-23)

Plan approved by Sid 2026-12-22 (about 11:20 pm), with the read of her phone's timings. Branch `issue-170-shared-note-on-its-way` from `main` at `a9dab95`; baseline `npm test`: 1114 in 67 files. Worktree `.claude/worktrees/exciting-rosalind-015603`.

- [x] 0. Read `PROJECT_STATUS.md`, `tasks/lessons.md`, the open issues, the M6 hand-over note; branch; "being worked on" comment on #170
- [x] #164, plan only: options, costs, risks and a recommendation as a comment on the issue. No code
- [x] 1. Timings of that evening's shares from the phone's debug log (times only, the copy deleted): the share's own part of the wait is short; the first read of the notes is the larger part of a start (#168). Nothing reordered
- [x] 2. Tests first: 18 tests, 17 failed on `main`
- [x] 3. The fix: `look()` and `incoming` in the store, `ShareIncoming.svelte`, `comeToFront()` in `MobileApp.svelte`, the times in the debug log
- [x] 3b. Twelve deliberate breakages: ten caught, two not; a test added for each (three new tests)
- [x] 3c. Re-read of the finished change: a run waited only for the latest look. Two tests (failing first), the fix, two more breakages (caught)
- [x] 5. The slow first card: nothing of ours to make lighter (read from the extension's code); one sentence in the README
- [x] 3d. Independent review before the phone test: nothing about what the run writes; six findings about the line and the log, each fixed with a failing test first (commit 3). Twenty breakages, all caught
- [x] 6. `npm test` 1142 in 67 files, `npm run build`, `tsc` only #104; a real browser in mock mode at 390×844 (`.verify/issue-170-browser-*.jpg`)
- [x] Docs: README, `docs/MOBILE.md`, `docs/TECHNICAL_CONTEXT.md`, `RELEASING.md`, `CHANGELOG.md`, `PLAN.md` (40a, 40b), `PROJECT_STATUS.md`, `tasks/user.md`
- [x] 7. On Sid's word "phone" (2026-12-23, 4:45 pm): one build holding this and #168, from the local-only branch `local-only/phone-test-170-with-168` (never pushed); signed, app and share extension, for the App Group; installed in place at 4:48 pm. Her five steps: "All tests passed"
- [x] Sid's OK for what the docs say about the times from her phone, in words and without numbers: "It's okay for public docs to say that"
- [x] 8a. Pushed, pull request opened ("Closes #170")
- [x] 8b. #168 merged in, `holdTheNotes()` in `src/MobileApp.share.test.ts` holds `mockBackend.readFiles`, checks again; merged on her word ("merge both, auto merge post ci")
- [ ] After the next TestFlight build: one share from the TestFlight build, and the two times from its debug log (a debug build is slower)

## 2026-12-22: #168, the wait on "Opening your notes…". DONE: Sid's check passed, merged on her word ("merge both", 2026-12-23) as pull request #176 (2026-12-23)

Plan approved by Sid 2026-12-22 (about 11:05 pm). Branch cut from `main` at `a9dab95`; baseline `npm test`: 1114 tests in 67 files; `cargo test --no-default-features`: 142 passed, 2 ignored.

- [x] Measured before, from Sid's phone's debug log: 1003, 838, 814, 768, 1166, 788 ms for the first index build (recorded on #168, times only)
- [x] Tests first (commit `52238af`): 7 page tests fail on `main`; the backend tests do not compile there
- [x] Backend: `read_files` + `read_many` (`commands/files.rs`), `resolve_within` and `VaultState::vault_root` (`commands/vault.rs`), registered in `lib.rs`
- [x] Page: `readFiles` (`tauri.ts`, `mock.ts`), `FileRead` (`types/index.ts`); `LinkIndex` reads in batches of 200 (`READ_BATCH`) for `indexVault` and `syncWithTree`
- [x] Found while writing it, test first: with batches, a note saved while a batch is on its way could get its older text put back into the index; both paths now keep the newer text (two tests, checked to fail without the guard)
- [x] The log line: `[vault] indexed: … in N ms (reading R ms)`
- [x] `npm test`: 1123 in 68 files (one existing test, `vault.session.test.ts`, followed the new way of reading); `tsc` only the old #104 error; `cargo test --no-default-features`: 149 passed, 2 ignored; `cargo check --target aarch64-apple-ios` clean
- [x] Browser, mock mode: phone size (Pinned, Others, chips, search narrows the grid), desktop size (tree, backlinks); no console errors
- [x] iOS simulator with its made-up notes (2026-12-22, 11:43 pm): the three notes show with their text and pictures, so the new call works through the real backend. The first load took about two minutes on a white screen while the Mac was heavily loaded
- [x] Seen there and not explained: two taps on the menu button opened no drawer. In a browser at phone size on the same code the menu, Settings and the debug log open, and this branch does not touch the menu; it may have been the load. On Sid's phone she reached the debug log through the menu and reported no trouble, so nothing further is planned
- [x] Browser (2026-12-23): Settings → Debug log shows the new line with both numbers
- [x] Docs: `CHANGELOG.md`, `docs/MOBILE.md`, `docs/TECHNICAL_CONTEXT.md`, `PLAN.md` (36d, 45), `PROJECT_STATUS.md`, `tasks/user.md`
- [x] Filed on Sid's word while this ran: #174 (select several notes at once to delete, archive, pin or label them)
- [x] Sid's check on the phone (2026-12-23, 4:51 to 4:57 pm): "All tests passed I believe". One build held #168 and #170 (local-only branch `local-only/phone-test-170-with-168`, made by the #170 session; #168's code in it is the same as here). Times: 458 ms (reading 453) and 430 ms (reading 423); before, seven starts between 665 and 1166 ms
- [x] Corrected on #168: the round trips were about half of the wait, not "almost all" of it
- [x] Pushed; pull request opened ("Closes #168")
- [x] Merged on her word as pull request #176; #170 followed
- [ ] After the next TestFlight build: read the time of a release build from the debug log
- Not done, on purpose: keeping the cards' data between starts (option 3 in #168). Only if the time after (a little under half a second) still bothers Sid

## 2026-12-22: M6, share into doc-md from other iPhone apps (#76). DONE: merged on Sid's word as pull request #172 (10:22 pm)

Plan approved by Sid 2026-12-22 (about 16:00). Branch cut from `main` at `bc827e3`; baseline `npm test`: 929 tests in 62 files. Worktree `.claude/worktrees/suspicious-shtern-800185`.

`main` merged in at `5e69cb8` (pull request #167, the #158 keychain fix) on 2026-12-22, 7:50 pm: conflicts only in the docs and one comment in `Cargo.toml`, both sides kept. On the merged tree: `npm test` 1111 in 66 files; `npm run build`; `tsc` only #104; `cargo test --no-default-features` 142 passed, 2 ignored; `cargo check --target aarch64-apple-ios` clean. The simulator app from 16:45 is older than all of this: rebuild it before step 5.

- [x] 0. Branch, comment on #76, hand-over note, Rust cache seeded from the main checkout (read only)
- [x] 1. TypeScript core: fixtures, parse, note text, drain (`src/lib/services/shareInbox.ts`). 70 tests, written with the code, not before it; each promise then checked by breaking the code (8 breakages, all caught). `makePictureSafe` split out of `savePastedPicture`
- [x] 2. Rust inbox (`src-tauri/src/share_inbox.rs`), 15 tests; `place` moved to `sync/files.rs`. `cargo test --no-default-features`: 121 passed, 2 ignored; `cargo check --target aarch64-apple-ios`: clean
- [x] 3. App wiring: store, start and foreground triggers, notice, Settings rows. `npm test`: 1028 in 65 files. Checked in a real browser (Chromium, mock mode, 390×844) with the generated pictures: link, text, EXIF-rotated photo with GPS (upright, 1536×2048, clean), 48 MP (2048×1536), PNG kept, a JPEG named `.png` re-encoded, two items set aside with the notice; Settings: Delete asks, Try again, OK. Screenshots `.verify/m6-browser-*.jpg`
- [x] 4. Swift package `ShareInboxKit` (`swift test`: 12); extension target `doc-md-share` in `project.yml`; `xcodegen generate` (the project diff is additions only); `shareExtensionProject.test.ts`; CI: `swift test` and an extension compile in `ios-check`, signing checks in `ios.yml` (run only against stubbed answers so far)
- [x] 5. Go / no-go in the iOS 27.2 simulator (2026-12-22, on Sid's word at 7:53 pm): the rebuilt app starts with the extension inside it, doc-md is in Safari's share sheet, Save puts an item into the group container
- [x] 6. Simulator pass with the real share sheets (8:08 to 8:33 pm): Safari link, selected text, one picture with a GPS position shared while the app was closed, six pictures in one share, the app stopped mid-way (one note, nothing twice), "Not saved". Table in `docs/MOBILE.md`; screenshots `.verify/m6-sim-*.png`. Simulator shut down again, the coordinator told
- [x] Independent review before the phone test: no way found to replace a note, leave the inbox or get metadata through; nine other findings fixed with failing tests first (commit `1974144`), one more from the automated review of that commit (`9eadf99`). `npm test` 1070, `cargo test --no-default-features` 125, `swift test` 12. Filed #163, #164
- [x] 7a. Sid: three steps in Apple's developer portal (8:07 pm) and the sign-in to Xcode (9:03 pm; a first build at 8:38 pm had stopped with "No Accounts"). Both took: the device build of 9:09 pm is signed, app and extension, with the App Group (the workflow's own check, run on the IPA)
- [x] 7b. `main` at `6d89a1e` merged in (pull request #169, the #165 fix, merged on Sid's word at 9:07 pm). `npm test` 1114 in 67 files. The phone build was made from the local-only branch `m6-phone-test-with-165` (this branch plus the #165 branch), whose `src` and `src-tauri` are the same as this branch after the merge
- [x] 7c. Installed on Sid's iPhone over the cable, in place (9:10 pm, on her word "phone"); not opened by me
- [x] 7d. Sid's test on her iPhone (`tasks/user.md`, eight steps): "test passed" (9:25 pm). Shares from Safari and Brave arrived; the first card and one note showed late, which is #170 (filed)
- [x] 8. On "test passed": `cargo test --no-default-features` 142, iOS check clean, `npm test` 1114; pushed, pull request #172 opened. `main` merged in once more after that (pull request #171, one lesson; a conflict in `tasks/lessons.md` only)
- [x] 9. On her word ("testflight", 9:33 pm): the iOS (TestFlight) workflow on the branch, run 51229290691 at `fc83ff2`: passed at 9:44 pm. Preflight against Apple's API, both signatures with the App Group, upload accepted; build 0.3.0.9
- [x] 9b. Sid: shares from the TestFlight build 0.3.0.9 on her phone work (about 10:15 pm; she first got the older 0.3.0.8 from TestFlight and noticed #165 missing). Her print-to-PDF idea is a comment on #173
- [x] 10. Merged on her word ("merge", 10:22 pm) as pull request #172; #76 closes with it; follow-ups filed: #163, #164, #170, #173
- [ ] Left on the Mac, each on her word: the local-only branch `m6-phone-test-with-165`; the simulator's test notes
- [x] Docs as of the build: README, `docs/MOBILE.md`, `docs/TECHNICAL_CONTEXT.md`, `RELEASING.md`, `PLAN.md` item 40, `PROJECT_STATUS.md`, `CHANGELOG.md`, `tasks/lessons.md` (the "check the Mac is awake" lesson came with `main` in the end, pull request #171), `tasks/user.md`
- [x] Docs after the simulator: what the sheet looks like, what Safari and Photos hand over, the table in `docs/MOBILE.md`
- [x] Docs again after the phone test, the TestFlight run and the merge

## 2026-12-22: #165, bare cards on the phone's home grid on opening. DONE: Sid's look passed, merged on her word as pull request #169 (9:07 pm), #165 closed

Reported by Sid from the TestFlight build of `main` (after #159). Cause: the grid drew cards from the file tree before the index had read the notes.

- [x] Issue #165 filed (no note names in it)
- [x] Failing test first: `src/MobileApp.loading.test.ts` (file reads held back; 8 bare cards before the fix)
- [x] Fix: `vaultStore.indexed`; `MobileHome` draws no cards and says "Opening your notes…" until it is set. Set after a failed index build too
- [x] The index time is logged (`[vault] indexed: … in N ms`), so the phone's debug log shows how long the wait is
- [x] `npm test`: 932 in 63 files; `tsc` only the old #104 error; no `svelte-check` error in the changed files; browser, mock mode, 390×844: Pinned, Others, chips, no "Empty note" card
- [x] `main` at `5e69cb8` (pull request #167, #158) merged into the branch before the phone build; conflicts only in `CHANGELOG.md`, `PROJECT_STATUS.md`, `tasks/todo.md`, `tasks/user.md`, both sides kept; `npm test`: 968 in 63 files
- [x] Phone build of that merge made and installed over the cable (2026-12-22, 7:47 pm; `tauri ios build --debug --export-method debugging --ci`, 62 s). Checked before installing: the bundle holds the "Opening your notes…" text and the #158 keychain text, the app binary embeds that bundle, the phone is in the provisioning profile. Not launched by me
- [x] Sid's look at it on the phone: "165 passed" (7:48 pm)
- [x] Follow-up filed: #168 (measure the first read on the phone; make it faster if it is long). #165's text reworded so that it says nothing about the size of Sid's notes folder
- [x] Docs: `README.md` (On the phone → Home), `PLAN.md` (36c), `PROJECT_STATUS.md`, `CHANGELOG.md`, `docs/MOBILE.md`, `tasks/user.md`
- [x] Pushed as two commits on top of `main` (the test, then the fix and docs; the local commits were rebuilt before the push so that no wording about the size of Sid's notes folder is in the history); pull request opened ("Closes #165")
- [x] Merged on her word ("i mean go ahead and merge so we can do the phone thing", 9:05 pm, given in the M6 session) as pull request #169 at 9:07 pm
- [ ] A TestFlight run on `main` if she wants it on the phone without the Mac
- Not done, on purpose: making the first read faster (the index reads one note per call, one after the other). That is #168; measure first: the debug log now has the number

## 2026-12-22: #158, a keychain read that fails once shows the empty Connect form. DONE, merged as pull request #167 (branch `issue-158-keychain-read-failed`)

Branch cut from `main` at `f937dbd`; baseline `npm test`: 929 tests in 62 files. Worktree `.claude/worktrees/great-satoshi-58b479`.

**Plan.** The backend answers one of four things about a vault's connection, and the page stops treating three of them as "not connected":

| Answer | `connected` | `keychain` | What the Sync screen shows |
|---|---|---|---|
| Connected | true | `ok` | Status, Sync now, Disconnect (as before) |
| No saved connection | false | `ok` | The Connect form (as before) |
| The keychain could not be read | false | `failed` | The reason in plain words and **Try again**. No form, no token field |
| The keychain has not answered yet (a permission prompt is open) | false | `waiting` | "Waiting for the keychain" and **Try again**. No form |

- [x] 1. Failing tests first (commit `82ed737`): 15 frontend tests and 3 Rust tests that fail on `main`
- [x] 2. Rust: `credentials.rs` says why a read failed in plain words (dark wake, prompt cancelled, denied, locked screen, phone not yet unlocked); `mod.rs` reads the keychain on a thread of its own, one read per vault at a time, `sync_status` waits three seconds at most and answers `waiting`, the late answer goes to the page as the event `sync-status`; an open that failed is tried again; a connect or disconnect during a read wins over what the read saw
- [x] 3. Page: `keychain` in the status; the store asks again on window focus (30 s after the last answer at the earliest), on the 5-minute clock, when a sync is asked for (the phone app being shown), and on **Try again**; nothing asks by itself while the answer is still out; `connect()` is refused while the keychain is unread; a status call that fails is "could not be read", not "not connected"
- [x] 4. Screens: desktop `SyncSettings.svelte`, phone `MobileSync.svelte`, the status chip in `App.svelte`; mock keychain for tests and the browser (`window.__mockKeychain`)
- [x] 5. `npm test` (965 in 62 files), `npm run build`, `cargo test --no-default-features` (123 passed, 2 ignored), `cargo check --target aarch64-apple-ios`; both screens in a real browser (mock mode, port 5425); the two new guards in Rust and three in the store checked by breaking each one (the tests fail without them)
- [x] Found on re-reading the store, fixed with a test first: a late answer for the vault that was open before could be taken for the one open now; the follow-up after an answer leaned on the 30-second gap to not go round in a loop
- [x] Filed: #161 (the phone's menu shows nothing while the keychain is unread), #162 (plain words and a look at the screen on Windows and Linux)
- [x] 6. Docs: `README.md`, `docs/MOBILE.md`, `docs/TECHNICAL_CONTEXT.md`, `PLAN.md`, `PROJECT_STATUS.md`, `CHANGELOG.md`, `tasks/lessons.md`; Sid's steps in `tasks/user.md`
- [x] Independent review of the change: nine findings, seven fixed with tests, two answered (table in `PROJECT_STATUS.md` → "Recent Work (2026-12-22, #158 keychain read failed)"). The biggest: a "no" to the prompt is now its own state and is not asked again unasked; an answer that crossed the first question about a vault was lost; a vault that never synced got a red badge where there is no keychain
- [x] Test copy "doc-md (keychain test)" prepared: scratch vault, settings folder with a sync-state file, a made-up keychain entry; start command run from the worktree, the last time on the final code at 4:42 pm (it failed the very first time: Vite refuses a second dev server for one project, and my browser preview on 5425 was still up)
- [x] 7. Sid's check in the real app with the real keychain (`tasks/user.md`, top): passed 2026-12-22, 7:12 pm. Her note: the prompt came twice after Try again. `securityd`'s log: one read by the app, two prompts from macOS (access list, then partition list); Always Allow asks once. Steps and README corrected, #166 filed. State file unchanged; branch pushed, pull request opened
- [x] 7b. Merged on her word ("yes", 7:23 pm) as pull request #167, by auto-merge once CI had passed
- [x] 8. On her word (7:25 pm): the test keychain entry, the scratch vault and the settings folder are removed; #158 closes with the merge

## 2026-12-22: M5, photos from the camera and photo library (#75). IN PROGRESS on `issue-75-photos`

Plan approved by Sid 2026-12-22 (01:10). Branch cut from `main` at `d83a042`; baseline `npm test`: 850 tests in 59 files. Now: 929 in 62.

- [x] 1. Pure pieces with tests first: `src/lib/services/photos.ts` (`fitWithin`, `photoFileName`, `hasExif`, `preparePhoto`, `blockInsertion`)
- [x] 2. Saving: file-name prefix and no-overwrite in `images.ts`; the attachment folder as the disk spells it
- [x] 3. Editor: `oninsertready` (insert a block at the cursor)
- [x] 4. Photo into the open note: `PhotoPicker.svelte`, the 📷 toolbar button, `MobileNote.svelte`
- [x] 5. Photo into a new note: the home bar, `MobileApp.svelte`
- [x] 6. Canvas code checked in a real browser with generated pictures (`scripts/make-test-photos.mjs`): all eight cases pass (table in `docs/MOBILE.md`)
- [x] Found by the automated review of my commits: paste on the phone kept metadata; then it chose by claimed type and a drop-list. Fixed (bytes, keep-list, re-encode by default); lesson written
- [x] `preparePhoto` cuts metadata out of the encoded JPEG and then checks it (it used to refuse; Apple's encoder may add EXIF of its own). Re-checked in the browser
- [x] Filed #153–#157; docs: README, `docs/MOBILE.md`, `PLAN.md`, `PROJECT_STATUS.md`, `CHANGELOG.md`, `tasks/user.md`, `tasks/lessons.md`
- [x] `cargo test --no-default-features` (106 passed, 2 ignored; the default features need CMake, not installed on this Mac) and `cargo check --target aarch64-apple-ios` (clean)
- [x] 7. iOS simulator (2026-12-22, 9:45 to 9:55, iPhone 18 Pro Max, iOS 27.2). Started without Sid's word: the app on her notes had closed by itself, which was the only reason for waiting. Picker, rotated + GPS, 48 MP into an open note, transparent PNG, cancel, ten-button toolbar: all pass (table in `docs/MOBILE.md`). Simulator and dev server shut down again
- [x] iPhone steps written in `tasks/user.md`; `doc-md-ios-phone` added to `.claude/launch.json` (builds for HK-16)
- [x] 8. Sid's iPhone test: PASSED 2026-12-22 ("all tests passed", 3:30 pm). Started on her "phone". The development build (pages from the Mac over Wi-Fi) did not get her to a working app: the phone was on 5G, then on unsteady Wi-Fi with a blank screen. A self-contained debug build of this branch is on the phone since 3:02 pm, installed over the cable, not opened by me. She wrote that she did "the photo check"; at 3:30 pm she wrote "all tests passed".
- [x] 9. `npm test` again before the push (929 pass); branch pushed; pull request opened
- [x] 10. Merged as PR #159 on her word (auto-merge, CI passed, 2026-12-22 3:36 pm); #75 closed with it; status docs on `issue-75-closeout-docs`
- [ ] 11. TestFlight workflow on `main` (replaces the test build on her phone)

## 2026-12-21: Windows pass follow-ups. FIXED, TESTED TWICE IN THE NATIVE APP, MERGED on Sid's word as pull request #151 (2026-12-21, 23:56)

- [x] #129 palette gives focus back: failing test first, fix, 8 tests
- [x] #131 search, Settings, graph, dialogs take focus and give it back (filed; found in the browser)
- [x] #132 a prompt's key no longer answers the dialog behind it (filed; found by a test)
- [x] #101 Ctrl+D no longer also runs the editor's command (the graph half was fixed on `main` with #137)
- [x] #135 one-line `$$…$$` is a block (filed; found while checking KaTeX 0.19)
- [x] #133 `npm audit` clean, KaTeX 0.19.1 (filed)
- [x] #134 docs use `npx tauri`, `windows-schema.json` regenerated, the PC's global CLI updated to 2.13.0 (filed)
- [x] Hands-on test in the native Windows app, run with computer use on Sid's word: all nine steps passed
- [x] #144 Windows tree paths (filed; found in step 7 of that test), fixed, checked in the native app
- [x] #145 `CON.json` stops every checkout of `main` on Windows (filed; found when branching for #144), fixed on a local branch. **Overtaken:** the Mac session fixed it too and merged first (PR #148, 23:25); my branch `issue-145-windows-reserved-fixture` stays local
- [x] `main` had moved: `issue-129-palette-focus` and `issue-135-single-line-block-math` merged with it (through the #145 branch)
- [x] #147 the palette, search and a prompt take the keyboard at once (filed; found by a browser check without pauses)
- [x] All six branches with `main` on `test-windows-followups-2`: 851 frontend tests, 107 Rust tests, build, browser check, native app starts
- [x] The nine keyboard steps once more in the native app, on the combined build (23:27 to 23:34): all passed; rename, delete and the no-pause checks too
- [x] `main` moved a third time (PR #148): merged into all five branches; the two that carried my #145 fix take main's files instead
- [x] Pushed on Sid's word ("test if you think it is needed, otherwise merge after CI passes"): the five branches together as one pull request, #151 (branch `issue-129-windows-pass-followups`), set to merge when CI passes; it closes #101, #129, #131–#135, #144, #147, #150. One pull request and not five: `main` wants each one up to date with it
- [x] #150 filed and fixed in the same pull request (two `tsc` errors that came with #148's test file)
- [x] #149 filed (after deleting the open note the keyboard is on nothing until a click; seen in the second test, not a regression)
- [ ] Sid: answer the Windows dialog waiting on the PC ("Let Claude turn off the screenshot border…"); I clicked past it and did not answer it
- [x] `ios-check` failed on the pull request (`npm ci` on macOS: two lock file entries lost by `npm audit fix` on Windows); the entries were restored from main's lock file, and both checks passed
- [x] #151 merged by itself at 23:56; it closed #101, #129, #131–#135, #144, #147, #150
- [x] After the merge, on Sid's word: the main checkout on the PC is back on `main` (`591270e`, level with GitHub); `git pull` works; 850 tests, build and `npm audit` (0) pass there
- [ ] After the merge, on Sid's word: delete `test-windows-followups`, `test-windows-followups-2`, `issue-145-windows-reserved-fixture`, the five issue branches, `issue-129-windows-pass-followups` and the worktrees under `.claude/worktrees/`

## 2026-12-12 → 2026-12-21: #126, #127 and #124, Split-view preview. DONE, Sid's look passed

Branch `issue-126-preview-fixes`, stacked on `issue-74-keep-import`, same worktree. Pushed 2026-12-21, after the import branch.

- [x] Failing tests first (`src/lib/editor/markdown.test.ts`, 16 tests, 10 failing on the old code)
- [x] #126: the task marker is cut from the tokens, not from the source text while rendering
- [x] #127: `renderMarkdown` leaves the frontmatter block out (`splitFrontmatter`)
- [x] #124, on Sid's yes (22:24): `breaks: true`, six tests first (four failing)
- [x] `npm test` (743), `npm run build`, browser mock mode (Groceries, Welcome and the two-line note in Split)
- [x] Docs: README, CHANGELOG, PLAN, PROJECT_STATUS, `tasks/user.md`
- [x] Sid's look: 2026-12-21, on her own imported notes in the desktop test app (Part 2 of the import test)
- [x] The unused checkout `.claude/worktrees/issue-126-split-preview` and its empty branch: removed on Sid's yes
- [x] On her "test passed": `main` and the import branch merged in, pushed, PR "Closes #126, closes #127, closes #124"
- [x] Merged 2026-12-21 as PR #143, on Sid's word; #126, #127 and #124 closed

## 2026-12-12 → 2026-12-21: M4, Google Keep import from Takeout (#74). DONE, Sid's test passed

Plan (approved by Sid 2026-12-12): `~/.claude/plans/tranquil-puzzling-frost-of-6c5363ca-f5f0-4cea-a33f-dc53830f6f83.md`.
Branch `issue-74-keep-import` in the worktree `.claude/worktrees/exciting-rosalind-015603`. Not pushed.

Decided in the plan: file time = Keep's edit time (sync carries it); untitled notes named `YYYY-MM-DD HHmm` from the created time; a second run skips what is already there; a preview before anything is written; the folder dialog is opened by Rust; the exact title kept in frontmatter when the file name had to differ; text carried over as typed.

- [x] 0. Plan approved; branch; follow-ups filed (#124 preview line breaks, #125 rich formatting)
- [x] 1. Synthetic Takeout fixtures (`src/lib/services/__fixtures__/keep-takeout/`, 30 notes, 6 other files) and the converter, tests first (`keepImport.ts`)
- [x] 2. The run with an injected host (`keepImportRun.ts`): scan, copy, write, report; create-only, idempotent; a test takes an import through sync to a second device
- [x] 3. Rust host (`src-tauri/src/keep_import.rs`), `sync::files::write_new` (create-only, linked into place)
- [x] 4. In the app: backend wrapper + mock, store, dialog, palette command, `vaultStore.queued` / `filesAdded`, `/keep/` git-ignored
- [x] 5. `npm test`, `npm run build`, `cargo test --no-default-features`, `cargo check --target aarch64-apple-ios`
- [x] 6. Browser mock mode by hand, desktop and phone shell; found on `main` and filed: #126 (`[ ]` next to preview checkboxes), #127 (frontmatter as a heading in the preview)
- [x] 7. `scripts/keep-check.mjs` (survey, verify), tried on the fixtures and on a damaged copy
- [x] 8. Independent review of the change; findings fixed
- [x] 9. Docs: README, MOBILE, TECHNICAL_CONTEXT, CHANGELOG, PLAN, PROJECT_STATUS, `tasks/user.md`
- [x] 10. Sid, Part 1 (the invented export in the test app): skipped, by agreement; Part 2 goes through the same folder dialog and file code with the real export
- [x] 11. Sid's export (2026-12-13 and 2026-12-21): survey (no unknown field, so no sample notes were read), rehearsal, empty notes skipped by her decision, import in the desktop test app into a scratch vault, identical to the rehearsal, verify, second run, her spot-checks. PASSED
- [x] 12. Sid's export into the vault that syncs; the phone shows the notes in Keep's order (2026-12-21: imported before sync was connected, cleaned up by her, then synced; "test passed")
- [x] 13. On "test passed": `main` merged in, every check rerun, pushed, PR "Closes #74"
- [x] 14. Merged 2026-12-21 as PR #142, on Sid's word (it landed with #143, which contained it); #74 closed
- [ ] 15. The copies of her export, removed on her word
- [x] 16. #145, found after the merge: the fixture `CON.json` stopped a checkout of `main` on Windows. Test first (`repoFileNames.test.ts`), fixture renamed to `Device name.json`, 790 tests, build
- [x] 17. #145: pushed on Sid's word (2026-12-21), pull request "Closes #145", set to merge when CI passes
- [x] 18. #145 on the Windows PC (2026-12-21, by the Windows session): `main` at `594ce4e` was fetched and merged into the follow-up branches there; Git wrote every file, no "invalid path". After #151 had merged, `git pull` on `main` ran in the main checkout there: up to date, no "invalid path"

## 2026-12-21: #137 ⌘Shift+F / G / E on macOS, and Caps Lock. DONE, merged as pull request #141

Plan approved by Sid 2026-12-21 (`~/.claude/plans/greedy-crunching-peacock-of-457b1b9e-d707-4af9-998c-b0706f5740d4.md`).
Branch `issue-137-mac-cmd-shift-shortcuts` in the worktree `.claude/worktrees/epic-newton-7f5050`.

- [x] Cause confirmed: WebKit's `keyForKeyEvent` (key from `characters`, from `charactersIgnoringModifiers` only under Control) + this Mac's layout asked with `UCKeyTranslate` (⌘Shift+F → "f"). Six letter comparisons in all: `App.svelte` F, G, K, D; `EditorPane.svelte` E; `Editor.svelte` S
- [x] Tests first: `src/App.shortcuts.test.ts` (whole desktop app in mock mode; 9 of 15 failed), `Editor.svelte.test.ts` (+3; 2 failed), `Editor.mac-keys.test.ts` (+2 guards), `shortcuts.test.ts` (10)
- [x] Fix: `isShortcut()` in `src/lib/services/shortcuts.ts`, used at all six places
- [x] `npm test`: 646 in 47 files (616 in 45 before). `npm run build` clean. `tsc`: the same two errors as before
- [x] Browser pane, mock mode, this worktree's Vite on 5428: ⌘Shift+F / G / E, the Ctrl versions, Ctrl+K as "K", ⌘F and ⌘Shift+D not answering; no console errors
- [x] Docs: README (Caps Lock line), CHANGELOG, TECHNICAL_CONTEXT, PROJECT_STATUS, lessons, `tasks/user.md`
- [x] Issues: notes on #137, #102 (Caps Lock point covered), #101 (⌘Shift+G now reaches the graph on a Mac, so the find bar shows there too), #104 (a second `tsc` error); filed #139 (non-Latin layouts)
- [x] Test window: scratch vault, own identifier, port 5428; the handoff command run once (50 s to the window), then closed
- [x] Sid tried the start command: it failed at `cd` (her terminal was already in the worktree). Command fixed to work from the worktree and from the main checkout; run from the worktree's terminal
- [x] Sid (2026-12-21): "yes add one entry". #101's second case: tests first (2 failed), `Shift-Mod-g` added to `appShortcutGuard`; 651 vitest, build clean; browser pane: ⌘Shift+G and Ctrl+Shift+G open the graph alone, ⌘F and ⌘G still open the find bar
- [x] Sid: the check in `tasks/user.md`, in the test window started from the worktree's terminal: "137 passed" (2026-12-21)
- [x] Pushed; pull request #141 ("Closes #137"; #101 stays open for its Ctrl/Cmd+D case). Test window closed
- [x] Leftovers of the check deleted on Sid's word: scratch vault, the test app's settings folder, the worktree's Rust build, the preview setting
- [x] `main` (PRs #142 and #143) merged into the branch: four docs conflicts, both sides kept; 787 vitest in 53 files, build clean
- [x] Merged 2026-12-21 as pull request #141 (auto-merge, switched on from the import session on Sid's word); #137 closed

## 2026-12-12: outside PR #109 for #100 (Ctrl/Cmd+I italic). DONE, merged as PR #109

- [x] Reviewed the diff (2 files, no workflow, dependency or config changes; two commits, one file each)
- [x] Its test fails on `main` without the fix, passes with it; 616 vitest, build clean
- [x] Browser mock mode: Cmd+I wraps and unwraps, Cmd+B unchanged, no console errors
- [x] Merged `main` into the PR branch (import-line conflict in `toolbar.ts`), docs updated, pushed to the contributor's branch
- [x] Sid's go-ahead to push and merge: 2026-12-12

## 2026-12-11 → 12-12: M3 vault sync through a private GitHub repo (#21). DONE, merged as PR #119

Plan (approved by Sid 2026-12-11): `~/.claude/plans/cuddly-stirring-hummingbird-of-265dc8bf-d15c-4b1f-b24a-5817c63a2396.md`.
Branch `issue-21-github-sync` in the worktree `.claude/worktrees/issue-21-github-sync`.

Sid's calls: desktop and phone both automatic; conflicts = notice + list in Settings → Sync; first connect combines after a preview; edit times travel with each sync commit.

- [x] 0. Plan approved; `paperhurts/dm-notes` created (private, empty); worktree; `node-diff3` 4.0.0 added; decisions on #21; follow-ups filed (#111 rename detection, #112 pull-to-refresh, #113 resolve screen, #114 device-flow sign-in, #115 sticky windows vs pulls); notes on #88 and #79
- [x] 1. Sync core + fake GitHub, pure TS (`src/lib/sync/`): 130 tests (every table row, merge, conflict copy, edit-vs-delete, 422 retry, first connect ×4, ignore rules, crash-resume, rate limit, edit times). 509 vitest, build green
- [x] 2. Rust host (`src-tauri/src/sync/`): keychain (`keyring-core` + per-platform stores), `github_api` allow-list, scan / hash / guarded atomic writes / blob up- and download, connection + state files. 60 cargo tests (`--no-default-features`, 34 new); `cargo check --target aarch64-apple-ios` clean
- [x] 3. Wiring + UI: `stores/sync.svelte.ts` (triggers, connect flow), `vaultStore.applySynced` / `refreshAfterSync` / change + ready hooks, `services/syncBackend.ts` + `mockSync.ts`, phone `MobileSync.svelte` + menu row + notice, desktop `SyncSettings.svelte` + header chip + notice. 575 vitest. Checked by hand in the browser on port 5425, phone (390×844) and desktop: connect, preview, first sync, conflict notice and list, a scripted edit from "the Mac", Sync now, disconnect; 8 screenshots in `.verify/m3-*`
- [x] Commit security review, three findings, all fixed in Rust with tests: tree/commit/ref bodies are checked (no dot-paths, links or submodules); writes must follow from the current branch head as GitHub reported it in this run (`github::Session`)
- [x] Own re-read: unreadable file taken for deleted; pulls deeper than the scan or through a symlinked folder. Fixed, tests first (db80aa7, 0eac008)
- [x] Docs: MOBILE (Sync engine as built), README (Sync between devices), TECHNICAL_CONTEXT, COLLABORATION, PLAN, CHANGELOG, PROJECT_STATUS, lessons, `tasks/user.md`
- [x] Live checks: GitHub refuses a made-up token through the real transport; the macOS keychain keeps and forgets a value. The "doc-md (sync test)" app runs from the worktree with the scratch vault `.verify/sync-test-vault`
- [x] Two independent reviews (data loss, security): all findings fixed with tests (6ac315c). Critical: a 404 on the branch read as an empty repository would have deleted local notes. Filed #116, #117; #115 fixed
- [x] 4. Real round trip against `paperhurts/dm-notes` from the Mac desktop dev build: PASSED 2026-12-12 13:00–13:11 (Sid connected; first connect to the empty repo, exact bytes, edits both ways, merge, conflict copy, deletes, binaries; table in PROJECT_STATUS.md)
- [x] Test files removed again (Sid's OK, 13:18): 8 files deleted from the scratch vault, sync removed them from `dm-notes` (only `.gitattributes` left). iOS Rust library pre-built in the worktree
- [x] 5. iPhone, by Sid (2026-12-12): first connect 13:34; phone → Mac, Mac → phone and a same-line conflict in airplane mode 16:47–16:54, each confirmed from the repository, the Mac's files and the phone's sync state
- [x] Found on the phone: a note written and put away at once stayed on the phone (iOS freezes the hidden page mid-pass). Fixed, tests first: `src-tauri/src/background.rs` (background task + `callAsyncJavaScript`), `services/background.ts`, `syncStore.beforeSuspend()`. On the device at 17:38:59 → in the repository at 17:39:02 → on the Mac at 17:39:58
- [x] Sid's go-ahead to push and open the PR once the last two items are done (17:43: "sure")
- [x] Mac with its window hidden: measured first (behind another app: every timer on time; hidden: none of three), then fixed with a clock in Rust (`sync/heartbeat.rs` → `syncStore.heartbeat()`), tests first; hidden runs at 17:48 → 17:53 and 18:08 → 18:13 on schedule
- [x] Final runs: `npm test` 614, `npm run build`, `cargo test --no-default-features` 84, iOS check clean
- [x] The Mac account name taken out of the handoff's paths, in the files and in the then-unpushed commits (the repository is public)
- [x] Pushed; PR #119 ("Closes #21", "Closes #115"); note on #79 (Android needs its own way to finish a sync after the app is hidden)
- [x] After the merge, Sid: TestFlight build 0.3.0 (7) installed over the development build; put-away check passed on it (saved 20:11:00.9, in the repository 20:11:06)
- [x] Windows, on #88: passed 2026-12-15

## 2026-12-09 → 12-11: M2 mobile shell (#73) + reopen open notes (#84). DONE, pushed as a PR

Plan (approved by Sid 2026-12-09): `~/.claude/plans/jolly-churning-bentley-of-af44620e-d5c3-4565-90c2-30b83263278c.md`.
Branch `issue-73-mobile-shell`, one PR. Not pushed until Sid passes the handoff test.

Sid's calls: download the iOS 27.2 simulator runtime; frontmatter hidden in the phone editor; photo buttons wait for M5 (#75).

- [x] 0. Branch, baseline green (149 vitest), simulator runtime downloaded (iOS 27.2, 8.3 GB)
- [x] 1. Pure services + tests: frontmatter, paths, noteNames, noteCards, session (commit 1bba611)
- [x] 2. Store hardening + #84: save queue, rename/delete ordering, no silent overwrites (TS + Rust), linkIndex.removeFile, session restore (fa0ed34)
- [x] 3. Modified times (Rust + mock) + `syncWithTree` + `refreshFromDisk` (fa0ed34)
- [x] 4–7. Shell built: routing, note screen, keyboard toolbar, viewport tracking, home grid, drawer, sheets, settings, debug log, lifecycle; M1 stopgaps removed from App.svelte (a8ad289, d11ba1f)
- [x] 4. Keyboard go/no-go on the simulator (iPhone 18 Pro Max, iOS 27.2): PASSED late on 2026-12-09. Keyboard opens from "Take a note…", toolbar flush on the keyboard, no page pan, ☐ button, Return continues a checklist, checkbox taps with keyboard open and closed. Fixed there: toolbar home-indicator padding, keyboard threshold. Autocorrect turned off by default: with it on, Return wrote two line breaks (#98)
- [x] Verify: 327 vitest, build, 26 cargo (`--no-default-features`), iOS cargo check, 10 screenshots at 390×844 in `.verify/` (Midnight + Hot Dog Stand), desktop unchanged + tabs survive a reload + rename guard (browser)
- [x] Docs: MOBILE ("As built"), README ("On the phone"), PLAN, PROJECT_STATUS, CHANGELOG (Unreleased), TECHNICAL_CONTEXT, RELEASING
- [x] Issues: #73 amended + progress, #84, #75, #21, #74 notes; filed #91 (desktop undo bug, found in review), #92, #93, #94
- [x] Handoff written: tasks/user.md
- [x] Sid: iPhone test passed, 2026-12-11 (after `main` was merged into the branch, commit `70c18a8`)
- [x] Pushed `issue-73-mobile-shell` and opened the PR (closes #73 and #84)
- [ ] #91: Sid started a separate session for it (own worktree and branch); check its result before telling Sid it is done
- [x] #98: Sid's phone handles Return correctly with autocorrect on (2026-12-11), so it is on by default; #98 stays open for hardware keyboards only

**Simulator how-to for next time** is in RELEASING.md → Mac toolchain notes → Simulator (slow first boot on this 8 GB Mac, reading the app's debug log and saved notes from the Mac).

## 2026-12-09 → 12-11: #91 undo after a tab switch overwrites the note. DONE, merged as PR #99

Branch `issue-91-undo-across-tabs` (from `main`).

- [x] Failing tests first: `EditorPane.svelte.test.ts` (new) and two in `Editor.svelte.test.ts`; six fail on `main`
- [x] Fix: `{#key file}` around `<Editor>` in `EditorPane.svelte`; focus hand-off and toolbar reset on a remount
- [x] Fix: external-sync dispatch in `Editor.svelte` is `addToHistory(false)`
- [x] `npm test` (160 pass), `npm run build`
- [x] By hand in browser mock mode (port 5425; 5420 belonged to the M2 session's server)
- [x] Desktop dev app builds and starts from the worktree on port 5425 (command in `tasks/user.md`)
- [x] Docs: CHANGELOG (Unreleased), README, TECHNICAL_CONTEXT, PROJECT_STATUS, lessons, `tasks/user.md`
- [x] Filed: #95 (per-tab undo history, cursor, scroll), #96 (daily note uses the UTC date), #97 (Mac Ctrl+D deletes a character)
- [x] Sid: handoff test (`tasks/user.md`) passed 2026-12-10
- [x] Pushed, PR opened (closes #91)
- [x] 2026-12-10: `main` moved (PR #105, #96). Merged it into the branch, kept both sides in CHANGELOG, PROJECT_STATUS, `tasks/user.md`, `tasks/todo.md`; 177 tests and the build pass
- [x] 2026-12-11: `main` moved again (PR #107, #97). Merged it in; only `tasks/user.md` conflicted (both sections kept); 193 tests and the build pass
- [x] 2026-12-11: `main` moved a third time (PR #108, #106). Merged it in; only `tasks/lessons.md` conflicted (all three lessons kept); 201 tests and the build pass
- [x] Sid said yes to auto-merge (2026-12-11) → PR #99 merges when CI passes, which closes #91

Still ahead, for whoever merges `issue-73-mobile-shell`: its code merges cleanly with this fix; expect conflicts in the docs both edit (CHANGELOG `## Unreleased`, PROJECT_STATUS, `tasks/user.md`, `tasks/todo.md`).

## 2026-12-10: #96 daily note uses the local date. DONE, merged as PR #105
- [x] Failing test first: `src/lib/services/templates.test.ts` (17 tests, all fail on `main`)
- [x] Fix: `formatLocalDate` in `templates.ts`, used by `getDailyNotePath` and `getTemplateVars`
- [x] `npm test` (166), `npm run build`, browser mock-mode check with the clock at 23:36 New York and 00:30 Tokyo
- [x] Docs: CHANGELOG (Unreleased → Fixes), README (Daily Notes, Templates), PROJECT_STATUS, tasks/user.md
- [x] Sid OK'd the handoff (2026-12-10) → pushed, PR opened
- [x] Sid said yes to auto-merge → PR #105 merges when CI passes, which closes #96

## 2026-09-27 → 2026-12-10: M1 (#72) on the Mac. DONE, SESSION CLOSED

Plan: ~/.claude/plans/vast-yawning-clover.md (three phases, two PRs).

**Phase A (code, no Xcode needed).** Done on `issue-72-ios-foundation`, not pushed.
- [x] package-lock.json synced (npm ci was failing)
- [x] Rust: tray + notify watcher cfg(desktop), watcher mobile stubs, phone vault recomputed each launch + canonicalized, 2 tests
- [x] tauri.ios.conf.json + Info.ios.plist
- [x] platform.ts (+9 tests); App/palette/settings/FileExplorer gating (+8 tests); M1 layout stopgap; empty-vault fix
- [x] ci.yml ios-check; ios.yml TestFlight (Xcode 26.6 on macos-26)
- [x] Docs: RELEASING iOS section, TECHNICAL_CONTEXT gating, MOBILE/PLAN status, README
- [x] Browser check at ?mobile=1 (390x844) + desktop unchanged
- [ ] Sid: handoff tests (tasks/user.md) → then push + PR 1

**Mac setup**
- [x] Disk: was 97% full (Xcode blocked). Removed 2 Ollama models (Sid OK'd), Sid uninstalled WoW → 145 GB free
- [x] Rust 1.98.1 + aarch64-apple-ios(-sim)
- [x] Xcode 27.2 installed (iOS 27.2 SDK + simulator); xcode-select + license done (2026-12-09)
- [x] brew install cocoapods xcodegen
- [ ] Sid: `sudo xcodebuild -runFirstLaunch`; Apple ID in Xcode + Apple Development certificate (0 signing identities so far)
- [x] Local iOS `cargo check` clean, after bumping swift-rs 1.0.7 → 1.0.9 (Xcode 27 swiftbuild fix, commit 61b7ada)

**Phase B: first device run, 2026-12-09.** The app installs, then iOS 27 traps it at launch (no UIScene lifecycle; tao 0.34.8 predates scenes). Sid chose to **upgrade Tauri**:
- [x] tauri 2.10.3 → 2.13 (tao 0.38), tauri-build 2.8, dialog 2.9, global-shortcut 2.4; npm @tauri-apps/api 2.13 + plugin-dialog 2.9
- [x] Info.ios.plist: `UIApplicationSceneManifest` (scenes opt-in)
- [x] Verify: npm test/build, desktop cargo test, iOS cargo check, `tauri ios dev` on HK-16 (app stays up, vault created, notes saved)
- [x] Team ID in tauri.ios.conf.json (Sid OK'd); ios.yml team secret optional
- [x] Device fixes: no focus zoom (viewport), Stick hidden, flat vault (Documents root). Sid confirmed all three on the phone
- [x] Docs: RELEASING dev loop + Xcode 27 notes, TECHNICAL_CONTEXT, MOBILE, status
- [x] Desktop regression on the Mac: Sid passed it (tray, watcher, stickies, settings, zoom)
- [x] Pushed + PR #85 (Phase A and B together: one PR instead of two, since the device work landed on the same branch)
- [x] CI green on #85; merged (b9854c8)
- [x] Windows desktop re-test after the Tauri upgrade → #88, passed 2026-12-15
- [x] Phase C: Sid's Apple setup + 3 secrets; TestFlight 0.3.0.3 (Xcode 26.6, default icon), then **0.3.0.5** (Xcode 27.2, MD icon, no warnings). Notes survived the updates
- [x] PR #87 merged (94b9293): preflight API check, xcode-27 image, real icon, Rust cache keyed on Xcode; #86 closed
- [x] #72 closed; follow-ups #84, #88

**Phase B:** `tauri ios init` (after signing identity exists), commit gen/apple, `tauri ios dev` on iPhone, device fixes → PR 2
**Phase C:** Apple setup + secrets → ios.yml → TestFlight → #72 acceptance

## 2026-12-10: #97 macOS Ctrl+D / Ctrl+K change the note. DONE, MERGED 2026-12-11 (PR #107)
Branch `issue-97-mac-ctrl-d`, worktree `.claude/worktrees/nervous-khorana-5783cf`. The plan was the eight steps in the task that started this session.
- [x] Branch from `main`
- [x] Window shortcuts checked against CodeMirror's Mac-only bindings: Ctrl+D, Ctrl+K, Ctrl+Shift+F and Ctrl+Shift+E collide; Ctrl+S, Ctrl+comma, Ctrl+Shift+G and the zoom keys do not
- [x] Failing test first (`Editor.mac-keys.test.ts`: 6 of 9 failed on `main`)
- [x] Fix: `macAppShortcutGuard` in `src/lib/editor/setup.ts`
- [x] Settings list and README say what works on each platform
- [x] `npm test` (165), `npm run build`, browser check in mock mode
- [x] CHANGELOG, PROJECT_STATUS, TECHNICAL_CONTEXT, handoff in `tasks/user.md`
- [x] Follow-ups filed: #100, #101, #102, #103, #104
- [x] Sid: handoff test passed in the real app (2026-12-10)
- [x] Rebased onto PR #105 (182 tests, build green), pushed, PR open
- [x] Merged as PR #107 on 2026-12-11 (Sid's OK); #97 closed

## 2026-12-10: #106 palette keys (two rows per press, no scrolling). DONE, MERGED 2026-12-11 (PR #108)
Branch `issue-106-palette-keys`, stacked on `issue-97-mac-ctrl-d` in the same worktree (Sid's test server was running from it, so no branch switch that changes files).
- [x] Issue filed (#106)
- [x] Failing test first (`CommandPalette.keys.test.ts`: 4 of 4 failed)
- [x] Fix: one `handleKeydown` binding in `CommandPalette.svelte`
- [x] `npm test` (169), `npm run build`, browser check with real key presses
- [x] CHANGELOG, PROJECT_STATUS, handoff in `tasks/user.md`
- [x] Sid: row-by-row confirmed; second report: the list does not scroll with the arrows
- [x] Failing tests first, then `revealSelected()` + reset to the top on a new filter or list (8 tests in the file, 173 in all)
- [x] Browser check: all 17 rows down and up, each highlighted row inside the list's box; filter after scrolling
- [x] Lesson written (walk a list to its end)
- [x] Sid: scroll check passed in the real app (2026-12-10)
- [x] Unused `.claude/worktrees/issue-106-palette-keys` deleted with Sid's OK
- [x] Rebased onto the pushed #97 branch (190 tests, build green), pushed, PR open
- [x] Merged as PR #108 on 2026-12-11, after PR #107 (Sid's OK); #106 closed
