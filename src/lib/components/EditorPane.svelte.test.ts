// @vitest-environment jsdom
// Tabs and the editor (#91). EditorPane used to reuse ONE CodeMirror view for
// whichever tab was active, so a tab switch was an ordinary document change
// sitting in the undo history: Undo in the new tab brought back the previous
// tab's text, and auto-save wrote it over the new tab's note. Each open file
// now gets its own editor.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import EditorPane from "./EditorPane.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { editorBridge } from "../stores/editorBridge.svelte";
import { mockBackend, resetMock, emitMockEvent, MOCK_VAULT_PATH } from "../services/mock";

// Mounting the whole pane with CodeMirror under jsdom is slow on a busy
// machine; the default 5 s is not a meaningful limit for these tests.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const IDEAS = `${MOCK_VAULT_PATH}\\Ideas.md`;
const WELCOME = `${MOCK_VAULT_PATH}\\Welcome.md`;
/** Short auto-save delay so the tests can wait for a (wrong) save to land. */
const AUTOSAVE_MS = 5;

// CodeMirror needs layout APIs jsdom doesn't implement
beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
  }
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

let target: HTMLElement;
let app: Record<string, unknown>;

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init(); // demo vault
  // "source" keeps the markdown preview pane out of these tests
  settingsStore.update({ autoSaveDelay: AUTOSAVE_MS, viewMode: "source" });
  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(EditorPane, { target });
  await settle();
});

afterEach(async () => {
  // No auto-save may outlive its test. A test that only awaits promises never
  // lets a timer fire, so a pending save would go off inside a LATER test and
  // write that test's open note back to the mock disk.
  await autoSaveSettled();
  await unmount(app);
  target.remove();
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  settingsStore.reset();
});

/** Let Svelte apply pending state changes and run the effects they trigger. */
async function settle() {
  flushSync();
  await tick();
}

/** Wait until any auto-save scheduled so far has fired and written. */
async function autoSaveSettled() {
  await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_MS * 10));
  await settle();
}

async function open(path: string) {
  await vaultStore.openFile(path, path.slice(path.lastIndexOf("\\") + 1));
  await settle();
}

/** The CodeMirror view currently on screen. */
function liveView(): EditorView {
  const view = EditorView.findFromDOM(target);
  if (!view) throw new Error("no live editor in EditorPane");
  return view;
}

function editorText(): string {
  return liveView().state.doc.toString();
}

/** A user edit: an ordinary CodeMirror transaction, as typing produces. */
async function typeAtStart(text: string) {
  liveView().dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" });
  await settle();
}

describe("undo and tabs (#91)", () => {
  it("undo right after a tab switch leaves the new tab's note alone", async () => {
    const welcome = await mockBackend.readFile(WELCOME);
    await open(IDEAS);
    await open(WELCOME);
    expect(editorText()).toBe(welcome);

    undo(liveView()); // what Ctrl+Z / Cmd+Z runs
    await settle();

    expect(editorText()).toBe(welcome);
    expect(vaultStore.activeFile?.path).toBe(WELCOME);
    expect(vaultStore.activeFile?.content).toBe(welcome);
    expect(vaultStore.activeFile?.dirty).toBe(false);

    await autoSaveSettled();
    expect(await mockBackend.readFile(WELCOME)).toBe(welcome);
  });

  it("undo only undoes edits made in the tab you are in", async () => {
    const ideas = await mockBackend.readFile(IDEAS);
    const welcome = await mockBackend.readFile(WELCOME);
    await open(IDEAS);
    await typeAtStart("typed in ideas. ");
    await autoSaveSettled();
    await open(WELCOME);
    await typeAtStart("typed in welcome. ");

    // First undo: this tab's own edit
    undo(liveView());
    await settle();
    expect(editorText()).toBe(welcome);
    expect(vaultStore.activeFile?.content).toBe(welcome);

    // Second undo: nothing left in THIS tab's history; must not reach back
    // into what happened in the Ideas tab
    undo(liveView());
    await settle();
    expect(editorText()).toBe(welcome);
    expect(vaultStore.activeFile?.content).toBe(welcome);

    // The Ideas tab keeps its own edit, in memory and on disk
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)?.content).toBe("typed in ideas. " + ideas);
    await autoSaveSettled();
    expect(await mockBackend.readFile(WELCOME)).toBe(welcome);
    expect(await mockBackend.readFile(IDEAS)).toBe("typed in ideas. " + ideas);
  });

  it("each tab shows its own text, saved or not, when you switch back and forth", async () => {
    const ideas = await mockBackend.readFile(IDEAS);
    const welcome = await mockBackend.readFile(WELCOME);
    await open(IDEAS);
    await typeAtStart("unsaved. ");
    await open(WELCOME);
    expect(editorText()).toBe(welcome);

    vaultStore.setActiveFile(IDEAS);
    await settle();
    expect(editorText()).toBe("unsaved. " + ideas);

    vaultStore.setActiveFile(WELCOME);
    await settle();
    expect(editorText()).toBe(welcome);
  });
});

