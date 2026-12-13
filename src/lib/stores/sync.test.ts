// @vitest-environment jsdom
// Sync in the app: the connect flow, when passes run, and the hand-off with
// the vault store that keeps a pull from ever costing typed text (#21).
// The backend is the in-memory mock: a fake GitHub seeded with "the Mac's"
// notes (services/mockSync.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EDIT_DELAY_MS, HEARTBEAT_EVENT, INTERVAL_MS, syncStore } from "./sync.svelte";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";
import { getDebugLog, installDebugLog, clearDebugLog } from "../services/debugLog";
import { BACKGROUND_HOOK } from "../services/background";
import { isConflictCopy } from "../sync/plan";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const IDEAS_TEXT = "# Ideas\n\nLinked from [[Welcome]]. Has #ideas tag.\n";
const TOKEN = "github_pat_TESTONLY_not_a_real_token_1234567890";
const REPO = "sid/notes";

const onDisk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) => onDisk(path).then(() => true, () => false);
const remote = () => mockSync.github;

/** Connect and agree to the preview; resolves after the first pass. */
async function connected() {
  expect(await syncStore.connect(REPO, TOKEN)).toBe(true);
  await syncStore.confirmConnect();
  await syncStore.idle();
  expect(syncStore.lastResult?.status).toBe("ok");
}

syncStore.start();
installDebugLog();

beforeEach(async () => {
  localStorage.clear();
  clearDebugLog();
  resetMock();
  settingsStore.reset();
  syncStore.resetForTests();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  await syncStore.idle();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Let a pass a test left running finish before the next test resets the mock
  await syncStore.idle();
});

describe("connecting", () => {
  it("starts disconnected and does nothing on its own", () => {
    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.summary.label).toBe("Not connected");
    expect(remote().requests).toEqual([]);
  });

  it("shows what connecting would do, and syncs nothing until the user agrees", async () => {
    const head = remote().head();

    expect(await syncStore.connect(REPO, TOKEN)).toBe(true);

    expect(syncStore.pending).not.toBeNull();
    const { preview, info } = syncStore.pending!;
    expect(info.repo).toBe(REPO);
    // The demo repo has one note the vault lacks, and its own version of Groceries
    expect(preview.download).toBe(1);
    expect(preview.both).toBe(1);
    expect(preview.upload).toBe(preview.localFiles - 1);
    expect(preview.emptyRepo).toBe(false);
    // Nothing moved yet, and asking for a sync does not start one
    await syncStore.request();
    expect(remote().head()).toBe(head);
    expect(await exists(`${V}\\From the Mac.md`)).toBe(false);
    expect(remote().requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("after the go-ahead, combines both sides and overwrites nothing", async () => {
    const groceriesHere = await onDisk(`${V}\\inbox\\Groceries.md`);
    const groceriesThere = remote().text("inbox/Groceries.md");

    await connected();

    // Pulled what was only in the repo, pushed what was only here
    expect(await exists(`${V}\\From the Mac.md`)).toBe(true);
    expect(remote().text("Welcome.md")).toBe(await onDisk(`${V}\\Welcome.md`));
    // The note both had keeps this device's text; the repo's is beside it
    expect(await onDisk(`${V}\\inbox\\Groceries.md`)).toBe(groceriesHere);
    expect(syncStore.notice).toHaveLength(1);
    const copy = syncStore.notice[0].copyPath;
    expect(isConflictCopy(copy)).toBe(true);
    expect(remote().text(copy)).toBe(groceriesThere);
    expect(syncStore.conflictCopies.map((c) => c.sourceName)).toEqual(["Groceries.md"]);
    expect(syncStore.summary.label).toBe("Synced just now");
  });

  it("backing out of the preview forgets the connection", async () => {
    await syncStore.connect(REPO, TOKEN);
    await syncStore.cancelConnect();
    expect(syncStore.pending).toBeNull();
    expect(syncStore.status.connected).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
  });

  it("an app closed on the preview comes back disconnected, not syncing", async () => {
    await syncStore.connect(REPO, TOKEN);
    const head = remote().head();

    // A new window: its store knows nothing, the backend still has the connection
    syncStore.resetForTests();
    await vaultStore.init();
    await syncStore.idle();

    expect(syncStore.status.connected).toBe(false);
    expect(remote().head()).toBe(head);
  });

  it("explains a refused token and stays disconnected", async () => {
    expect(await syncStore.connect(REPO, "rejected-token-0000")).toBe(false);
    expect(syncStore.connectError).toBe("GitHub did not accept that token.");
    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.pending).toBeNull();
  });

  it("refuses a public repository", async () => {
    expect(await syncStore.connect("public/notes", TOKEN)).toBe(false);
    expect(syncStore.connectError).toContain("public repository");
    expect(syncStore.status.connected).toBe(false);
  });

  it("the token is not kept anywhere the app can read back", async () => {
    await connected();
    const storage = Object.keys(localStorage).map((key) => localStorage.getItem(key)).join("\n");
    const log = getDebugLog().map((entry) => entry.msg).join("\n");
    const store = JSON.stringify([
      syncStore.status,
      syncStore.pending,
      syncStore.lastResult,
      syncStore.notice,
      syncStore.summary,
    ]);
    for (const [where, text] of Object.entries({ storage, log, store })) {
      expect(text.includes(TOKEN), where).toBe(false);
      expect(text.includes("TESTONLY"), where).toBe(false);
    }
    // The log did record the pass, in counts
    expect(log).toContain("[sync] ok: pushed");
  });

  it("disconnecting stops syncing and leaves the notes alone", async () => {
    await connected();
    const head = remote().head();

    await syncStore.disconnect();
    await vaultStore.editNote(IDEAS, (text) => `${text}\nMore.\n`);
    await syncStore.request();

    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.summary.label).toBe("Not connected");
    expect(remote().head()).toBe(head);
    expect(await exists(IDEAS)).toBe(true);
  });
});

