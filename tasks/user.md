# Windows pass follow-ups (2026-12-21): fixed, waiting for your test before anything is pushed

You asked me to fix #129 and then to file and fix everything I found. Seven issues are fixed on four local branches. Nothing is pushed. The checkout in your doc-md folder is on a local branch, `test-windows-followups`, that holds all four together, so one run of the app tests everything.

| Issue | What was wrong | Now |
|---|---|---|
| #129 | Esc in the command palette left the note without a cursor | The cursor is back where it was |
| #131 | The same in search and in "name this note"; **Settings (Ctrl+,) and the graph left the cursor in the note behind them, so typing changed that note**, and Esc did not close Settings; Enter and Esc did nothing in "Delete …?" | Each of them takes the keyboard while it is open and gives it back when it closes |
| #132 | A key in "name this note" was handled twice and also answered a dialog waiting behind it | Handled once |
| #101 | Ctrl+D selected a word before opening the daily note; Ctrl+Shift+G opened the editor's find box behind the graph | Neither happens |
| #135 | A formula written on one line as `$$…$$` showed with a `$` on each side | It is a block formula |
| #133 | `npm audit`: 13 advisories (1 critical, in the dev server) | 0; KaTeX went from 0.16 to 0.19 |
| #134 | The docs started the app with a `cargo tauri` that was older than the project's on this PC; one generated file was stale | Docs use `npx tauri`; the file is regenerated; this PC's `cargo tauri` is now 2.13.0 |

Not a bug after all: the two commit names from the pass ("Sync from Windows", then "Sync from Minerva"). Settings → Sync has a "Name of this computer" field, and the second commit carries what was typed there.

## What I checked, and what only you can
Checked: 664 frontend tests (48 of them new, written first and seen failing), the build, and every step below in a real browser with the demo vault. **Not checked: the native Windows app.** That is the test below; about five minutes.

## The test

**Start the app** (tell me "start the test app", or run this in your doc-md folder; about a minute):

```powershell
npx tauri dev
```

It opens whatever vault doc-md last had open, which is the scratch vault from the Windows pass (`.verify\win-pass-vault`). Stay in it: step 7 deletes a note.

1. **Palette.** Open a note and click in the middle of a line. Press Ctrl+K, then Esc. Expected: the cursor is blinking where you clicked. Type a letter: it appears there.
2. **Settings.** Press Ctrl+`,`. Type a few letters. Expected: nothing changes in the note behind the panel. Press Esc. Expected: Settings closes and the cursor is back in the note.
3. **Search.** Ctrl+Shift+F, then Esc. Expected: the cursor is back in the note.
4. **Graph.** Ctrl+Shift+G. Type a few letters, then Esc. Expected: the graph closes, the cursor is back, the note is unchanged, and there is no find box at the bottom of the editor.
5. **From the palette.** Ctrl+K → type `settings` → Enter → Esc. Expected: cursor back in the note. Then Ctrl+K → `open` → Enter → pick another note → Enter. Expected: that note opens and you can type in it at once. Do it once more, picking a note that is already open in a tab: same.
6. **New note.** Ctrl+K → `new note` → Enter → Esc. Expected: cursor back in the note. Again, but type a name and press Enter. Expected: the new note opens and you can type in it at once.
7. **Delete.** Right-click that new note in the file tree → Delete. Press Enter. Expected: it is deleted. (Esc would have cancelled.)
8. **Daily note.** Click inside a word, press Ctrl+D. Expected: today's note opens with nothing selected.
9. **Math.** In any note, in Split view, type `$$a^2$$` on a line of its own. Expected: a centred formula in the preview, no `$` signs. Add a blank line and then a formula over three lines (`$$`, `b^2`, `$$`). Expected: two formulas.

If a step fails, tell me the step number and what you saw.

