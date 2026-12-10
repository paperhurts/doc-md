# The daily note uses your local date (#96, 2026-12-10): OK'd, PR open

Branch `issue-96-daily-note-local-date`. You OK'd this handoff on 2026-12-10, so it is pushed and the PR is open. Merging it is your call. The steps below are kept in case you want to run them again.

## What was wrong
doc-md took "today" from UTC time, not from your clock. From 7 pm Eastern until midnight, UTC is already on tomorrow, so Cmd+D opened, and created, **tomorrow's** daily note. A screenshot taken with no note open went into tomorrow's note as well, and `{{date}}` in a template was a day ahead.

## What changed
"Today" is now the date on your computer's clock: for the daily note, for screenshots that go to the daily note, and for the template variables. `{{datetime}}` shows your local time too. It used to show UTC time.

Nothing is renamed or moved. A daily note you made on an evening before this fix is still in the file dated one day later.

## Where to run it
The fix is in its own folder (a git worktree), not in `~/dev/doc-md`:

```bash
cd /Users/codegirl/dev/doc-md/.claude/worktrees/stoic-germain-a335f2
```

The browser check uses port **5426**, so it does not collide with the #91 handoff on 5425. I left nothing of mine running.

## 1. Automated check (10 seconds, any time of day)

```bash
npx vitest run src/lib/services/templates.test.ts
```

Expect `Tests  17 passed (17)`. The tests set the clock to 23:30 in New York, 00:30 in Tokyo, 23:30 on New Year's Eve in Los Angeles and 00:05 in Berlin, and check that the daily note and every date variable use the local date. All 17 fail without the fix.

## 2. Browser check (1 minute, demo notes only)

```bash
npx vite --port 5426 --strictPort
```

Open http://localhost:5426 in any browser. It shows a demo vault that lives in memory; none of your notes are involved.

1. Press Cmd+D.
2. **A tab opens named after today's date as your Mac's clock shows it**, for example `2026-12-10.md`, and the note's heading is the same date.

**Do this one between 7 pm and midnight if you can.** Those are the hours when the old code picked tomorrow. Earlier in the day the old and the new code open the same note, so the check only shows that nothing broke.

Stop the server with Ctrl+C.

## What I checked, and what I could not
- **Automated:** the 17 new tests, the full suite (166 tests) and the production build.
- **By hand, in a browser (mock mode), with the browser's clock set to 23:36 New York time**, the moment the bug was first seen: Cmd+D and Ctrl+D both open `2026-12-09.md` headed `# 2026-12-09`, while UTC is already on the 10th. With the clock at 00:30 Tokyo time the note is `2026-12-10.md`, while UTC is still on the 9th.
- **Not by hand:** the desktop app and the phone. The change is date arithmetic in one file that every platform shares, and it makes no call into the desktop side. There is no desktop step in this handoff for that reason; say so if you want one.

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
