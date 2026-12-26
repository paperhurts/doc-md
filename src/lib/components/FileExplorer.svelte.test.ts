// @vitest-environment jsdom
// Selecting several files and folders in the computer's file list, and what
// the menu does with them (#174). The rules of a range and of a folder are
// treeSelection.test.ts; this is what a click, a key and the menu mean.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import FileExplorer from "./FileExplorer.svelte";
import DialogHost from "./DialogHost.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { deletedStore } from "../stores/deleted.svelte";
import { fileTreeStore } from "../stores/fileTree.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const WELCOME = `${V}\\Welcome.md`;
const INBOX = `${V}\\inbox`;
const BOOKS = `${INBOX}\\Book list.md`;
const exists = (path: string) => mockBackend.readFile(path).then(() => true, () => false);

let mounted: Record<string, unknown>[] = [];
const ondeleted = vi.fn();

const buttons = (root: ParentNode = document) => [...root.querySelectorAll("button")];
/** The row of an item in the list, by its name. */
const row = (name: string) =>
  buttons(document.querySelector("[data-testid=file-tree]")!).find((b) => b.lastElementChild?.textContent === name)!;
const marked = () =>
  buttons(document.querySelector("[data-testid=file-tree]")!)
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.lastElementChild?.textContent);
const menu = () => document.querySelector("[data-testid=tree-menu]");
const choices = () => (menu() ? buttons(menu()!).map((b) => b.textContent?.trim()) : null);

function click(name: string, keys: MouseEventInit = {}) {
  row(name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...keys }));
  flushSync();
}
function rightClick(name: string) {
  row(name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  flushSync();
}
function choose(label: string) {
  buttons(menu()!).find((b) => b.textContent?.trim() === label)!.click();
  flushSync();
}
function press(key: string) {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
}
const settled = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
};
const ctrl = { ctrlKey: true };
const shift = { shiftKey: true };

fileTreeStore.start();

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  deletedStore.reset();
  fileTreeStore.reset();
  while (dialogStore.current) dialogStore.cancel();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  Element.prototype.scrollIntoView = vi.fn();
  mounted = [
    mount(FileExplorer, { target: document.body, props: { ondeleted } }),
    mount(DialogHost, { target: document.body }),
  ];
  flushSync();
});

