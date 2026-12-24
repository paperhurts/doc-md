// @vitest-environment jsdom
// The phone shell end to end in mock mode (#73): home grid -> note -> back,
// with the real stores, index and editor underneath.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import { EditorView } from "@codemirror/view";
import MobileApp from "./MobileApp.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { dialogStore } from "./lib/stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./lib/services/mock";
import { isPinned, isArchived } from "./lib/services/frontmatter";

const GROCERIES = `${MOCK_VAULT_PATH}\\inbox\\Groceries.md`;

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

let app: Record<string, unknown>;
let target: HTMLElement;

/** Let stores, effects and the (async) mock backend settle. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
}

const q = <T extends Element = HTMLElement>(selector: string) => target.querySelector<T>(selector);
const text = () => target.textContent ?? "";
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("element not found");
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};
const card = (label: string) => q(`.card[aria-label="${label}"]`);
const editorText = () => q(".m-note .cm-content")?.textContent ?? "";

/** Whatever a failed test left waiting must not hold up the next one. */
const releases: (() => void)[] = [];

/** Something slow is being written until this is called. */
function busy(): () => void {
  const held = new Promise<void>((resolve) => releases.push(resolve));
  void vaultStore.queued(() => held);
  return releases[releases.length - 1];
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  window.history.replaceState(null, "", "/?mobile=1");

  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(MobileApp, { target });
  await settle();
});

afterEach(async () => {
  releases.splice(0).forEach((release) => release());
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
  window.history.replaceState(null, "", "/");
});

describe("a note that cannot be saved (#238)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "hidden");
    while (dialogStore.current) dialogStore.cancel();
  });

  it.each([
    [
      "the app is put away right after typing",
      () => {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      },
    ],
    [
      "Ctrl+S on a keyboard",
      () =>
        q(".m-note .cm-content")!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
        ),
    ],
  ])("is said: %s", async (_, act) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    settingsStore.update({ autoSaveDelay: 50 });
    await vaultStore.openFile(GROCERIES, "Groceries.md");
    await settle();
    vi.spyOn(mockBackend, "writeFile").mockRejectedValue(new Error("Write error: No space left on device"));
    EditorView.findFromDOM(q(".m-note")!)!.dispatch({ changes: { from: 0, insert: "TYPED " } });
    act();
    await vi.waitFor(() => expect(dialogStore.current?.title).toContain("Groceries.md could not be saved"));
  });
});

describe("home grid", () => {
  it("shows every note as a card, pinned first, archived hidden", () => {
    expect(text()).toContain("Pinned");
    expect(text()).toContain("Others");
    for (const title of ["Groceries", "Trip to Lisbon", "Book list", "Welcome", "Ideas"]) {
      expect(card(title), title).not.toBeNull();
    }
    expect(card("Old receipts")).toBeNull();

    // The pinned note leads the page
    expect(target.querySelector(".card")?.getAttribute("aria-label")).toBe("Groceries");
  });

  it("previews notes as plain text, without frontmatter or markdown marks", () => {
    const groceries = card("Groceries")!.textContent ?? "";
    expect(groceries).toContain("Oat milk");
    expect(groceries).toContain("+ 2 more");
    expect(groceries).not.toContain("pinned");
    expect(groceries).not.toContain("- [");
    // An untitled note is labelled by its first line
    expect(card("Call the dentist before Friday")).not.toBeNull();
  });

  it("filters by label chip", async () => {
    const chip = [...target.querySelectorAll(".chip")].find((c) => c.textContent?.trim() === "travel");
    click(chip);
    await settle(2);
    expect(card("Trip to Lisbon")).not.toBeNull();
    expect(card("Groceries")).toBeNull();
    expect(text()).toContain("All notes");
  });

  it("searches as you type, including archived notes", async () => {
    const input = q<HTMLInputElement>('input[type="search"]')!;
    input.value = "receipts";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(2);
    expect(card("Old receipts")).not.toBeNull();
    expect(card("Groceries")).toBeNull();
  });

  it("long-press menu pins, archives and deletes without opening the note", async () => {
    card("Ideas")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle(2);
    const row = (label: string) =>
      [...target.querySelectorAll(".sheet-row")].find((r) => r.textContent?.trim() === label);
    expect(row("Pin")).toBeTruthy();

    click(row("Pin"));
    await settle();
    expect(isPinned(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\Ideas.md`))).toBe(true);
    expect(q(".m-note")).toBeNull();

    card("Ideas")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle(2);
    click(row("Archive"));
    await settle();
    expect(isArchived(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\Ideas.md`))).toBe(true);
    expect(card("Ideas")).toBeNull();

    card("Book list")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle(2);
    click(row("Delete"));
    await settle(2);
    // In-app confirm dialog, never a native one
    expect(dialogStore.current?.kind).toBe("confirm");
    dialogStore.submit();
    await settle();
    expect(card("Book list")).toBeNull();
    await expect(mockBackend.readFile(`${MOCK_VAULT_PATH}\\inbox\\Book list.md`)).rejects.toThrow();
  });
});