## After the test
- **Say "push"** and I push the four branches and open one pull request each (`issue-129-palette-focus`, `issue-135-single-line-block-math`, `issue-133-npm-advisories`, `issue-134-tauri-213-windows`). Merging is yours to call, as always.
- Quit the test app from the tray before I change branches; a dev app does not survive that.
- Still left from the Windows pass, each needing your word: the throwaway repository `paperhurts/dm-notes-wintest`, the scratch vault, the merged worktree `.claude\worktrees\issue-88-windows-pass`, and the test token on GitHub (yours to delete).

---

# Windows pass (#88): done 2026-12-15, everything passed

You ran sections B to E by hand on the Windows PC; I ran section A and checked the files, the repository and Credential Manager from the shell. Every box on #88 is ticked. The table is in `PROJECT_STATUS.md` → "Recent Work (2026-12-13 → 15, Windows pass #88)". One bug came out of it: **#129**, Esc in the command palette leaves the note without a cursor.

## Left for you, none of it urgent
- **Delete the test token** on github.com → Settings → Developer settings → Fine-grained tokens. It only reaches `paperhurts/dm-notes-wintest`, and the PC no longer stores it.
- **The throwaway repository** `paperhurts/dm-notes-wintest` (private) and **the scratch vault** `.verify\win-pass-vault` are still there. Say the word and I delete them, or delete them yourself.
- **Your real vault on Windows is not connected.** To connect it: open it in doc-md, Ctrl + `,` → Sync, repository `paperhurts/dm-notes`, a token for that repository, Connect. The app says what it will upload and download before it does anything.
- **`cargo tauri` on this PC was 2.10.1**, older than the project's 2.13.0. Done on 2026-12-21 (#134); the command was:

```powershell
cargo install tauri-cli --version 2.13.0 --locked
```

