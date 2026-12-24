import { describe, it, expect } from "vitest";
import {
  ago,
  conflictNoticeText,
  count,
  describePreview,
  describeSync,
  describeTokenLeft,
  describeUnread,
  formatBytes,
  passLogLine,
  type SyncSnapshot,
} from "./describe";
import type { PassResult, SyncPreview } from "./types";

const NOW = new Date(2026, 11, 11, 22, 56).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const result = (extra: Partial<PassResult> = {}): PassResult => ({
  status: "ok",
  pushed: 0,
  pulled: 0,
  merged: 0,
  conflicts: [],
  deferred: [],
  excluded: [],
  written: [],
  removed: [],
  putBackSettled: [],
  ...extra,
});

const snapshot = (extra: Partial<SyncSnapshot> = {}): SyncSnapshot => ({
  connected: true,
  repo: "sid/notes",
  problem: null,
  syncing: false,
  lastOkAt: NOW - 2 * MINUTE,
  lastResult: result(),
  now: NOW,
  ...extra,
});

describe("ago", () => {
  it("counts in the unit a person would", () => {
    expect(ago(NOW - 5_000, NOW)).toBe("just now");
    expect(ago(NOW - 2 * MINUTE, NOW)).toBe("2 min ago");
    expect(ago(NOW - 59 * MINUTE, NOW)).toBe("59 min ago");
    expect(ago(NOW - 3 * HOUR, NOW)).toBe("3 h ago");
    expect(ago(NOW - 30 * HOUR, NOW)).toBe("yesterday");
    expect(ago(new Date(2026, 11, 2, 9, 0).getTime(), NOW)).toBe("Dec 2");
  });

  it("never reports the future", () => {
    expect(ago(NOW + HOUR, NOW)).toBe("just now");
  });
});

describe("describeUnread", () => {
  const SYNCED = { hasState: true, unconfirmed: false };
  const NEVER = { hasState: false, unconfirmed: false };

  it("promises a saved connection only for a vault that has synced here", () => {
    expect(describeUnread("failed", SYNCED, "computer")).toBe(
      "This vault has synced before, so its connection should still be saved, with nothing about it changed. There is nothing to set up again. doc-md asks again by itself when you come back to this window, and every few minutes.",
    );
    expect(describeUnread("failed", NEVER, "computer")).toBe(
      "doc-md cannot tell whether this vault is connected until the keychain can be read. Nothing has been changed. doc-md asks again by itself when you come back to this window, and every few minutes.",
    );
  });

  it("says who asks the keychain next", () => {
    expect(describeUnread("waiting", SYNCED, "computer")).toContain("carries on by itself as soon as the keychain answers");
    expect(describeUnread("refused", SYNCED, "computer")).toContain("does not ask the keychain again by itself: press Try again");
    expect(describeUnread("unasked", NEVER, "computer")).toContain("asks again by itself");
    // The phone has no window and no five-minute clock
    expect(describeUnread("failed", SYNCED, "phone")).toBe(
      "This phone has synced before, so its connection should still be saved, with nothing about it changed. There is nothing to set up again. doc-md asks again by itself when you come back to the app.",
    );
    expect(describeUnread("failed", NEVER, "phone")).toContain("whether this phone is connected");
  });

  it("does not promise a disconnected vault that sync will carry on", () => {
    const off = { hasState: false, unconfirmed: true };
    expect(describeUnread("waiting", off, "computer")).toBe(
      "Sync is off for this vault. A token for it may still be in the keychain; doc-md removes it as soon as the keychain answers.",
    );
    expect(describeUnread("refused", off, "phone")).toBe(
      "Sync is off for this phone. A token for it may still be in the keychain; doc-md removes it once you press Try again and the keychain can be read.",
    );
    expect(describeUnread("failed", off, "computer")).toContain("removes it as soon as the keychain can be read again");
  });
});

describe("describeTokenLeft", () => {
  it("says that nothing syncs, what is left, and why", () => {
    expect(describeTokenLeft("The keychain is locked.", "phone")).toBe(
      "Nothing syncs any more, but the token is still on this phone. doc-md tries to remove it again the next time it starts. (The keychain is locked.)",
    );
  });
});

