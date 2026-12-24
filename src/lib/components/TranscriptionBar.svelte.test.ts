// @vitest-environment jsdom
// The recorder bar and the engine behind it (#215, #221, #227). The engine
// here does what the Rust one does: after Stop it still sends what was being
// said, and says "stopped" only when nothing more comes.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";

const engine = vi.hoisted(() => ({
  /** Every recording that was started, in order. */
  sessions: [] as string[],
  running: null as string | null,
  /** Held back while the model is being loaded. */
  loading: Promise.resolve(),
}));
vi.mock("../services/transcription", async (original) => ({
  ...(await original<typeof import("../services/transcription")>()),
  getTranscriptionModels: async () => [{ id: "base.en", label: "Base", sizeMb: 142, downloaded: true }],
  startTranscription: async (session: string) => {
    await engine.loading;
    if (engine.running) throw new Error("A transcription session is already running");
    engine.sessions.push(session);
    engine.running = session;
  },
  stopTranscription: async () => {
    engine.running = null;
  },
}));

import EditorPane from "./EditorPane.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { bindSyncVault, syncStatus } from "../services/syncBackend";
import { gitBlobSha } from "../sync/gitBlob";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const MEETING = `${MOCK_VAULT_PATH}\\Meeting.md`;
const OTHER = `${MOCK_VAULT_PATH}\\Other.md`;
const EMPTY = "---\ntranscription: true\n---\n\n## Transcript\n";