- **The installers** from this pass are in `src-tauri\target\release\bundle\` (`msi\doc-md_0.3.0_x64_en-US.msi`, `nsis\doc-md_0.3.0_x64-setup.exe`). They built; nobody installed them.

---

# M3 sync (#21): merged as PR #119 and on your phone; Windows is the one check left

Branch `issue-21-github-sync`, in the worktree `.claude/worktrees/issue-21-github-sync`. Your normal doc-md and your vault are untouched. **The commands in this file start from your doc-md folder** (the main checkout); I ran each of them with the full path to that folder in front.

What works without you (all done): the frontend and Rust tests (counts in `PROJECT_STATUS.md`), the build, the iOS compile check, the phone and desktop screens by hand in the browser (screenshots in `.verify/m3-*`), GitHub refusing a made-up token through the real transport, and the macOS keychain keeping and forgetting a throwaway value.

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

## Part 2: the iPhone: DONE, passed 2026-12-12

You connected the phone at 13:34 and ran the checks at 16:47–16:54 and 17:38. I confirmed each from the repository, the Mac's files and the phone's own sync state.

| Check | Result |
|---|---|
| Connect on the phone | Your 5 notes uploaded with their edit times |
| Phone → Mac | Notes arrive byte-identical, in the order of their edit times |
| Mac → phone | Your Mac edit was on the phone after its next sync |
| The same line edited on both (airplane mode) | The phone kept its text; "… (conflict from HK-21 2026-12-12 1653)" holds the Mac's; you saw the notice |
| **Write a note and put the phone away at once** | First try (16:38): **failed**, the note waited until you reopened the app. Fixed. Second try (17:38:59): in the repository 3 seconds later, on the Mac 56 seconds after that, without you touching either |

**If the phone app shows a blank screen or will not open:** it is a development build and loads its screens from this Mac. It works only while the Mac is on, on the same Wi-Fi, and the dev server is running. To start the server again (I ran this with the Mac's address written out, `192.168.0.204`, which is what the bracketed part prints on your home Wi-Fi):

```bash
cd .claude/worktrees/issue-21-github-sync && TAURI_DEV_HOST=$(ipconfig getifaddr en0) npx vite
```

That only works on the Wi-Fi the build was made on (the Mac's address is built into it). On another network, or after a change to the Rust side, build again with the phone plugged in and **unlocked until the app opens**, after stopping any earlier `tauri ios dev` (it holds port 5420):

```bash
cd .claude/worktrees/issue-21-github-sync && npx tauri ios dev HK-16
```

The TestFlight build after the merge has none of these ties.

## After both parts

- Pushed on your go-ahead (2026-12-12, 17:43) as **PR #119**, which closes #21 and #115, and merged on your word at 19:43 once CI had passed.
- **To get sync on the phone without the Mac:** GitHub → Actions → **iOS (TestFlight)** → Run workflow on `main`. About 20 minutes plus Apple's processing. Your notes are in the repository either way: if the phone ever comes up without them or without its connection, connect again in ☰ → Settings → GitHub sync and they come back.
- **Two things the test used on the Mac, neither needed after the merge.** The "doc-md (sync test)" app is a separate copy of the desktop app (start command at the end of Part 1); your real doc-md is not involved. The dev server is what the phone's development build loads its screens from (command under Part 2); the phone app opens only while it runs. Each stops when its terminal is closed, and nothing is lost when it does: the notes are on the devices and in the repository. The phone keeps the development build until you install from TestFlight.
- **The TestFlight build passed the put-away check** (2026-12-12): build 0.3.0 (7) went on over the development build with your notes and connection intact, and a note you wrote and put away at 20:11:00 was in the repository at 20:11:06. The phone no longer needs the Mac.
- **Windows** passed on 2026-12-15 with a scratch vault and a throwaway repository (#88, top of this file). Your real vault there is still to connect.
- The test left commits in `paperhurts/dm-notes`. It is private, and the history does no harm, but if you would rather start clean, delete the repository on github.com and create it again before you connect your real vaults.
- To remove what this test put on the Mac: the scratch vault is `.verify/sync-test-vault` in the worktree; the test app's settings are `~/Library/Application Support/com.docmd.app.synctest`; and Disconnect in the test app removes the token from the keychain.

---

# Ctrl+I / Cmd+I italic (#100): fixed by an outside PR, merged as PR #109

Someone you don't know (paarthjawalkar) sent a fix for #100 from a fork. I reviewed it for correctness and safety, resolved its one-line conflict with `main`, and merged it on your say-so (2026-12-12).

To see it, in the desktop app (after `git pull` on `main`, then `npm run tauri dev`):

1. Open any note and select a word.
2. Press **Cmd+I** (Ctrl+I on Windows). Expected: the word is wrapped in underscores, `_word_`, and shows as italic in the preview.
3. Press it again. Expected: the underscores are gone.

What I checked: the PR's own test fails without the fix and passes with it, all 616 frontend tests pass, the build is clean, and steps 1 to 3 work in the browser's demo mode on the Mac (Cmd+B still works too). Not tried: the native app and Windows; add it to your Windows pass (#88) if you like.

# M2, the Keep-style phone UI (#73, #84): done, your iPhone test passed 2026-12-11

Pushed as a PR from `issue-73-mobile-shell`. The test steps you ran are in this file's history at commit `70c18a8`.

## To get the new UI on your phone without the Mac
After the PR merges: GitHub → Actions → **iOS (TestFlight)** → Run workflow on `main`. About 20 minutes plus Apple's processing. Until then the phone has the dev build from the Mac, which only works while the Mac's dev server is running; reinstalling from TestFlight brings back the old build.

## Still open, when you have a moment
- **Autocorrect in notes is on**, as you asked, since Return in checklists behaved on your phone. If it ever adds blank lines with an external keyboard, the switch is in ☰ → Settings (that case is #98).
- **#88, Windows re-test:** done 2026-12-15, everything passed (top of this file).
- **TestFlight builds expire after 90 days.** The current one, `0.3.0.7`, was uploaded on Dec 12, 2026, so it runs out around Mar 12, 2027 (TestFlight shows the exact date); a new build resets the clock.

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
