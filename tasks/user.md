# M1 (#72): doc-md runs on your iPhone. One desktop check before I push

Branch `issue-72-ios-foundation` (local on the Mac, **not pushed yet**).

## Where things stand
- **iPhone (done, you confirmed 2026-12-09):** the dev build installs and launches on your iPhone 16 Pro Max.
  - Notes save, survive a relaunch, and show in Files → On My iPhone → doc-md.
  - No zoom when typing, and the desktop Stick button is gone.
- **Why a desktop check:** getting there needed **Tauri 2.10 → 2.13**, because iOS 27 kills apps built with Xcode 27 that don't use the newer "scene" lifecycle. That upgrade also changes the desktop app's runtime, so the desktop needs one more look before I push.

## Test: desktop app on the Mac (~10 min first build)
1. Tell me you're done with the phone for now. I'll stop the phone's dev server, since the desktop app needs the same port.
2. Run `npx tauri dev -- --no-default-features` in `~/dev/doc-md`. The flag after `--` goes to cargo and skips the Whisper engine, which would need CMake. (With npm it needs two: `npm run tauri dev -- -- --no-default-features`.)
3. Expect:
   - The doc-md window opens, and a doc-md icon appears in the **menu bar** with Show / Toggle sticky notes / Quit.
   - **Open a vault folder:** make a scratch folder with a `.md` file in it. Edit that file in TextEdit and save; doc-md updates within a second (the file watcher).
   - **Commands → "Pop out as sticky note"** opens a sticky window. The 📌 Stick button above the editor does the same.
   - **Settings (⌘,):** the Display (zoom), Screenshot and Transcription sections are all there. **⌘+ / ⌘-** zoom the UI.
4. Quit from the menu-bar icon.

Tell me "desktop passed" (or what broke). Then I push and open the PR. CI there builds Linux desktop, the full Whisper build, and an iPhone compile check.

Windows: worth a quick run of the same checks when you're next on the PC (`git pull`, `cargo tauri dev`). The Tauri upgrade affects it too.

## Using doc-md on your phone meanwhile
This is a **development build**: it loads its screens from the Mac. It only works while the Mac's dev server is running and the phone is on the same Wi-Fi. The real everyday version comes from TestFlight (Phase C below), which has everything built in.

## Phase C: TestFlight (your Apple setup, any time)
RELEASING.md → iOS → One-time setup:
1. App Store Connect app record for `com.paperhurts.docmd`.
2. An **Admin** API key.
3. 3 GitHub secrets (`APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY_P8`). The team ID no longer needs a secret.
4. Add yourself as a TestFlight tester.

Then I run the TestFlight workflow.
