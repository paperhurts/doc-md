# M1 (#72) Phase A: test before I push

Branch `issue-72-ios-foundation` (local on the Mac, **not pushed yet**). It gets doc-md ready to build for the iPhone. Nothing is on the phone yet; that's Phase B, once Xcode is ready.

## What changed
- **Desktop:** nothing should look or behave differently. Internally the tray and the file watcher now only compile for desktop.
- **Phone build:**
  - The vault is always `doc-md` inside the app's Documents folder (visible in the Files app).
  - Desktop-only features are hidden: screenshot capture, transcription, sticky notes, UI zoom.
  - The file tree is a **Files** button (temporary until the real Keep-style shell, #73).
- **Small fix everywhere:** an open vault with no notes used to say "No vault open". It now says "No notes yet" with a **New note** button.

## Test 1: phone behavior in a browser (2 min)
1. In Terminal, in `~/dev/doc-md`, check the ports are free: `lsof -i :5420 -i :5422`. No output means free.
2. Run `npm run dev`.
3. Open http://localhost:5420/?mobile=1
4. Expect:
   - Header shows **Files · Commands · Graph · Search**. No vault name, and no backlinks panel on the right.
   - **Files** opens the file tree. There's no "Switch" button, and tapping a note opens it and closes the tree.
   - **Commands** has no "Capture screenshot", "New transcription note", "Transcribe in this note", "Pop out as sticky note" or "Toggle sticky notes".
   - **Commands → Settings** has no Display (zoom), Screenshot or Transcription sections.
   - **Commands → New note** makes a note you can type in. In a line starting `- [ ] `, Enter continues the checklist.
5. Open http://localhost:5420/ (without `?mobile=1`). It should look exactly like before, with sidebar, backlinks and everything in the palette.
6. Ctrl+C in Terminal to stop the dev server.

## Test 2: desktop app still fine (Mac, ~10 min first build)
1. Run `npm run tauri dev -- --no-default-features`. That flag skips the Whisper engine, which would need CMake.
2. Expect:
   - The doc-md window opens, and a doc-md icon appears in the **menu bar** with Show / Toggle sticky notes / Quit.
   - Open a vault folder (for example a scratch folder with a .md file), then edit that file in TextEdit and save. doc-md updates within a second (that's the file watcher).
   - Commands → "Pop out as sticky note" opens a sticky window.
3. Quit from the menu-bar icon.

Tell me "Phase A passed" (or what broke). Then I push the branch and open PR 1. CI there also compile-checks the iPhone build.

## Phase B: after Xcode finishes installing
1. Open Xcode once and let it finish installing components. Installing the iOS Simulator is fine now that there's room.
2. Xcode → Settings → Accounts: sign in with your Apple ID.
3. In Terminal (these need your password):
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   sudo xcodebuild -license accept
   ```
4. Tell me. I'll install CocoaPods, compile for iOS locally, and run `npm run tauri ios init`, which creates the Xcode project, and I'll commit it.
5. Then plug in the iPhone. It needs Settings → Privacy & Security → **Developer Mode** on, and Settings → Safari → Advanced → **Web Inspector** on. I'll run `npm run tauri ios dev`. When macOS asks if node may accept incoming connections, click **Allow**.

## Phase C: Apple account setup (any time, needed for TestFlight)
See the #72 checklist or RELEASING.md → iOS → One-time setup: App Store Connect app record for `com.paperhurts.docmd`, an **Admin** API key, 4 GitHub secrets, and add yourself as a TestFlight tester.
