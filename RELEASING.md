# Releasing doc-md

Releases are tag-driven: pushing a `v*` tag makes GitHub Actions build
installers for Windows, macOS (universal), and Linux, and attach them to a
**draft** GitHub Release for review.

## Checklist

1. **Bump the version** (all of these must match):
   - `src-tauri/tauri.conf.json` → `version`
   - `src-tauri/Cargo.toml` → `version` (then run `cargo check` in `src-tauri/` to refresh `Cargo.lock`)
   - `package.json` → `version`
   - The iOS share extension: `CFBundleShortVersionString` in
     `src-tauri/ios-share/ShareExtension/Info.plist` and in the `doc-md-share`
     target of `src-tauri/gen/apple/project.yml` (App Store Connect wants the
     extension's version to equal the app's). `npm test` fails while they
     differ (`shareExtensionProject.test.ts`).
2. **Update `CHANGELOG.md`** with a section for the new version.
3. **Verify**: `npm test`, `cd src-tauri && cargo test --lib`, and a local
   `npm run tauri build` if the bundle config or Rust deps changed.
4. **Commit and push** via the normal branch flow. `main` requires the `build`
   and `ios-check` CI checks, on a branch that's up to date with `main`.
   Auto-merge is enabled for the repo, so "merge X once CI is done" means
   turning on auto-merge for that PR, and GitHub merges it when the checks
   pass. (The Claude desktop app's own instructions tell Claude not to poll
   CI; its PR monitor only wakes Claude on failures.)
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
- **Xcode is pinned** (`XCODE_APP` in ios.yml: Xcode 27.2 on GitHub's
  `xcode-27` image, the same version as the Mac). Uploads need the iOS 27 SDK
  from April 2027 (ITMS-90725). Builds with it need the UIScene lifecycle
  (`Info.ios.plist`, Tauri ≥ 2.11). The first upload used Xcode 26.6 and
  carried that warning; #86 moved CI to 27. A runner image only carries one
  major Xcode, so the next major means a new `runs-on` label.
- **First upload:** 2026-12-10 (run 48443260279, build `0.3.0.3`, Xcode 26.6).
  The first build that showed the real app icon was the next one, built with
  Xcode 27.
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

   The development team (`28673FZ285`) is in `tauri.ios.conf.json`
   (`bundle.iOS.developmentTeam`). Team IDs are public in every signed app.
   An optional `APPLE_DEVELOPMENT_TEAM` secret overrides it.

4. Add yourself as an internal TestFlight tester, and install the TestFlight
   app on the iPhone.

The workflow checks for those three secrets and for a committed
`src-tauri/gen/apple` before building, and says which one is missing. Then,
before any toolchain setup, **"Check App Store Connect access"** signs an API
token with the key and confirms, in seconds, that the key is accepted, the
bundle ID is registered and the app record exists.

