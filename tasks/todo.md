# Session scratchpad

## 2026-09-27: M1 (#72) on the Mac. IN PROGRESS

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
- [ ] Xcode installing → Sid: xcode-select + license + Apple ID
- [ ] brew install cocoapods

**Phase B:** local `cargo check --target aarch64-apple-ios`, `tauri ios init`, commit gen/apple, `tauri ios dev` on iPhone, device fixes → PR 2
**Phase C:** Apple setup + secrets → ios.yml → TestFlight → #72 acceptance
