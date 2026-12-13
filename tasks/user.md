# M4, import from Google Keep (#74): built; your test is the last step

Branch `issue-74-keep-import`, in the worktree `.claude/worktrees/exciting-rosalind-015603`. Nothing is pushed. Your normal doc-md, your vault and your phone are untouched. **The commands in this file start from your doc-md folder** (the main checkout); I ran each of them with the full path to that folder in front.

**What it is:** a command on the computer, **Import from Google Keep…** (command palette, Ctrl/⌘ + K). You choose the unzipped `Takeout/Keep` folder, it shows what it found, and after **Import** it writes one note per Keep note into `keep/`, pictures into `attachments/keep/`, and gives a report. Each note keeps the date it was last edited in Keep, so the phone's grid shows them in the order you know. It never replaces a file, and running it twice imports nothing twice.

**What works without you (all done):** the frontend and Rust tests (counts in `PROJECT_STATUS.md`), the build, the iOS compile check, and the whole flow by hand in the browser with an invented export of 30 files: the preview, the report, the notes on the desktop and on the phone screen, checkboxes that tick in both, the phone grid in Keep's order. Screenshots: `.verify/m4-*.jpg`.

**What only you can do:** click through the system's folder dialog in the real app (my tools cannot drive a development build's window), and bring your own export.

## What I need from you first