**If that check reports 401:** `gh secret set` hides what you paste, so a
stale clipboard goes in unnoticed. That's what happened on the first setup
(the Issuer ID). Re-run `gh secret set` for the Issuer ID and Key ID, copying
each fresh from the Team Keys page. A garbled `.p8` fails differently (the
key can't be parsed).

### Share extension (#76)
The IPA holds two signed programs: the app (`com.paperhurts.docmd`) and,
inside it, the share extension (`com.paperhurts.docmd.share`, target
`doc-md-share`, source in `src-tauri/ios-share/`). The extension puts what
other apps share into a folder both programs may use, the **App Group**
`group.com.paperhurts.docmd`; the app turns it into notes
(`docs/MOBILE.md` → Share into doc-md).

**One-time setup in Apple's developer portal.** Automatic signing makes
certificates and profiles by itself; it does not register an App Group, and
Apple's API cannot. developer.apple.com → Account → Certificates,
Identifiers & Profiles → **Identifiers**:

1. **Register the group.** **+** → *App Groups* → Continue. Description
   `docmd shared inbox`, Identifier `group.com.paperhurts.docmd` → Continue →
   Register.
2. **Register the extension's ID.** **+** → *App IDs* → Continue → *App* →
   Continue. Description `docmd Share Extension`, Bundle ID **Explicit**:
   `com.paperhurts.docmd.share`. Tick **App Groups** in the capability list →
   Continue → Register. Open it again → *App Groups* → **Configure** → tick
   `group.com.paperhurts.docmd` → Continue → Save.
3. **Add the group to the app's ID.** Open `com.paperhurts.docmd` → tick
   **App Groups** → **Configure** → tick the group → Continue → Save →
   confirm. Apple warns that existing profiles become invalid; the next build
   makes new ones, and an installed app keeps working.

The identifiers are what the build reads, so they have to be exact: `docmd`
without a hyphen. The portal also accepts `group.com.paperhurts.doc-md`, which
is a different group that the build cannot use. The descriptions are labels
only; with `doc-md shared inbox` the portal answered "invalid identifier"
(2026-12-22, box not established), so they are written without a hyphen too.

The extension needs no App Store Connect record of its own.

**A build for the phone on the Mac needs an Apple account signed in to Xcode**
(Settings → Accounts). Before the extension, the general profile Xcode had
cached ("iOS Team Provisioning Profile: *") was enough, signed in or not.
It does not carry the App Group, so Xcode has to fetch a new profile, and
without an account it cannot. What that looks like (2026-12-22):

```
error: No Accounts: Add a new account in Accounts settings. (in target 'doc-md-share' ...)
error: Provisioning profile "iOS Team Provisioning Profile: *" doesn't include the App Groups capability.
error: Provisioning profile "iOS Team Provisioning Profile: *" doesn't support the group.com.paperhurts.docmd App Group.
```

`defaults read com.apple.dt.Xcode DVTDeveloperAccountManagerAppleIDLists`
shows an empty list in that case. The simulator build needs no account.

**What the workflow checks.** Before building, "Check App Store Connect
access" also confirms that the extension's bundle ID is registered and that
both IDs have the App Groups capability. After building, "Check the app and
the share extension are both signed" opens the IPA and fails, before
anything is uploaded, unless both are validly signed, both for the group,
with the same version and build number. Without the group in its signature
the extension finds no shared folder and can only say "Not saved".

**How it is signed** (read from the Tauri CLI 2.13.0 source, and seen to
work in the TestFlight run of 2026-12-22, build 0.3.0.9: both programs
signed with the App Group, upload accepted). With the API key set (CI), the Tauri CLI builds
without signing, signs the extension and then the app itself with each
target's entitlements file, and lets `xcodebuild -exportArchive` re-sign for
distribution. Without it (the Mac), Xcode signs both targets through the
account that is signed in. The CLI sets the team and the bundle ID only on
the target whose name contains `_iOS`: that is why the extension's target
name must not contain it, and why its team is spelled out in `project.yml`.

### The Xcode project (`src-tauri/gen/apple`)
Generated on the Mac with `npx tauri ios init --ci`, after
`tauri.ios.conf.json` exists (init reads the bundle ID), then committed like
any source. It's committed because some settings only exist there: the App
Group entitlement and the share extension's target (#76). `tauri ios`
commands only run on macOS.

`project.yml` is the XcodeGen spec the project file is made from. The Tauri
CLI runs XcodeGen only at init; `tauri ios dev` and `build` use the project
file as it is. **After changing `project.yml`**, in `src-tauri/gen/apple`:

```bash
mkdir -p Externals assets && xcodegen generate --spec project.yml
```

```bash
git checkout -- doc-md_iOS/Info.plist doc-md.xcodeproj/xcshareddata/xcschemes/doc-md_iOS.xcscheme
```

The first makes the two folders a build would create and regenerates the
project. The second puts back two files XcodeGen rewrites from the spec
alone: the app's Info.plist (it would lose what the Tauri CLI merged in) and
the scheme. Then read `git diff`: for a new target it should be additions
only, apart from the two `DEVELOPMENT_TEAM` lines of the app target, which
the CLI writes back at the next build (put them back by hand to keep the
diff clean). XcodeGen also writes the two `.entitlements` files and the
extension's Info.plist from the spec.

To pick up a newer CLI's project template, move `gen/apple` aside (it's in
git) and run init again; with the old project in place, init keeps the old
template. Diff the result before committing. Each build also merges
`Info.ios.plist` into `gen/apple/doc-md_iOS/Info.plist`; commit that.
**A fresh `project.yml` has no share extension.** Put back, from the old
file: the `doc-md-share` target (the last block), the line
`- target: doc-md-share` under the app's `dependencies`, and the
`properties` under the app's `entitlements`; then regenerate as above.
`npm test` fails until they are back (`shareExtensionProject.test.ts`).