describe("describeSync", () => {
  it("not connected", () => {
    expect(describeSync(snapshot({ connected: false, repo: null }))).toEqual({
      label: "Not connected",
      tone: "off",
    });
  });

  it("a saved connection that is damaged asks for attention", () => {
    const summary = describeSync(
      snapshot({
        connected: false,
        repo: null,
        problem:
          "The saved connection in the keychain is damaged and cannot be used. To sync this vault, connect again: that starts over as a first connect, which deletes nothing.",
      }),
    );
    expect(summary.tone).toBe("error");
    expect(summary.label).toBe("Needs attention");
    expect(summary.detail).toContain("connect again");
  });

  // #158: an unread keychain says nothing about the connection
  it("a keychain that could not be read is not 'not connected'", () => {
    const asleep = "The Mac was asleep when doc-md asked the keychain, so macOS could not show its permission prompt.";
    expect(describeSync(snapshot({ connected: false, repo: null, keychain: "failed", problem: asleep }))).toEqual({
      label: "Keychain could not be read",
      tone: "error",
      detail: asleep,
    });
  });

  it("a no to the keychain's prompt reads the same, with its own reason", () => {
    const denied = "The keychain did not hand it over: its permission prompt was denied, or the password typed into it was not right.";
    expect(describeSync(snapshot({ connected: false, repo: null, keychain: "refused", problem: denied }))).toEqual({
      label: "Keychain could not be read",
      tone: "error",
      detail: denied,
    });
  });

  it("a backend that could not be asked does not blame the keychain", () => {
    const summary = describeSync(
      snapshot({ connected: false, repo: null, keychain: "unasked", problem: "doc-md could not look up this vault's connection (No vault is open)." }),
    );
    expect(summary.label).toBe("Sync status unavailable");
    expect(summary.tone).toBe("error");
    expect(summary.detail).toContain("No vault is open");
  });

  it("before anything is known it is waiting, with nothing more to say", () => {
    // While the vault itself is still being opened nobody has asked the keychain
    expect(describeSync(snapshot({ connected: false, repo: null, keychain: "waiting", problem: null, opening: true }))).toEqual({
      label: "Opening your notes…",
      tone: "busy",
    });
    expect(describeSync(snapshot({ connected: false, repo: null, keychain: "waiting", problem: null }))).toEqual({
      label: "Waiting for the keychain",
      tone: "warn",
      detail: undefined,
    });
  });

  it("a keychain that has not answered yet is waited for", () => {
    const waiting = "The keychain has not answered yet. If the system is asking for permission to use it, answer that prompt.";
    expect(describeSync(snapshot({ connected: false, repo: null, keychain: "waiting", problem: waiting }))).toEqual({
      label: "Waiting for the keychain",
      tone: "warn",
      detail: waiting,
    });
  });

  it("does not say 'Synced' when a file could not be written here", () => {
    const summary = describeSync(
      snapshot({ writeProblems: ["Write error: No space left on device."], lastResult: result({ deferred: ["a.md"] }) }),
    );
    expect(summary.label).toBe("1 file could not be updated");
    expect(summary.tone).toBe("error");
    expect(summary.detail).toContain("No space left on device");
    expect(describeSync(snapshot({ writeProblems: ["x.", "y."] })).label).toBe("2 files could not be updated");
  });

  it("syncing wins over whatever the last pass said", () => {
    expect(describeSync(snapshot({ syncing: true, lastResult: result({ status: "offline" }) }))).toEqual({
      label: "Syncing…",
      tone: "busy",
    });
  });

  it("after a good pass, says when", () => {
    expect(describeSync(snapshot())).toEqual({ label: "Synced 2 min ago", tone: "ok", detail: undefined });
  });

  it("connected but never synced", () => {
    expect(describeSync(snapshot({ lastOkAt: null, lastResult: null })).label).toBe("Connected");
  });

  it("offline keeps the time of the last good sync in view", () => {
    const summary = describeSync(snapshot({ lastResult: result({ status: "offline" }) }));
    expect(summary).toEqual({
      label: "Offline",
      tone: "warn",
      detail: "Last synced 2 min ago. It will try again.",
    });
    expect(
      describeSync(snapshot({ lastOkAt: null, lastResult: result({ status: "offline" }) })).detail,
    ).toBe("Not synced yet. It will try again.");
  });

  it("a refused token is an error with GitHub's reason", () => {
    const summary = describeSync(
      snapshot({ lastResult: result({ status: "auth", message: "GitHub rejected the token. Connect again with a new one." }) }),
    );
    expect(summary.tone).toBe("error");
    expect(summary.detail).toContain("rejected the token");
  });

  it("a rate limit says when it continues", () => {
    const retryAt = new Date(2026, 11, 11, 23, 5).getTime();
    const summary = describeSync(snapshot({ lastResult: result({ status: "rate-limited", retryAt }) }));
    expect(summary.label).toBe("Waiting for GitHub");
    expect(summary.detail).toContain("23:05");
  });

  it("other failures show their message", () => {
    const summary = describeSync(
      snapshot({ lastResult: result({ status: "error", message: "GitHub answered 502 when asked to read the branch" }) }),
    );
    expect(summary).toEqual({
      label: "Sync problem",
      tone: "error",
      detail: "GitHub answered 502 when asked to read the branch",
    });
    expect(describeSync(snapshot({ lastResult: result({ status: "busy", message: "Other devices…" }) })).tone).toBe(
      "warn",
    );
  });

  it("mentions files that are waiting or cannot sync here", () => {
    const summary = describeSync(
      snapshot({
        lastResult: result({
          deferred: ["a.md"],
          excluded: [
            { path: "What?.md", reason: "x" },
            { path: "big.mov", reason: "y" },
          ],
        }),
      }),
    );
    // Waiting files show in the headline, which is all the phone's menu has room for
    expect(summary.label).toBe("Synced 2 min ago, 1 waiting");
    expect(summary.tone).toBe("warn");
    expect(summary.detail).toBe(
      "1 file is waiting for the next sync. 2 files or folders cannot be synced on this device.",
    );
  });
});

