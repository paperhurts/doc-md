// @vitest-environment jsdom
// Recently deleted on the computer (#174): what the list shows, and that
// nothing is deleted for good without a yes. What the buttons do to the vault
// is deleted.test.ts and vault.batch.test.ts.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import RecentlyDeleted from "./RecentlyDeleted.svelte";
import DialogHost from "./DialogHost.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { deletedStore } from "../stores/deleted.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const BOOKS = `${V}\\inbox\\Book list.md`;
const exists = (path: string) => mockBackend.readFile(path).then(() => true, () => false);

let mounted: Record<string, unknown>[] = [];
const onclose = vi.fn();
const win = () => document.querySelector("[data-testid=recently-deleted]")!;
const button = (label: string) =>
  [...win().querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const rows = () => [...win().querySelectorAll("label")];
const settled = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
};

async function show() {
  mounted = [mount(RecentlyDeleted, { target: document.body, props: { onclose } }), mount(DialogHost, { target: document.body })];
  await settled();
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  deletedStore.resetForTests();
  onclose.mockClear();
  while (dialogStore.current) dialogStore.cancel();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  await vaultStore.init();
});

afterEach(() => {
  for (const app of mounted) void unmount(app);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Recently deleted", () => {
  it("lists notes and whole folders, and puts back what is ticked", async () => {
    await vaultStore.deleteNotes([IDEAS, `${V}\\inbox`]);
    await show();
    expect(rows()).toHaveLength(2);
    const folder = rows().find((row) => row.textContent?.includes("inbox"))!;
    expect(folder.textContent).toMatch(/\d+ files/);
    expect(button("Put back").disabled).toBe(true);
    folder.querySelector("input")!.click();
    flushSync();
    button("Put back").focus();
    button("Put back").click();
    await settled();
    expect([await exists(BOOKS), await exists(IDEAS)]).toEqual([true, false]);
    expect(rows()).toHaveLength(1);
    expect(button("Put back").disabled).toBe(true);
    // Not on the button: it is switched off now, and a browser hands it no Esc
    expect(document.activeElement?.getAttribute("role")).toBe("dialog");
  });

  it("deletes for good only after a yes", async () => {
    await vaultStore.deleteNotes([IDEAS, BOOKS]);
    await show();
    button("Select all").click();
    flushSync();
    button("Delete for good").click();
    flushSync();
    expect(dialogStore.current).toMatchObject({
      title: "Delete 2 notes for good? This cannot be undone.",
      ok: "Delete for good",
    });
    dialogStore.cancel();
    await settled();
    expect(await mockBackend.deletedList()).toHaveLength(2);
    button("Delete for good").click();
    flushSync();
    dialogStore.submit();
    await settled();
    expect(await mockBackend.deletedList()).toEqual([]);
    expect(win().textContent).toContain("Nothing here.");
  });

  it("a list that cannot be read is not shown as empty; Esc closes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedList").mockRejectedValue(new Error("no"));
    await show();
    expect(win().textContent).toContain("could not be read");
    expect(win().textContent).not.toContain("Nothing here");
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(onclose).toHaveBeenCalledTimes(1);
  });
});