describe("the editor is remounted per open file, and only then", () => {
  it("keeps the same editor when the open note is renamed", async () => {
    const ideas = await mockBackend.readFile(IDEAS);
    await open(IDEAS);
    await typeAtStart("mid-sentence ");
    const before = liveView();

    const renamed = `${MOCK_VAULT_PATH}\\Better Ideas.md`;
    await vaultStore.renameNote(IDEAS, renamed);
    await settle();

    expect(vaultStore.activeFile?.path).toBe(renamed);
    expect(liveView()).toBe(before);
    // ...so the edit made before the rename can still be undone
    undo(liveView());
    await settle();
    expect(editorText()).toBe(ideas);
  });

  it("keeps the same editor when another tab is closed", async () => {
    await open(IDEAS);
    await open(WELCOME);
    const before = liveView();

    vaultStore.closeFile(IDEAS);
    await settle();

    expect(vaultStore.activeFile?.path).toBe(WELCOME);
    expect(liveView()).toBe(before);
  });

  it("points screenshot insert and scroll-to-end at the new tab's editor", async () => {
    const ideas = await mockBackend.readFile(IDEAS);
    const welcome = await mockBackend.readFile(WELCOME);
    await open(IDEAS);
    await open(WELCOME);

    expect(editorBridge.insertAtCursor?.("![shot](attachments/shot.png)")).toBe(true);
    await settle();
    expect(editorText()).toBe("![shot](attachments/shot.png)" + welcome);
    expect(vaultStore.activeFile?.content).toBe("![shot](attachments/shot.png)" + welcome);
    expect(vaultStore.openFiles.find((f) => f.path === IDEAS)?.content).toBe(ideas);
    expect(editorBridge.scrollToEnd?.()).toBe(true);
  });

  it("hands keyboard focus to the new tab's editor when the old one had it", async () => {
    await open(IDEAS);
    const ideasView = liveView();
    ideasView.focus();
    expect(ideasView.hasFocus).toBe(true);

    // e.g. Ctrl+D (daily note) or Ctrl+click on a wikilink while typing
    await open(WELCOME);
    await settle();
    expect(liveView()).not.toBe(ideasView);
    expect(liveView().hasFocus).toBe(true);
  });

  it("does not grab focus when the editor did not have it", async () => {
    await open(IDEAS);
    await open(WELCOME);
    expect(liveView().hasFocus).toBe(false);
  });
});

describe("external refresh of the open note (#91)", () => {
  // Generous timeouts: the store debounces watcher events for 500 ms of real
  // time, and a busy machine can stretch that a long way.
  it("cannot be undone into a save of the old text", { timeout: 30_000 }, async () => {
    await open(WELCOME);
    const external = "# Welcome\n\nRewritten by another program.\n";

    // Another program rewrites the file; the watcher reports it
    await mockBackend.writeFile(WELCOME, external);
    emitMockEvent("fs-change", { kind: "modify", paths: [WELCOME] });
    await vi.waitFor(() => expect(vaultStore.activeFile?.content).toBe(external), {
      timeout: 20_000,
      interval: 50,
    });
    await settle();
    expect(editorText()).toBe(external);

    undo(liveView());
    await settle();

    expect(editorText()).toBe(external);
    expect(vaultStore.activeFile?.content).toBe(external);
    expect(vaultStore.activeFile?.dirty).toBe(false);
    await autoSaveSettled();
    expect(await mockBackend.readFile(WELCOME)).toBe(external);
  });
});

