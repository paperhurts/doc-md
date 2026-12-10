# Session scratchpad

## 2026-12-09: M2 mobile shell (#73) + reopen open notes (#84). IN PROGRESS

Plan (approved by Sid 2026-12-09): `~/.claude/plans/jolly-churning-bentley-of-af44620e-d5c3-4565-90c2-30b83263278c.md`.
Branch `issue-73-mobile-shell`, one PR. Not pushed until Sid passes the handoff test.

Sid's calls: download the iOS 27.2 simulator runtime; frontmatter hidden in the phone editor; photo buttons wait for M5 (#75).

- [x] 0. Branch, baseline green (149 vitest), simulator runtime downloaded (iOS 27.2, 8.3 GB)
- [x] 1. Pure services + tests: frontmatter, paths, noteNames, noteCards, session (commit 1bba611)
- [x] 2. Store hardening + #84: save queue, rename/delete ordering, no silent overwrites (TS + Rust), linkIndex.removeFile, session restore (fa0ed34)
- [x] 3. Modified times (Rust + mock) + `syncWithTree` + `refreshFromDisk` (fa0ed34)
- [x] 4–7. Shell built: routing, note screen, keyboard toolbar, viewport tracking, home grid, drawer, sheets, settings, debug log, lifecycle; M1 stopgaps removed from App.svelte (a8ad289, d11ba1f)
- [x] 4. Keyboard go/no-go on the simulator (iPhone 18 Pro Max, iOS 27.2): PASSED late on 2026-12-09. Keyboard opens from "Take a note…", toolbar flush on the keyboard, no page pan, ☐ button, Return continues a checklist, checkbox taps with keyboard open and closed. Fixed there: toolbar home-indicator padding, keyboard threshold. Autocorrect turned off by default: with it on, Return wrote two line breaks (#98)
- [x] Verify: 327 vitest, build, 26 cargo (`--no-default-features`), iOS cargo check, 10 screenshots at 390×844 in `.verify/` (Midnight + Hot Dog Stand), desktop unchanged + tabs survive a reload + rename guard (browser)
- [x] Docs: MOBILE ("As built"), README ("On the phone"), PLAN, PROJECT_STATUS, CHANGELOG (Unreleased), TECHNICAL_CONTEXT, RELEASING
- [x] Issues: #73 amended + progress, #84, #75, #21, #74 notes; filed #91 (desktop undo bug, found in review), #92, #93, #94
- [x] Handoff written: tasks/user.md
- [ ] Sid: desktop check on the Mac + iPhone check (tasks/user.md)
- [ ] After Sid confirms: push `issue-73-mobile-shell`, open the PR (closes #84; #73 after TestFlight), bind it, watch CI
- [ ] #91: Sid started a separate session for it (own worktree and branch); check its result before telling Sid it is done
- [ ] #98: after Sid's phone test, decide whether autocorrect can be on by default

**Simulator how-to for next time** is in RELEASING.md → Mac toolchain notes → Simulator (slow first boot on this 8 GB Mac, reading the app's debug log and saved notes from the Mac).

## 2026-09-27 → 2026-12-10: M1 (#72) on the Mac. DONE, SESSION CLOSED

Plan: ~/.claude/plans/vast-yawning-clover.md (three phases, two PRs).

**Phase A (code, no Xcode needed).** Done on `issue-72-ios-foundation`, not pushed.
- [x] package-lock.json synced (npm ci was failing)
- [x] Rust: tray + notify watcher cfg(desktop), watcher mobile stubs, phone vault recomputed each launch + canonicalized, 2 tests
- [x] tauri.ios.conf.json + Info.ios.plist
- [x] platform.ts (+9 tests); App/palette/settings/FileExplorer gating (+8 tests); M1 layout stopgap; empty-vault fix
- [x] ci.yml ios-check; ios.yml TestFlight (Xcode 26.6 on macos-26)
- [x] Docs: RELEASING iOS section, TECHNICAL_CONTEXT gating, MOBILE/PLAN status, README
- [x] Browser check at ?mobile=1 (390x844) + desktop unchanged
- [ ] Sid: handoff tests (tasks/user.md) → then push + PR 1

**Mac setup**
- [x] Disk: was 97% full (Xcode blocked). Removed 2 Ollama models (Sid OK'd), Sid uninstalled WoW → 145 GB free
- [x] Rust 1.98.1 + aarch64-apple-ios(-sim)
- [x] Xcode 27.2 installed (iOS 27.2 SDK + simulator); xcode-select + license done (2026-12-09)
- [x] brew install cocoapods xcodegen
- [ ] Sid: `sudo xcodebuild -runFirstLaunch`; Apple ID in Xcode + Apple Development certificate (0 signing identities so far)
- [x] Local iOS `cargo check` clean, after bumping swift-rs 1.0.7 → 1.0.9 (Xcode 27 swiftbuild fix, commit 61b7ada)

**Phase B: first device run, 2026-12-09.** The app installs, then iOS 27 traps it at launch (no UIScene lifecycle; tao 0.34.8 predates scenes). Sid chose to **upgrade Tauri**:
- [x] tauri 2.10.3 → 2.13 (tao 0.38), tauri-build 2.8, dialog 2.9, global-shortcut 2.4; npm @tauri-apps/api 2.13 + plugin-dialog 2.9
- [x] Info.ios.plist: `UIApplicationSceneManifest` (scenes opt-in)
- [x] Verify: npm test/build, desktop cargo test, iOS cargo check, `tauri ios dev` on HK-16 (app stays up, vault created, notes saved)
- [x] Team ID in tauri.ios.conf.json (Sid OK'd); ios.yml team secret optional
- [x] Device fixes: no focus zoom (viewport), Stick hidden, flat vault (Documents root). Sid confirmed all three on the phone
- [x] Docs: RELEASING dev loop + Xcode 27 notes, TECHNICAL_CONTEXT, MOBILE, status
- [x] Desktop regression on the Mac: Sid passed it (tray, watcher, stickies, settings, zoom)
- [x] Pushed + PR #85 (Phase A and B together: one PR instead of two, since the device work landed on the same branch)
- [x] CI green on #85; merged (b9854c8)
- [ ] Windows desktop re-test after the Tauri upgrade → split out as #88 (Sid, next time on the PC)
- [x] Phase C: Sid's Apple setup + 3 secrets; TestFlight 0.3.0.3 (Xcode 26.6, default icon), then **0.3.0.5** (Xcode 27.2, MD icon, no warnings). Notes survived the updates
- [x] PR #87 merged (94b9293): preflight API check, xcode-27 image, real icon, Rust cache keyed on Xcode; #86 closed
- [x] #72 closed; follow-ups #84, #88

**Phase B:** `tauri ios init` (after signing identity exists), commit gen/apple, `tauri ios dev` on iPhone, device fixes → PR 2
**Phase C:** Apple setup + secrets → ios.yml → TestFlight → #72 acceptance
