// @vitest-environment jsdom
// Text that is still being typed on a board (#216, #225): the board is read
// again whenever its note changes, and it goes away when another note is
// opened. Either way the text belongs to this board's note, and stays.
//
// A browser also reports `blur` when a field with the cursor is taken off the
// page; jsdom does not. `leave` plays that part where it matters.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import EditorPane from "./EditorPane.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { bindSyncVault, syncStatus } from "../services/syncBackend";
import { gitBlobSha } from "../sync/gitBlob";
import { askBeforeReload } from "../services/appWindow";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const BOARD = `${MOCK_VAULT_PATH}\\Plan.md`;
const WELCOME = `${MOCK_VAULT_PATH}\\Welcome.md`;
const TEXT = "---\nkanban: true\n---\n\n## To Do\n\n- [ ] Design\n- [ ] Tests\n\n## Done\n\n- [x] Idea\n";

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
  for (let i = 0; i < 5; i++) {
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
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  mockBackend.setExternal(BOARD, TEXT);
  await vaultStore.init();
  await vaultStore.openFile(WELCOME, "Welcome.md");
  await vaultStore.openFile(BOARD, "Plan.md");
  target = document.createElement("div");
  document.body.append(target);
  app = mount(EditorPane, { target });
  await settle();
});

afterEach(async () => {
  while (dialogStore.current) dialogStore.cancel();
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
});

const button = (text: string) => [...target.querySelectorAll("button")].find((b) => b.textContent!.includes(text))!;
const box = () => target.querySelector<HTMLTextAreaElement>("textarea");
const board = () => vaultStore.openFiles.find((f) => f.path === BOARD)!.content;
const columns = () => [...target.querySelectorAll<HTMLInputElement>("[title='Rename column']")];
const cards = () => [...target.querySelectorAll("[data-testid='kanban-card']")].map((c) => c.textContent!.trim());

async function edit(text: string) {
  [...target.querySelectorAll("[title='Double-click to edit']")]
    .find((s) => s.textContent === text)!
    .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await settle();
}
async function type(field: HTMLTextAreaElement | HTMLInputElement, text: string) {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
async function press(field: HTMLElement, key: string) {
  field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  await settle();
}
/** The note changes from outside: another program, a sticky note, sync. */
async function changes(content: string) {
  vaultStore.openFiles.find((f) => f.path === BOARD)!.content = content;
  await settle();
}

describe("the board changes while something is typed", () => {
  it("a card's box stays, with the cursor, and Enter saves it next to the change", async () => {
    await edit("Design");
    const field = box()!;
    await type(field, "Design the icon");
    await changes(TEXT.replace("- [ ] Tests", "- [ ] New\n- [x] Tests"));
    expect(box()).toBe(field);
    expect(field.value).toBe("Design the icon");
    expect(document.activeElement).toBe(field);
    await press(field, "Enter");
    expect(box()).toBeNull();
    expect(board()).toBe(TEXT.replace("- [ ] Design\n- [ ] Tests", "- [ ] Design the icon\n- [ ] New\n- [x] Tests"));
  });

  it("a new card's box stays, also when its column gets another place", async () => {
    button("Add card").click();
    await settle();
    await type(box()!, "Call Ann");
    await changes("---\nkanban: true\n---\n\n## Soon\n\n" + TEXT.slice(TEXT.indexOf("## To Do")));
    expect(box()!.value).toBe("Call Ann");
    await press(box()!, "Enter");
    expect(board()).toContain("- [ ] Tests\n- [ ] Call Ann\n\n## Done");
  });

  it("a column's title stays, and names that column", async () => {
    await type(columns()[1], "Finished");
    await changes("---\nkanban: true\n---\n\n## Soon\n\n" + TEXT.slice(TEXT.indexOf("## To Do")));
    expect(columns().map((c) => c.value)).toEqual(["Soon", "To Do", "Finished"]);
    await press(columns()[2], "Enter");
    expect(board()).toContain("## Soon\n\n## To Do\n");
    expect(board()).toContain("## Finished\n\n- [x] Idea");
  });

  it.each([
    ["its card is deleted", TEXT.replace("- [ ] Design\n", ""), "- [ ] Tests\n- [ ] Design the icon\n"],
    ["its card is reworded", TEXT.replace("Design", "Design v2"), "- [ ] Design v2\n- [ ] Tests\n- [ ] Design the icon\n"],
    ["its column is deleted", "---\nkanban: true\n---\n\n## Done\n\n- [x] Idea\n", "## To Do\n\n- [ ] Design the icon"],
  ])("the text becomes a card of its own when %s", async (_, after, expected) => {
    await edit("Design");
    await type(box()!, "Design the icon");
    await changes(after);
    expect(box()).toBeNull();
    expect(board()).toContain(expected);
    expect(board().split("Design the icon").length).toBe(2);
  });

  it("a card that is only opened, not changed, leaves nothing behind", async () => {
    await edit("Design");
    await changes(TEXT.replace("- [ ] Design\n", ""));
    expect(board()).toBe(TEXT.replace("- [ ] Design\n", ""));
  });
});

/** What a browser does with a field that has the cursor when it goes. */
function browserBlur(field: HTMLElement) {
  const remove = Element.prototype.remove;
  vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
    if (this.contains(field) && document.activeElement === field) field.blur();
    remove.call(this);
  });
}