### Dev loop on the Mac (first run 2026-12-09, iPhone 16 Pro Max "HK-16")
1. Check doc-md's dev ports are free: `lsof -i :5420 -i :5422` (no output
   means free). The Windows port registry doesn't exist on the Mac.
2. Plug in the iPhone, **unlocked, on the home screen**. Developer Mode must
   be on (Settings → Privacy & Security). The phone and the Mac must be on
   the same Wi-Fi.
3. Run, with the phone's name and the Mac's Wi-Fi address
   (`ipconfig getifaddr en0`):
   ```bash
   npx tauri ios dev "HK-16" --host 192.168.0.204
   ```
   The phone loads the frontend from the Mac's Vite server on **5420**, with
   HMR on **5422**, so frontend edits reload live on the phone. Rust changes
   need a rerun.
4. **First launch:** iOS asks for **Local Network** access. Allow it, then
   swipe doc-md away and reopen it, because iOS only applies the permission
   at launch. If the macOS firewall is on, allow node's incoming connections.
5. **If the phone locked during the build**, the install succeeds but the
   launch is refused ("device was not, or could not be, unlocked") and the
   dev server stops with it. Run the dev server on its own and open the app
   by hand:
   ```bash
   TAURI_DEV_HOST=192.168.0.204 npm run dev
   ```
   With that server running, later rebuilds can reuse it:
   `npx tauri ios dev "HK-16" --host 192.168.0.204 -c '{"build":{"beforeDevCommand":""}}'`.
6. Debug with Safari → Develop → *your iPhone* → doc-md (Web Inspector).
   This needs Settings → Apps → Safari → Advanced → Web Inspector on, on the
   phone.
7. Crash reports: `idevicecrashreport -k -f doc-md <dir>` (libimobiledevice,
   installed by `tauri ios init`) copies the `.ips` files off the phone.
8. **When the phone's Wi-Fi is not steady, skip the dev loop** and put a
   self-contained debug build on the phone over the cable (first done
   2026-12-22, about two minutes with a warm Rust cache). It carries its own
   frontend, so it needs no Wi-Fi, no Local Network permission and no dev
   server; the price is no live reload.
   ```bash
   npx tauri ios build --debug --export-method debugging --ci
   ```
   ```bash
   xcrun devicectl device install app --device <UDID> src-tauri/gen/apple/build/arm64/doc-md.ipa
   ```
   `xcrun devicectl list devices` gives the UDID. The install replaces the app
   in place and keeps its notes. The dev loop failed that day in two ways
   worth knowing: on cellular the app shows Tauri's "Failed to request
   http://<Mac>:5420/ … did you grant local network permissions?" page, and
   on unsteady Wi-Fi it stayed blank although the phone had fetched the files.
   A VPN on the phone (an exit node without local network access) can keep it
   from reaching the Mac as well.

### Mac toolchain notes (Xcode 27)
- **Tauri ≥ 2.11 and the UIScene lifecycle are required.** iOS kills apps
  built with the iOS 27 SDK that don't adopt scenes, so the app goes black
  and quits at launch. tao gained scene support in 0.35 (tauri 2.11), and
  `Info.ios.plist` opts in with `UIApplicationSceneManifest`. CI builds with
  Xcode 27 too (#86).
- **Tauri CLI ≥ 2.12.** Older CLIs treat Xcode 27's booted simulators as
  physical phones and use the pre-Xcode-27 project template.
- **swift-rs ≥ 1.0.9.** 1.0.7 compiles Tauri's iOS Swift code against the
  macOS SDK under Xcode 27's swiftbuild engine.
- **Signing certificate:** after Xcode → Settings → Accounts → Manage
  Certificates → Apple Development, `security find-identity -v -p
  codesigning` must show 1 valid identity. "0 valid" with a certificate
  present means Apple's WWDR G3 intermediate is missing from the keychain
  (apple.com/certificateauthority, "Worldwide Developer Relations - G3").
- **Switching Xcode versions:** swift-rs's build script output (link search
  paths into the Xcode toolchain) is cached in `target/`, so after changing
  Xcode a build can fail with `library 'clang_rt.ios' not found` and an old
  `/Applications/Xcode_….app` path in the warnings. Locally, run
  `cargo clean --target aarch64-apple-ios` in `src-tauri`. CI keys its Rust
  cache on `XCODE_APP` for the same reason.
