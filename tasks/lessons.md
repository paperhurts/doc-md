# Lessons Learned

Persistent learnings from corrections. Review at session start.

---

## 2026-04-02: Update README on refactors
- When refactoring, fixing bugs, or changing architecture, update the README/docs
- User added rule to CLAUDE.md: "if you refactor, fix bugs, change architecture, update readme file"
- Don't wait for the user to ask — docs should stay in sync with code changes

## 2026-04-03: Always update docs after merging
- After merging a PR that completes a phase or adds features, immediately update PLAN.md, PROJECT_STATUS.md, and README.md
- Don't wait for the user to remind you — it's part of the merge workflow

## 2026-07-18: Never use native prompt()/alert()/confirm() in the webview
- WebView2 renders them with the page origin as the title ("localhost:5420 says") — looks broken/unbranded; user caught it on the New-note flow
- Use dialogStore (src/lib/stores/dialogs.svelte.ts) + DialogHost instead; it's async: `await dialogStore.prompt(...)/confirm(...)/alert(...)`
- When adding any new UI flow, grep for prompt(/alert(/confirm( before calling it done

## 2026-07-18: Don't git-checkout under a running Vite dev server
- Switching branches while the user's `cargo tauri dev` served the tree split Vite's HMR module graph: the dialog store loaded as two instances (one importer had a `?t=` timestamped URL), so the palette set state on one instance while DialogHost rendered the other — clicks silently did nothing
- Symptom pattern: feature works on a fresh server but not in the long-running one, no console errors
- Rule: if the user has a dev server running, either ask before branch churn or tell them a dev-server restart is required afterward — a webview Ctrl+R is NOT enough (the server graph itself is stale)

## 2026-07-18: Background Bash on Windows can orphan child processes
- TaskStop on a `npm run dev` shell killed the shell but the child node/vite kept port 5420, breaking the user's later `cargo tauri dev`
- After stopping a background dev server, verify the port is actually free (Get-NetTCPConnection) and kill the child if needed

## 2026-04-03: Docs are part of done — no exceptions

Before marking ANY task complete, ask: "If someone cloned this repo 
right now, would the docs accurately describe what they'd find?"

If no → update docs first, THEN mark done. No exceptions for "small" 
fixes, "just" bug fixes, or "obvious" changes. Small lies in docs 
compound into big confusion.
## 2026-08-10 — A plausible environment explanation is not a diagnosis
Round-0 report "preview doesn't work / doesn't swap documents" was written off as the user testing the stale installed v0.2.0. Round 4 proved the bug real and severe: the Editor-creation $effect tracked `livePreview`, so every view-mode switch rebuilt CodeMirror from the content at file-open time — silent data loss on the next keystroke. Pattern: when a bug report has a convenient environmental explanation, STILL walk the code path before closing it. Corollary for Svelte 5: any $effect that creates a long-lived resource must `untrack()` everything except its trigger, or a prop change destroys and recreates the resource; test by toggling every prop after an edit.

## 2026-08-09 — Mock-mode green does not clear the desktop app
User test of #47 failed on bugs that were invisible in browser mock mode: Vite dep re-optimization reloading the app mid-flow, overlay window timing (IPC latency), FS watcher noise from repo-as-vault. Pattern: mock mode validates logic, NOT windowing/IPC/dev-server behavior. Before handing off desktop features: (1) pre-bundle every lazily-imported Tauri module in optimizeDeps, (2) reason about window show/hide timing against slow IPC, (3) assume the user's vault is hostile (their code repo). Also: I cannot drive the native window remotely — desktop flows need the user's hands; write the handoff steps to be diagnosable from their prose.

## 2026-12-09 — Run every command before putting it in a handoff
The desktop-check handoff told Sid to run `npm run tauri dev -- --no-default-features`. npm eats the first `--`, so the Tauri CLI got `--no-default-features` as its own option and refused it. Tauri's runner (cargo) arguments go after a `--` that Tauri sees: `npx tauri dev -- --no-default-features`, or `npm run tauri dev -- -- --no-default-features`. The README had carried the same wrong form (`cargo tauri dev --no-default-features`) since the transcription work. Rule: every command in tasks/user.md or the docs gets executed, or at least `--help`-checked, by me first. The user's first run must not be its first run.

## 2026-12-09 — `lsof` exit status lies for multi-port checks
`lsof -i :5420 -i :5422 >/dev/null && echo busy || echo free` reported "free" while Vite was listening on 5420: lsof exits non-zero if *any* of its search criteria matched nothing (5422 was idle). Check by output, not exit code: `out=$(lsof -nP -iTCP:5420 -iTCP:5422 -sTCP:LISTEN); [ -n "$out" ]`. The human-facing docs ("no output means free") were right all along; only my scripted shortcut was wrong.

## 2026-12-10 — A build cache must key on every toolchain that leaks into its outputs
Moving TestFlight builds from Xcode 26.6 to 27.2 failed at link time: Swatinem/rust-cache (key: OS + Cargo.lock + rustc) restored a `target/` whose swift-rs build-script output hard-coded `/Applications/Xcode_26.6.app` library paths, and cached build scripts don't rerun. Rule: when a cached artifact embeds a non-Rust toolchain path or version (Xcode, an SDK, CMake/libclang), put that version in the cache key. Here: `key: ios-${{ env.XCODE_APP }}`. Locally the equivalent is `cargo clean --target <target>` after a toolchain switch.

## 2026-12-09 — Don't change CodeMirror's input attributes on iOS without a Return test
For the phone editor I switched on `autocorrect`, `autocapitalize` and `spellcheck` (CodeMirror sets all three off), because notes typed with thumbs want them. In the iOS simulator, Return on a checklist line then wrote two line breaks: the keymap's "\n- [ ] " plus the native one, so typing continued under an empty checkbox. Browser mock mode and all 327 tests were green; only a run on iOS showed it. Rule: CodeMirror's defaults on the content element are load-bearing on iOS. Any change to them, or to how Enter/Backspace are handled, gets tested on iOS (Return in a list, Return on an empty item, Backspace at the start of an item) by reading the saved file, before it is called done. Tracked in #98. Follow-up, 2026-12-11: on Sid's iPhone the on-screen keyboard handled Return correctly with the attributes on, so the simulator's hardware key presses were the trigger and autocorrect went back on by default. Second rule from that: a simulator fed hardware keys is not the on-screen keyboard. A failure there is worth a default-off and an issue, but only the real keyboard settles what users get.

## 2026-12-09 — One heavy thing at a time on the 8 GB Mac
I started `tauri ios dev` against a simulator runtime that had never booted, while a second Claude session was also building. The first boot alone pushed the load average past 260: built-in simulator apps crashed on their launch watchdog, taps arrived minutes late, tool calls timed out, and for half an hour I was reading stale screenshots. Rule: boot a new simulator runtime once and let it go idle before building for it, don't run it alongside another build or session on this Mac, and when the UI stops answering, read state another way (the app's debug log and saved files are reachable from the Mac, see RELEASING.md) instead of tapping again.

## 2026-12-09 — A timer left pending by one test fires inside a later one
Writing the #91 tests, a watcher-refresh test kept failing only when the whole file ran. An earlier test had typed into a note and ended without waiting for the auto-save timer. Tests that only `await` promises never give a timer a chance to fire, so that timer stayed pending through two more tests and went off inside the watcher test, where it saved the open note over the "external" change the test had just written to the mock disk. Rule: a component test that can schedule a timer (auto-save, debounce) lets it fire before the test ends: wait it out in `afterEach` (`EditorPane.svelte.test.ts` does), or use fake timers and clear them. When a test passes alone and fails in the file, look for a timer or listener that outlived an earlier test before blaming the code under test.

## 2026-12-09 — Port 5420 may be serving another branch
While #91 was being fixed in a worktree, another session's Vite was already listening on 5420 from the main checkout, on a different branch. `http://localhost:5420` would have shown that branch, and `npx tauri dev` from the worktree would have loaded it too: its own `npm run dev` fails on the strict port, and Tauri then finds *a* server answering on the dev URL. Rule: before a hands-on check or a handoff from a worktree, look at who owns 5420 (`lsof -nP -iTCP:5420 -sTCP:LISTEN`, then `ps -o command -p <pid>`). If it is not this checkout, use another port in doc-md's 5420–5429 block for both Vite and Tauri's dev URL, and put that exact command in the handoff. Never stop a server another session started.

## 2026-12-10 — Walk a list to its end before calling keyboard navigation fixed
Sid reported the command palette's Down arrow moving two rows (#106). I fixed that and checked Down, Down, Up on the first three rows, in the tests and in the browser. Her next message: the highlight walks off the bottom of the list and the list does not scroll. Everything past the eighth row was still out of reach, and reaching commands from the keyboard was the thing she had asked for. Rule: test the user's goal, not only the reported symptom. For any list driven by keys: go past the last visible row, on to the end, back to the top, and change the filter after scrolling. At every step check that the highlighted row is inside the visible area (compare bounding boxes), not only that the index is right. jsdom has no layout, so the unit test can only assert that the scroll is requested; the browser check is what proves it.

## 2026-12-12 — An allow-list of request shapes is not a boundary; check what a write contains and what it builds on
For sync (#21) the Rust `github_api` command first only checked *which* GitHub calls the webview could make with the stored token (method + path). The security review of that commit found three holes in a row, each real: (1) `POST git/trees` took any body, so a script in the webview could write `.github/…`, links or submodules; (2) once bodies were checked, a commit could still name any tree already in the repository, such as an old state of the notes; (3) once writes had to follow from "a head seen in this run", an earlier head's tree could still be built on. Rule: when a privileged command forwards requests for less-trusted code, ask three questions, not one. *Where* can it go (host, repository)? *What* can it carry (every field of every body, with unknown fields refused)? *What does it build on* (only state the privileged side itself observed, and only the current one)? Write the refusing tests first: "everything else", "an old state cannot be committed", "nothing can be built on the old head".

## 2026-12-12 — A size-and-time cache needs a "too fresh to trust" window
The sync scan reuses a file's blob SHA when its size and modified time are unchanged. The first engine tests failed for a reason that was not a test artifact: ticking a checkbox (`[ ]` → `[x]`) keeps the size, and a save in the same clock tick as the scan keeps the time, so the cached SHA hid the edit and it would never have synced. File systems keep times to anything from nanoseconds to two seconds. Rule: never cache a derived value for a file that was modified within a couple of seconds of the scan that derived it (git calls this the racy case). Here: `RACY_WINDOW_MS` in `src/lib/sync/engine.ts`. The same applies to anything keyed on `(size, mtime)`, including `linkIndex.syncWithTree`, which is why a sync pass marks the files it wrote as stale explicitly instead of trusting their times.

## 2026-12-12 — Attach metadata to the exact version it describes
Edit times travel in sync commit messages. Keyed by path alone, an old time attached itself to a newer version of the same note that someone had edited on github.com (a commit with no times of its own). Keyed by path *and* the first characters of the blob SHA, a time can only ever describe the content it was recorded for. Rule: when metadata travels separately from the thing it describes, key it on the content's identity, not on its name.

## 2026-12-12 — "Not found" is not "empty", and "empty" is not "everything was deleted"
The sync engine read a 404 on the branch as "the repository has no commits yet". For a device that had already synced, that made the repository look empty, so every unchanged local file was planned as "deleted there, delete it here". A deleted or renamed repository, or a token losing its access, would have wiped the vault, on every device, with the status saying "Synced just now". 130 passing tests did not see it: they tested every row of the three-way table, never the table's assumption. An independent review reproduced it in minutes. Rules: (1) An answer that means "I cannot tell you" (404, a missing field, an unreadable file) must never be turned into the empty value of the thing asked for; make it an error and let the caller stop. (2) Before trusting remembered state ("the base"), check the thing it describes is still the same thing (here: the head still builds on the last synced commit). (3) For anything that can delete, write the test "the other side vanished" before the tests for the happy rows. (4) Get an independent review of destructive code *before* the first run on real data; the reviewer does not share the author's assumptions.

## 2026-12-12 — A file the webview can write is not a place to keep what must not be changed
Sync first kept "which repository this token is for" in a file in app data, described as Rust-owned because no sync command wrote it from JavaScript. But `set_current_vault` makes any folder the vault and `write_file` writes anywhere inside the vault, so the webview could rewrite that file and point the token at another repository. Rule: "only Rust writes it" has to be true of every command in the app, not only of the feature's own. State that guards a secret lives with the secret (here: in the same keychain entry), and a decision about where data is sent needs a person, through UI the page cannot click (an operating-system dialog).
