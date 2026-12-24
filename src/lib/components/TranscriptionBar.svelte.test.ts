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