afterEach(() => {
  for (const app of mounted) void unmount(app);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("selecting", () => {
  it("a plain click opens the file and selects nothing", async () => {
    click("Ideas.md");
    await settled();
    expect(vaultStore.activeFilePath).toBe(IDEAS);
    expect(marked()).toEqual([]);
  });

  it("Ctrl-click adds and takes out, and opens nothing; a plain click ends it", async () => {
    const before = vaultStore.activeFilePath;
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    expect(marked()).toEqual(["Ideas.md", "Welcome.md"]);
    click("Ideas.md", ctrl);
    expect(marked()).toEqual(["Welcome.md"]);
    await settled();
    expect(vaultStore.activeFilePath).toBe(before);
    click("Ideas.md");
    expect(marked()).toEqual([]);
  });

  it("on a Mac it is ⌘, and Ctrl-click is only the right-click it always was", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Macintosh" });
    click("Ideas.md", { metaKey: true });
    expect(marked()).toEqual(["Ideas.md"]);
    // The system sends both: the right-click as the button goes down, a click as it comes up
    rightClick("Welcome.md");
    click("Welcome.md", ctrl);
    expect(marked()).toEqual(["Ideas.md"]);
    expect(choices()).toEqual(["Rename", "Move to…", "Delete"]);
  });

  it("Shift-click takes everything from the file that was opened last", () => {
    click("Ideas.md");
    click("Welcome.md", shift);
    const names = vaultStore.tree.map((entry) => entry.name);
    expect(marked()).toEqual(names.slice(names.indexOf("Ideas.md"), names.indexOf("Welcome.md") + 1));
  });

  it("a selected folder marks what is in it; closing one takes its contents out", () => {
    click("inbox");
    click("Book list.md", ctrl);
    expect(marked()).toEqual(["Book list.md"]);
    click("inbox", ctrl);
    expect(marked()).toEqual(expect.arrayContaining(["inbox", "Book list.md", "Groceries.md"]));
    click("Book list.md", ctrl);
    expect(marked()).toContain("Groceries.md");
    expect(marked()).not.toContain("inbox");
    expect(marked()).not.toContain("Book list.md");
    fileTreeStore.openOrClose(INBOX);
    flushSync();
    expect(fileTreeStore.chosen).toEqual([]);
  });

  it("Esc clears it, but not the Esc that ends a renaming", () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    fileTreeStore.renaming = IDEAS;
    flushSync();
    expect(document.activeElement).toBeInstanceOf(HTMLInputElement);
    expect(document.activeElement!.getAttribute("autocorrect")).toBe("off");
    press("Escape");
    expect(marked()).toEqual(["Ideas.md", "Welcome.md"]);
    click("Welcome.md", ctrl);
    press("Escape");
    expect(marked()).toEqual([]);
  });

  it("what was deleted and put back is not selected again", async () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    const { ids } = await vaultStore.deleteNotes([IDEAS]);
    flushSync();
    await vaultStore.restoreNotes(ids);
    flushSync();
    expect(row("Ideas.md")).toBeDefined();
    expect(marked()).toEqual(["Welcome.md"]);
  });

  it("what is gone is not selected any more, and nothing is in another vault", async () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    await mockBackend.deleteFile(IDEAS);
    await vaultStore.refreshTree();
    flushSync();
    expect(fileTreeStore.chosen.map((entry) => entry.path)).toEqual([WELCOME]);
    await vaultStore.openVault("C:\\other-vault");
    await vaultStore.openVault(V);
    flushSync();
    expect(marked()).toEqual([]);
  });
});

describe("the menu", () => {
  it("on one item it is about that one; only a folder has New note", () => {
    rightClick("Ideas.md");
    expect(choices()).toEqual(["Rename", "Move to…", "Delete"]);
    rightClick("inbox");
    expect(document.querySelectorAll("[data-testid=tree-menu]")).toHaveLength(1);
    expect(choices()).toEqual(["New note", "Rename", "Move to…", "Delete"]);
    expect(row("inbox").style.outline).toContain("solid");
    expect(row("Ideas.md").style.outline).toBe("none");
  });

  it("on the selection it is about all of it, and says so", () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    rightClick("Welcome.md");
    expect(choices()).toEqual(["Move 2 notes to…", "Delete 2 notes"]);
    click("inbox", ctrl);
    rightClick("Welcome.md");
    expect(choices()).toEqual(["Move 3 items to…", "Delete 3 items"]);
  });

  it("on an item inside the one selected folder it is about the folder", () => {
    click("inbox");
    click("inbox", ctrl);
    rightClick("Book list.md");
    expect(choices()).toEqual(['Move the folder "inbox" to…', 'Delete the folder "inbox"']);
    rightClick("inbox");
    expect(choices()).toContain("Rename");
  });

  it("on anything else it is about that one item, and deletes only that", async () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    click("inbox");
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    rightClick("Book list.md");
    expect(choices()).toEqual(["Rename", "Move to…", "Delete"]);
    choose("Delete");
    expect(dialogStore.current?.title).toBe('Delete "Book list.md"? It stays in Recently deleted for 30 days.');
    dialogStore.submit();
    await settled();
    expect([await exists(BOOKS), await exists(IDEAS), await exists(WELCOME)]).toEqual([false, true, true]);
    expect(marked()).toEqual(["Ideas.md", "Welcome.md"]);
  });

  it("closes with the next click, and with Esc, which then leaves the selection alone", () => {
    click("Ideas.md", ctrl);
    rightClick("Welcome.md");
    press("Escape");
    expect(menu()).toBeNull();
    expect(marked()).toEqual(["Ideas.md"]);
    rightClick("Welcome.md");
    document.body.click();
    flushSync();
    expect(menu()).toBeNull();
  });

  it("deletes what is selected after one question", async () => {
    click("Ideas.md", ctrl);
    click("inbox", ctrl);
    rightClick("inbox");
    choose("Delete 2 items");
    expect(menu()).toBeNull();
    expect(dialogStore.current?.title).toMatch(/^Delete 2 items, \d+ files in all\?/);
    dialogStore.submit();
    await settled();
    expect([await exists(IDEAS), await exists(BOOKS), await exists(WELCOME)]).toEqual([false, false, true]);
    expect(deletedStore.undoCount).toBe(2);
  });

  it("the list is read again while a new name is typed: the typing stays", async () => {
    rightClick("Ideas.md");
    choose("Rename");
    const input = document.querySelector("input")!;
    input.value = "Better ideas.md";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await mockBackend.writeFile(`${V}\\Zoo.md`, "new");
    await vaultStore.refreshTree();
    flushSync();
    expect(row("Zoo.md")).toBeDefined();
    expect(document.querySelector("input")!.value).toBe("Better ideas.md");
    press("Enter");
    await settled();
    expect(await exists(`${V}\\Better ideas.md`)).toBe(true);
  });

  it("a new note in a folder: the folder opens to show it", async () => {
    rightClick("inbox");
    choose("New note");
    dialogStore.submit("Fresh");
    await settled();
    expect(row("Fresh.md")).toBeDefined();
  });
});