it("two titles typed one after the other, the first one like the second: each names its column (#236)", async () => {
  const click = async (field: HTMLElement) => {
    field.focus();
    await settle();
  };
  await click(columns()[0]);
  await type(columns()[0], "Done");
  await click(columns()[1]);
  expect(document.activeElement).toBe(columns()[1]);
  await type(document.activeElement as HTMLInputElement, "Finished");
  await press(document.activeElement as HTMLInputElement, "Enter");
  expect(board()).toBe(TEXT.replace("## Done", "## Finished").replace("## To Do", "## Done"));
});

describe("another device changes the note while a card is typed (#239)", () => {
  beforeEach(async () => bindSyncVault((await syncStatus()).vaultId));
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])("it is no board any more: that text stays, and the card goes with it (blur reported: %s)", async (reported) => {
    await edit("Design");
    await type(box()!, "Design the icon");
    if (reported) browserBlur(box()!);
    const pulled = "# Plan\n\nThis is a report now.\n";
    const change = { kind: "writeText", path: "Plan.md", text: pulled, expect: gitBlobSha(TEXT) } as const;
    expect(await vaultStore.applySynced(change)).toBe("applied");
    await settle();
    await vaultStore.flushAll();
    const disk = await mockBackend.readFile(BOARD);
    expect(disk.startsWith(pulled)).toBe(true);
    expect(disk.slice(pulled.length)).toBe("\n## To Do\n\n- [ ] Design the icon");
  });

  it("sync does not delete the note before the box is done, and then the note stays", async () => {
    const wants = { kind: "delete", path: "Plan.md", expect: gitBlobSha(TEXT), moved: false } as const;
    await edit("Design");
    await type(box()!, "Design the icon");
    expect(await vaultStore.applySynced(wants)).toBe("skipped");
    await press(box()!, "Enter");
    await vaultStore.flushAll();
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Design the icon");
  });

  it("a box that is only open does not keep the note", async () => {
    await edit("Design");
    const wants = { kind: "delete", path: "Plan.md", expect: gitBlobSha(TEXT), moved: false } as const;
    expect(await vaultStore.applySynced(wants)).toBe("applied");
  });

  it("another program deletes the note: it stays open, and is written again with the card", async () => {
    await edit("Design");
    await type(box()!, "Design the icon");
    await mockBackend.deleteFile(BOARD);
    await vaultStore.refreshAfterSync([], ["Plan.md"]);
    await settle();
    await press(box()!, "Enter");
    await vaultStore.flushAll();
    expect(await mockBackend.readFile(BOARD)).toBe(TEXT.replace("Design", "Design the icon"));
  });
});