describe("a pull never costs typed text", () => {
  /** "The Mac" edits Ideas.md in the repo. */
  const macEdits = (text: string) => remote().commitFiles({ "Ideas.md": text }, "Sync from Mac");

  it("a pulled note shows up in the open editor", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    macEdits(`${IDEAS_TEXT}\nAdded on the Mac.\n`);

    await syncStore.request();

    const open = vaultStore.openFiles.find((f) => f.path === IDEAS)!;
    expect(open.content).toBe(`${IDEAS_TEXT}\nAdded on the Mac.\n`);
    expect(open.dirty).toBe(false);
    expect(await onDisk(IDEAS)).toBe(open.content);
  });

  it("text typed before the pass is saved first and merged with the pulled change", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    macEdits(`${IDEAS_TEXT}\nAdded on the Mac.\n`);
    // Typed, and still waiting on the auto-save delay
    vaultStore.updateContent(IDEAS, IDEAS_TEXT.replace("# Ideas", "# Ideas, typed here"));
    vaultStore.scheduleSave(IDEAS);

    await syncStore.request();

    const merged = "# Ideas, typed here\n\nLinked from [[Welcome]]. Has #ideas tag.\n\nAdded on the Mac.\n";
    expect(await onDisk(IDEAS)).toBe(merged);
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)!.content).toBe(merged);
    expect(remote().text("Ideas.md")).toBe(merged);
    expect(syncStore.lastResult?.merged).toBe(1);
  });

  it("text typed while the pass is running is not written over", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const macText = `${IDEAS_TEXT}\nAdded on the Mac.\n`;
    macEdits(macText);
    // The user starts typing just as the pass fetches the Mac's version
    const typed = IDEAS_TEXT.replace("# Ideas", "# Ideas, typed mid-sync");
    const api = mockSync.api.bind(mockSync);
    vi.spyOn(mockSync, "api").mockImplementation(async (method, path, body, etag) => {
      if (method === "GET" && path.startsWith("git/blobs/")) vaultStore.updateContent(IDEAS, typed);
      return api(method, path, body, etag);
    });

    await syncStore.request();

    // Not pulled: the note has unsaved text
    expect(syncStore.lastResult?.deferred).toEqual(["Ideas.md"]);
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)!.content).toBe(typed);

    // Once it is saved, the next pass brings the two together
    vi.restoreAllMocks();
    await vaultStore.flush(IDEAS);
    await syncStore.request();
    const merged = "# Ideas, typed mid-sync\n\nLinked from [[Welcome]]. Has #ideas tag.\n\nAdded on the Mac.\n";
    expect(await onDisk(IDEAS)).toBe(merged);
    expect(remote().text("Ideas.md")).toBe(merged);
  });

  it("text typed while the pulled note is being written lands on top of it", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    const macText = `${IDEAS_TEXT}\nAdded on the Mac.\n`;
    macEdits(macText);
    const writeText = mockSync.writeText.bind(mockSync);
    vi.spyOn(mockSync, "writeText").mockImplementation(async (path, text, modified, expect) => {
      // The editor already shows the pulled text; the user adds a word during the write
      const open = vaultStore.openFiles.find((f) => f.path === IDEAS)!;
      vaultStore.updateContent(IDEAS, `${open.content}Typed during the write.\n`);
      return writeText(path, text, modified, expect);
    });

    await syncStore.request();
    vi.restoreAllMocks();

    // The typing sits on the pulled text, in the editor and (saved by the
    // refresh that follows a pass) on disk: neither replaced the other
    const open = vaultStore.openFiles.find((f) => f.path === IDEAS)!;
    expect(open.content).toBe(`${macText}Typed during the write.\n`);
    await vaultStore.flush(IDEAS);
    expect(await onDisk(IDEAS)).toBe(`${macText}Typed during the write.\n`);
    // ...and the next pass sends it on
    await syncStore.request();
    expect(remote().text("Ideas.md")).toBe(`${macText}Typed during the write.\n`);
  });

  it("a write the backend refuses puts the editor back as it was", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    macEdits(`${IDEAS_TEXT}\nAdded on the Mac.\n`);
    // The file changed on disk between the scan and the write
    vi.spyOn(mockSync, "writeText").mockResolvedValue(false);

    await syncStore.request();

    const open = vaultStore.openFiles.find((f) => f.path === IDEAS)!;
    expect(open.content).toBe(IDEAS_TEXT);
    expect(open.dirty).toBe(false);
    expect(syncStore.lastResult?.deferred).toEqual(["Ideas.md"]);
  });

  it("a note deleted on another device closes here, unless it has unsaved text", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    remote().commitFiles({ "Ideas.md": null }, "Sync from Mac");

    await syncStore.request();

    expect(await exists(IDEAS)).toBe(false);
    expect(vaultStore.openFiles.some((f) => f.path === IDEAS)).toBe(false);
  });

  it("a note deleted on another device while it is being typed in survives", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    remote().commitFiles({ "Ideas.md": null }, "Sync from Mac");
    const typed = `${IDEAS_TEXT}\nStill writing this.\n`;
    const api = mockSync.api.bind(mockSync);
    vi.spyOn(mockSync, "api").mockImplementation(async (method, path, body, etag) => {
      if (method === "GET" && path.startsWith("git/trees/")) vaultStore.updateContent(IDEAS, typed);
      return api(method, path, body, etag);
    });

    await syncStore.request();
    vi.restoreAllMocks();
    expect(await exists(IDEAS)).toBe(true);

    await vaultStore.flush(IDEAS);
    await syncStore.request();
    // The edit beat the delete: the note is back in the repo
    expect(remote().text("Ideas.md")).toBe(typed);
  });
});