describe("passLogLine", () => {
  it("gives counts and never file names or text", () => {
    const line = passLogLine(
      result({
        pushed: 2,
        pulled: 1,
        conflicts: [{ path: "secret plans.md", copyPath: "secret plans (conflict from Mac 2026-12-11 2256).md", device: "Mac" }],
        deferred: ["diary.md"],
      }),
      1234,
    );
    expect(line).toBe("[sync] ok: pushed 2, pulled 1, merged 0, conflicts 1, waiting 1, left out 0 in 1.2 s");
    expect(line).not.toContain("secret");
    expect(line).not.toContain("diary");
  });

  it("includes the outcome of a pass that did not finish", () => {
    expect(passLogLine(result({ status: "offline", message: "Could not reach GitHub." }), 300)).toContain(
      "offline (Could not reach GitHub.)",
    );
  });
});

describe("small formatters", () => {
  it("formats sizes", () => {
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(340 * 1024)).toBe("340 KB");
    expect(formatBytes(1.2 * 1024 * 1024)).toBe("1.2 MB");
    expect(formatBytes(86 * 1024 * 1024)).toBe("86 MB");
  });

  it("counts with the right plural", () => {
    expect(count(1, "note")).toBe("1 note");
    expect(count(12, "note")).toBe("12 notes");
    expect(count(0, "file")).toBe("0 files");
    expect(count(2, "copy", "copies")).toBe("2 copies");
  });
});

describe("describePreview (the first-connect screen)", () => {
  const preview = (extra: Partial<SyncPreview> = {}): SyncPreview => ({
    localFiles: 12,
    localNotes: 12,
    localBytes: 9 * 1024,
    remoteFiles: 340,
    upload: 10,
    download: 338,
    same: 0,
    both: 2,
    emptyRepo: false,
    ...extra,
  });

  it("both sides have notes: combine, with every count and the promise", () => {
    expect(describePreview(preview(), "paperhurts/dm-notes", "phone")).toEqual({
      headline: "This phone has 12 notes (9 KB). paperhurts/dm-notes has 340 files.",
      lines: [
        "10 files only on this phone: uploaded.",
        "338 files only in the repository: downloaded.",
        "2 files in both with different content: both versions are kept.",
      ],
      footer: "Nothing is deleted or overwritten.",
      action: "Combine and sync",
    });
  });

  it("mentions files that are not notes, and identical ones", () => {
    const text = describePreview(
      preview({ localFiles: 15, localNotes: 12, localBytes: 3 * 1024 * 1024, same: 4, both: 0, upload: 1 }),
      "sid/notes",
      "computer",
    );
    expect(text.headline).toBe("This computer has 12 notes and 3 other files (3.0 MB). sid/notes has 340 files.");
    expect(text.lines).toEqual([
      "1 file only on this computer: uploaded.",
      "338 files only in the repository: downloaded.",
      "4 files already the same on both.",
    ]);
  });

  it("empty repository: the vault is uploaded", () => {
    const text = describePreview(
      preview({ emptyRepo: true, remoteFiles: 0, download: 0, both: 0, upload: 12 }),
      "sid/notes",
      "phone",
    );
    expect(text).toEqual({
      headline: "sid/notes is empty. This phone has 12 notes (9 KB).",
      lines: ["12 files will be uploaded."],
      footer: "Nothing is deleted.",
      action: "Upload and sync",
    });
  });

  it("empty vault: the repository is downloaded", () => {
    const text = describePreview(
      preview({ localFiles: 0, localNotes: 0, localBytes: 0, upload: 0, both: 0, download: 340 }),
      "sid/notes",
      "phone",
    );
    expect(text.headline).toBe("This phone has no notes yet. sid/notes has 340 files.");
    expect(text.lines).toEqual(["340 files will be downloaded."]);
    expect(text.action).toBe("Download and sync");
  });

  it("both empty", () => {
    const text = describePreview(
      preview({ emptyRepo: true, localFiles: 0, localNotes: 0, localBytes: 0, remoteFiles: 0, upload: 0, download: 0, both: 0 }),
      "sid/notes",
      "phone",
    );
    expect(text.headline).toBe("This phone and sid/notes are both empty.");
    expect(text.action).toBe("Start syncing");
  });
});

describe("conflictNoticeText", () => {
  it("names the note when there is one", () => {
    expect(conflictNoticeText(["inbox/Groceries.md"])).toBe(
      "“Groceries” was edited on two devices. Both versions were kept.",
    );
  });

  it("counts them when there are several, each note once", () => {
    expect(conflictNoticeText(["a.md", "inbox/b.md", "a.md", "c.markdown"])).toBe(
      "3 notes were edited on two devices. Both versions of each were kept.",
    );
  });

  it("says nothing when there is nothing to say", () => {
    expect(conflictNoticeText([])).toBe("");
  });
});