beforeAll(() => {
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
  (globalThis as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let target: HTMLElement;
let app: Record<string, unknown>;

async function settle() {
  for (let i = 0; i < 6; i++) {
    flushSync();
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  settingsStore.update({ viewMode: "source" });
  Object.assign(engine, { sessions: [], running: null, loading: Promise.resolve() });
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  mockBackend.setExternal(MEETING, EMPTY);
  mockBackend.setExternal(OTHER, EMPTY);
  await vaultStore.init();
  await vaultStore.openFile(MEETING, "Meeting.md");
  target = document.createElement("div");
  document.body.append(target);
  app = mount(EditorPane, { target });
  await settle();
});

afterEach(async () => {
  while (dialogStore.current) dialogStore.cancel();
  vi.restoreAllMocks();
  // The engine always gets to its end
  for (const session of engine.sessions) await status(session, "stopped");
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
});

const button = (text: string) => [...target.querySelectorAll("button")].find((b) => b.textContent!.includes(text));
async function press(text: string) {
  button(text)!.click();
  await settle();
}
async function says(session: string, text: string) {
  emitMockEvent("transcription-line", { session, source: "mic", tMs: 0, kind: "final", text });
  await settle();
}
async function status(session: string, state: string, message?: string) {
  emitMockEvent("transcription-status", { session, state, message });
  await settle();
}
const onDisk = async (path: string) => (await mockBackend.readFile(path)).replace(EMPTY, "");
const line = (text: string) => `\n- **[00:00:00] [me]** ${text}`;

describe("the last words", () => {
  it("get into the note after Stop", async () => {
    await press("Listen");
    const [session] = engine.sessions;
    await says(session, "Hello");
    await press("Stop");
    await says(session, "and goodbye");
    await status(session, "stopped");
    expect(await onDisk(MEETING)).toBe(line("Hello") + line("and goodbye"));
  });

  it.each([
    ["another note is opened", () => vaultStore.openFile(OTHER, "Other.md")],
    ["the note is closed", async () => vaultStore.closeFile(MEETING)],
  ])("get into their own note when %s", async (_, leave) => {
    await press("Listen");
    const [session] = engine.sessions;
    await leave();
    await settle();
    expect(engine.running).toBeNull();
    await vaultStore.openFile(OTHER, "Other.md");
    await settle();
    await press("Listen");
    await says(session, "and goodbye");
    await status(session, "stopped");
    await says(engine.sessions[1], "Next one");
    expect(await onDisk(MEETING)).toBe(line("and goodbye"));
    expect(await onDisk(OTHER)).toBe(line("Next one"));
    expect(button("Stop")).toBeTruthy();
  });
});

describe("Quit, another vault and a reload wait for the last words (#237)", () => {
  /** Resolves to whether `promise` is settled by now. */
  const isDone = async (promise: Promise<unknown>) => {
    await settle();
    return Promise.race([promise.then(() => true), Promise.resolve(false)]);
  };

  it.each([
    ["after Stop", () => press("Stop")],
    ["while it still listens", async () => {}],
    ["after the note was closed", async () => vaultStore.closeFile(MEETING)],
  ])("Quit, %s", async (_, before) => {
    await press("Listen");
    const [session] = engine.sessions;
    await before();
    const quit = vaultStore.finish();
    expect(await isDone(quit)).toBe(false);
    expect(engine.running).toBeNull();
    await says(session, "and goodbye");
    expect(await isDone(quit)).toBe(false);
    await status(session, "stopped");
    expect(await quit).toEqual([]);
    expect(await onDisk(MEETING)).toBe(line("and goodbye"));
  });

  it("what is typed is saved without waiting for them", async () => {
    await press("Listen");
    vaultStore.updateContent(MEETING, EMPTY + "typed");
    const quit = vaultStore.finish();
    await settle();
    expect(await onDisk(MEETING)).toBe("typed");
    await status(engine.sessions[0], "stopped");
    await quit;
  });

  it("another vault: they are in before it opens, and it does not wait for ever", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await press("Listen");
    await press("Stop");
    vi.useFakeTimers();
    try {
      const opening = vaultStore.openVault("C:\\other-vault");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await opening).toMatch(/last words/);
    } finally {
      vi.useRealTimers();
    }
    expect(vaultStore.vault!.path).toBe(MOCK_VAULT_PATH);
    await says(engine.sessions[0], "and goodbye");
    expect(await onDisk(MEETING)).toBe(line("and goodbye"));
    await status(engine.sessions[0], "stopped");
  });

  it("a reload asks first while something may still come, and closing to the tray stops nothing", async () => {
    expect(vaultStore.hasUnsaved()).toBe(false);
    await press("Listen");
    expect(vaultStore.hasUnsaved()).toBe(true);
    expect(await vaultStore.saveAll()).toEqual([]);
    expect(engine.running).toBe(engine.sessions[0]);
    await press("Stop");
    expect(vaultStore.hasUnsaved()).toBe(true);
    await status(engine.sessions[0], "stopped");
    expect(vaultStore.hasUnsaved()).toBe(false);
  });
});

describe("another vault is chosen, and a note cannot be saved (#247)", () => {
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openFile(OTHER, "Other.md");
    await vaultStore.openFile(MEETING, "Meeting.md");
    await settle();
    await press("Listen");
  });
  /** A program has the file open. */
  function lock(path: string) {
    const save = mockBackend.saveFile;
    vi.spyOn(mockBackend, "saveFile").mockImplementation(async (file, ...rest) => {
      if (file === path) throw new Error("Access denied");
      return save(file, ...rest);
    });
  }

  it("the recording goes on", async () => {
    lock(OTHER);
    vaultStore.updateContent(OTHER, EMPTY + "typed");
    expect(await vaultStore.openVault("C:\\other-vault")).toMatch(/Could not save Other\.md/);
    expect(engine.running).toBe(engine.sessions[0]);
    // It has been said: the auto-save does not say it again
    await expect(vaultStore.flush(OTHER)).rejects.toThrow();
    expect(vaultStore.openFiles.find((file) => file.path === OTHER)!.saveFailed).toBe(true);
  });

  it("the other folder cannot be opened: the recording has ended by then, and that is said (#257)", async () => {
    vi.spyOn(mockBackend, "setCurrentVault").mockRejectedValue("Path is not a directory");
    const opening = vaultStore.openVault("C:\\gone");
    await settle();
    await status(engine.sessions[0], "stopped");
    expect(await opening).toBe("This folder could not be opened: Path is not a directory. The recording has ended.");
    expect(engine.running).toBeNull();
    expect(await vaultStore.openVault("C:\\gone")).toBe("This folder could not be opened: Path is not a directory");
  });

  it("only while the last words were waited for: it is named all the same", async () => {
    await press("Stop");
    vi.useFakeTimers();
    try {
      const opening = vaultStore.openVault("C:\\other-vault");
      await vi.advanceTimersByTimeAsync(1000);
      lock(OTHER);
      vaultStore.updateContent(OTHER, EMPTY + "typed");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await opening).toMatch(/Could not save Other\.md/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the note is deleted or renamed while words are still to come (#248)", () => {
  const renamed = `${MOCK_VAULT_PATH}\\Meeting with Ann.md`;

  it.each([true, false])("sync leaves it alone until they are in (note open: %s)", async (open) => {
    bindSyncVault((await syncStatus()).vaultId);
    await press("Listen");
    const [session] = engine.sessions;
    await says(session, "Hello");
    if (!open) vaultStore.closeFile(MEETING);
    await settle();
    const wants = async () => {
      const expect = gitBlobSha(await mockBackend.readFile(MEETING));
      return { kind: "delete", path: "Meeting.md", expect, moved: false } as const;
    };
    expect(await vaultStore.applySynced(await wants())).toBe("skipped");
    if (open) {
      expect(engine.running).toBe(session);
      await press("Stop");
    }
    await status(session, "stopped");
    expect(await vaultStore.applySynced(await wants())).toBe("applied");
  });

  it("another program deletes it: the recording goes on, and the next line writes the note again", async () => {
    await press("Listen");
    const [session] = engine.sessions;
    await says(session, "Hello");
    await mockBackend.deleteFile(MEETING);
    await vaultStore.refreshAfterSync([], ["Meeting.md"]);
    await settle();
    expect(engine.running).toBe(session);
    await says(session, "again");
    expect(await onDisk(MEETING)).toBe(line("Hello") + line("again"));
  });

  it("closed, and then renamed: the last words get into it", async () => {
    await press("Listen");
    const [session] = engine.sessions;
    vaultStore.closeFile(MEETING);
    await settle();
    await vaultStore.renameNote(MEETING, renamed);
    await says(session, "and goodbye");
    await status(session, "stopped");
    expect(await onDisk(renamed)).toBe(line("and goodbye"));
    expect(vaultStore.openFiles.map((file) => file.name)).not.toContain("Meeting with Ann.md");
  });

  it("Quit says so if they could not be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await press("Listen");
    const [session] = engine.sessions;
    vaultStore.closeFile(MEETING);
    await settle();
    await mockBackend.deleteFile(MEETING);
    const quit = vaultStore.finish();
    await settle();
    // Both at once, as the engine sends them
    emitMockEvent("transcription-line", { session, source: "mic", tMs: 0, kind: "final", text: "and goodbye" });
    emitMockEvent("transcription-status", { session, state: "stopped" });
    expect(await quit).toEqual(["Meeting.md"]);
    expect(dialogStore.current?.title).toContain("and goodbye");
  });
});

describe("a recording goes on, or can be stopped", () => {
  it("renaming the note does not end it (#221)", async () => {
    await press("Listen");
    await vaultStore.renameNote(MEETING, `${MOCK_VAULT_PATH}\\Meeting with Ann.md`);
    await settle();
    expect(engine.running).toBe(engine.sessions[0]);
    expect(button("Stop")).toBeTruthy();
    await says(engine.sessions[0], "Hello");
    expect(await onDisk(`${MOCK_VAULT_PATH}\\Meeting with Ann.md`)).toBe(line("Hello"));
  });

  it("leaving the note while the model loads ends it", async () => {
    let loaded = () => {};
    engine.loading = new Promise<void>((resolve) => (loaded = resolve));
    await press("Listen");
    await vaultStore.openFile(OTHER, "Other.md");
    await settle();
    loaded();
    await settle();
    expect(engine.sessions).toHaveLength(1);
    expect(engine.running).toBeNull();
    await press("Listen");
    expect(button("Stop")).toBeTruthy();
  });

  it("one source that fails leaves the other one running, with Stop", async () => {
    await press("Listen");
    await status(engine.sessions[0], "error", "Microphone capture failed");
    expect(target.textContent).toContain("Microphone capture failed");
    expect(button("Stop")).toBeTruthy();
    // The other one fails as well: the engine is done by itself
    await status(engine.sessions[0], "error", "System-audio capture failed");
    engine.running = null;
    await status(engine.sessions[0], "stopped");
    expect(target.textContent).toContain("System-audio capture failed");
    await press("Listen");
    expect(target.textContent).not.toContain("capture failed");
    expect(button("Stop")).toBeTruthy();
  });
});

describe("a line that cannot be saved (#215)", () => {
  it("is said in the bar, until saving works again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await press("Listen");
    const write = vi.spyOn(mockBackend, "saveFile").mockRejectedValue(new Error("The disk is full"));
    await says(engine.sessions[0], "Hello");
    expect(target.textContent).toContain("The disk is full");
    write.mockRestore();
    await says(engine.sessions[0], "again");
    expect(target.textContent).not.toContain("The disk is full");
    expect(await onDisk(MEETING)).toBe(line("Hello") + line("again"));
  });

  it("is said in a message when the note is closed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await press("Listen");
    vaultStore.closeFile(MEETING);
    await settle();
    vi.spyOn(mockBackend, "readFile").mockRejectedValue(new Error("The disk is gone"));
    await says(engine.sessions[0], "and goodbye");
    expect(dialogStore.current?.title).toMatch(/and goodbye.*Meeting\.md.*The disk is gone/s);
  });
});

it("a board that is shown as text stays so when the note is renamed", async () => {
  const board = `${MOCK_VAULT_PATH}\\Project Board.md`;
  await vaultStore.openFile(board, "Project Board.md");
  await settle();
  await press("MD");
  expect(target.querySelector("[data-testid='kanban-board']")).toBeNull();
  await vaultStore.renameNote(board, `${MOCK_VAULT_PATH}\\Plans.md`);
  await settle();
  expect(target.querySelector("[data-testid='kanban-board']")).toBeNull();
});
