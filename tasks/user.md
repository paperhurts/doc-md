# Ctrl+D / Ctrl+K on the Mac no longer change the note (#97): tested, PR open (2026-12-10)

You ran check 2 (the real app) on 2026-12-10 and every step passed; in check 1 (the browser) you got as far as step 5 without a problem. Branch `issue-97-mac-ctrl-d` is pushed and its PR is open; merging it closes #97. Nothing more for you to do here except say when to merge. The steps are kept for the record.

## What was wrong
On a Mac, with the cursor in a note:
- **Ctrl+D** deleted the character after the cursor, then opened the daily note.
- **Ctrl+K** deleted the rest of the line, then opened the command palette.

A second later auto-save wrote the note with the text missing. Cmd+D and Cmd+K were fine, and so were Windows and Linux.

## What changed
- Ctrl+D and Ctrl+K in the editor now only open the daily note and the palette. The same goes for Ctrl+Shift+F (search) and Ctrl+Shift+E (view mode), which used to stretch the selection behind your back.
- Settings → Keyboard Shortcuts shows ⌘ on a Mac. The README says which keys work on which computer.
- Ctrl+B, Ctrl+E and the other Mac cursor keys still do what they do in every Mac text field. Bold, code and the other formatting shortcuts are ⌘ on a Mac, as before.

## Where to run it
The fix is in its own folder (a git worktree), not in `~/dev/doc-md`:

```bash
cd /Users/codegirl/dev/doc-md/.claude/worktrees/nervous-khorana-5783cf
```

Both checks use port **5423**. I stopped my own server on it, so start a fresh one as shown.

## 1. Browser check (2 minutes, demo notes only)

```bash
npx vite --port 5423 --strictPort
```

Open http://localhost:5423 in Chrome or Safari. It shows a demo vault that lives in memory; none of your notes are involved.

1. Click `Welcome.md`. Click in the line "This is a **demo vault** running in browser mode.", just after the word "This".
2. Press **Ctrl+D**. A daily note opens in a new tab.
3. Click the `Welcome.md` tab. **The line is unchanged.** (Before the fix, the character after the cursor was gone.)
4. Click after "This" again and press **Ctrl+K**. The command palette opens. Press Esc. **The line is still whole.** (Before the fix, everything after the cursor on that line was gone.)
5. Do steps 1 to 4 again with **Cmd+D** and **Cmd+K**. Same result. If the browser opens its own bookmark box on Cmd+D, the browser took the key; skip it here and try it in step 2.
6. Press Ctrl+K, type `Settings`, press Enter, and scroll to **Keyboard Shortcuts**. The keys read ⌘K, ⌘D, ⌘Shift+F and so on. The screenshot hotkey stays Ctrl+Shift+S, which is correct.

Stop the server with Ctrl+C.

## 2. The real app, on your vault (5 minutes, plus a first build)
This is the check that counts for daily use: the desktop app runs on Safari's engine, and I could only test in a Chrome-based browser.

If another doc-md window is open, quit it first (tray icon → Quit). When I wrote this, the #91 test app was still running from its own folder. Then, in the folder above:

```bash
npx tauri dev --config '{"build":{"devUrl":"http://localhost:5423","beforeDevCommand":"npx vite --port 5423 --strictPort"}}' -- --no-default-features
```

The first run in this folder builds the Rust side from scratch: several minutes and about 4 GB of disk (the Mac has 41 GB free). I did not launch it myself, because the #91 app was open and a second doc-md window would have landed in the middle of your testing. It is the same command as the #91 check with the port changed, and I checked the options against `npx tauri dev --help`.

1. Make a note called `scratch` and type `one two three` in it.
2. Click after "one" and press **Ctrl+D**. Today's daily note opens (it is created if you have none yet, as always).
3. Go back to `scratch`. **It still says `one two three`.**
4. Click after "one" and press **Ctrl+K**. The palette opens; press Esc. **Still `one two three`.**
5. Try **Cmd+D** and **Cmd+K** the same way.
6. Press **Cmd+,** and look at Keyboard Shortcuts: ⌘ keys.
7. Delete `scratch` when you are done.

If any step differs, tell me which step and what the line looked like afterwards.

