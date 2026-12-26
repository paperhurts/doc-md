// @vitest-environment jsdom
// A sticky note is a window of its own: nobody else saves what is typed there (#191).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { EditorView } from "@codemirror/view";

const dialog = vi.hoisted(() => ({ ask: vi.fn(async (_question: string) => false) }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

import StickyNote from "./StickyNote.svelte";
import { stickyStore } from "../stores/stickies.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";

const WELCOME = `${MOCK_VAULT_PATH}\\Welcome.md`;
let sticky: Record<string, unknown>;

const text = () => document.body.textContent ?? "";
const editor = () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
const unstick = () => document.querySelector<HTMLButtonElement>('button[title^="Un-stick"]')!.click();
/** Type at the start of the note. */
function type(insert: string) {
  editor().dispatch({ changes: { from: 0, insert }, userEvent: "input.type" });
  flushSync();
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  dialog.ask.mockReset().mockResolvedValue(false);
  stickyStore.add(WELCOME);
  sticky = mount(StickyNote, { target: document.body, props: { path: WELCOME } });
  await vi.waitFor(() => expect(document.querySelector(".cm-editor")).toBeTruthy());
  // Reads the open vault last of all
  await new Promise((resolve) => setTimeout(resolve, 5));
});

afterEach(() => {
  void unmount(sticky);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("what is typed in a sticky note", () => {
  it("is saved before the note is un-stuck, however short ago it was typed", async () => {
    type("just now ");
    unstick();
    await vi.waitFor(() => expect(stickyStore.isSticky(WELCOME)).toBe(false));
    expect(await mockBackend.readFile(WELCOME)).toMatch(/^just now /);
    expect(dialog.ask).not.toHaveBeenCalled();
  });

  it("is not thrown away when it cannot be saved: the note says so, and asks before it closes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const writing = vi.spyOn(mockBackend, "writeFile").mockRejectedValue("Path is outside the vault");
    type("precious ");
    unstick();
    await vi.waitFor(() => expect(dialog.ask).toHaveBeenCalledOnce());
    flushSync();
    expect(text()).toContain("not saved");
    expect(stickyStore.isSticky(WELCOME)).toBe(true);

    // Another program changes the file: the text that waits here stays
    writing.mockRestore();
    mockBackend.setExternal(WELCOME, "from elsewhere\n");
    emitMockEvent("fs-change", { kind: "modify", paths: [WELCOME] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(editor().state.doc.toString()).toMatch(/^precious /);

    // It can be saved again. That makes a copy of the other text, so it closes only once this was read
    unstick();
    await vi.waitFor(() => expect(text()).toContain("conflict from elsewhere"));
    unstick();
    await vi.waitFor(() => expect(stickyStore.isSticky(WELCOME)).toBe(false));
    expect(dialog.ask).toHaveBeenCalledOnce();
    expect(await mockBackend.readFile(WELCOME)).toMatch(/^precious /);
  });

  it("does not cost what another device wrote, when a key falls into the moment of saving (#199)", async () => {
    await mockBackend.writeFile(WELCOME, "one\ntwo\nthree\nfour\nfive\n");
    emitMockEvent("fs-change", { kind: "modify", paths: [WELCOME] });
    await vi.waitFor(() => expect(editor().state.doc.toString()).toMatch(/^one/));
    type("A");
    // Sync pulls another line meanwhile
    mockBackend.setExternal(WELCOME, "one\ntwo\nthree\nfour\nfive FROM ELSEWHERE\n");
    const write = mockBackend.writeFile.bind(mockBackend);
    vi.spyOn(mockBackend, "writeFile").mockImplementationOnce(async (path, text) => {
      type("B");
      await write(path, text);
    });
    unstick();
    await vi.waitFor(() => expect(stickyStore.isSticky(WELCOME)).toBe(false));
    expect(await mockBackend.readFile(WELCOME)).toBe("BAone\ntwo\nthree\nfour\nfive FROM ELSEWHERE\n");
  });

  it("is saved, after a question, when the page is reloaded", async () => {
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(reload()).toBe(false);
    type("just now ");
    expect(reload()).toBe(true);
    await vi.waitFor(async () => expect(await mockBackend.readFile(WELCOME)).toMatch(/^just now /));
    await vi.waitFor(() => expect(reload()).toBe(false));
  });

  it("closes all the same if that is what the user wants", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue("Path is outside the vault");
    dialog.ask.mockResolvedValue(true);
    type("never mind ");
    unstick();
    await vi.waitFor(() => expect(stickyStore.isSticky(WELCOME)).toBe(false));
  });

  it("says where the other version is, if the same line was changed somewhere else (#263)", async () => {
    type("mine ");
    const typed = editor().state.doc.toString();
    mockBackend.setExternal(WELCOME, typed.replace("mine ", "theirs "));
    await vi.waitFor(async () => expect(await mockBackend.readFile(WELCOME)).toBe(typed), 4000);
    flushSync();

    const notice = document.querySelector<HTMLElement>("[role=status]")!;
    const copy = /Welcome \(conflict from elsewhere [^)]+\)\.md/.exec(notice.textContent ?? "")?.[0];
    expect(copy).toBeTruthy();
    expect(await mockBackend.readFile(WELCOME.replace("Welcome.md", copy!))).toMatch(/^theirs /);
    // Said in the note, not in a window that pops up
    expect(dialog.ask).not.toHaveBeenCalled();

    // It happens again before that was read: both copies are named
    type("more ");
    const again = editor().state.doc.toString();
    mockBackend.setExternal(WELCOME, again.replace("more ", "other "));
    await vi.waitFor(async () => expect(await mockBackend.readFile(WELCOME)).toBe(again), 4000);
    flushSync();
    expect(notice.textContent!.match(/conflict from elsewhere/g)).toHaveLength(2);
    expect(notice.textContent).toContain(copy);

    notice.querySelector("button")!.click();
    flushSync();
    expect(document.querySelector("[role=status]")).toBeNull();
  });

  it("names one copy once, if another program writes the very same text a second time (#263)", async () => {
    const theirs = "theirs " + editor().state.doc.toString();
    for (const word of ["mine ", "more "]) {
      type(word);
      const typed = editor().state.doc.toString();
      mockBackend.setExternal(WELCOME, theirs);
      await vi.waitFor(async () => expect(await mockBackend.readFile(WELCOME)).toBe(typed), 4000);
    }
    flushSync();
    expect(document.querySelector("[role=status]")!.textContent!.match(/conflict from elsewhere/g)).toHaveLength(1);
  });

  it("the same, found by the last save before it is un-stuck: it stays until that was read (#263)", async () => {
    type("mine ");
    const typed = editor().state.doc.toString();
    mockBackend.setExternal(WELCOME, typed.replace("mine ", "theirs "));
    unstick();
    await vi.waitFor(() => {
      flushSync();
      expect(document.querySelector("[role=status]")?.textContent).toContain("conflict from elsewhere");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stickyStore.isSticky(WELCOME)).toBe(true);
    expect(await mockBackend.readFile(WELCOME)).toBe(typed);

    unstick();
    await vi.waitFor(() => expect(stickyStore.isSticky(WELCOME)).toBe(false));
    expect(dialog.ask).not.toHaveBeenCalled();
  });

  it("still shows what another window saved while nothing was typed here", async () => {
    mockBackend.setExternal(WELCOME, "from the main window\n");
    emitMockEvent("fs-change", { kind: "modify", paths: [WELCOME] });
    await vi.waitFor(() => {
      flushSync();
      expect(editor().state.doc.toString()).toBe("from the main window\n");
    });
  });
});