describe("what is being typed is on the board before nothing can be saved any more (#245)", () => {
  /** The column gets another place. WebKit, and jsdom, take the cursor out of the box then, and do not say so. */
  async function loseCursor() {
    const [pre, todo, done] = TEXT.split(/(?=## )/);
    await changes(`${pre}${done}\n${todo}`);
    expect(document.activeElement).toBe(document.body);
    expect(box()!.value).toBe("Call Ann");
  }
  beforeEach(async () => {
    button("Add card").click();
    await settle();
    await type(box()!, "Call Ann");
  });

  it("Quit, without the cursor in the box", async () => {
    await loseCursor();
    expect(await vaultStore.finish()).toEqual([]);
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Call Ann");
  });

  it("a reload asks first", async () => {
    await loseCursor();
    const undo = askBeforeReload(() => vaultStore.hasUnsaved(), () => vaultStore.saveAll());
    const reload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(reload);
    undo();
    expect(reload.defaultPrevented).toBe(true);
    await settle();
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Call Ann");
    expect(vaultStore.hasUnsaved()).toBe(false);
  });

  it("another vault, chosen before the box was opened", async () => {
    await press(box()!, "Escape");
    let over = () => {};
    vaultStore.expectWords({ note: vaultStore.activeFile!, stop() {}, done: new Promise((resolve) => (over = () => resolve(true))) });
    const opening = vaultStore.openVault("C:\\other-vault");
    await settle();
    button("Add card").click();
    await settle();
    await type(box()!, "Call Ann");
    over();
    expect(await opening).toBeNull();
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Call Ann");
  });

  it("Escape leaves nothing behind", async () => {
    await press(box()!, "Escape");
    expect(vaultStore.hasUnsaved()).toBe(false);
    await vaultStore.finish();
    expect(await mockBackend.readFile(BOARD)).toBe(TEXT);
  });
});

describe("the note changes while \"Delete column\" is asked (#246)", () => {
  beforeEach(async () => {
    bindSyncVault((await syncStatus()).vaultId);
    target.querySelectorAll<HTMLElement>("[title='Delete column']")[0].click();
    await settle();
    expect(dialogStore.current!.title).toContain("2 card(s)");
  });
  async function pull(text: string) {
    expect(await vaultStore.applySynced({ kind: "writeText", path: "Plan.md", text, expect: gitBlobSha(TEXT) })).toBe("applied");
    await settle();
  }
  async function yes() {
    dialogStore.submit();
    await settle();
    await vaultStore.flushAll();
    return mockBackend.readFile(BOARD);
  }

  it("it is no board any more: nothing is deleted", async () => {
    await pull("# Plan\n\nThis is a report now.\n");
    expect(await yes()).toBe("# Plan\n\nThis is a report now.\n");
  });

  it("another note is on the screen: only the column goes", async () => {
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    await pull(TEXT + "- [ ] From the phone\n");
    expect(await yes()).toBe("---\nkanban: true\n---\n\n## Done\n\n- [x] Idea\n- [ ] From the phone\n");
  });

  it("the column has other cards by now: it asks again", async () => {
    await pull(TEXT.replace("- [ ] Tests", "- [ ] Tests\n- [ ] From the phone"));
    expect(await yes()).toContain("- [ ] From the phone");
    expect(dialogStore.current!.title).toContain("3 card(s)");
    expect(await yes()).toBe("---\nkanban: true\n---\n\n## Done\n\n- [x] Idea\n");
  });
});

describe("another note is opened while something is typed", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])("the card goes on the board, not into that note (blur reported: %s)", async (reported) => {
    button("Add card").click();
    await settle();
    await type(box()!, "Call Ann");
    if (reported) browserBlur(box()!);
    const welcome = await mockBackend.readFile(WELCOME);
    await vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    await vaultStore.flushAll();
    expect(await mockBackend.readFile(WELCOME)).toBe(welcome);
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Tests\n- [ ] Call Ann\n");
  });

  it("another board gets a board of its own", async () => {
    const other = `${MOCK_VAULT_PATH}\\Project Board.md`;
    await edit("Design");
    await type(box()!, "Design the icon");
    const before = await mockBackend.readFile(other);
    await vaultStore.openFile(other, "Project Board.md");
    await settle();
    expect(box()).toBeNull();
    await vaultStore.flushAll();
    expect(await mockBackend.readFile(other)).toBe(before);
    expect(await mockBackend.readFile(BOARD)).toContain("- [ ] Design the icon\n- [ ] Tests");
  });
});

describe("typing on a board", () => {
  it("Escape leaves everything as it was", async () => {
    await edit("Design");
    await type(box()!, "Something else");
    await press(box()!, "Escape");
    expect(cards()).toContain("Design ✕");
    await type(columns()[0], "Something else");
    await press(columns()[0], "Escape");
    columns()[0].blur();
    await settle();
    expect(columns()[0].value).toBe("To Do");
    expect(board()).toBe(TEXT);
  });

  it("an emptied card is deleted, an emptied title is not taken", async () => {
    await edit("Design");
    await type(box()!, "");
    box()!.blur();
    await settle();
    expect(board()).toBe(TEXT.replace("- [ ] Design\n", ""));
    await type(columns()[0], " ");
    columns()[0].blur();
    await settle();
    expect(columns()[0].value).toBe("To Do");
  });

  it("a new column gets its title", async () => {
    button("Add column").click();
    await settle();
    const field = target.querySelector<HTMLInputElement>("[placeholder='Column title...']")!;
    await type(field, "Later");
    await press(field, "Enter");
    expect(columns().map((c) => c.value)).toEqual(["To Do", "Done", "Later"]);
  });

  it("Delete column means the column that was asked about", async () => {
    target.querySelectorAll<HTMLElement>("[title='Delete column']")[1].click();
    await settle();
    await changes("---\nkanban: true\n---\n\n## Soon\n\n" + TEXT.slice(TEXT.indexOf("## To Do")));
    dialogStore.submit();
    await settle();
    expect(columns().map((c) => c.value)).toEqual(["Soon", "To Do"]);
  });
});