describe("after a pull", () => {
  it("a pulled note keeps the time it was edited on the other device", async () => {
    await connected();
    const note = vaultStore.notes.find((n) => n.name === "From the Mac.md")!;
    const hoursAgo = (Date.now() - note.modified) / 3_600_000;
    // The demo repo says it was edited 30 hours ago
    expect(hoursAgo).toBeGreaterThan(29);
    expect(hoursAgo).toBeLessThan(31);
  });

  it("a pulled note is searchable and linkable at once", async () => {
    await connected();
    expect(vaultStore.noteNames.some((n) => n.name === "from the mac")).toBe(true);
    remote().commitFiles({ "Ideas.md": `${IDEAS_TEXT}\nSee [[From the Mac]].\n` }, "Sync from Mac");
    await syncStore.request();
    await vaultStore.openFile(`${V}\\From the Mac.md`, "From the Mac.md");
    expect(vaultStore.backlinks.map((b) => b.name)).toContain("Ideas");
  });
});

describe("when passes run", () => {
  const refReads = () => remote().count("GET", "git/ref/");

  it("syncs a while after an edit, once for a burst of edits", async () => {
    await connected();
    vi.useFakeTimers();
    const before = refReads();

    await vaultStore.editNote(IDEAS, (text) => `${text}one\n`);
    await vi.advanceTimersByTimeAsync(EDIT_DELAY_MS / 2);
    await vaultStore.editNote(IDEAS, (text) => `${text}two\n`);
    await vi.advanceTimersByTimeAsync(EDIT_DELAY_MS - 1000);
    expect(refReads()).toBe(before);

    await vi.advanceTimersByTimeAsync(1500);
    vi.useRealTimers();
    await syncStore.idle();

    expect(refReads()).toBe(before + 1);
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}one\ntwo\n`);
  });

  it("runs one pass at a time, and one more for anything asked meanwhile", async () => {
    await connected();
    const before = refReads();

    const first = syncStore.request();
    void syncStore.request();
    void syncStore.request();
    void syncStore.request();
    await first;
    await syncStore.idle();

    expect(refReads()).toBe(before + 2);
  });

  it("stops asking after a refused token until the user says so", async () => {
    await connected();
    const api = mockSync.api.bind(mockSync);
    const spy = vi
      .spyOn(mockSync, "api")
      .mockResolvedValue({ status: 401, body: '{"message":"Bad credentials"}', etag: null, retryAfter: null });

    await syncStore.request();
    expect(syncStore.summary.label).toBe("Needs attention");
    const calls = spy.mock.calls.length;
    await syncStore.request();
    await syncStore.request();
    expect(spy.mock.calls.length).toBe(calls);

    // "Sync now" tries again
    spy.mockImplementation(api);
    await syncStore.syncNow();
    expect(syncStore.summary.label).toBe("Synced just now");
  });

  it("waits out a rate limit", async () => {
    await connected();
    const spy = vi.spyOn(mockSync, "api").mockResolvedValue({
      status: 403,
      body: '{"message":"You have exceeded a secondary rate limit."}',
      etag: null,
      retryAfter: 120,
    });

    await syncStore.request();
    expect(syncStore.summary.label).toBe("Waiting for GitHub");
    const calls = spy.mock.calls.length;
    await syncStore.request();
    expect(spy.mock.calls.length).toBe(calls);
  });

  it("reports being offline and keeps the notes as they are", async () => {
    await connected();
    await vaultStore.editNote(IDEAS, (text) => `${text}offline edit\n`);
    vi.spyOn(mockSync, "api").mockRejectedValue("Could not reach GitHub: Dns");

    await syncStore.request();

    expect(syncStore.summary.label).toBe("Offline");
    expect(await onDisk(IDEAS)).toBe(`${IDEAS_TEXT}offline edit\n`);

    vi.restoreAllMocks();
    await syncStore.request();
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}offline edit\n`);
  });

  it("does not say 'Synced' when a pulled note could not be written", async () => {
    await connected();
    remote().commitFiles({ "Ideas.md": `${IDEAS_TEXT}\nFrom the Mac.\n` }, "Sync from Mac");
    vi.spyOn(mockSync, "writeText").mockRejectedValue("Write error: No space left on device");

    await syncStore.request();

    expect(syncStore.summary.label).toBe("1 file could not be updated");
    expect(syncStore.summary.tone).toBe("error");
    expect(syncStore.summary.detail).toContain("No space left on device");
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);

    // Space again: the next pass writes it and the status is true once more
    vi.restoreAllMocks();
    await syncStore.request();
    expect(syncStore.summary.label).toBe("Synced just now");
    expect(await onDisk(IDEAS)).toBe(`${IDEAS_TEXT}\nFrom the Mac.\n`);
  });

  it("carries on by itself once a rate limit is over", async () => {
    await connected();
    vi.useFakeTimers();
    const api = mockSync.api.bind(mockSync);
    const spy = vi.spyOn(mockSync, "api").mockResolvedValue({
      status: 429,
      body: "{}",
      etag: null,
      retryAfter: 60,
    });
    await syncStore.request();
    expect(syncStore.summary.label).toBe("Waiting for GitHub");

    spy.mockImplementation(api);
    await vi.advanceTimersByTimeAsync(62_000);
    vi.useRealTimers();
    await syncStore.idle();

    expect(syncStore.summary.label).toBe("Synced just now");
  });

  it("does not sync a vault that is not connected", async () => {
    await vaultStore.editNote(IDEAS, (text) => `${text}local only\n`);
    await syncStore.request();
    expect(remote().requests).toEqual([]);
  });
});

