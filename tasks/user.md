# M3 sync (#21): built, and it needs you for two short tests

Branch `issue-21-github-sync`, in the worktree `.claude/worktrees/issue-21-github-sync`. **Nothing is pushed.** Your normal doc-md, your vault and the two dev apps you had running are untouched.

What works without you (all done): 594 frontend tests and 82 Rust tests, the build, the iOS compile check, the phone and desktop screens by hand in the browser (screenshots in `.verify/m3-*`), GitHub refusing a made-up token through the real transport, and the macOS keychain keeping and forgetting a throwaway value.

What only you can do: paste a real token. I never see it; it goes from the app's own field to the keychain.

## Part 1: the Mac: DONE, passed 2026-12-12

You connected at 13:00; I ran the round trip from the shell until 13:11. Everything passed: first connect to the empty repository, exact bytes for every file (CRLF, byte-order mark, emoji name, PNG), a local edit becoming a commit in about 15 seconds, an edit in the repository arriving in 24 seconds with its own time, two sides editing different lines (merged) and the same line (both kept), deletes and binary files both ways. The table is in `PROJECT_STATUS.md`. The steps you followed are kept below for the record.

**The test runs in a window titled "doc-md (sync test)".** It is a separate copy of the desktop app, started from the sync branch, with its own scratch vault of 7 small files (`.verify/sync-test-vault`). It is not your real app and does not see your notes.

I had it open on the evening of 2026-12-11; it was quit (together with your own desktop dev app) around 00:20, and I did not open it again uninvited. **To start it, tell me "start the test app"**, or run the command at the end of this part yourself. It takes about a minute to appear.

1. **Create the token.** github.com → your picture → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Name: anything, for example `doc-md Mac test`. Expiration: your choice.
   - Repository access: **Only select repositories** → `paperhurts/dm-notes`. (I created that repository: private, empty.)
   - Permissions → Repository permissions → **Contents: Read and write**. Nothing else. ("Metadata: Read-only" is added by GitHub itself.)
   - Generate, and copy the token (`github_pat_…`). **Do not paste it into this chat.**
