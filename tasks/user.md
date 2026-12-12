# M2, the Keep-style phone UI (#73, #84): done, your iPhone test passed 2026-12-11

Pushed as a PR from `issue-73-mobile-shell`. The test steps you ran are in this file's history at commit `70c18a8`.

## To get the new UI on your phone without the Mac
After the PR merges: GitHub → Actions → **iOS (TestFlight)** → Run workflow on `main`. About 20 minutes plus Apple's processing. Until then the phone has the dev build from the Mac, which only works while the Mac's dev server is running; reinstalling from TestFlight brings back the old build.

## Still open, when you have a moment
- **Autocorrect in notes is off (#98).** In the simulator, having it on made Return in a checklist add a blank line. If you didn't try it during the test: ☰ → Settings → **Autocorrect and auto-capitals** on, make a checklist in a new note, press Return, type. If the second item lands beside its checkbox, tell me and I'll turn autocorrect on by default.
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
