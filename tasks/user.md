# M2 is built: the Keep-style phone UI (2026-12-09)

Branch `issue-73-mobile-shell`, **not pushed**. It passed in the browser and in the iOS simulator; what's left is the check only you can do, on your iPhone. Screenshots of what to expect are in `.verify/` (`m2-midnight-*.jpg`, `m2-hotdogstand-*.jpg`, and `m2-simulator-*.png` from the simulator).

## What changed
- **On the phone:** a home grid of note cards instead of the squeezed desktop layout. Tap a card to open the note; the toolbar sits above the keyboard. Pin, archive, labels and delete from the note's buttons or by pressing and holding a card.
- **On desktop:** the layout is the same. Three behaviours are new:
  - Your open tabs come back after a restart (#84).
  - "New note" with a name that already exists makes "Name 2" instead of replacing the note. Renaming onto an existing name is refused with a message.
  - Closing a tab right after typing no longer drops the last edit.
- **Autocorrect is off in notes, on purpose.** With it on, pressing Return in a checklist added an extra blank line in the simulator (#98). There's an experimental switch in ☰ → Settings if you want to see how the real keyboard behaves.

## 1. What the simulator already showed (nothing for you to do)
On the iPhone 18 Pro Max simulator (iOS 27.2): nothing sits under the clock or the home bar; "Take a note…" opens the keyboard by itself; the toolbar sits right on the keyboard and the page doesn't slide; ☐ adds a checkbox; Return continues a checklist; a checkbox can be ticked with the keyboard up or down. Two layout bugs turned up there and are fixed.

Not covered by the simulator: the on-screen keyboard's own Return key (I could only send hardware key presses), press-and-hold, and switching apps. Those are in step 3.

## 2. Desktop check on the Mac (5 minutes)
My dev servers and the simulator are stopped, so ports 5420 and 5422 are free.

```bash
npx tauri dev -- --no-default-features
```

1. Open two notes. Quit the app (tray → Quit), run the command again. **Both tabs are back, same one active.**
2. Right-click a note → Rename → type the name of another existing note. **A message says the name is in use; both notes are untouched.**
3. Click **+**, name the new note after an existing one. **You get "Name 2"; the original is untouched.**
4. Type in a note and close its tab within a second. Reopen it. **The text is there.**
5. Everything else looks and works as before (tree, tabs, preview, backlinks, search, graph, stickies).

## 3. iPhone check (15 minutes)
Plug in the phone, unlocked, on the home screen. Then (same command as M1; `192.168.0.204` is the Mac's address right now, `ipconfig getifaddr en0` if it changed):

```bash
npx tauri ios dev "HK-16" --host 192.168.0.204
```

This replaces the TestFlight build with a dev build until you reinstall from TestFlight. Your notes stay.

**Home**
1. You see your notes as cards, newest first. Nothing sits under the clock or the home bar.
2. The clock and battery at the top are readable (try a dark and a light theme in ☰ → Settings).
3. Type in the search bar: the grid narrows. Clear it.
4. Press and hold a card: a sheet with Pin, Archive, Labels, Delete. Pin it: it moves to **Pinned**.

**A new note**
5. Tap **Take a note…**. **The keyboard opens by itself** and the cursor is in the note.
6. **The toolbar sits right on top of the keyboard**, with no gap and no second "Done" bar. The page did not slide up.
7. Type a few words. There is no autocorrect and no automatic capital letter yet (see #98); everything else about typing should feel normal.
8. Tap ☐ in the toolbar, type an item, press Return: a new checkbox appears **and the next thing you type goes right beside it**, not on the line below. Add three items. (This is the one the simulator couldn't prove for the on-screen keyboard.)
9. **Tap a checkbox while the keyboard is open.** It ticks, and the keyboard stays.
10. Tap ⌄ (right end of the toolbar): the keyboard goes away. Tap a checkbox again: it toggles **without** bringing the keyboard back.
11. Tap the title, type "Test: list?", press Done. The title becomes "Test list".
12. Tap ← . The note is a card on the home grid.
13. Tap **Take a note…**, type nothing, tap ←. **No empty card appears.**

**In a note**
14. Open the test note → 📌 pins it. ⋮ → Labels: add a label, tick an existing one. ⋮ → Archive: you're back on the grid and the note is gone from it (☰ → Archive has it).
15. Open a long note, tap near the bottom: the cursor stays visible above the toolbar while you type.
16. Open a note, switch to another app for a few seconds, come back. **The same note is still open**, and what you typed is there.
17. ☰ → Archive → hold the test note → Delete → OK. It's gone.

**Files app**
18. Files → On My iPhone → doc-md → inbox: the notes you made are `.md` files. The pinned one starts with `pinned: true` between `---` lines.

**Optional, for #98**
19. ☰ → Settings → **Autocorrect and auto-capitals** on. Open a new note, tap ☐, type an item, press Return, type another. If the second item lands on a line *below* an empty checkbox, the bug is real on the on-screen keyboard too; if it lands beside the checkbox, tell me and I'll turn autocorrect on by default. Switch it back off afterwards if it misbehaves.

**If something is off:** ☰ → Settings → Debug log → Copy, and paste it to me along with what you saw. It records the keyboard and screen sizes.

## 4. Then
Tell me the results. If it passes I push the branch and open the PR (closes #84, and #73 once the build is on TestFlight).

## Also waiting on you
- **Nothing for #91 any more.** The undo bug I found while reviewing the editor is fixed and merged (PR #99), along with #96, #97 and #106. Those fixes are in this branch too: `main` was merged in on 2026-12-11, so the desktop check above also covers them together with the M2 changes.
- **#88, Windows re-test** (about 10 minutes next time you're on the PC): `git pull`, `npm ci`, `cargo tauri dev`, then the #88 checklist plus step 2 above.
- **TestFlight:** the current build `0.3.0.5` expires Mar 9, 2027. After this PR merges: GitHub → Actions → iOS (TestFlight) → Run workflow on `main` to get the new UI without the Mac.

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