// Found on the real iPhone (2026-12-12): a note written and put away at once
// never left the phone, because iOS froze the page a second into the pass.
// The native side now asks iOS for time and calls this hook; the page keeps
// running until the promise it returns settles. So that promise has to mean
// "what was typed is saved and in the repository".
describe("when the app is put away", () => {
  const systemHook = () =>
    (window as unknown as Record<string, () => Promise<null>>)[BACKGROUND_HOOK]();

  it("a note still being typed is in the repository when the system's hook returns", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    // Typed, still waiting on the auto-save delay, and the phone is pocketed
    vaultStore.updateContent(IDEAS, `${IDEAS_TEXT}jotted down\n`);
    vaultStore.scheduleSave(IDEAS);

    await systemHook();

    expect(await onDisk(IDEAS)).toBe(`${IDEAS_TEXT}jotted down\n`);
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}jotted down\n`);
  });

  it("does not wait 20 seconds for the edit timer", async () => {
    await connected();
    await vaultStore.editNote(IDEAS, (text) => `${text}quick thought\n`);
    vi.useFakeTimers();

    // No timer is advanced: the pass has to start from the hook itself
    await systemHook();

    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}quick thought\n`);
  });

  it("waits for a pass that was already running, and for the one that follows it", async () => {
    await connected();
    const running = syncStore.request();
    await vaultStore.editNote(IDEAS, (text) => `${text}typed during a pass\n`);

    await systemHook();

    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}typed during a pass\n`);
    await running;
  });

  it("the page's own 'hidden' handler and the system's hook make one pass, not two", async () => {
    await connected();
    await vaultStore.editNote(IDEAS, (text) => `${text}one commit\n`);
    const refReads = () => remote().count("GET", "git/ref/");
    const before = refReads();

    // Both fire as the app is put away, a moment apart
    const fromThePage = syncStore.beforeSuspend();
    await Promise.all([fromThePage, systemHook()]);

    expect(refReads()).toBe(before + 1);
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}one commit\n`);
  });

  it("text typed between two quick put-aways is saved and sent too", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    await vaultStore.editNote(IDEAS, (text) => `${text}first\n`);
    const typed = `${vaultStore.openFiles.find((f) => f.path === IDEAS)!.content}second\n`;

    // Put away, opened again at once, a word typed, put away again: the
    // first pass is already pushing when the second "hidden" arrives
    let second: Promise<unknown> | undefined;
    const api = mockSync.api.bind(mockSync);
    vi.spyOn(mockSync, "api").mockImplementation(async (method, path, body, etag) => {
      if (method === "POST" && path === "git/trees" && !second) {
        vaultStore.updateContent(IDEAS, typed);
        vaultStore.scheduleSave(IDEAS);
        second = systemHook();
      }
      return api(method, path, body, etag);
    });

    await syncStore.beforeSuspend();
    await second;

    expect(second).toBeDefined();
    expect(await onDisk(IDEAS)).toBe(typed);
    expect(remote().text("Ideas.md")).toBe(typed);
  });

  it("saves what was typed even when sync is not connected", async () => {
    await vaultStore.openFile(IDEAS, "Ideas.md");
    vaultStore.updateContent(IDEAS, `${IDEAS_TEXT}local only\n`);
    vaultStore.scheduleSave(IDEAS);

    await systemHook();

    expect(await onDisk(IDEAS)).toBe(`${IDEAS_TEXT}local only\n`);
    expect(remote().requests).toEqual([]);
  });

  it("lets the app go when GitHub cannot be reached", async () => {
    await connected();
    await vaultStore.editNote(IDEAS, (text) => `${text}offline\n`);
    vi.spyOn(mockSync, "api").mockRejectedValue("Could not reach GitHub: Dns");

    expect(await systemHook()).toBeNull();
    expect(syncStore.summary.label).toBe("Offline");
  });
});