describe("moving", () => {
  const dialog = () => document.querySelector("[role=dialog][aria-label='Move to a folder']");
  const targets = () => buttons(dialog()!).map((b) => b.textContent!.replace("📁", "").trim());
  const type = (text: string) => {
    const input = dialog()!.querySelector("input")!;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };

  it("to a folder that is typed, with the keyboard", async () => {
    click("Ideas.md", ctrl);
    click("Welcome.md", ctrl);
    rightClick("Ideas.md");
    choose("Move 2 notes to…");
    expect(dialog()!.textContent).toContain("Move 2 notes to:");
    expect(targets()).toContain("inbox");
    expect(targets().join()).not.toContain("not in a folder");
    type("INB");
    expect(document.activeElement!.getAttribute("autocorrect")).toBe("off");
    expect(targets()).toEqual(["inbox"]);
    press("Enter");
    await settled();
    expect(dialog()).toBeNull();
    expect([await exists(`${INBOX}\\Ideas.md`), await exists(`${INBOX}\\Welcome.md`)]).toEqual([true, true]);
    expect(await exists(IDEAS)).toBe(false);
    expect(marked()).toEqual([]);
  });

  it("nothing is replaced: it stays, and is named", async () => {
    await mockBackend.writeFile(`${INBOX}\\Ideas.md`, "another one");
    await vaultStore.refreshTree();
    flushSync();
    rightClick("Ideas.md");
    choose("Move to…");
    type("inbox");
    press("Enter");
    await settled();
    expect(await exists(IDEAS)).toBe(true);
    expect(await mockBackend.readFile(`${INBOX}\\Ideas.md`)).toBe("another one");
    expect(dialogStore.current?.title).toMatch(/^Not moved, and still where it was: Ideas\.md: /);
  });

  it("no folder with that name: Enter moves nothing; Esc closes", async () => {
    const move = vi.spyOn(vaultStore, "moveEntries");
    rightClick("Ideas.md");
    choose("Move to…");
    type("zzz");
    press("Enter");
    expect(dialog()!.textContent).toContain("No folder with that name.");
    press("Escape");
    expect(dialog()).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it("says what happens to pictures only if there are some", () => {
    rightClick("Ideas.md");
    choose("Move to…");
    expect(document.querySelector("[data-testid=move-pictures]")).toBeNull();
  });
});

it("the line at the bottom opens Recently deleted", () => {
  buttons().find((b) => b.textContent?.includes("Recently deleted"))!.click();
  expect(ondeleted).toHaveBeenCalledTimes(1);
});