describe("note screen", () => {
  it("opens a note with the body only: no frontmatter in the editor", async () => {
    click(card("Groceries"));
    await settle();

    expect(q(".m-note")).not.toBeNull();
    expect(q<HTMLInputElement>(".m-title")!.value).toBe("Groceries");
    expect(editorText()).toContain("Oat milk");
    expect(editorText()).not.toContain("pinned");
    expect(editorText()).not.toContain("tags:");
    expect(editorText()).not.toContain("---");
    // Nothing was written just by opening it
    expect(vaultStore.activeFile?.dirty).toBe(false);
  });

  it("unpinning rewrites the frontmatter and leaves the text alone", async () => {
    click(card("Groceries"));
    await settle();
    const body = editorText();

    click(q('.m-note [aria-label="Unpin"]'));
    await settle();

    const onDisk = await mockBackend.readFile(GROCERIES);
    expect(isPinned(onDisk)).toBe(false);
    expect(onDisk).toContain("tags: [shopping]");
    expect(onDisk).toContain("- [x] Oat milk");
    expect(editorText()).toBe(body);

    // Back on the grid there is no Pinned section any more
    click(q('.m-note [aria-label="Back to notes"]'));
    await settle();
    expect(q(".m-note")).toBeNull();
    expect(text()).not.toContain("Pinned");
    expect(card("Groceries")).not.toBeNull();
  });

  it("an untitled note has an empty title field", async () => {
    click(card("Call the dentist before Friday"));
    await settle();
    expect(q<HTMLInputElement>(".m-title")!.value).toBe("");
  });

  it("typing a title renames the file, cleaned up", async () => {
    click(card("Ideas"));
    await settle();
    const title = q<HTMLInputElement>(".m-title")!;
    title.value = "Big: ideas?";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    title.dispatchEvent(new FocusEvent("blur"));
    await settle();

    expect(vaultStore.activeFilePath).toBe(`${MOCK_VAULT_PATH}\\Big ideas.md`);
    expect(title.value).toBe("Big ideas");
    expect(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\Big ideas.md`)).toContain("#ideas");
    // Same editor, not a fresh one: the rename did not remount the note
    expect(editorText()).toContain("Linked from");
  });

  it("a kanban note opens as plain markdown, not a board", async () => {
    click(card("Project Board"));
    await settle();
    expect(editorText()).toContain("To Do");
    expect(editorText()).not.toContain("kanban: true");
    expect(target.querySelector("[draggable='true']")).toBeNull();
  });
});

describe("new notes", () => {
  const takeNote = () =>
    [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Take a note…");

  it("opens the editor inside the tap, as a draft that is not on disk", async () => {
    const before = vaultStore.notes.length;
    click(takeNote());
    // No awaiting: the note screen must exist by the time the tap handler returns
    expect(q(".m-note")).not.toBeNull();
    expect(vaultStore.activeFile?.draft).toBe(true);
    expect(vaultStore.activeFile?.path.startsWith(`${MOCK_VAULT_PATH}\\inbox\\`)).toBe(true);

    // Going back without typing leaves nothing behind
    await settle();
    click(q('.m-note [aria-label="Back to notes"]'));
    await settle();
    await vaultStore.flushAll();
    expect(vaultStore.notes.length).toBe(before);
  });

  it("the checklist button starts the note with an empty item", async () => {
    click(q('[aria-label="New checklist"]'));
    await settle();
    expect(vaultStore.activeFile?.content).toBe("- [ ] ");
    expect(q(".m-note .cm-lp-checkbox")).not.toBeNull();
  });

  it("a draft with text is saved when you go back, and shows up as a card", async () => {
    click(takeNote());
    await settle();
    const path = vaultStore.activeFile!.path;
    vaultStore.updateContent(path, "Buy stamps");
    click(q('.m-note [aria-label="Back to notes"]'));
    await settle();
    await vaultStore.flushAll();
    await settle();

    expect(await mockBackend.readFile(path)).toBe("Buy stamps");
    expect(card("Buy stamps")).not.toBeNull();
  });
});

const typeTitle = async (title: string) => {
  const input = q<HTMLInputElement>(".m-title")!;
  input.focus();
  input.value = title;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  return input;
};

describe("a title that nobody has touched (#254)", () => {
  it.each(["C# notes", "Plan [draft]", "Two  spaces"])("the note keeps its name when it is only looked at: %s", async (name) => {
    const path = `${MOCK_VAULT_PATH}\\${name}.md`;
    mockBackend.setExternal(path, "text\n");
    await vaultStore.refreshFromDisk();
    await vaultStore.openOnly(path, `${name}.md`);
    await settle();
    q<HTMLInputElement>(".m-title")!.focus();
    click(q('[aria-label="Back to notes"]'));
    await settle();
    expect(await mockBackend.readFile(path)).toBe("text\n");
  });

  it("follows a rename from elsewhere, and does not take it back", async () => {
    const [old, now] = [`${MOCK_VAULT_PATH}\\Ideas.md`, `${MOCK_VAULT_PATH}\\IDEAS.md`];
    await vaultStore.openOnly(old, "Ideas.md");
    await settle();
    expect(await vaultStore.renameNote(old, now)).toBe(true);
    await settle();
    expect(q<HTMLInputElement>(".m-title")!.value).toBe("IDEAS");
    click(q('[aria-label="Back to notes"]'));
    await settle();
    expect(vaultStore.notes.map((note) => note.path)).toContain(now);
  });

  it("what is typed in it is not replaced by such a rename, and counts", async () => {
    const old = `${MOCK_VAULT_PATH}\\Ideas.md`;
    await vaultStore.openOnly(old, "Ideas.md");
    await settle();
    const input = await typeTitle("Better ideas");
    await vaultStore.renameNote(old, `${MOCK_VAULT_PATH}\\IDEAS.md`);
    await settle();
    expect(input.value).toBe("Better ideas");
    input.blur();
    await settle();
    expect(vaultStore.notes.map((note) => note.name)).toContain("Better ideas.md");
  });
});

describe("a new note that is deleted while something else is being written (#255)", () => {
  it("is off the screen at once, and does not take the next one with it", async () => {
    const written = busy();
    click(q('[aria-label="New note"]'));
    await settle();
    click(q('[aria-label="More"]'));
    await settle();
    click([...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Delete"));
    await settle();
    dialogStore.submit("yes");
    await settle();
    expect(q(".m-note")).toBeNull();
    click(q('[aria-label="New note"]'));
    await settle();
    vaultStore.updateContent(vaultStore.activeFilePath!, "a thought");
    written();
    await settle();
    expect(vaultStore.activeFile?.content).toBe("a thought");
    await vaultStore.saveAll();
    expect(await mockBackend.readFile(vaultStore.activeFilePath!)).toBe("a thought");
  });
});

describe("a new note that only has a title (#213)", () => {
  const giveTitle = async (title: string) => {
    click(q('[aria-label="New note"]'));
    await settle();
    (await typeTitle(title)).blur();
    await settle();
  };
  const putAway = async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
  };
  afterEach(() => Reflect.deleteProperty(document, "hidden"));

  it("is a note, and stays one", async () => {
    await giveTitle("Dentist Thursday 3pm");
    // Not only on the way back: iOS may end the app before that
    expect(vaultStore.hasUnsaved()).toBe(true);
    click(q('[aria-label="Back to notes"]'));
    await settle();
    await vaultStore.flushAll();
    await settle();
    expect(card("Dentist Thursday 3pm")).not.toBeNull();
    expect(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\inbox\\Dentist Thursday 3pm.md`)).toBe("");
  });

  it("is one, too, if the app is put away with the cursor still in the title: iOS may end it there", async () => {
    click(q('[aria-label="New note"]'));
    await settle();
    const input = await typeTitle("Dentist ");
    const [named, saved] = [vi.spyOn(vaultStore, "renameToTitle"), vi.spyOn(vaultStore, "saveAll")];
    await putAway();
    // The title first. A browser may be done with saving before it calls the
    // next listener; only an event made by a script, as here, runs them in one go
    expect(named.mock.invocationCallOrder[0]).toBeLessThan(saved.mock.invocationCallOrder[0]);
    expect(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\inbox\\Dentist.md`)).toBe("");
    // Whoever comes back goes on typing where they were
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Dentist ");
    (await typeTitle("Dentist Thursday")).blur();
    await settle();
    expect(vaultStore.notes.map((note) => note.name).filter((name) => name.startsWith("Dentist"))).toEqual(["Dentist Thursday.md"]);
  });

  it("the same with a new title for an old note, and nothing without a title", async () => {
    await vaultStore.openFile(GROCERIES, "Groceries.md");
    await settle();
    await typeTitle("Shopping");
    await putAway();
    expect(await mockBackend.readFile(`${MOCK_VAULT_PATH}\\inbox\\Shopping.md`)).toContain("Oat milk");
    click(q('[aria-label="Back to notes"]'));
    await settle();
    const before = vaultStore.notes.length;
    click(q('[aria-label="New note"]'));
    await settle();
    await typeTitle(" ");
    await putAway();
    expect(vaultStore.notes.length).toBe(before);
  });

  it("one that cannot be a name is refused once, also if the app is put away in between (#254)", async () => {
    click(q('[aria-label="New note"]'));
    await settle();
    const alert = vi.spyOn(dialogStore, "alert").mockResolvedValue();
    const input = await typeTitle("???");
    await putAway();
    input.blur();
    await settle();
    expect(alert.mock.calls).toEqual([['A note cannot be called "???".']]);
    alert.mockRestore();
  });

  it("what is typed while the name before it is still being given counts (#254)", async () => {
    await vaultStore.openFile(GROCERIES, "Groceries.md");
    await settle();
    const written = busy();
    await typeTitle("Shop");
    await putAway();
    (await typeTitle("Shopping")).blur();
    await settle();
    written();
    await settle();
    expect(vaultStore.notes.map((note) => note.name).filter((name) => name.startsWith("Shop"))).toEqual(["Shopping.md"]);
  });

  it("without one, it still leaves nothing behind", async () => {
    const before = vaultStore.notes.length;
    await giveTitle("  ");
    expect(vaultStore.hasUnsaved()).toBe(false);
    click(q('[aria-label="Back to notes"]'));
    await settle();
    await vaultStore.flushAll();
    expect(vaultStore.notes.length).toBe(before);
  });
});