// Seen on the Mac (2026-12-12): with the window behind others, the page's
// timers did not fire, and a note from the phone only arrived once the
// window was clicked. The app now keeps the time itself (Rust, once a
// minute, `sync/heartbeat.rs`) and tells the page; the page decides whether
// a pass is due. In these tests no page timer ever fires.
describe("the app's own clock (a hidden desktop window)", () => {
  const refReads = () => remote().count("GET", "git/ref/");
  const tick = () => emitMockEvent(HEARTBEAT_EVENT, null);
  /** Time passes, but no page timer fires. */
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it("starts the pass an edit has been waiting for", async () => {
    await connected();
    vi.useFakeTimers();
    await vaultStore.editNote(IDEAS, (text) => `${text}typed, then the window was covered\n`);
    later(EDIT_DELAY_MS + 1000);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}typed, then the window was covered\n`);
  });

  it("leaves an edit of a moment ago alone, so a burst of typing is still one commit", async () => {
    await connected();
    vi.useFakeTimers();
    const before = refReads();
    await vaultStore.editNote(IDEAS, (text) => `${text}still typing\n`);
    later(EDIT_DELAY_MS / 2);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(refReads()).toBe(before);
  });

  it("fetches what another device did once five minutes have passed", async () => {
    await connected();
    vi.useFakeTimers();
    remote().commitFiles({ "Ideas.md": `${IDEAS_TEXT}\nAdded on the phone.\n` }, "Sync from iPhone");
    later(INTERVAL_MS + 1000);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(await onDisk(IDEAS)).toBe(`${IDEAS_TEXT}\nAdded on the phone.\n`);
  });

  // Measured on the Mac: a pass started by the clock begins a few
  // milliseconds after the tick, so the tick five minutes later found
  // "4 min 59.98 s" and waited a sixth minute, every time.
  it("keeps to five minutes, not six, when the clock itself started the last pass", async () => {
    await connected();
    vi.useFakeTimers();
    const startedByTheClock = Date.now() + INTERVAL_MS + 1000;
    vi.setSystemTime(startedByTheClock);
    tick();
    vi.useRealTimers();
    await syncStore.idle();
    const before = refReads();

    // The same tick of the clock, five minutes on, a moment "early"
    vi.useFakeTimers();
    vi.setSystemTime(startedByTheClock + INTERVAL_MS - 20);
    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(refReads()).toBe(before + 1);
  });

  it("does nothing when a pass ran a moment ago and nothing was typed", async () => {
    await connected();
    vi.useFakeTimers();
    const before = refReads();
    later(60_000);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(refReads()).toBe(before);
  });

  it("counts the five minutes from the last pass, whatever started it", async () => {
    await connected();
    vi.useFakeTimers();
    later(INTERVAL_MS - 60_000);
    await syncStore.request();
    const before = refReads();
    later(2 * 60_000);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(refReads()).toBe(before);
  });

  it("does not sync a vault that is not connected", async () => {
    vi.useFakeTimers();
    later(INTERVAL_MS * 2);

    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(remote().requests).toEqual([]);
  });
});

describe("commit messages", () => {
  it("name the device from Settings", async () => {
    settingsStore.update({ syncDeviceName: "Sid's test phone" });
    await connected();
    expect(remote().log()[0].split("\n")[0]).toBe("Sync from Sid's test phone");
  });
});