## What I checked, and what I did not
- `npm test`: 182 pass on the branch as pushed (rebased onto the #96 fix), 16 of them new. 13 of the new ones fail without the change; the other 3 are controls that pass either way.
- `npm run build`: fine.
- In the Claude app's browser on this Mac: all the keys in check 1, with the note's text compared before and after, plus every ⌘ and Ctrl key the README now lists for the Mac. With the fix switched off, Ctrl+K cut the Welcome line down to "This ".
- **The desktop app (check 2) was your check:** passed on 2026-12-10.
- **Not checked by anyone:** Windows, Linux. They run the same code as before for these keys.

## When this merges
`CHANGELOG.md`, `PROJECT_STATUS.md` and this file will conflict with the #73 and #91 branches, because all three add text in the same places. Keep everyone's text. No code file overlaps.

## Other things I found (filed, not fixed)
- **#100** Ctrl+I / Cmd+I does not make text italic. It selects the whole line instead.
- **#101** Cmd+D (Ctrl+D on Windows) leaves most of the daily note selected when it opens, so the next key you type replaces that text. Cmd+Shift+G also opens the editor's find box behind the graph.
- **#102** The command palette and the tooltips still say "Ctrl" on a Mac, and two hints are wrong.
- **#103** The "100%" zoom badge flashes when you change any setting.
- **#104** Search ignores its 20-result limit.

---

# Undo after switching tabs (#91): tested, PR open (2026-12-10)

You ran the checks below on 2026-12-10 and they passed. Branch `issue-91-undo-across-tabs` is pushed and its PR is open; merging it closes #91. Nothing more for you to do here except say when to merge. The steps are kept for the record.

## What was wrong
In the desktop app (v0.3.0 and earlier): open one note, open a second note, press Cmd+Z in the second one. The second note turned into a copy of the first, and a second later auto-save wrote that into the second note's file. Redo brought it back, but only if you noticed in time.

## What changed
Each open note now has its own editor, so Undo only undoes what you typed in the note you are looking at.

Two things behave differently, on purpose:
- **A tab's undo history starts fresh each time you switch to it.** Type in A, go to B, come back to A: Cmd+Z in A does nothing. (Before the fix, that Cmd+Z was the bug.) Keeping the history across tab switches is #95.
- **Transcript lines, and changes another program makes to an open note, can no longer be undone from doc-md.** Undoing them used to save the older text over the file. What you typed before they arrived can still be undone.

## Where to run it
The fix is in its own folder (a git worktree), not in `~/dev/doc-md`:

```bash
cd /Users/codegirl/dev/doc-md/.claude/worktrees/bold-poincare-5e545c
```

Both checks use port **5425**. Port 5420 was taken tonight by the M2 session's dev server (branch `issue-73-mobile-shell`), so `http://localhost:5420` shows that branch, without this fix. I did not touch that server, and I left nothing of mine running.

## 1. Browser check (2 minutes, demo notes only)

```bash
npx vite --port 5425 --strictPort
```

Open http://localhost:5425 in any browser. It shows a demo vault that lives in memory; none of your notes are involved.

1. Click `Ideas.md`, then `Welcome.md`.
2. Click in the Welcome text and press Cmd+Z. **Nothing changes**: the note still starts with "Welcome to doc-md". (Before the fix, the Ideas text appeared here.)
3. Type a word in Welcome. Click the `Ideas.md` tab and type a word there.
4. Click the `Welcome.md` tab: **your word is there.** Press Cmd+Z: nothing happens, because the history started fresh when you came back.
5. Click the `Ideas.md` tab: **its word is there too.**

Stop the server with Ctrl+C.

## 2. The real app, on your vault (5 minutes)
If another doc-md window is open, quit it first (tray icon → Quit), so you know which one you are testing. Then, in the same folder:

```bash
npx tauri dev --config '{"build":{"devUrl":"http://localhost:5425","beforeDevCommand":"npx vite --port 5425 --strictPort"}}' -- --no-default-features
```

The long `--config` part only moves this run to port 5425. I ran this exact command tonight: the first build took 8 minutes and is cached now, so the window should come up much faster.

This was a data-loss bug, so use two throwaway notes, not ones you care about:

1. Click **+** above the file list, name the note `undo test a`, type `AAA` in it. Click **+** again, name it `undo test b`, type `BBB`. Wait two seconds for auto-save.
2. In `undo test b`, press Cmd+Z a few times. **Only `BBB` goes away.** The note never shows `AAA` or the other note's title.
3. Click the `undo test a` tab: **`AAA` is still there.**
4. A change from outside: leave `undo test a` open in doc-md. In Finder, open the same file with TextEdit, add a line, and save. Within a few seconds **the new line shows up in doc-md**. Click in the doc-md editor and press Cmd+Z: **the new line stays.**
5. Select a word: the formatting toolbar appears and Bold works. Switch between MD, Split and Preview: the text stays the same.
6. Delete the two test notes (right-click → Delete), then quit from the tray icon, or press Ctrl+C in the terminal.

If a note ever shows the wrong text, Cmd+Shift+Z (Redo) puts it back. Tell me which step it was and what you saw.

## What I checked, and what I could not
- **Automated:** 11 new tests. Six of them fail without the fix; all pass with it. The full suite and the production build pass.
- **By hand, in a browser (mock mode):** the steps in check 1, plus Cmd+D from inside a note (the daily note opens and you can keep typing without clicking), the formatting toolbar, the three view modes, and a kanban note.
- **Not by hand:** the desktop app itself. I started it once to make sure the command in check 2 works, then closed it without touching your notes. Step 4 (a change from another program) is covered by an automated test of the same code, but only you can try it in the real app.

## Found while testing
- **#96:** in the evening, the daily-note shortcut opened *tomorrow's* note, because the date was taken in UTC. Fixed and merged since (section below).
- **#97:** on a Mac, **Ctrl**+D inside a note deleted the character after the cursor before opening the daily note. Fixed and merged since (section above).

---

# The daily note uses your local date (#96): done, merged 2026-12-10

Merged to `main` as PR #105. Nothing left for you to do.

- **What was wrong:** doc-md took "today" from UTC time. From 7 pm Eastern until midnight, Cmd+D opened, and created, **tomorrow's** daily note. A screenshot taken with no note open went there too, and `{{date}}` in a template was a day ahead.
- **What changed:** "today" is the date on your computer's clock, for the daily note, for screenshots that go to it, and for the template variables. `{{datetime}}` shows local time now. It used to show UTC time.
- **Your older notes:** nothing is renamed or moved. A daily note you made on an evening before this fix is still in the file dated one day later.
- **What you tested:** the automated check (17 tests that set the clock themselves) and the browser check, in the morning. In the morning the old and the new code open the same note, so the first evening you press Cmd+D after 7 pm in a build that has this fix is the live confirmation: it opens today's note.
- **Not checked by hand:** the desktop app and the phone. The change is date arithmetic in one file that every platform shares.

---

# doc-md is on your iPhone 🎉 (M1 done, 2026-12-10)

## What you have
- **doc-md from TestFlight**, build `0.3.0.5`, on your iPhone. It works without the Mac, and your notes live in Files → On My iPhone → doc-md as plain `.md` files.
  - Notes survive app updates.
  - Today's screens are the desktop layout squeezed onto the phone, with a temporary **Files** button. The Keep-style phone UI is M2 (#73).
- **New iPhone builds:** GitHub → Actions → **iOS (TestFlight)** → Run workflow (on `main`), or any `v*` release tag.
  - About 20 minutes, plus Apple's processing time.
  - TestFlight builds expire **90 days after upload** (this one on Mar 9, 2027), so rebuild every ~80 days even with no changes.
- **Live-edit loop on the Mac**, when you want to see changes instantly on the phone: RELEASING.md → iOS → "Dev loop on the Mac".
  - Plug in the phone, unlocked, then `npx tauri ios dev "HK-16" --host <Mac IP>`.
  - The dev build *replaces* the TestFlight one until you reinstall from TestFlight. Your notes stay.

## Next time you're on the Windows PC: #88 (about 10 min)
Tauri was upgraded 2.10 → 2.13 for the iPhone, and that changes the desktop app too. Mac and Linux are verified; Windows isn't yet.
1. `git pull`, then `npm ci`, then `cargo tauri dev`.
2. Run through the #88 checklist: tray, file watcher, stickies, screenshot hotkey, transcription, zoom, image paste.

## What's next (your pick)
- **M2 mobile shell (#73):** Keep-style home grid, a full-screen note editor, and the keyboard toolbar. Pairs well with **#84**, reopening your last note after the app reloads.
- **M3 sync (#21):** notes sync between the phone and desktop through your private `paperhurts/dm-notes` repo. That's the step that actually lets you retire Google Keep.