1. **Your export.** [takeout.google.com](https://takeout.google.com) → **Deselect all** → tick **Keep** → Next step → Create export. When Google's e-mail arrives, download the `.zip` and unzip it. Tell me where the `Takeout` folder is (for example "it's in Downloads").
2. **Two or three notes you do not mind me reading:** one plain text note, one checklist with labels, one with a picture. Tell me their file names inside `Takeout/Keep/`. I read only those, to compare today's real format with my invented test notes.

I will not open your other notes. Over the whole folder I only run `node scripts/keep-check.mjs survey <folder>`, which prints counts: how many files of each type, which JSON field names occur, how many notes are pinned, archived, untitled or in the trash, how many attachments are missing. No titles, no text, no labels.

## Part 1: the invented export in the real app (about 2 minutes)

This checks the one thing I could not: the real folder dialog and the real file system.

1. **Start the test app.** Tell me "start the import test app", or run this yourself (I ran exactly this; the window opens after about half a minute, longer the first time):

```bash
cd .claude/worktrees/exciting-rosalind-015603 && npx tauri dev --config '{"identifier":"com.docmd.app.keeptest","build":{"devUrl":"http://localhost:5427","beforeDevCommand":"npx vite --port 5427 --strictPort"},"app":{"windows":[{"title":"doc-md (import test)","width":1200,"height":800,"resizable":true,"fullscreen":false,"disableInputAccessoryView":true}]}}' -- --no-default-features
```

   A window titled **doc-md (import test)** opens on an almost empty scratch vault (`keep-test-vault`, one Welcome note). It is a separate copy of the app with its own settings; it does not sync.

2. **Put the invented export's path on the clipboard** (I ran this without the last step, `| pbcopy`, so as not to replace what was on your clipboard; the path it prints is the right folder):

```bash
cd .claude/worktrees/exciting-rosalind-015603 && printf %s "$PWD/src/lib/services/__fixtures__/keep-takeout/Keep" | pbcopy
```

3. In the test app press **⌘K**, type `keep`, press **Return** ("Import from Google Keep…").
4. The Mac's folder dialog opens. Press **⌘⇧G**, paste (**⌘V**), press **Return**, then **Open**. (If macOS asks whether doc-md may access a folder: Allow.)
5. **Expected, before anything is written:** "In **keep-takeout/Keep**: 27 notes to import into keep/. 4 attachments to copy into attachments/keep/. 1 more is named by a note but not in the export. 1 note in Keep's trash will be skipped. 2 files are not readable as a note and will be listed."
6. Press **Import 27 notes**. **Expected report:** Notes imported 27 · Pictures 3 · Other attachments 1 · Skipped (in Keep's trash) 1 · Not imported 2 (`Broken.json`, `Not a note.json`) · Imported with something missing: `Lost picture.json`.
7. Press **Done**. A `keep` folder is in the file tree. Open `keep/Groceries.md`, switch to **Preview** (top right of the editor) and tick a box.
8. Run the import once more (steps 3 to 6). **Expected:** Notes imported **0**, Already in the vault **27**, Pictures 0.
9. **Tell me "sample done"** (and anything that looked off). I then check from here that the files carry Keep's dates and that every note matches the export.

## Part 2: your export, into a scratch vault (rehearsal, about 5 minutes)

Nothing reaches your real vault or your phone in this part.

1. Tell me "ready for part 2". I point the test app at a fresh, empty scratch vault and run the counts-only survey over your export, so we know what to expect: how many notes, how many pictures, how many in the trash.
2. In the test app: **⌘K** → `keep` → **Return**, choose your `Takeout/Keep` folder (choosing `Takeout` works too), read the preview, press **Import**.
3. **Tell me the numbers in the report.** If it lists files that were not imported, their names are your note titles: tell me how many there are and what the message after the colon says, not the names (unless you do not mind).
4. I run the check script (`verify`): for every note of the export that is not in Keep's trash, is there an imported note with the same dates, the same text, the same checklist and the same labels? It prints counts.
5. **Spot-check ten notes of your choice** in the test app against Keep: a long one, a checklist, one with labels, one with a picture, a pinned one, an archived one, an untitled one, one with an odd title, your oldest and your newest.

## Part 3: for real, and onto the phone

1. Tell me **which vault on the Mac syncs with your phone today**. In the sync test it was the "doc-md (sync test)" app with its vault inside `.claude/worktrees/issue-21-github-sync/.verify/`. If that is still the one, the command is the one from Part 1 with `com.docmd.app.synctest` and "doc-md (sync test)" in place of the two names; I will give it to you exactly, once I know.
2. Run the import there, same steps. The report should match Part 2's.
3. Leave the app open and let it sync. The notes go up in one sync; pictures go up one by one, and GitHub allows about 500 uploads an hour, so a large photo collection takes a while (sync carries on by itself; the survey tells us the number beforehand).
4. **On the phone**, after its next sync: the Keep notes are in the grid, newest edit first, mixed in by date with your other notes; pinned ones under Pinned; archived ones under ☰ → Archive; labels as chips. Open an old note: the line at the bottom reads "Edited" with its Keep date, not today's. Tick a checklist item.
5. **Tell me "test passed"** (or what was off). Only then do I push the branch and open the pull request.

## To undo an import

Imported notes are in `keep/` and their attachments in `attachments/keep/`, and nowhere else. Deleting those two folders undoes it; on a synced vault the deletion travels to the other devices. I will not delete anything without your word.

## Worth knowing

- **Untitled Keep notes** are named by the date and time they were created (`2021-03-04 1722`). The phone shows such a note without a title, as Keep did; in the desktop's file list you see the date.
- **Labels are case-sensitive in doc-md.** A Keep label "Shopping" and an existing doc-md label "shopping" show as two chips.
- **Not carried over:** colours, who a note was shared with, reminders, and bold / italics / headings inside a note (the text comes over plain; #125).
- **Two things that look wrong in Split view and are not the import** (they are on `main`, with every note): the preview pane shows `[ ]` next to each checkbox (#126) and shows a note's frontmatter as a big heading (#127). Preview mode and the phone are fine. Also: the preview pane joins lines that have no blank line between them (#124), which line-by-line Keep notes show most.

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
- **Windows** cannot be tested from here: connect your real vault there once the PR is merged; the steps are the same as part 1, and I added the Windows-specific points to #88.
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
- **#88, Windows re-test** (about 10 minutes next time you're on the PC): `git pull`, `npm ci`, `cargo tauri dev`, then the #88 checklist. It now also covers this work's desktop changes: tabs reopening after a restart, "New note" never replacing an existing note, renames onto a taken name being refused.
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