- **Simulator:** Tauri wants a simulator runtime matching the SDK version
  (27.2); with only an older one, `tauri ios dev "<simulator>"` opens Xcode
  instead. The iOS 27.2 runtime was installed on 2026-12-09
  (`xcodebuild -downloadPlatform iOS`, 8.3 GB; Xcode → Settings → Components
  does the same). Not needed for the phone.
  - Run it: `npx tauri ios dev "iPhone 18 Pro Max"` (the name is matched
    against booted simulators first). The **first boot of a new runtime
    takes 10–25 minutes on this 8 GB Mac** and saturates it (load average
    over 200, built-in simulator apps crash on their launch watchdog, taps
    arrive minutes late). Let it settle before testing, and don't run other
    builds or Claude sessions alongside it.
  - The on-screen keyboard hides as soon as a hardware key is pressed. Bring
    it back with Simulator → I/O → Keyboard → Toggle Software Keyboard (⌘K).
  - The app's in-app debug log can be read from the Mac while it runs: it is
    the `doc-md-debug-log` row of the webview's `localstorage.sqlite3` under
    `$(xcrun simctl get_app_container <udid> com.paperhurts.docmd data)/Library/WebKit/`,
    and saved notes are plain files in that container's `Documents/`.
    Ask for the container again after each install: its path changes.
  - On a phone the same log is in Settings → Debug log, with a Copy button.
    The wait for a shared note is one line there: `[share] 1 added, … in N ms;
    on the grid N ms after the app started` (or `came to the front`); the
    first read of the notes is `[vault] indexed: … in N ms`. Over the cable
    the file is in the app's data container (`xcrun devicectl device info
    files --domain-type appDataContainer --domain-identifier
    com.paperhurts.docmd --subdirectory Library/WebKit` finds
    `localstorage.sqlite3`; `device copy from` fetches it). On a phone with
    real notes that file can hold note file names, and `Documents` beside it
    is the notes: list only `Library/WebKit`, print times and never message
    text, delete the copy afterwards, and ask the phone's owner first.
  - Pictures for the photo picker: `node scripts/make-test-photos.mjs`, then
    `xcrun simctl addmedia <udid> .verify/m5-photos/*`. The picker's first
    opening takes about a minute here. "Take Photo" opens a stand-in camera
    (a grey preview); two taps on its shutter gave no picture, so the camera
    itself is tested on a phone.

## Icons

`src-tauri/icons/` is generated from the vector master `src-tauri/app-icon.svg`
(the "MD" monogram whose D-stem is a cyan down-arrow). To regenerate the full
set (including `.icns`, `.ico`, and the store logos), edit the SVG and run:

```
npm run tauri icon src-tauri/app-icon.svg
```

Never edit the PNGs in `src-tauri/icons/` by hand — change the SVG and rerun.

**iOS icons** need two extra steps. `tauri ios init` doesn't copy them into
the Xcode project: the first TestFlight build shipped Tauri's default logo.
And App Store Connect rejects icons with an alpha channel (ITMS-90717),
which `tauri icon` leaves in even with `--ios-color`. Regenerate into a
scratch folder, flatten onto the navy background, and install into both the
Xcode project and `src-tauri/icons/ios`:

```bash
npx tauri icon src-tauri/app-icon.svg --ios-color '#12203c' -o /tmp/docmd-icons
python3 scripts/flatten-ios-icons.py /tmp/docmd-icons/ios src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset '#12203c'
python3 scripts/flatten-ios-icons.py /tmp/docmd-icons/ios src-tauri/icons/ios '#12203c'
```

`#12203c` is the SVG's background (`.st1`). iOS rounds the corners itself,
so the icon is a full square.
