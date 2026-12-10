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