describe("a change from outside while the note is open", () => {
  const outside = async (text: string) => {
    mockBackend.setExternal(WELCOME, text);
    emitMockEvent("fs-change", { kind: "modify", paths: [WELCOME] });
    // The store gathers changes for half a second
    await vi.waitFor(() => expect(vaultStore.activeFile?.lastSynced).toBe(text), { timeout: 10_000 });
    await settle();
  };

  it("leaves no empty line behind in a note with Windows line endings (#214)", async () => {
    mockBackend.setExternal(WELCOME, "- a\r\n- b\r\n- c\r\n");
    await open(WELCOME);
    await outside("- a\r\n- B\r\n- c\r\n");
    expect(editorText()).toBe("- a\n- B\n- c\n");
    expect(vaultStore.activeFile?.dirty).toBe(false);
  });

  it("above and below the cursor: typing goes on where it was (#203)", async () => {
    mockBackend.setExternal(WELCOME, "one\ntwo\nthree\nfour\nfive\n");
    await open(WELCOME);
    const type = async (text: string) => {
      liveView().dispatch(liveView().state.replaceSelection(text));
      await settle();
    };
    liveView().dispatch({ selection: { anchor: "one\ntwo\nthree".length } });
    await type(" typed");
    mockBackend.setExternal(WELCOME, "One\ntwo\nthree\nfour\nFive\n");
    await vaultStore.saveFile(WELCOME); // the auto-save, in a pause
    await settle();
    await type(" and on");
    expect(editorText()).toBe("One\ntwo\nthree typed and on\nfour\nFive\n");
  });
});

describe("a save the user asks for (#215)", () => {
  it("says so when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    settingsStore.update({ autoSaveDelay: 60_000 });
    await open(WELCOME);
    await typeAtStart("typed ");
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("Write error: No space left on device"));
    const key = new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true });
    target.querySelector(".cm-content")!.dispatchEvent(key);
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("No space left on device"));
    dialogStore.cancel();
    vi.restoreAllMocks();
  });
});

describe("while another vault is being opened (#191)", () => {
  it("is locked, and keeps its cursor and its undo for when it is not opened after all", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    const view = EditorView.findFromDOM(target.querySelector<HTMLElement>(".cm-editor")!)!;
    // jsdom does not know `inert`, so it is a plain property there
    const locked = () => {
      for (let at = target.querySelector<HTMLElement>(".cm-editor"); at; at = at.parentElement) if (at.inert) return true;
      return false;
    };
    expect(locked()).toBe(false);
    vaultStore.handingOver = true;
    await settle();
    expect(locked()).toBe(true);
    vaultStore.handingOver = false;
    await settle();
    expect(locked()).toBe(false);
    // The same editor, not a new one
    expect(EditorView.findFromDOM(target.querySelector<HTMLElement>(".cm-editor")!)).toBe(view);
  });
});

describe("a pasted picture (#154)", () => {
  it("goes to the attachment folder as the disk spells it, and so does its link", async () => {
    // A phone tells `media` from `Media`, and would not find the picture
    mockBackend.setExternal(`${MOCK_VAULT_PATH}\\Media\\a.png`, "");
    await vaultStore.refreshFromDisk();
    settingsStore.update({ attachmentFolder: "media" });
    await open(IDEAS);
    const picture = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { items: [{ type: picture.type, getAsFile: () => picture }] } });
    target.querySelector(".cm-content")!.dispatchEvent(paste);
    await vi.waitFor(() => expect(editorText()).toMatch(/!\[\]\(Media\/[^)]+\.png\)/));
    const name = /!\[\]\(Media\/([^)]+)\)/.exec(editorText())![1];
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\Media\\${name}`)).toBeDefined();
  });
});
