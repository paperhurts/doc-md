# Releasing doc-md

Releases are tag-driven: pushing a `v*` tag makes GitHub Actions build
installers for Windows, macOS (universal), and Linux, and attach them to a
**draft** GitHub Release for review.

## Checklist

1. **Bump the version** (all three must match):
   - `src-tauri/tauri.conf.json` → `version`
   - `src-tauri/Cargo.toml` → `version` (then run `cargo check` in `src-tauri/` to refresh `Cargo.lock`)
   - `package.json` → `version`
2. **Update `CHANGELOG.md`** with a section for the new version.
3. **Verify**: `npm test`, `cd src-tauri && cargo test --lib`, and a local
   `npm run tauri build` if the bundle config or Rust deps changed.
4. **Commit and push** (via the normal branch flow; main is protected by the CI check).
5. **Tag and push the tag**:
   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
6. The **Release workflow** (`.github/workflows/release.yml`) builds all
   platforms and creates a draft release with the installers. The same tag
   also runs the **iOS workflow**, which uploads a TestFlight build (see
   [iOS](#ios-testflight) below).
7. **Review the draft** on GitHub (artifacts present, notes correct) and
   click **Publish**.
8. Nothing else — the [downloads page](https://paperhurts.github.io/doc-md/)
   fetches the latest release client-side, so it updates itself the moment
   the release is published.

## Artifacts produced

| Platform | Installers |
|---|---|
| Windows | `.msi` (WiX), `.exe` (NSIS) |
| macOS | `.dmg`, `.app` (universal: Apple Silicon + Intel) |
| Linux | `.deb`, `.rpm`, `.AppImage` |
| iOS | TestFlight build (the `.ipa` is also kept on the workflow run for 14 days) |

Code signing activates automatically when credentials exist — see
`docs/SIGNING.md` for the one-time Azure (Windows) and Apple (macOS) setup.
Until then builds are unsigned and SmartScreen/Gatekeeper warn on first run.

## iOS (TestFlight)

`.github/workflows/ios.yml` builds the iPhone app on a GitHub macOS runner
and uploads it to TestFlight. It runs on every `v*` tag and on demand:
**Actions → iOS (TestFlight) → Run workflow**. Design background:
`docs/MOBILE.md`; setup checklist: issue #72.

- **Bundle ID:** `com.paperhurts.docmd`, set in `src-tauri/tauri.ios.conf.json`.
  Desktop stays `com.docmd.app`. The iOS ID is permanent once the first build
  is uploaded, so never change it.
- **Version / build number:** the version comes from `tauri.conf.json`; the
  workflow run number is appended as the build number, so every upload is
  unique.
- **TestFlight builds expire after 90 days.** Rerun the workflow at least
  every ~80 days, even with no changes, or the app stops opening.
- **Xcode is pinned** (`XCODE_APP` in ios.yml, currently 26.6 on `macos-26`).
  App Store Connect has required Xcode 26 since April 2026. Apple announced
  that from April 2027 uploads need the iOS 27 SDK, so bump the pin before
  then.
- **Signing is automatic**, via an App Store Connect API key with **Admin**
  access (Tauri creates the certificate and provisioning profiles itself).

### One-time setup
1. App Store Connect → new app with bundle ID `com.paperhurts.docmd`
   (register the App ID first if the portal asks).
2. App Store Connect → Users and Access → Integrations → API key with Admin
   access. Download the `.p8` (Apple only lets you download it once).
3. Repository secrets (Settings → Secrets and variables → Actions):

   | Secret | Value |
   |---|---|
   | `APPLE_API_ISSUER` | Issuer ID shown above the key list |
   | `APPLE_API_KEY_ID` | The key's ID |
   | `APPLE_API_KEY_P8` | The `.p8` file, base64-encoded: `base64 -i AuthKey_<ID>.p8 \| pbcopy` |
   | `APPLE_DEVELOPMENT_TEAM` | Team ID (developer.apple.com → Membership) |

4. Add yourself as an internal TestFlight tester, and install the TestFlight
   app on the iPhone.

The workflow checks for all four secrets and for a committed
`src-tauri/gen/apple` before building, and says which one is missing.

### The Xcode project (`src-tauri/gen/apple`)
Generated once on the Mac with `npm run tauri ios init`, after
`tauri.ios.conf.json` exists (init reads the bundle ID), then committed like
any source. It's committed because some settings (App Group entitlements for
the share extension, #76) only exist there. `tauri ios` commands only run on
macOS.

### Dev loop on the Mac
1. Check doc-md's dev ports are free: `lsof -i :5420 -i :5422` (no output
   means free). The Windows port registry doesn't exist on the Mac.
2. `npm run tauri ios dev`, then pick the iPhone (cable or same Wi-Fi) or a
   simulator. The phone loads the frontend from the Mac's Vite server on
   **5420** with HMR on **5422**, so edits reload live on the phone.
3. The first time, macOS asks whether node may accept incoming connections.
   **Allow it**, or the phone can't reach those ports.
4. Debug with Safari → Develop → *your iPhone* → doc-md (Web Inspector). The
   iPhone needs Settings → Safari → Advanced → Web Inspector on, and
   Settings → Privacy & Security → Developer Mode on.

## Icons

`src-tauri/icons/` is generated from the vector master `src-tauri/app-icon.svg`
(the "MD" monogram whose D-stem is a cyan down-arrow). To regenerate the full
set (including `.icns`, `.ico`, and the store logos), edit the SVG and run:

```
npm run tauri icon src-tauri/app-icon.svg
```

Never edit the PNGs in `src-tauri/icons/` by hand — change the SVG and rerun.