2. **In the "doc-md (sync test)" window:** press ⌘ + `,` (Settings) and scroll to **Sync**. Repository: `paperhurts/dm-notes`. Access token: paste. Press **Connect**.
   - First a small system dialog: "**Connect to GitHub** — Connect this vault to paperhurts/dm-notes? …" Press **Connect**. (It is the operating system's dialog on purpose: where your notes go is decided by you, never by anything running inside the app.)
   - Then, in the app: "**Connect to paperhurts/dm-notes** … paperhurts/dm-notes is empty. This computer has 6 notes and 1 other file … 7 files will be uploaded. **Nothing is deleted.**" with the buttons Cancel and **Upload and sync**.
   - If macOS asks whether doc-md may use the keychain: **Always Allow**.
   - If it shows a red message instead, tell me the message; it is written to say what is wrong (token refused, repository not found, token cannot write, repository is public).
3. Press **Upload and sync**. Expected: the section now reads "**Synced just now**" with `paperhurts/dm-notes` under it, and the top bar shows "Synced just now" next to the vault name.
4. **Tell me "connected".** I then run the round trip from here and report: the files and bytes in the repository, a local edit becoming a commit, an edit made in the repository arriving in the scratch vault with its time, two devices editing different lines (merged) and the same line (both kept), a delete, and awkward files (CRLF, a byte-order mark, an emoji name, a PNG).

**To start the test app yourself** (from a terminal; I ran exactly this):

```bash
cd .claude/worktrees/issue-21-github-sync && npx tauri dev --config '{"identifier":"com.docmd.app.synctest","build":{"devUrl":"http://localhost:5425","beforeDevCommand":"npx vite --port 5425 --strictPort"},"app":{"windows":[{"title":"doc-md (sync test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

## Part 2: the iPhone, about 10 minutes, after part 1

The repository is ready for the phone: with your OK (2026-12-12, 13:18) I deleted the 8 test files from the scratch vault and sync removed them from `paperhurts/dm-notes`, which now holds only `.gitattributes`. (They are still in the repository's history.) The Rust part of the phone build is pre-built in the worktree.

**Start the phone build:**

1. Stop the old phone dev session with Ctrl+C in its terminal (the `tauri ios dev HK-16` that runs from the main checkout). It holds port 5420 and serves the build without sync.
2. With the phone plugged in and unlocked:

```bash
cd .claude/worktrees/issue-21-github-sync && npx tauri ios dev HK-16
```

I could not run this command to the end myself (it needs your phone and port 5420); I checked its options and pre-built the Rust library for the phone. Two things have never run on iOS and are the first suspects if Connect misbehaves: the system dialog ("Connect this vault to …?") and the phone's keychain. Tell me exactly what you see.

Keep the Mac's "doc-md (sync test)" window open: it is the other device. Connecting the phone uploads the phone's notes to `dm-notes`, and the Mac test app then downloads them into its scratch vault (`.verify/sync-test-vault`).

What you will do on the phone, so you know what is coming:

1. ☰ → Settings → **GitHub sync**. Repository `paperhurts/dm-notes`, paste a token (the same one, or a second one made the same way and named for the phone), **Connect**, and confirm the system dialog. Read the preview: it should say the repository is empty and how many of the phone's files will be uploaded. Press the button. Expected: "Synced just now".
2. Write a note on the phone, then put the app away. Within about half a minute it shows up in the Mac's "doc-md (sync test)" window (click the window once: a computer checks on focus).
3. On the Mac, edit that note. Open doc-md on the phone: the edit is there.
4. Conflict: turn on airplane mode on the phone, change one line of a note on the phone and the *same* line on the Mac, wait for the Mac to say "Synced", turn airplane mode off and open doc-md. Expected: a notice that the note was edited on two devices, the phone's text still in the note, and a second note named "… (conflict from Mac …)" holding the Mac's text.
5. Look at the home grid after the first sync: notes that came from the Mac sit where their edit dates put them, not all at the top.

## After both parts

- I push the branch and open the PR (it will say "Closes #21").
- **Windows** cannot be tested from here: connect your real vault there once the PR is merged; the steps are the same as part 1, and I added the Windows-specific points to #88.
- The test left commits in `paperhurts/dm-notes`. It is private, and the history does no harm, but if you would rather start clean, delete the repository on github.com and create it again before you connect your real vaults.
- To remove what this test put on the Mac: the scratch vault is `.verify/sync-test-vault` in the worktree; the test app's settings are `~/Library/Application Support/com.docmd.app.synctest`; and Disconnect in the test app removes the token from the keychain.

---

# M2, the Keep-style phone UI (#73, #84): done, your iPhone test passed 2026-12-11

Pushed as a PR from `issue-73-mobile-shell`. The test steps you ran are in this file's history at commit `70c18a8`.

## To get the new UI on your phone without the Mac
After the PR merges: GitHub → Actions → **iOS (TestFlight)** → Run workflow on `main`. About 20 minutes plus Apple's processing. Until then the phone has the dev build from the Mac, which only works while the Mac's dev server is running; reinstalling from TestFlight brings back the old build.

## Still open, when you have a moment
- **Autocorrect in notes is on**, as you asked, since Return in checklists behaved on your phone. If it ever adds blank lines with an external keyboard, the switch is in ☰ → Settings (that case is #98).
- **#88, Windows re-test** (about 10 minutes next time you're on the PC): `git pull`, `npm ci`, `cargo tauri dev`, then the #88 checklist. It now also covers this work's desktop changes: tabs reopening after a restart, "New note" never replacing an existing note, renames onto a taken name being refused.
- **TestFlight builds expire after 90 days.** The current one, `0.3.0.5`, runs out on Mar 9, 2027; a new build resets the clock.

## What's next (your pick)
- **M3 sync (#21):** notes sync between the phone and desktop through your private `paperhurts/dm-notes` repo. This is the step that lets you retire Google Keep. It needs that repo to exist and a fine-grained token for it.
- **M5 photos (#75):** the camera and photo buttons that were moved out of M2.
- **#92:** tapping a `[[link]]` on the phone to open the note, and backlinks.

---

# Command palette keys (#106): done, merged 2026-12-11

Merged to `main` as PR #108. Nothing left for you to do.

- **What was wrong:** in the command palette (Cmd+K) the Down and Up arrows moved two rows at a time, so "New note" needed the mouse. Once that was fixed, the highlight walked off the bottom of the list and the list did not scroll. Both were in the app before #97.
- **Why:** the palette listened for keys in two places, so every press counted twice. That also made Enter run a command twice and made Esc inside "Open file…" close the whole palette. And nothing scrolled the list to follow the highlight.
- **Now:** one row per press, the list scrolls with the highlight, and typing a filter takes the list back to the top. You checked all of it in the real app on 2026-12-10.

---

# Ctrl+D / Ctrl+K on the Mac no longer change the note (#97): done, merged 2026-12-11

Merged to `main` as PR #107. Nothing left for you to do.

- **What was wrong:** on a Mac, with the cursor in a note, Ctrl+D deleted the character after the cursor and then opened the daily note, and Ctrl+K deleted the rest of the line and then opened the command palette. Auto-save wrote the note with the text missing. Cmd+D and Cmd+K were fine, and so were Windows and Linux.
- **Now:** Ctrl+D, Ctrl+K, Ctrl+Shift+F and Ctrl+Shift+E in the editor only run the app's shortcut. Settings → Keyboard Shortcuts shows ⌘ on a Mac, and the README says which keys work on which computer. You checked it in the real app on 2026-12-10.
- **Not checked by anyone:** Windows and Linux. They run the same code as before for these keys.

**Found on the way, filed, not fixed:**
- **#100** Ctrl+I / Cmd+I does not make text italic. It selects the whole line instead.
- **#101** Cmd+D (Ctrl+D on Windows) leaves most of the daily note selected when it opens, so the next key you type replaces that text. Cmd+Shift+G also opens the editor's find box behind the graph.
- **#102** The command palette and the tooltips still say "Ctrl" on a Mac, and two hints are wrong.
- **#103** The "100%" zoom badge flashes when you change any setting.
- **#104** Search ignores its 20-result limit.

---

# Undo after switching tabs (#91): done, merged as PR #99

Merged to `main` as PR #99. Nothing left for you to do.

- **What was wrong:** in the desktop app (v0.3.0 and earlier), open one note, open a second note, press Cmd+Z in the second one. The second note turned into a copy of the first, and a second later auto-save wrote that into the second note's file.
- **Now:** each open note has its own editor, so Undo only undoes what you typed in the note you are looking at. You ran the handoff checks on 2026-12-10 and they passed.
- **Two things behave differently, on purpose:**
  - A tab's undo history starts fresh each time you switch to it. Type in A, go to B, come back to A: Cmd+Z in A does nothing. Keeping the history across tab switches is #95.
  - Transcript lines, and changes another program makes to an open note, can no longer be undone from doc-md. Undoing them used to save the older text over the file. What you typed before they arrived can still be undone.
- **Not checked by anyone:** Windows and Linux. The change is in the editor code every platform shares.

---

# The daily note uses your local date (#96): done, merged 2026-12-10

Merged to `main` as PR #105. Nothing left for you to do.

- **What was wrong:** doc-md took "today" from UTC time. From 7 pm Eastern until midnight, Cmd+D opened, and created, **tomorrow's** daily note. A screenshot taken with no note open went there too, and `{{date}}` in a template was a day ahead.
- **What changed:** "today" is the date on your computer's clock, for the daily note, for screenshots that go to it, and for the template variables. `{{datetime}}` shows local time now. It used to show UTC time.
- **Your older notes:** nothing is renamed or moved. A daily note you made on an evening before this fix is still in the file dated one day later.
- **What you tested:** the automated check (17 tests that set the clock themselves) and the browser check, in the morning. In the morning the old and the new code open the same note, so the first evening you press Cmd+D after 7 pm in a build that has this fix is the live confirmation: it opens today's note.
- **Not checked by hand:** the desktop app and the phone. The change is date arithmetic in one file that every platform shares.

---
