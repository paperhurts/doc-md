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
- **#91, a bug I found while reviewing the editor (not caused by M2, it is in v0.3.0):** on desktop, press Undo right after switching tabs and the note you're looking at is replaced by the previous tab's text, then auto-saved. Until it's fixed, avoid Ctrl+Z immediately after changing tabs; Ctrl+Y brings the text back if it happens. You started a separate session for the fix; it works on its own branch and will hand you its own test steps.
- **#88, Windows re-test** (about 10 minutes next time you're on the PC): `git pull`, `npm ci`, `cargo tauri dev`, then the #88 checklist plus step 2 above.
- **TestFlight:** the current build `0.3.0.5` expires Mar 9, 2027. After this PR merges: GitHub → Actions → iOS (TestFlight) → Run workflow on `main` to get the new UI without the Mac.
