// @vitest-environment jsdom
// Sync in the app: the connect flow, when passes run, and the hand-off with
// the vault store that keeps a pull from ever costing typed text (#21).
// The backend is the in-memory mock: a fake GitHub seeded with "the Mac's"
// notes (services/mockSync.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  EDIT_DELAY_MS,
  FOCUS_GAP_MS,
  HEARTBEAT_EVENT,
  INTERVAL_MS,
  STATUS_EVENT,
  syncStore,
} from "./sync.svelte";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { MOCK_ASLEEP, MOCK_DENIED, mockKeychain, mockSync, mockVaultId } from "../services/mockSync";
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

const LOCKED = "Could not remove the token from the keychain: it is locked";
/** What the page itself remembers about each vault's sync. */
const records = () => JSON.parse(localStorage.getItem("doc-md-sync") ?? "{}");

/** The next disconnect cannot remove the token. The backend says so, and has marked the vault. */
function tokenStays() {
  return vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
    return mockSync.leaveToken(vault, LOCKED);
  });
}

/** Something to wait behind until `open` is called. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((resolve) => (open = resolve));
  return { open, shut };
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

describe("deleting several notes at once, and Undo (#174)", () => {
  const WELCOME = `${V}\\Welcome.md`;
  const BOOKS = `${V}\\inbox\\Book list.md`;
  const THREE = ["Ideas.md", "Welcome.md", "inbox/Book list.md"];
  const inRepo = () => THREE.filter((path) => remote().files().has(path));

  it("three deletes are one commit, and nothing else in the repo goes", async () => {
    await connected();
    const commits = remote().log().length;
    const files = remote().files().size;
    expect(inRepo()).toEqual(THREE);

    await vaultStore.deleteNotes([IDEAS, WELCOME, BOOKS]);
    await syncStore.request();
    await syncStore.idle();

    expect(remote().log()).toHaveLength(commits + 1);
    expect(inRepo()).toEqual([]);
    expect(remote().files().size).toBe(files - 3);
  });

  it("Undo before the next pass: the repo never hears of it", async () => {
    await connected();
    const head = remote().head();
    const { ids } = await vaultStore.deleteNotes([IDEAS, WELCOME, BOOKS]);
    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(remote().head()).toBe(head);
  });

  it("Undo after a pass brings them back in the repo too, with the same text", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS, WELCOME, BOOKS]);
    await syncStore.request();
    await syncStore.idle();
    expect(inRepo()).toEqual([]);

    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(inRepo()).toEqual(THREE);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(syncStore.conflictCopies.map((c) => c.sourceName)).toEqual(["Groceries.md"]);
  });

  /** The next commit reaches GitHub, and this device never hears that it did. */
  function loseTheAnswer() {
    remote().intercept = (method, path, body) => {
      if (method !== "PATCH") return;
      remote().intercept = null;
      remote().handle(method, path, body);
      throw new Error("Could not reach GitHub: connection lost");
    };
  }

  // In the following tests the repo has lost the note, but this device does not know
  // yet that the delete was its own. The note must not be taken for one that
  // another device deleted (found by the review of #174)
  it("Undo after a pass whose answer got lost: the notes stay, and go back to the repo", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS, WELCOME, BOOKS]);
    loseTheAnswer();
    await syncStore.request();
    await syncStore.idle();
    expect(inRepo()).toEqual([]);

    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.removed).toEqual([]);
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect((await exists(WELCOME)) && (await exists(BOOKS))).toBe(true);
    expect(inRepo()).toEqual(THREE);
  });

  it("the same when the pass could not save what it did", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    const save = mockSync.saveState.bind(mockSync);
    const spy = vi.spyOn(mockSync, "saveState").mockImplementation(async (state) => {
      if (!remote().files().has("Ideas.md")) throw new Error("No space left on device");
      return save(state);
    });
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.status).toBe("error");
    spy.mockRestore();

    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);
  });

  it("the same when another device deleted the note too; and a later delete there counts again", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac as well");
    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);

    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac, this time after that");
    await syncStore.request();
    await syncStore.idle();
    expect(await exists(IDEAS)).toBe(false);
  });

  it("the same when the note is put back while a pass is about to delete it here", async () => {
    await connected();
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac");
    // The pass has looked at the vault, with the note in it, and at the repo
    let done = false;
    remote().intercept = (method, path) => {
      if (done || method !== "GET" || !path.startsWith("git/trees/")) return;
      done = true;
      void vaultStore.deleteNotes([IDEAS]).then(({ ids }) => vaultStore.restoreNotes(ids));
    };
    await syncStore.request();
    await syncStore.idle();
    remote().intercept = null;
    expect(done).toBe(true);
    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);
  });

  it("a pass that fails in between changes nothing about that", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac as well");
    await vaultStore.restoreNotes(ids);
    remote().intercept = () => {
      throw new Error("Could not reach GitHub: connection lost");
    };
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.status).not.toBe("ok");
    remote().intercept = null;

    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);
  });

  it("nor does a pass in which the note could not be read for a moment", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    loseTheAnswer();
    await syncStore.request();
    await syncStore.idle();
    await vaultStore.restoreNotes(ids);
    const hash = mockSync.hash.bind(mockSync);
    const spy = vi.spyOn(mockSync, "hash").mockImplementation(async (paths) => {
      const found = await hash(paths);
      // What the real backend answers for a file it cannot open
      return ("Ideas.md" in found ? { ...found, "Ideas.md": null } : found) as Record<string, string>;
    });
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(syncStore.lastResult?.excluded.map((e) => e.path)).toEqual(["Ideas.md"]);
    spy.mockRestore();

    // One pass with nothing to do, then one after an edit somewhere else
    await syncStore.request();
    await syncStore.idle();
    await vaultStore.editNote(WELCOME, (content) => `${content}more\n`);
    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(remote().text("Ideas.md")).toBe(IDEAS_TEXT);
  });

  it("Undo before any pass: a delete on another device counts after the next one", async () => {
    await connected();
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    await vaultStore.restoreNotes(ids);
    await syncStore.request(); // nothing has changed on either side
    await syncStore.idle();
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac, on purpose");
    await syncStore.request();
    await syncStore.idle();
    expect(await exists(IDEAS)).toBe(false);
    expect(inRepo()).not.toContain("Ideas.md");
  });

  it("a file that can never be written here does not make a note come back again and again", async () => {
    await connected();
    const write = mockSync.writeText.bind(mockSync);
    vi.spyOn(mockSync, "writeText").mockImplementation(async (...args) => {
      if (args[0] === "Bad.md") throw new Error("Write error: File name too long");
      return write(...args);
    });
    remote().commitFiles({ "Bad.md": "x\n" }, "from the Mac");
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    await vaultStore.restoreNotes(ids);
    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.lastResult?.deferred).toEqual(["Bad.md"]);

    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac, on purpose");
    await syncStore.request();
    await syncStore.idle();
    expect(await exists(IDEAS)).toBe(false);
    expect(inRepo()).not.toContain("Ideas.md");
  });

  it("a delete that a pass had already decided on does not touch a note that was put back since", async () => {
    await connected();
    const { "Ideas.md": sha } = await mockSync.hash(["Ideas.md"]);
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    await vaultStore.restoreNotes(ids);
    expect(await vaultStore.applySynced({ kind: "delete", path: "Ideas.md", expect: sha, moved: false })).toBe("skipped");
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
  });

  it("nor when its folder got other capitals on the way", async () => {
    await connected();
    const { "inbox/Book list.md": sha } = await mockSync.hash(["inbox/Book list.md"]);
    const { ids } = await vaultStore.deleteNotes([BOOKS]);
    await vaultStore.restoreNotes(ids);
    expect(await vaultStore.applySynced({ kind: "respell", path: "inbox", to: "Inbox" })).toBe("applied");
    const change = { kind: "delete", path: "Inbox/Book list.md", expect: sha, moved: false } as const;
    expect(await vaultStore.applySynced(change)).toBe("skipped");
  });

  it("a note edited on another device meanwhile is not lost: that edit comes back", async () => {
    await connected();
    await vaultStore.deleteNotes([IDEAS]);
    remote().commitFiles({ "Ideas.md": "edited on the Mac\n" }, "from the Mac");
    await syncStore.request();
    await syncStore.idle();
    expect(await onDisk(IDEAS)).toBe("edited on the Mac\n");
    expect((await mockBackend.deletedList()).map((n) => n.path)).toEqual(["Ideas.md"]);
  });

  it("pinning three notes is one commit", async () => {
    await connected();
    const commits = remote().log().length;
    await vaultStore.editNotes([IDEAS, WELCOME, BOOKS], (c) => `${c}more\n`);
    await syncStore.request();
    await syncStore.idle();
    expect(remote().log()).toHaveLength(commits + 1);
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}more\n`);
  });
});

/** Everything that can ask for a pass while the app is open. */
const starters: [string, () => unknown][] = [
  ["Sync now", () => syncStore.syncNow()],
  ["the window coming to the front", () => window.dispatchEvent(new Event("focus"))],
  ["the minute clock", () => emitMockEvent(HEARTBEAT_EVENT, null)],
  ["the phone app being put away", () => syncStore.beforeSuspend()],
  [
    "an edit",
    async () => {
      vi.useFakeTimers();
      await vaultStore.editNote(IDEAS, (text) => `${text}more\n`);
      await vi.advanceTimersByTimeAsync(EDIT_DELAY_MS + 1000);
      vi.useRealTimers();
    },
  ],
];

// The token is stored before the preview is worked out, so for as long as
// that takes the backend says "connected" to a repository nobody has agreed
// to combine with yet.
describe("between the token and the preview (#180)", () => {
  /** Connect with the preview stopped half-way; `release` lets it finish. */
  async function connectAndHold() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const scan = mockSync.scan.bind(mockSync);
    // Only the preview's own look at the vault waits. A pass that got through
    // would do its own, and must be free to run, or this would prove nothing.
    const spy = vi.spyOn(mockSync, "scan").mockImplementationOnce(async () => {
      await held;
      return scan();
    });
    const connecting = syncStore.connect(REPO, TOKEN);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    expect(syncStore.status.connected).toBe(true);
    expect(syncStore.pending).toBeNull();
    return { release, connecting };
  }

  it.each(starters)("%s starts no sync", async (_name, start) => {
    const head = remote().head();
    const { release, connecting } = await connectAndHold();

    await start();
    await syncStore.idle();

    expect(remote().requests.filter((r) => r.method !== "GET")).toEqual([]);
    expect(remote().head()).toBe(head);
    expect(await exists(`${V}\\From the Mac.md`)).toBe(false);

    // The preview then comes up as always, and agreeing to it syncs
    release();
    expect(await connecting).toBe(true);
    expect(syncStore.pending?.preview.download).toBe(1);
    await syncStore.confirmConnect();
    await syncStore.idle();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(await exists(`${V}\\From the Mac.md`)).toBe(true);
  });

  it("does not look connected yet: not in the summary, not in the top bar", async () => {
    const { release, connecting } = await connectAndHold();
    expect(syncStore.active).toBe(false);
    expect(syncStore.inTopBar).toBe(false);
    expect(syncStore.summary.label).toBe("Not connected");
    release();
    await connecting;
  });

  it("a preview that fails leaves no connection behind", async () => {
    vi.spyOn(mockSync, "scan").mockRejectedValueOnce("Vault scan error");
    expect(await syncStore.connect(REPO, TOKEN)).toBe(false);
    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
  });

  // Saying no has to hold from the click on, not from when the keychain is done
  const writes = () => remote().requests.filter((r) => r.method !== "GET");

  it.each(starters)("%s starts no sync while Cancel is still removing the token", async (_name, start) => {
    await syncStore.connect(REPO, TOKEN);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = mockSync.disconnect.bind(mockSync);
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce(() => held.then(() => remove()));
    const cancelled = syncStore.cancelConnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());

    await start();
    await syncStore.idle();
    expect(writes()).toEqual([]);

    release();
    await cancelled;
    expect(syncStore.status.connected).toBe(false);
  });

  it.each(starters)("%s starts no sync after Cancel when the token could not be removed", async (_name, start) => {
    await syncStore.connect(REPO, TOKEN);
    tokenStays();
    await syncStore.cancelConnect();
    // The backend still has the connection, and the app says why
    expect((await mockSync.status()).connected).toBe(true);
    expect(syncStore.active).toBe(false);
    expect(syncStore.tokenLeft).toBe(LOCKED);

    await start();
    await syncStore.idle();
    expect(writes()).toEqual([]);

    // The next start does not take it for a connection that was agreed to: it removes it
    syncStore.resetForTests();
    await vaultStore.init();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("a preview that fails and a token that stays: both are said, and nothing syncs", async () => {
    vi.spyOn(mockSync, "scan").mockRejectedValueOnce("Vault scan error");
    tokenStays();
    expect(await syncStore.connect(REPO, TOKEN)).toBe(false);
    expect(syncStore.connectError).toBe("Vault scan error");
    expect(syncStore.tokenLeft).toBe(LOCKED);

    await syncStore.request();
    await syncStore.idle();
    expect(syncStore.active).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("Disconnect stops syncing even when the token could not be removed, and says so", async () => {
    await connected();
    tokenStays();
    await syncStore.disconnect();
    const before = writes().length;

    await vaultStore.editNote(IDEAS, (text) => `${text}after disconnecting\n`);
    await syncStore.syncNow();
    await syncStore.idle();

    expect(writes()).toHaveLength(before);
    expect(syncStore.active).toBe(false);
    expect(syncStore.tokenLeft).toBe(LOCKED);
  });

  it.each(starters)("%s starts no sync while Disconnect is still removing the token", async (_name, start) => {
    await connected();
    // Something a pass would send
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    const before = writes().length;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const remove = mockSync.disconnect.bind(mockSync);
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce(() => held.then(() => remove()));
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());

    await start();
    await syncStore.idle();
    expect(writes()).toHaveLength(before);

    release();
    await done;
    expect(syncStore.status.connected).toBe(false);
  });
});

// A pass is many calls. The user's no has to reach one that is under way, not
// only keep the next one from starting.
describe("Disconnect while a pass is running (#182)", () => {
  const writes = () => remote().requests.filter((r) => r.method !== "GET");
  const savedPrefs = () => JSON.parse(localStorage.getItem("doc-md-sync") ?? "{}")[V];

  /** Stop the first request that `matches` until `release` is called. */
  function holdRequest(matches: (method: string) => boolean) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const api = mockSync.api.bind(mockSync);
    let holding = false;
    vi.spyOn(mockSync, "api").mockImplementation(async (method, path, body, etag) => {
      if (!holding && matches(method)) {
        holding = true;
        await held;
      }
      return api(method, path, body, etag);
    });
    return { release, reached: () => vi.waitFor(() => expect(holding).toBe(true)) };
  }

  /** The first pass, stopped at a request, for a vault with notes to send and one to fetch. */
  async function firstPassHeldAt(matches: (method: string) => boolean) {
    await syncStore.connect(REPO, TOKEN);
    const request = holdRequest(matches);
    const pass = syncStore.confirmConnect();
    await request.reached();
    return { ...request, pass };
  }

  it.each([
    ["its first look at the repository", (method: string) => method === "GET", 0],
    // The request that is on its way cannot be called back; nothing may follow it
    ["its first upload", (method: string) => method !== "GET", 1],
  ])("ends the pass at %s, also when the token stays", async (_name, matches, onItsWay) => {
    const head = remote().head();
    const { release, pass } = await firstPassHeldAt(matches);

    tokenStays();
    await syncStore.disconnect();
    const before = await onDisk(`${V}\\From the Mac.md`).catch(() => null);
    release();
    await pass;
    await syncStore.idle();

    expect(writes().length).toBeLessThanOrEqual(onItsWay);
    expect(remote().head()).toBe(head);
    // Nothing more is written here either
    expect(await onDisk(`${V}\\From the Mac.md`).catch(() => null)).toBe(before);
    // And the vault does not count as synced
    expect(syncStore.lastResult).toBeNull();
    expect(syncStore.lastOkAt).toBeNull();
    expect(savedPrefs()?.lastOkAt).toBeUndefined();
  });

  it("ends the pass while the keychain is still removing the token", async () => {
    const head = remote().head();
    const { release, pass } = await firstPassHeldAt((method) => method === "GET");
    let removed!: () => void;
    const removing = new Promise<void>((resolve) => (removed = resolve));
    const remove = mockSync.disconnect.bind(mockSync);
    vi.spyOn(mockSync, "disconnect").mockImplementationOnce(() => removing.then(() => remove()));

    const done = syncStore.disconnect();
    release();
    await pass;
    expect(writes()).toEqual([]);
    expect(remote().head()).toBe(head);

    removed();
    await done;
    expect(syncStore.status.connected).toBe(false);
    expect(savedPrefs()).toBeUndefined();
  });

  /** Let the first request that `matches` go through, and hold its answer until `release` is called. */
  function holdAnswer(matches: (method: string, path: string) => boolean) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const api = mockSync.api.bind(mockSync);
    let holding = false;
    vi.spyOn(mockSync, "api").mockImplementation(async (method, path, body, etag) => {
      const answer = await api(method, path, body, etag);
      if (!holding && matches(method, path)) {
        holding = true;
        await held;
      }
      return answer;
    });
    return { release, reached: () => vi.waitFor(() => expect(holding).toBe(true)) };
  }

  it("writes no note whose text was still on its way", async () => {
    await connected();
    remote().commitFiles({ "Late.md": "# Late\n" }, "Sync from Mac");
    const { release, reached } = holdAnswer((method, path) => method === "GET" && path.startsWith("git/blobs/"));
    const pass = syncStore.request();
    await reached();
    tokenStays();
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    expect(await exists(`${V}\\Late.md`)).toBe(false);
  });

  // Changes to notes take turns with the app's own saves, and downloads with
  // each other, so behind a slow one others are waiting
  it("makes none of the changes that were waiting for their turn", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    remote().commitFiles(
      { "A picture.png": "png one", "B picture.png": "png two", "Ideas.md": "# Ideas\n\nfrom the Mac\n", "New.md": "# New\n" },
      "Sync from Mac",
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const download = mockSync.downloadBlob.bind(mockSync);
    const downloads = vi.spyOn(mockSync, "downloadBlob").mockImplementationOnce(async (...args) => {
      await held;
      return download(...args);
    });
    const writesHere = vi.spyOn(mockSync, "writeText");
    // A save of the user's own, to a slow drive, right before the first change comes in
    const write = mockBackend.writeFile.bind(mockBackend);
    vi.spyOn(mockBackend, "writeFile").mockImplementationOnce(async (...args) => {
      await held;
      return write(...args);
    });
    let saved: Promise<unknown> | undefined;
    const apply = vaultStore.applySynced.bind(vaultStore);
    const applied = vi.spyOn(vaultStore, "applySynced").mockImplementation((...args) => {
      saved ??= vaultStore.editNote(`${V}\\Welcome.md`, (text) => `${text}mine\n`);
      return apply(...args);
    });
    const pass = syncStore.request();
    // One picture is being downloaded, the other stands behind it, and the notes behind the save
    await vi.waitFor(() => expect(applied).toHaveBeenCalledTimes(4));
    expect(downloads).toHaveBeenCalledTimes(1);

    // The token stays, so the backend itself would still answer
    tokenStays();
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    await saved;

    expect(downloads).toHaveBeenCalledTimes(1);
    expect(writesHere).not.toHaveBeenCalled();
    expect(await exists(`${V}\\New.md`)).toBe(false);
    expect(await onDisk(IDEAS)).toBe(IDEAS_TEXT);
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)?.content).toBe(IDEAS_TEXT);
  });

  it("sends no further picture", async () => {
    await connected();
    for (const name of ["one", "two", "three"]) await mockBackend.writeFile(`${V}\\${name}.png`, name);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const upload = mockSync.uploadBlob.bind(mockSync);
    const uploads = vi.spyOn(mockSync, "uploadBlob").mockImplementationOnce(async (path) => {
      const sent = await upload(path);
      await held;
      return sent;
    });
    const pass = syncStore.request();
    await vi.waitFor(() => expect(uploads).toHaveBeenCalled());
    tokenStays();
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    expect(uploads).toHaveBeenCalledTimes(1);
  });

  it("does not put back the sync state that Disconnect removed", async () => {
    await connected();
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    // The last request of a pass: all that is left to do is save the state
    const { release, reached } = holdAnswer((method) => method === "PATCH");
    const pass = syncStore.request();
    await reached();
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    expect(await mockSync.loadState()).toBeNull();
  });

  it("lists a new note that the pass had already written", async () => {
    await connected();
    remote().commitFiles({ "New.md": "# New\n" }, "Sync from Mac");
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    const { release, reached } = holdRequest((method) => method !== "GET");
    const pass = syncStore.request();
    await reached();
    expect(await exists(`${V}\\New.md`)).toBe(true);
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    expect(vaultStore.notes.map((n) => n.name)).toContain("New.md");
  });

  it("shows in the editor what the pass had already written", async () => {
    await connected();
    await vaultStore.openFile(IDEAS, "Ideas.md");
    remote().commitFiles({ "Ideas.md": `${IDEAS_TEXT}from the Mac\n` }, "Sync from Mac");
    // Something to send as well, so that the pass is not over after the pull
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    const { release, reached } = holdRequest((method) => method !== "GET");
    const pass = syncStore.request();
    await reached();
    await syncStore.disconnect();
    release();
    await pass;
    await syncStore.idle();
    const open = vaultStore.openFiles.find((f) => f.path === IDEAS);
    expect(open?.content).toBe(await onDisk(IDEAS));
  });

  it("connecting again while the old pass winds down starts a fresh one", async () => {
    const { release, pass } = await firstPassHeldAt((method) => method === "GET");
    await syncStore.disconnect();
    // Each pass signs its commits with the name it started with
    settingsStore.update({ syncDeviceName: "Second" });
    expect(await syncStore.connect(REPO, TOKEN)).toBe(true);
    const before = remote().log().length;
    const old = remote().requests.length;
    const again = syncStore.confirmConnect();
    release();
    await Promise.all([pass, again]);
    await syncStore.idle();

    expect(remote().requests.length).toBeGreaterThan(old);
    const added = remote().log().slice(0, remote().log().length - before);
    expect(added.length).toBeGreaterThan(0);
    for (const message of added) expect(message).toMatch(/^Sync from Second/);
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(await exists(`${V}\\From the Mac.md`)).toBe(true);
    expect(remote().text("Welcome.md")).toBe(await onDisk(`${V}\\Welcome.md`));
  });
});

// A stored token is not a yes. What was agreed to is kept by the backend, with
// the connection and under the vault's own id, so it can be neither missing
// nor filed under a vault that was opened meanwhile.
describe("the yes belongs to the connection (#186)", () => {
  const OTHER = "C:\\other-vault";
  const writes = () => remote().requests.filter((r) => r.method !== "GET");

  /** Close the window and start the app again. */
  async function restarted() {
    syncStore.resetForTests();
    await vaultStore.init();
    await syncStore.idle();
  }

  async function open(path: string) {
    await vaultStore.openVault(path);
    await syncStore.idle();
  }

  /** The other vault, connected and in step; then the first one is open again, not connected. */
  async function otherIsConnected() {
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    await open(OTHER);
    await connected();
    await open(V);
    expect(syncStore.active).toBe(false);
  }

  /** The other vault is open and nothing has happened to its connection. */
  async function otherIsUntouched() {
    await syncStore.idle();
    expect(vaultStore.vault?.path).toBe(OTHER);
    expect(syncStore.status).toMatchObject({ vaultId: mockVaultId(OTHER), connected: true, repo: REPO });
    expect(syncStore.active).toBe(true);
    expect(syncStore.pending).toBeNull();
    expect(syncStore.connecting).toBe(false);
    expect(syncStore.connectError).toBeNull();
    expect(syncStore.tokenLeft).toBeNull();
    // ...and it still syncs
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n\nmore\n");
    await syncStore.syncNow();
    expect(remote().text("Elsewhere.md")).toBe("# Elsewhere\n\nmore\n");
  }

  it("a token that was stored although connecting failed never syncs", async () => {
    const connect = mockSync.connect.bind(mockSync);
    // Two system dialogs, one answered Connect and the other Cancel; or the app ending half-way
    vi.spyOn(mockSync, "connect").mockImplementationOnce(async (repo, token) => {
      await connect(repo, token);
      throw "Connecting was cancelled.";
    });
    expect(await syncStore.connect(REPO, TOKEN)).toBe(false);
    expect(syncStore.connectError).toBe("Connecting was cancelled.");

    await restarted();
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("does not depend on what this page remembers", async () => {
    // Another build of the app, or the same folder opened under another
    // path: the token is found, the page's own storage has nothing on it
    await syncStore.connect(REPO, TOKEN);
    localStorage.clear();
    await restarted();
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("still honours the mark an earlier version left in the page's storage", async () => {
    await connected();
    const before = writes().length;
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    localStorage.setItem("doc-md-sync", JSON.stringify({ [V]: { unconfirmed: true } }));
    await restarted();
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
    expect(writes()).toHaveLength(before);
    expect(records()[V]).toBeUndefined();
  });

  it("a no that the backend has noted down does not outlive it in the page's storage", async () => {
    await connected();
    tokenStays();
    await syncStore.disconnect();
    expect(records()[V]).toBeUndefined();
    // Another build of the app, or the same folder under another path, gets
    // rid of the token; there the user connects again and agrees
    await mockSync.disconnect();
    await mockSync.connect(REPO, TOKEN);
    await mockSync.confirm(REPO, "main");
    await restarted();
    expect(syncStore.active).toBe(true);
  });

  it("forgets that mark once there is no token left for it", async () => {
    localStorage.setItem("doc-md-sync", JSON.stringify({ [V]: { unconfirmed: true } }));
    await restarted();
    // Connected and agreed to since, by another build of the app
    await mockSync.connect(REPO, TOKEN);
    await mockSync.confirm(REPO, "main");
    await restarted();
    expect(syncStore.active).toBe(true);
  });

  it.each([
    ["neither make nor note down", async () => mockSync.leaveToken(undefined, LOCKED, false)],
    ["not even be asked for", async () => Promise.reject(LOCKED)],
  ])("holds for a removal that the backend could %s", async (_name, answer) => {
    await connected();
    vi.spyOn(mockSync, "disconnect").mockImplementationOnce(answer);
    await syncStore.disconnect();
    expect(syncStore.tokenLeft).toBe(LOCKED);
    const before = writes().length;
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    await restarted();
    expect(syncStore.active).toBe(false);
    expect(mockSync.holdsToken("mock")).toBe(false);
    expect(writes()).toHaveLength(before);
  });

  it.each([
    ["the system asks whether to connect", "connect"],
    ["the preview is being worked out", "scan"],
    ["the folder is being looked at", "folder"],
  ] as const)("opening another vault while %s leaves that vault alone", async (_name, step) => {
    await otherIsConnected();
    const { open: release, shut } = gate();
    const { connect, scan } = mockSync;
    const spy =
      step === "connect"
        ? vi.spyOn(mockSync, "connect").mockImplementationOnce(async (repo, token, vault = mockSync.openVaultId()) => {
            await shut;
            return connect(repo, token, vault);
          })
        : step === "scan"
          ? vi.spyOn(mockSync, "scan").mockImplementationOnce(() => shut.then(() => scan()))
          : vi.spyOn(mockBackend, "readFile").mockImplementationOnce(() => shut.then(() => "ref: refs/heads/main\n"));
    // Not the repository the other vault syncs with
    const connecting = syncStore.connect("sid/other-notes", TOKEN);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());

    await open(OTHER);
    const state = await mockSync.loadState();
    release();
    expect(await connecting).toBe(false);

    expect(await mockSync.loadState()).toBe(state);
    // The connect that was left behind leaves no token behind either
    expect(mockSync.holdsToken("mock")).toBe(false);
    await otherIsUntouched();
    await open(V);
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
  });

  it("a connect left behind in one vault does not end the one that is under way in the next", async () => {
    const [first, second] = [gate(), gate()];
    const { connect } = mockSync;
    const spy = vi.spyOn(mockSync, "connect");
    for (const { shut } of [first, second]) {
      spy.mockImplementationOnce(async (repo, token, vault = mockSync.openVaultId()) => {
        await shut;
        return connect(repo, token, vault);
      });
    }
    const here = syncStore.connect(REPO, TOKEN);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    await open(OTHER);
    const there = syncStore.connect(REPO, TOKEN);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));

    first.open();
    expect(await here).toBe(false);
    expect(syncStore.connecting).toBe(true);
    second.open();
    expect(await there).toBe(true);
    expect(syncStore.pending).not.toBeNull();
    expect(syncStore.connecting).toBe(false);
  });

  it("the late answer to an earlier connect does not touch the connection made since", async () => {
    const dialog = gate();
    mockSync.asks(dialog.shut);
    const first = syncStore.connect("sid/other-notes", TOKEN);
    // The system's dialog is behind the window, and the vault is opened anew
    await open(V);
    expect(syncStore.connecting).toBe(false);
    await connected();
    const state = await mockSync.loadState();

    dialog.open();
    expect(await first).toBe(false);
    await syncStore.idle();
    expect(await mockSync.status()).toMatchObject({ connected: true, repo: REPO, unconfirmed: false });
    expect(await mockSync.loadState()).toBe(state);
    expect(syncStore.active).toBe(true);
    await syncStore.syncNow();
    expect(syncStore.lastResult?.status).toBe("ok");
  });

  it("nor does an earlier connect whose preview was still being worked out", async () => {
    const slow = gate();
    const scan = mockSync.scan.bind(mockSync);
    const scanning = vi.spyOn(mockSync, "scan").mockImplementationOnce(() => slow.shut.then(() => scan()));
    const first = syncStore.connect("sid/other-notes", TOKEN);
    await vi.waitFor(() => expect(scanning).toHaveBeenCalled());
    await open(V);
    expect(mockSync.holdsToken("mock")).toBe(false);
    await connected();
    const { lastOkAt } = syncStore;

    slow.open();
    expect(await first).toBe(false);
    await syncStore.idle();
    expect(await mockSync.status()).toMatchObject({ connected: true, repo: REPO, unconfirmed: false });
    expect(syncStore.active).toBe(true);
    // Nor what is remembered about it
    expect(records()[V]).toEqual({ lastOkAt });
  });

  it("a connect that was waiting for a removal does not go on in the vault opened meanwhile", async () => {
    await otherIsConnected();
    await connected();
    const { open: release, shut } = gate();
    const remove = mockSync.disconnect.bind(mockSync);
    const removing = vi.spyOn(mockSync, "disconnect").mockImplementationOnce((vault) => shut.then(() => remove(vault)));
    const connect = vi.spyOn(mockSync, "connect");
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(removing).toHaveBeenCalled());
    const connecting = syncStore.connect("sid/other-notes", TOKEN);
    await open(OTHER);
    release();
    await done;
    expect(await connecting).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    await otherIsUntouched();
  });

  it("what was said about one vault is not said about the next", async () => {
    await otherIsConnected();
    vi.spyOn(mockSync, "scan").mockRejectedValueOnce("Vault scan error");
    tokenStays();
    await syncStore.connect(REPO, TOKEN);
    expect(syncStore.connectError).not.toBeNull();
    expect(syncStore.tokenLeft).not.toBeNull();
    await open(OTHER);
    await otherIsUntouched();
  });

  it("an answer about the vault before does not hold up or replace the one about this vault", async () => {
    await otherIsConnected();
    const { open: release, shut } = gate();
    const slow = await mockSync.status();
    const spy = vi.spyOn(mockSync, "status").mockImplementationOnce(() => shut.then(() => slow));
    await vaultStore.openVault(V);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await vaultStore.openVault(OTHER);
    // The first question is still out
    await vi.waitFor(() => expect(syncStore.active).toBe(true));
    release();
    await otherIsUntouched();
  });

  it("nothing of a vault is loaded before the vault is, also when a pass of the one before has just ended", async () => {
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    await connected();
    const pass = gate();
    const scan = mockSync.scan.bind(mockSync);
    const scanning = vi.spyOn(mockSync, "scan").mockImplementationOnce(() => pass.shut.then(() => scan()));
    const running = syncStore.request();
    await vi.waitFor(() => expect(scanning).toHaveBeenCalled());
    // Away and back again at once; coming back takes its time
    await vaultStore.openVault(OTHER);
    const files = gate();
    const list = mockBackend.listFiles.bind(mockBackend);
    const listing = vi.spyOn(mockBackend, "listFiles").mockImplementationOnce((path) => files.shut.then(() => list(path)));
    const opening = vaultStore.openVault(V);
    await vi.waitFor(() => expect(listing).toHaveBeenCalled());
    const status = vi.spyOn(mockSync, "status");
    pass.open();
    await running;
    // Not on "Try again" or a click on the window either: a pass would write
    // notes that the list being made does not have
    expect(syncStore.opening).toBe(true);
    await syncStore.retryKeychain();
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(status).not.toHaveBeenCalled();
    files.open();
    await opening;
    await syncStore.idle();
    expect(syncStore.opening).toBe(false);
    expect(syncStore.active).toBe(true);
  });

  it("a vault that was given up for another one does not end a connect made in that one", async () => {
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    const files = gate();
    const list = mockBackend.listFiles.bind(mockBackend);
    const listing = vi.spyOn(mockBackend, "listFiles").mockImplementationOnce((path) => files.shut.then(() => list(path)));
    const givenUp = vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(listing).toHaveBeenCalled());
    const opening = vaultStore.openVault(V);
    files.open();
    await Promise.all([givenUp, opening]);
    await syncStore.idle();
    const status = vi.spyOn(mockSync, "status");
    expect(await syncStore.connect(REPO, TOKEN)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(status).not.toHaveBeenCalled();
    expect(syncStore.pending).not.toBeNull();
  });

  it("Disconnect before anything is known about the vault does not stop the question about it", async () => {
    await otherIsConnected();
    const { open: release, shut } = gate();
    const status = mockSync.status.bind(mockSync);
    const spy = vi.spyOn(mockSync, "status").mockImplementationOnce(() => shut.then(() => status()));
    await vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await syncStore.disconnect();
    release();
    await otherIsUntouched();
  });

  it("a vault opened again while it is still being disconnected is not taken for connected", async () => {
    await otherIsConnected();
    await connected();
    const before = writes().length;
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    const { open: release, shut } = gate();
    const remove = mockSync.disconnect.bind(mockSync);
    // As the backend does it: the mark first, then the keychain, which takes its time
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce((vault) => {
      mockSync.leaveToken(vault);
      return shut.then(() => remove(vault));
    });
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await open(OTHER);
    await vaultStore.openVault(V);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(syncStore.active).toBe(false);
    // Nothing "carries on by itself" here
    expect(syncStore.status).toMatchObject({ keychain: "waiting", unconfirmed: true, hasState: false });
    release();
    await done;
    await syncStore.idle();
    expect(syncStore.status).toMatchObject({ connected: false, keychain: "ok" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(writes()).toHaveLength(before);
  });

  it("the old vault's screen is gone as soon as another one is opened", async () => {
    await otherIsConnected();
    await connected();
    const { open: release, shut } = gate();
    const list = mockBackend.listFiles.bind(mockBackend);
    const spy = vi.spyOn(mockBackend, "listFiles").mockImplementationOnce(async (path) => {
      await shut;
      return list(path);
    });
    const opening = vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    // Its files are still being listed
    expect(syncStore.active).toBe(false);
    expect(syncStore.status.repo).toBeNull();
    expect(syncStore.summary.label).toBe("Opening your notes…");
    release();
    await opening;
    await otherIsUntouched();
    await open(V);
    expect(syncStore.active).toBe(true);
  });

  it("Disconnect is carried out for the vault it was pressed in", async () => {
    await otherIsConnected();
    await connected();
    const { open: release, shut } = gate();
    const remove = mockSync.disconnect.bind(mockSync);
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
      await shut;
      return remove(vault);
    });
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    // The other vault's own keychain read takes a prompt, answered before the removal ends
    mockKeychain.waits();
    await vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(syncStore.asking).toBe(false));
    mockKeychain.answers();
    release();
    await done;

    await otherIsUntouched();
    await open(V);
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
  });

  it("a token that stays behind in the vault before is not reported in this one, and goes the next time", async () => {
    await otherIsConnected();
    await connected();
    const { open: release, shut } = gate();
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
      await shut;
      return mockSync.leaveToken(vault, LOCKED);
    });
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await open(OTHER);
    release();
    await done;
    await otherIsUntouched();
    // Nor remembered about this one
    expect(records()[OTHER]).not.toHaveProperty("unconfirmed");

    const before = writes().length;
    await open(V);
    expect(syncStore.active).toBe(false);
    expect((await mockSync.status()).connected).toBe(false);
    expect(writes()).toHaveLength(before);
  });

  it("connecting again waits for the old token to be gone", async () => {
    await connected();
    const { open: release, shut } = gate();
    const remove = mockSync.disconnect.bind(mockSync);
    const spy = vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
      await shut;
      return remove(vault);
    });
    const done = syncStore.disconnect();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const connecting = syncStore.connect(REPO, TOKEN);
    expect(syncStore.connecting).toBe(true);
    release();
    await done;
    expect(await connecting).toBe(true);
    await syncStore.confirmConnect();
    await syncStore.idle();
    expect(syncStore.active).toBe(true);
    expect(syncStore.lastResult?.status).toBe("ok");
    expect((await mockSync.status()).connected).toBe(true);
  });

  it("a pass that ends after the switch does not date the vault that is open now", async () => {
    await connected();
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    await mockBackend.writeFile(`${V}\\Welcome.md`, "# Welcome\n\nedited here\n");
    const { open: release, shut } = gate();
    const spy = vi.spyOn(mockSync, "saveState").mockImplementationOnce(() => shut);
    const pass = syncStore.request();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const opening = vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(vaultStore.vault?.path).toBe(OTHER));
    release();
    await Promise.all([pass, opening]);
    await syncStore.idle();
    expect(records()[OTHER]).toBeUndefined();
    expect(syncStore.lastOkAt).toBeNull();
    expect(syncStore.lastResult).toBeNull();
  });

  describe("Combine and sync", () => {
    it("keeps the preview up until the yes is noted down, and counts once", async () => {
      await syncStore.connect(REPO, TOKEN);
      const { open: release, shut } = gate();
      const confirm = mockSync.confirm.bind(mockSync);
      const spy = vi.spyOn(mockSync, "confirm").mockImplementation(async (repo, branch) => {
        await shut;
        return confirm(repo, branch);
      });
      const first = syncStore.confirmConnect();
      const second = syncStore.confirmConnect();
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      // Neither the Connect form nor the connected screen in between
      expect(syncStore.pending).not.toBeNull();
      expect(syncStore.active).toBe(false);
      expect(writes()).toEqual([]);
      release();
      await Promise.all([first, second]);
      await syncStore.idle();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(syncStore.active).toBe(true);
      expect(syncStore.status.unconfirmed).toBe(false);
      expect(syncStore.lastResult?.status).toBe("ok");
    });

    it.each([
      ["is noted down", null],
      ["could not be noted down", "Write error"],
    ])("a yes that %s after another vault was opened counts for nothing there", async (_name, failure) => {
      await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
      await syncStore.connect(REPO, TOKEN);
      const { open: release, shut } = gate();
      const confirm = mockSync.confirm.bind(mockSync);
      const spy = vi.spyOn(mockSync, "confirm").mockImplementationOnce(async (repo, branch) => {
        if (!failure) await confirm(repo, branch);
        await shut;
        if (failure) throw failure;
      });
      const yes = syncStore.confirmConnect();
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      // The other vault has a preview of its own up by then
      await open(OTHER);
      await syncStore.connect(REPO, TOKEN);
      release();
      await yes;
      await syncStore.idle();
      expect(syncStore.pending).not.toBeNull();
      expect(syncStore.connectError).toBeNull();
      expect(syncStore.active).toBe(false);
      expect(mockSync.holdsToken(mockVaultId(OTHER))).toBe(true);
      expect(writes()).toEqual([]);
    });

    it("syncs nothing when the yes could not be noted down, and says why", async () => {
      await syncStore.connect(REPO, TOKEN);
      vi.spyOn(mockSync, "confirm").mockRejectedValueOnce("The connection has changed since the preview. Connect again.");
      await syncStore.confirmConnect();
      await syncStore.idle();
      expect(syncStore.active).toBe(false);
      expect(syncStore.pending).toBeNull();
      expect(syncStore.connectError).toContain("Connect again");
      expect((await mockSync.status()).connected).toBe(false);
      expect(writes()).toEqual([]);
    });

    it("then Cancel, before it is noted down: Cancel wins", async () => {
      await syncStore.connect(REPO, TOKEN);
      const { open: release, shut } = gate();
      const confirm = mockSync.confirm.bind(mockSync);
      const spy = vi.spyOn(mockSync, "confirm").mockImplementationOnce(async (repo, branch) => {
        await shut;
        return confirm(repo, branch);
      });
      const yes = syncStore.confirmConnect();
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());
      const remove = vi.spyOn(mockSync, "disconnect");
      const no = syncStore.cancelConnect();
      // In the order they were asked for: a yes that lands in the middle of a removal could undo its mark
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(remove).not.toHaveBeenCalled();
      release();
      await Promise.all([yes, no]);
      await syncStore.idle();
      expect(syncStore.active).toBe(false);
      expect((await mockSync.status()).connected).toBe(false);
      expect(writes()).toEqual([]);
    });
  });
});

describe("a token that could not be removed (#187)", () => {
  async function restarted() {
    syncStore.resetForTests();
    await vaultStore.init();
    await syncStore.idle();
  }

  it("is reported without asking the keychain again, and no longer once it is gone", async () => {
    await connected();
    tokenStays();
    // What keeps the token usually keeps the entry from being read as well
    mockKeychain.fails(LOCKED);
    const asked = mockKeychain.reads;

    const leaving = syncStore.disconnect();
    expect(syncStore.removing).toBe(true);
    await leaving;
    expect(syncStore.removing).toBe(false);
    expect(syncStore.tokenLeft).toBe(LOCKED);
    expect(syncStore.connectError).toBeNull();
    // Not "the keychain could not be read, nothing has been changed"
    expect(syncStore.status).toMatchObject({ connected: false, keychain: "ok", repo: null });
    expect(mockKeychain.reads).toBe(asked);

    // Pressed again, and it fails again: said once, not twice
    tokenStays();
    await syncStore.disconnect();
    expect(syncStore.tokenLeft).toBe(LOCKED);

    await syncStore.disconnect();
    expect(syncStore.tokenLeft).toBeNull();
    mockKeychain.answers();
    expect((await mockSync.status()).connected).toBe(false);
  });

  it("is tried again once at the next start, and not over and over", async () => {
    await connected();
    const remove = vi.spyOn(mockSync, "disconnect").mockImplementation(async (vault) => {
      return mockSync.leaveToken(vault, LOCKED);
    });
    await syncStore.disconnect();
    expect(remove).toHaveBeenCalledTimes(1);

    // The Mac asks for permission, and the user allows it
    mockKeychain.waits();
    await restarted();
    mockKeychain.answers();
    await syncStore.idle();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(syncStore.tokenLeft).toBe(LOCKED);
    const asked = mockKeychain.reads;

    window.dispatchEvent(new Event("focus"));
    emitMockEvent(HEARTBEAT_EVENT, null);
    await syncStore.request();
    await syncStore.retryKeychain();
    await syncStore.idle();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(mockKeychain.reads).toBe(asked);
  });

  it("a vault that was only previewed has not 'synced before'", async () => {
    await syncStore.connect(REPO, TOKEN);
    mockKeychain.fails(MOCK_ASLEEP);
    await restarted();
    expect(syncStore.status).toMatchObject({ keychain: "failed", hasState: false, unconfirmed: true });
    expect(syncStore.inTopBar).toBe(false);
  });

  it("a removal that only the page knows about has not 'synced before' either", async () => {
    await connected();
    vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async () => mockSync.leaveToken(undefined, LOCKED, false));
    await syncStore.disconnect();
    mockKeychain.fails(MOCK_ASLEEP);
    await restarted();
    expect(syncStore.status).toMatchObject({ keychain: "failed", hasState: false, unconfirmed: true });
    expect(syncStore.inTopBar).toBe(false);
    // ...and it goes once the keychain can be read
    mockKeychain.answers();
    await syncStore.retryKeychain();
    expect(mockSync.holdsToken("mock")).toBe(false);
    expect(records()[V]).toBeUndefined();
  });

  it("a new connection ends the report", async () => {
    await connected();
    tokenStays();
    await syncStore.disconnect();
    await connected();
    expect(syncStore.tokenLeft).toBeNull();
    expect(syncStore.active).toBe(true);
    // Also for the next start: the new connection is not the one that had to go
    await restarted();
    expect(syncStore.active).toBe(true);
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

// Found on the Mac (2026-12-22, #158): the app was started while the Mac was
// asleep, macOS could not show its keychain prompt, and Settings → Sync
// showed the empty Connect form, as if the vault had never been connected.
// The saved connection was in the keychain the whole time. Connecting again
// "worked", and dropped the sync state: after that a note deleted on another
// device comes back.
describe("a keychain that cannot be read (#158)", () => {
  const tick = () => emitMockEvent(HEARTBEAT_EVENT, null);
  const focus = () => window.dispatchEvent(new Event("focus"));
  /** Time passes, but no page timer fires. */
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  /** The app is started again: its window knows nothing yet. */
  async function restarted() {
    syncStore.resetForTests();
    await vaultStore.init();
    await syncStore.idle();
  }

  it("is not 'not connected': it says why, and nothing is forgotten", async () => {
    await connected();
    const state = await mockSync.loadState();
    mockKeychain.fails(MOCK_ASLEEP);

    await restarted();

    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.status.keychain).toBe("failed");
    expect(syncStore.summary).toEqual({ label: "Keychain could not be read", tone: "error", detail: MOCK_ASLEEP });
    // The saved connection and the sync state are where they were
    expect(state).not.toBeNull();
    expect(await mockSync.loadState()).toBe(state);
    mockKeychain.answers();
    expect(await mockSync.status()).toMatchObject({ connected: true, repo: REPO });
  });

  it("Try again brings the connection back without a restart, with the sync state from before", async () => {
    await connected();
    const state = await mockSync.loadState();
    // Meanwhile another device deletes a note. Only a pass that still has its
    // state can tell "deleted there" from "never there": a first connect
    // would upload the note again
    remote().commitFiles({ "Ideas.md": null }, "Sync from iPhone");
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    expect(syncStore.status.keychain).toBe("failed");
    expect(await mockSync.loadState()).toBe(state);

    await syncStore.retryKeychain();
    await syncStore.idle();

    expect(syncStore.status).toMatchObject({ connected: true, repo: REPO, keychain: "ok" });
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(syncStore.summary.label).toBe("Synced just now");
    expect(await exists(IDEAS)).toBe(false);
    expect(remote().text("Ideas.md")).toBeNull();
  });

  it("asks again by itself when the window gets the focus, but not right after an answer", async () => {
    await connected();
    mockKeychain.fails(MOCK_ASLEEP, 2);
    await restarted();
    const asked = mockKeychain.reads;
    const start = Date.now();
    /** The clock reads this long after the failed read (no page timer fires). */
    const at = (ms: number) => {
      vi.useFakeTimers();
      vi.setSystemTime(start + ms);
    };

    // A permission prompt that closes hands the focus back to the window.
    // Asking again at that moment would open the next prompt.
    at(500);
    focus();
    expect(mockKeychain.reads).toBe(asked);

    at(FOCUS_GAP_MS + 1000);
    focus();
    vi.useRealTimers();
    await syncStore.idle();
    expect(mockKeychain.reads).toBe(asked + 1);
    expect(syncStore.status.keychain).toBe("failed");

    at(2 * (FOCUS_GAP_MS + 1000));
    focus();
    vi.useRealTimers();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(true);
    expect(syncStore.lastResult?.status).toBe("ok");
  });

  it("asks again on the five-minute clock, not every minute", async () => {
    await connected();
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    const asked = mockKeychain.reads;
    vi.useFakeTimers();

    later(60_000);
    tick();
    later(60_000);
    tick();
    expect(mockKeychain.reads).toBe(asked);

    later(INTERVAL_MS);
    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(syncStore.status.connected).toBe(true);
    expect(syncStore.lastResult?.status).toBe("ok");
  });

  it("asks again when a sync is asked for (the phone app is shown), half a minute after the last answer", async () => {
    await connected();
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    const asked = mockKeychain.reads;

    await syncStore.request();
    expect(mockKeychain.reads).toBe(asked);

    vi.useFakeTimers();
    later(FOCUS_GAP_MS + 1000);
    const asking = syncStore.request();
    vi.useRealTimers();
    await asking;
    await syncStore.idle();

    expect(syncStore.status.connected).toBe(true);
  });

  it("says so while the keychain has not answered, and hears the answer without asking twice", async () => {
    await connected();
    remote().commitFiles({ "Ideas.md": null }, "Sync from iPhone");
    mockKeychain.waits();

    await restarted();

    expect(syncStore.status.keychain).toBe("waiting");
    expect(syncStore.summary.label).toBe("Waiting for the keychain");
    expect(syncStore.summary.tone).toBe("warn");
    expect(syncStore.summary.detail).toContain("answer that prompt");
    const asked = mockKeychain.reads;

    // "Try again" joins the question that is still open: no second prompt
    await syncStore.retryKeychain();
    expect(mockKeychain.reads).toBe(asked);
    expect(syncStore.status.keychain).toBe("waiting");

    // The user allows it: the backend tells the page, and sync carries on
    mockKeychain.answers();
    await syncStore.idle();
    expect(syncStore.status).toMatchObject({ connected: true, repo: REPO, keychain: "ok" });
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(await exists(IDEAS)).toBe(false);
  });

  it("nothing asks again by itself while the first question is still open", async () => {
    await connected();
    mockKeychain.waits();
    await restarted();
    const asked = mockKeychain.reads;
    const status = vi.spyOn(mockSync, "status");
    vi.useFakeTimers();

    later(INTERVAL_MS * 2);
    tick();
    focus();
    void syncStore.request();
    vi.useRealTimers();
    await syncStore.idle();

    // The answer comes as an event; until then only "Try again" asks
    expect(status).not.toHaveBeenCalled();
    expect(mockKeychain.reads).toBe(asked);
    expect(syncStore.status.keychain).toBe("waiting");
  });

  it("the keychain's answer is not lost when it crosses a question that still says 'waiting'", async () => {
    await connected();
    mockKeychain.waits();
    await restarted();
    // "Try again" is on its way back with "still waiting" at the moment the
    // prompt is answered: the answer travels as an event and gets here first
    const status = mockSync.status.bind(mockSync);
    vi.spyOn(mockSync, "status").mockImplementation(async () => {
      const stillWaiting = await status();
      mockKeychain.answers();
      return stillWaiting;
    });

    await syncStore.retryKeychain();
    vi.restoreAllMocks();
    await syncStore.idle();

    expect(syncStore.status).toMatchObject({ connected: true, repo: REPO, keychain: "ok" });
    expect(syncStore.lastResult?.status).toBe("ok");
  });

  it("takes a late answer only while the keychain is unread, and only for the open vault", async () => {
    await connected();
    const gone = {
      vaultId: "mock",
      connected: false,
      repo: null,
      branch: null,
      problem: null,
      keychain: "ok",
      hasState: false,
    };

    // Connected and in step: an answer nobody is waiting for changes nothing
    emitMockEvent(STATUS_EVENT, gone);
    expect(syncStore.status.connected).toBe(true);

    mockKeychain.waits();
    await restarted();
    emitMockEvent(STATUS_EVENT, { ...gone, vaultId: "another-vault" });
    expect(syncStore.status.keychain).toBe("waiting");

    mockKeychain.answers();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(true);
  });

  it("a late answer for the vault that was open before is not taken for the one that is open now", async () => {
    await connected();
    mockKeychain.waits();
    await restarted();
    // Another vault is opened, and its keychain entry needs a prompt as
    // well. While that is being asked, the first vault's read ends.
    vi.spyOn(mockSync, "status").mockImplementation(async () => {
      emitMockEvent(STATUS_EVENT, {
        vaultId: "mock",
        connected: true,
        repo: REPO,
        branch: "main",
        problem: null,
        keychain: "ok",
      });
      return {
        vaultId: "other-vault",
        connected: false,
        repo: null,
        branch: null,
        problem: "The keychain has not answered yet.",
        keychain: "waiting",
        hasState: false,
        unconfirmed: false,
      };
    });

    await syncStore.retryKeychain();

    expect(syncStore.status).toMatchObject({ vaultId: "other-vault", connected: false, keychain: "waiting" });
  });

  // From the independent review: on the first question about a vault the
  // store does not know the vault's id yet, and it used to drop the answer
  // for that reason. The read was over, so nothing else ever came.
  it("the keychain's answer is not lost when it crosses the very first question about a vault", async () => {
    await connected();
    mockKeychain.waits();
    syncStore.resetForTests();
    const status = mockSync.status.bind(mockSync);
    vi.spyOn(mockSync, "status").mockImplementation(async () => {
      const stillWaiting = await status();
      mockKeychain.answers();
      return stillWaiting;
    });

    await vaultStore.init();
    vi.restoreAllMocks();
    await syncStore.idle();

    expect(syncStore.status).toMatchObject({ connected: true, repo: REPO, keychain: "ok" });
  });

  it("after a no to the prompt it does not ask again by itself, only on Try again", async () => {
    await connected();
    mockKeychain.refuses(MOCK_DENIED, 1);
    await restarted();
    expect(syncStore.status.keychain).toBe("refused");
    expect(syncStore.summary).toEqual({ label: "Keychain could not be read", tone: "error", detail: MOCK_DENIED });
    const asked = mockKeychain.reads;
    vi.useFakeTimers();

    // Coming back to the window, the five-minute clock, the phone being shown: none of them
    later(INTERVAL_MS * 3);
    focus();
    tick();
    void syncStore.request();
    vi.useRealTimers();
    await syncStore.idle();
    expect(mockKeychain.reads).toBe(asked);
    expect(syncStore.status.keychain).toBe("refused");

    await syncStore.retryKeychain();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(true);
  });

  it("a prompt denied after the question gave up waiting is not followed by the next prompt", async () => {
    await connected();
    mockKeychain.waits();
    await restarted();
    const asked = mockKeychain.reads;
    const start = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(start + 5 * 60_000);

    // The person takes five minutes, then says no. The prompt closes and
    // the window has the focus again.
    mockKeychain.denies();
    focus();
    tick();
    vi.useRealTimers();
    await syncStore.idle();

    expect(syncStore.status.keychain).toBe("refused");
    expect(syncStore.status.problem).toBe(MOCK_DENIED);
    expect(mockKeychain.reads).toBe(asked);
  });

  it("a late answer is also taken while the last one was a failure", async () => {
    await connected();
    mockKeychain.fails(MOCK_ASLEEP);
    await restarted();
    expect(syncStore.status.keychain).toBe("failed");

    // Something else asked the backend meanwhile, and its read has ended
    emitMockEvent(STATUS_EVENT, {
      vaultId: "mock",
      connected: false,
      repo: null,
      branch: null,
      problem: MOCK_DENIED,
      keychain: "refused",
      hasState: true,
    });

    expect(syncStore.status.keychain).toBe("refused");
  });

  it("the window's focus and the clock at the same moment make one question", async () => {
    await connected();
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    const status = vi.spyOn(mockSync, "status");
    const start = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(start + INTERVAL_MS + 1000);

    focus();
    tick();
    void syncStore.request();
    vi.useRealTimers();
    await syncStore.idle();

    expect(status).toHaveBeenCalledTimes(1);
    expect(syncStore.status.connected).toBe(true);
  });

  it("a sync asked for while the keychain is being asked waits for the answer and the pass", async () => {
    await connected();
    await vaultStore.editNote(IDEAS, (text) => `${text}typed before the phone was put away\n`);
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    // The keychain takes its time over the next question
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const status = mockSync.status.bind(mockSync);
    vi.spyOn(mockSync, "status").mockImplementation(async () => {
      await slow;
      return status();
    });

    // "Try again" was pressed a moment ago, and now the app is put away
    void syncStore.retryKeychain();
    let putAway = false;
    const suspended = syncStore.beforeSuspend().then(() => (putAway = true));
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    // The system must not be told "done" while the question is still out
    expect(putAway).toBe(false);

    answer();
    await suspended;
    vi.restoreAllMocks();

    expect(syncStore.status.connected).toBe(true);
    expect(remote().text("Ideas.md")).toBe(`${IDEAS_TEXT}typed before the phone was put away\n`);
  });

  it("a vault that never synced gets no badge in the top bar, one that has does", async () => {
    // A system without a keychain reports every vault as unread
    mockKeychain.fails("Could not open the system keychain: no Secret Service is running");
    await restarted();
    expect(syncStore.status).toMatchObject({ keychain: "failed", hasState: false });
    expect(syncStore.inTopBar).toBe(false);

    mockKeychain.answers();
    await syncStore.retryKeychain();
    await connected();
    expect(syncStore.inTopBar).toBe(true);
    mockKeychain.fails(MOCK_ASLEEP);
    await restarted();
    expect(syncStore.status).toMatchObject({ keychain: "failed", hasState: true });
    expect(syncStore.inTopBar).toBe(true);
  });

  it("before the first answer about a vault it is 'not known yet', never 'not connected'", async () => {
    await connected();
    let seen: { keychain: string; label: string; connectRefused: boolean } | null = null;
    const status = mockSync.status.bind(mockSync);
    vi.spyOn(mockSync, "status").mockImplementation(async () => {
      if (!seen) {
        seen = {
          keychain: syncStore.status.keychain,
          label: syncStore.summary.label,
          connectRefused: !(await syncStore.connect(REPO, TOKEN)),
        };
      }
      return status();
    });

    await restarted();
    vi.restoreAllMocks();

    expect(seen).toEqual({ keychain: "waiting", label: "Waiting for the keychain", connectRefused: true });
    expect(syncStore.status.connected).toBe(true);
  });

  it("does not connect again while the keychain is unread: that would drop the sync state", async () => {
    await connected();
    const state = await mockSync.loadState();
    mockKeychain.fails(MOCK_ASLEEP);
    await restarted();

    expect(await syncStore.connect(REPO, TOKEN)).toBe(false);

    expect(syncStore.connectError).toContain("Try again");
    expect(syncStore.pending).toBeNull();
    expect(await mockSync.loadState()).toBe(state);
  });

  it("a status the backend could not give is 'unavailable', never 'not connected'", async () => {
    await connected();
    vi.spyOn(mockSync, "status").mockRejectedValue("Vault root resolve error: No such file or directory");

    await restarted();

    expect(syncStore.status.connected).toBe(false);
    expect(syncStore.status.keychain).toBe("unasked");
    expect(syncStore.summary.label).toBe("Sync status unavailable");
    expect(syncStore.summary.tone).toBe("error");
    expect(syncStore.summary.detail).toContain("Vault root resolve error");

    vi.restoreAllMocks();
    await syncStore.retryKeychain();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(true);
  });

  it("a vault opened again while its keychain prompt is open joins the same question", async () => {
    await connected();
    mockKeychain.waits();
    await restarted();
    const asked = mockKeychain.reads;

    // The vault is opened once more (a reload, a switch away and back)
    await vaultStore.init();
    await syncStore.idle();
    expect(syncStore.status.keychain).toBe("waiting");
    expect(mockKeychain.reads).toBe(asked);

    mockKeychain.answers();
    await syncStore.idle();
    expect(syncStore.status.connected).toBe(true);
    expect(syncStore.lastResult?.status).toBe("ok");
  });

  it("a preview that was never agreed to is dropped as well when the answer comes late", async () => {
    await syncStore.connect(REPO, TOKEN);
    const head = remote().head();
    mockKeychain.waits();
    await restarted();

    mockKeychain.answers();
    await syncStore.idle();

    expect(syncStore.status).toMatchObject({ connected: false, keychain: "ok" });
    expect((await mockSync.status()).connected).toBe(false);
    expect(remote().head()).toBe(head);
  });

  it("a connection whose preview was never agreed to is still dropped once the keychain answers", async () => {
    await syncStore.connect(REPO, TOKEN);
    const head = remote().head();
    mockKeychain.fails(MOCK_ASLEEP, 1);
    await restarted();
    expect(syncStore.status.keychain).toBe("failed");

    await syncStore.retryKeychain();
    await syncStore.idle();

    expect(syncStore.status).toMatchObject({ connected: false, keychain: "ok" });
    expect((await mockSync.status()).connected).toBe(false);
    expect(remote().head()).toBe(head);
  });
});

describe("commit messages", () => {
  it("name the device from Settings", async () => {
    settingsStore.update({ syncDeviceName: "Sid's test phone" });
    await connected();
    expect(remote().log()[0].split("\n")[0]).toBe("Sync from Sid's test phone");
  });
});

describe("notes that another device deleted (#174)", () => {
  const IDEAS = `${MOCK_VAULT_PATH}\\Ideas.md`;
  const exists = (path: string) => mockBackend.readFile(path).then(() => true, () => false);
  const kept = async () => (await mockBackend.deletedList()).map((note) => note.path);
  const pass = async () => {
    await syncStore.request();
    await syncStore.idle();
  };
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("the phone keeps them in Recently deleted, and can put them back everywhere", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    await connected();
    const before = await mockBackend.readFile(IDEAS);
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac");
    await pass();
    expect(await exists(IDEAS)).toBe(false);
    expect(await kept()).toEqual(["Ideas.md"]);

    await vaultStore.restoreNotes((await mockBackend.deletedList()).map((note) => note.id));
    await pass();
    expect(await mockBackend.readFile(IDEAS)).toBe(before);
    expect(remote().text("Ideas.md")).toBe(before);
    expect(await kept()).toEqual([]);
  });

  it("a note that was only renamed or moved there is not among them", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    await connected();
    remote().commitFiles({ "Ideas.md": null, "plans/Ideas.md": await mockBackend.readFile(IDEAS) }, "moved on the Mac");
    await pass();
    expect(await exists(IDEAS)).toBe(false);
    expect(await exists(`${MOCK_VAULT_PATH}\\plans\\Ideas.md`)).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it("a note that cannot be kept stays where it is, and the status says so", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    await connected();
    remote().commitFiles({ "Ideas.md": null }, "deleted on the Mac");
    const put = vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) =>
      paths.map(() => ({ done: null, error: "No space left on device", gone: false, forGood: false, files: [] })),
    );
    await pass();
    expect(await exists(IDEAS)).toBe(true);
    expect(syncStore.lastResult?.deferred).toEqual(["Ideas.md"]);
    put.mockRestore();
    await pass();
    expect(await exists(IDEAS)).toBe(false);
    expect(await kept()).toEqual(["Ideas.md"]);
  });

  it("other files are removed as before; a computer keeps the notes just like the phone", async () => {
    await connected();
    remote().commitFiles({ "table.csv": "a,b\n" }, "from the Mac");
    await pass();
    remote().commitFiles({ "table.csv": null, "Ideas.md": null }, "deleted on the Mac");
    await pass();
    expect(await exists(IDEAS)).toBe(false);
    expect(await kept()).toEqual(["Ideas.md"]);
  });

  /** What is in the folder on GitHub, by name. */
  const inbox = () => [...remote().files().keys()].filter((path) => path.startsWith("inbox/")).sort();

  it("a folder deleted here goes in one commit, and comes back in one", async () => {
    await connected();
    const [before, commits] = [inbox(), remote().log().length];
    expect(before.length).toBeGreaterThan(3);
    const { ids } = await vaultStore.deleteNotes([`${MOCK_VAULT_PATH}\\inbox`]);
    await pass();
    expect([inbox(), remote().log().length]).toEqual([[], commits + 1]);
    await vaultStore.restoreNotes(ids);
    await pass();
    expect([inbox(), remote().log().length]).toEqual([before, commits + 2]);
    await pass();
    expect(await exists(`${MOCK_VAULT_PATH}\\inbox\\Groceries.md`), "and it stays").toBe(true);
  });

  it("Undo before the next pass: nothing is sent", async () => {
    await connected();
    const commits = remote().log().length;
    const { ids } = await vaultStore.deleteNotes([`${MOCK_VAULT_PATH}\\inbox`]);
    await vaultStore.restoreNotes(ids);
    await pass();
    expect(remote().log().length).toBe(commits);
    expect(await exists(`${MOCK_VAULT_PATH}\\inbox\\Groceries.md`)).toBe(true);
  });

  it("a folder moved here is moved there, and nothing of it is in Recently deleted", async () => {
    await connected();
    const before = inbox();
    await vaultStore.moveEntries([`${MOCK_VAULT_PATH}\\inbox`], `${MOCK_VAULT_PATH}\\daily`);
    await pass();
    expect([...remote().files().keys()]).toEqual(expect.arrayContaining(before.map((path) => `daily/${path}`)));
    expect(inbox()).toEqual([]);
    expect(await kept()).toEqual([]);
  });
});
