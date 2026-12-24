// @vitest-environment jsdom
// Renaming in the file tree (#202): what is typed becomes a name that every
// system accepts. On Windows, `Q1: plan.md` would be written where no list shows it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import FileTreeNode from "./FileTreeNode.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { findEntry } from "../services/vaultTree";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";

const IDEAS = `${MOCK_VAULT_PATH}\\Ideas.md`;
let node: Record<string, unknown>;

/** Rename Ideas.md the way the user does: right-click, Rename, type, Enter. */
async function renameTo(name: string) {
  document.querySelector("button")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  flushSync();
  [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Rename")!.click();
  flushSync();
  const input = document.querySelector("input")!;
  input.value = name;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  await vaultStore.init();
  node = mount(FileTreeNode, { target: document.body, props: { entry: findEntry(vaultStore.tree, IDEAS)!, depth: 0 } });
  flushSync();
});

afterEach(() => {
  void unmount(node);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("renaming in the file tree", () => {
  it.each([
    ["Q1: plan.md", "Q1 plan.md"],
    ["C# [draft].md", "C# [draft].md"],
  ])("%s", async (typed, name) => {
    const text = await mockBackend.readFile(IDEAS);
    await renameTo(typed);
    expect(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\${name}`)).toBe(text);
    await expect(mockBackend.readFile(IDEAS)).rejects.toThrow();
  });

  it("nothing usable, or the same again: the note keeps its name", async () => {
    const rename = vi.spyOn(mockBackend, "renameFile");
    await renameTo("Ideas.md ");
    expect(dialogStore.current).toBeNull();
    await renameTo("???");
    expect(dialogStore.current?.title).toContain("???");
    dialogStore.cancel();
    expect(rename).not.toHaveBeenCalled();
  });

  it("refused: the user is told why, once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renameTo("Welcome.md");
    expect(dialogStore.current?.title).toContain('"Welcome.md" already exists');
    dialogStore.cancel();
    expect(dialogStore.current).toBeNull();
  });
});
