// @vitest-environment jsdom
// Selecting several notes on the phone's home grid, deleting them, and
// getting them back (#174): the real app in mock mode, with real stores.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import MobileApp from "./MobileApp.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { deletedStore } from "./lib/stores/deleted.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { dialogStore } from "./lib/stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./lib/services/mock";
import { getTags, isPinned, isArchived } from "./lib/services/frontmatter";

const V = MOCK_VAULT_PATH;
const IDEAS = `${V}\\Ideas.md`;
const BOOKS = `${V}\\inbox\\Book list.md`;
const TRIP = `${V}\\inbox\\Trip to Lisbon.md`;
const GROCERIES = `${V}\\inbox\\Groceries.md`;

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
const isSelected = (label: string) => card(label)?.getAttribute("aria-pressed") === "true";
/** A button by what it says or is called. */
const button = (name: string) =>
  [...target.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
  );
const count = () => q("[data-testid=selected-count]")?.textContent?.trim();
const disk = (path: string) => mockBackend.readFile(path);
const exists = (path: string) => disk(path).then(() => true, () => false);

/** Press a card for longer than half a second and lift, as a finger does: the lift is a click too. */
async function hold(label: string) {
  const el = card(label);
  if (!el) throw new Error(`no card ${label}`);
  // Only the card's own half-second timer runs on this clock
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 }));
  vi.advanceTimersByTime(520);
  vi.useRealTimers();
  flushSync();
  card(label)?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  click(card(label));
  await settle(2);
}
/** A touch the page hears of late, all at once, because it was busy. The events say when it really was. */
async function lateTouch(label: string, held: number, moved = 0) {
  const el = card(label)!;
  const send = (type: string, x: number, at: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10 });
    Object.defineProperty(event, "timeStamp", { value: at });
    el.dispatchEvent(event);
  };
  send("pointerdown", 10, 5000);
  if (moved) send("pointermove", 10 + moved, 5000 + held / 2);
  send("pointerup", 10 + moved, 5000 + held);
  if (!moved) click(el); // after a scroll there is none
  await settle();
}
/**
 * A touch on a page that became busy after the finger landed: the half second
 * is over before the page hears that the finger went away long ago.
 */
async function touchWhileBusy(label: string, liftedAfter: number | null, moved = 0) {
  const el = card(label)!;
  const landed = performance.now();
  const send = (type: string, x: number, at: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10 });
    Object.defineProperty(event, "timeStamp", { value: at });
    el.dispatchEvent(event);
  };
  send("pointerdown", 10, landed);
  while (performance.now() - landed < 620);
  if (liftedAfter !== null) {
    setTimeout(() => {
      if (moved) send("pointermove", 10 + moved, landed + liftedAfter);
      else {
        send("pointerup", 10, landed + liftedAfter);
        click(el);
      }
    }, 0);
  }
  await new Promise((resolve) => setTimeout(resolve, 120));
  await settle();
}
async function tap(label: string) {
  click(card(label));
  await settle(2);
}
async function press(name: string) {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  click(b);
  await settle();
}
/** Answer the dialog that is up. */
async function answer(ok: boolean) {
  expect(dialogStore.current).not.toBeNull();
  if (ok) dialogStore.submit();
  else dialogStore.cancel();
  await settle();
}
async function search(words: string) {
  const input = q<HTMLInputElement>('input[type="search"]')!;
  input.value = words;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle(2);
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  deletedStore.reset();
  while (dialogStore.current) dialogStore.cancel();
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
  vi.restoreAllMocks();
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
  window.history.replaceState(null, "", "/");
});

describe("selecting", () => {
  it("press and hold selects the card, and lifting the finger does not undo it", async () => {
    await hold("Ideas");
    expect(isSelected("Ideas")).toBe(true);
    expect(count()).toBe("1 selected");
    expect(q(".m-note")).toBeNull();
    expect(q(".sheet")).toBeNull();
    for (const name of ["Pin", "Labels", "Archive", "Delete"]) expect(button(name), name).toBeTruthy();
  });

  it("a hold that the busy page hears of late is still a hold, and a tap still a tap", async () => {
    await lateTouch("Ideas", 650);
    expect(isSelected("Ideas")).toBe(true);
    expect(vaultStore.activeFilePath).toBeNull();
    await press("Stop selecting");

    await lateTouch("Ideas", 650, 40); // the finger travelled: that was a scroll
    expect(isSelected("Ideas")).toBe(false);
    expect(vaultStore.activeFilePath).toBeNull();

    await lateTouch("Ideas", 120);
    expect(isSelected("Ideas")).toBe(false);
    expect(vaultStore.activeFilePath).toBe(IDEAS);
  });

  it("on a page that became busy under the finger, a tap is no hold, a scroll neither, and a hold still is", async () => {
    await touchWhileBusy("Ideas", 80, 40);
    expect(isSelected("Ideas")).toBe(false);
    expect(vaultStore.activeFilePath).toBeNull();

    await touchWhileBusy("Ideas", null);
    expect(isSelected("Ideas")).toBe(true);
    await press("Stop selecting");

    await touchWhileBusy("Ideas", 120);
    expect(isSelected("Ideas")).toBe(false);
    expect(vaultStore.activeFilePath).toBe(IDEAS);
  });

  it("a finger that is lifted far from where it landed did not hold, also when nobody heard it move", async () => {
    const send = (type: string, x: number, at: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10 });
      Object.defineProperty(event, "timeStamp", { value: at });
      card("Ideas")!.dispatchEvent(event);
    };
    send("pointerdown", 10, 5000);
    send("pointerup", 80, 5650);
    await settle();
    expect(isSelected("Ideas")).toBe(false);
  });

  it("taps add and take away instead of opening the note; the last one off ends it", async () => {
    await hold("Ideas");
    await tap("Book list");
    expect(count()).toBe("2 selected");
    await tap("Ideas");
    expect(isSelected("Ideas")).toBe(false);
    expect(count()).toBe("1 selected");
    expect(q(".m-note")).toBeNull();
    await tap("Book list");
    expect(count()).toBeUndefined();
    expect(button("Menu")).toBeTruthy();
    // ...and a tap opens a note again
    await tap("Ideas");
    expect(q(".m-note")).not.toBeNull();
  });

  it("the ✕ ends it, and so does Escape; nothing is changed", async () => {
    const write = vi.spyOn(mockBackend, "writeFile");
    await hold("Ideas");
    await press("Stop selecting");
    expect(count()).toBeUndefined();
    await hold("Ideas");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(2);
    expect(count()).toBeUndefined();
    expect(isSelected("Ideas")).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("the view cannot change meanwhile: no search, no menu, and the labels are switched off", async () => {
    // Svelte sets `inert` as a property; jsdom does not mirror it to the attribute
    expect(q(".chips")!.inert).toBeFalsy();
    await hold("Ideas");
    expect(q('input[type="search"]')).toBeNull();
    expect(button("Menu")).toBeUndefined();
    expect(button("New note")).toBeUndefined();
    expect(q(".chips")!.inert).toBe(true);
    await press("Stop selecting");
    expect(q(".chips")!.inert).toBe(false);
  });

  it("a note that is gone by itself leaves the selection", async () => {
    await hold("Ideas");
    await tap("Book list");
    await mockBackend.deleteFile(IDEAS);
    await vaultStore.refreshFromDisk();
    await settle();
    expect(count()).toBe("1 selected");
    // Coming back does not make it selected again
    mockBackend.setExternal(IDEAS, "back");
    await vaultStore.refreshFromDisk();
    await settle();
    expect(card("Ideas")).not.toBeNull();
    expect(count()).toBe("1 selected");
    await mockBackend.deleteFile(BOOKS);
    await vaultStore.refreshFromDisk();
    await settle();
    expect(count()).toBeUndefined();
    expect(button("Menu")).toBeTruthy();
  });
});

describe("select all", () => {
  it("takes the whole view, also what is further down than the first page", async () => {
    for (let i = 0; i < 70; i++) mockBackend.setExternal(`${V}\\bulk\\Note ${i}.md`, "x", 1_700_000_000_000 + i);
    await vaultStore.refreshFromDisk();
    await settle();
    expect(target.querySelectorAll(".card").length).toBeLessThan(70);
    await hold("Ideas");
    await press("Select all");
    // 70 and the seven that are not archived
    expect(count()).toBe("77 selected");
    expect(button("Select all")).toBeUndefined();
  });

  it("stays inside the label that is shown", async () => {
    click([...target.querySelectorAll(".chip")].find((c) => c.textContent?.trim() === "travel"));
    await settle(2);
    await hold("Trip to Lisbon");
    await press("Delete");
    await answer(true);
    expect(await exists(TRIP)).toBe(false);
    expect(await exists(GROCERIES)).toBe(true);
  });

  it("in a search it takes the notes with the word, and near matches only when asked", async () => {
    mockBackend.setExternal(`${V}\\One.md`, "all about winners", 1_800_000_000_003);
    mockBackend.setExternal(`${V}\\Two.md`, "Winners again", 1_800_000_000_002);
    mockBackend.setExternal(`${V}\\Near.md`, "a sinner here, and dinners", 1_800_000_000_001);
    await vaultStore.refreshFromDisk();
    await settle();
    await search("winners");
    expect(card("Near"), "the search lists a near match").not.toBeNull();

    await hold("One");
    await press("Select all");
    expect(isSelected("Two")).toBe(true);
    expect(isSelected("Near")).toBe(false);
    expect(count()).toBe("2 selected");
    await press("Add 1 near match");
    expect(count()).toBe("3 selected");
  });
});

describe("actions on the selection", () => {
  it("pins all of them, and offers Unpin only when every one is pinned", async () => {
    await hold("Ideas");
    await tap("Groceries"); // pinned already
    await press("Pin");
    expect(isPinned(await disk(IDEAS))).toBe(true);
    expect(isPinned(await disk(GROCERIES))).toBe(true);
    expect(count()).toBeUndefined();

    await hold("Ideas");
    await tap("Groceries");
    await press("Unpin");
    expect(isPinned(await disk(IDEAS))).toBe(false);
    expect(isPinned(await disk(GROCERIES))).toBe(false);
  });

  it("archives them out of the view, and takes them out of the archive", async () => {
    await hold("Ideas");
    await tap("Book list");
    await press("Archive");
    expect(isArchived(await disk(IDEAS)) && isArchived(await disk(BOOKS))).toBe(true);
    expect(card("Ideas")).toBeNull();

    await press("Menu");
    await press("Archive");
    await hold("Ideas");
    await press("Unarchive");
    expect(isArchived(await disk(IDEAS))).toBe(false);
    expect(isArchived(await disk(BOOKS))).toBe(true);
  });

  it("labels: a dash for some of them, a tap gives it to all, another takes it away", async () => {
    await hold("Ideas");
    await tap("Trip to Lisbon"); // has "travel"
    await press("Labels");
    const row = (tag: string) =>
      [...target.querySelectorAll('.sheet-row[role="checkbox"]')].find((r) => r.textContent?.trim() === tag);
    expect(row("travel")?.getAttribute("aria-checked")).toBe("mixed");
    expect(row("shopping")?.getAttribute("aria-checked")).toBe("false");
    click(row("travel"));
    await settle();
    expect(row("travel")?.getAttribute("aria-checked")).toBe("true");
    expect(getTags(await disk(IDEAS))).toEqual(["travel"]);
    expect(getTags(await disk(TRIP))).toEqual(["travel"]);
    click(row("travel"));
    await settle();
    expect(getTags(await disk(IDEAS))).toEqual([]);
    expect(getTags(await disk(TRIP))).toEqual([]);
    // Closing the sheet leaves the notes selected: archiving them may be next
    click(q(".sheet-backdrop"));
    await settle(2);
    expect(count()).toBe("2 selected");
  });

  it("taking off the label that is being shown leaves the sheet open, to put it back", async () => {
    click([...target.querySelectorAll(".chip")].find((c) => c.textContent?.trim() === "travel"));
    await settle(2);
    await hold("Trip to Lisbon");
    await press("Labels");
    const travel = () =>
      [...target.querySelectorAll('.sheet-row[role="checkbox"]')].find((r) => r.textContent?.trim() === "travel");
    click(travel());
    await settle();
    expect(getTags(await disk(TRIP))).toEqual([]);
    expect(card("Trip to Lisbon"), "it left the view").toBeNull();
    // The label is in use nowhere now, so it is not offered; the sheet still is
    expect(q('input[aria-label="Find or add a label"]')).not.toBeNull();
    const input = q<HTMLInputElement>('input[aria-label="Find or add a label"]')!;
    input.value = "travel";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(1);
    q("form.label-new")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(getTags(await disk(TRIP))).toEqual(["travel"]);
    click(q(".sheet-backdrop"));
    await settle(2);
    expect(card("Trip to Lisbon")).not.toBeNull();
  });

  it("a new label goes to all of them", async () => {
    await hold("Ideas");
    await tap("Book list");
    await press("Labels");
    const input = q<HTMLInputElement>('input[aria-label="Find or add a label"]')!;
    input.value = "someday";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(1);
    q("form.label-new")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(getTags(await disk(IDEAS))).toEqual(["someday"]);
    expect(getTags(await disk(BOOKS))).toEqual(["someday"]);
  });

  describe("typing in the Labels sheet (#273)", () => {
    const box = () => q<HTMLInputElement>("form.label-new input")!;
    const rows = () => [...target.querySelectorAll('.sheet .sheet-row[role="checkbox"]')].map((r) => r.textContent?.trim());
    async function type(typed: string) {
      box().value = typed;
      box().dispatchEvent(new Event("input", { bubbles: true }));
      await settle(1);
    }

    it("shows only the labels that match, and all of them again when the box is empty", async () => {
      await hold("Ideas");
      await press("Labels");
      const all = rows();
      expect(all).toEqual(expect.arrayContaining(["shopping", "travel"]));
      expect(q(".label-fixed")?.textContent, "a #tag in its text").toContain("ideas");
      await type("TRA");
      expect(rows()).toEqual(["travel"]);
      expect(q(".label-fixed")).toBeNull();
      // A match can be tapped as before, and stays there to show its tick
      click(target.querySelector('.sheet .sheet-row[role="checkbox"]'));
      await settle();
      expect(getTags(await disk(IDEAS))).toEqual(["travel"]);
      expect(rows()).toEqual(["travel"]);
      expect(q('.sheet .sheet-row[role="checkbox"]')!.getAttribute("aria-checked")).toBe("true");
      await type("");
      expect(rows()).toEqual(all);
      expect(q(".label-fixed")).not.toBeNull();
    });

    it("the keyboard does not correct what is typed: it may be half a word", async () => {
      await hold("Ideas");
      await press("Labels");
      expect(box().getAttribute("autocorrect")).toBe("off");
      expect(box().getAttribute("spellcheck")).toBe("false");
    });

    it("says so when nothing matches, and how to add it", async () => {
      await hold("Ideas");
      await press("Labels");
      await type("someday");
      expect(rows()).toEqual([]);
      expect(q(".sheet [role=status]")?.textContent).toMatch(/No label .*someday.*\+/);
      // Nothing a label could be made of: no advice that leads nowhere
      await type(",");
      expect(q(".sheet [role=status]")?.textContent).not.toMatch(/\+/);
    });

    it("typed in other capitals, the notes get the label that is there", async () => {
      await hold("Ideas");
      await press("Labels");
      await type("Travel");
      q("form.label-new")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
      expect(getTags(await disk(IDEAS))).toEqual(["travel"]);
      expect(box().value).toBe("");
    });

    it("the keyboard's done key makes no label of a word that was only typed to find one", async () => {
      await hold("Ideas");
      await press("Labels");
      box().focus();
      await type("trav");
      q("form.label-new")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
      expect(getTags(await disk(IDEAS))).toEqual([]);
      expect(document.activeElement, "the keyboard goes away").not.toBe(box());
      expect(rows(), "the match is there to be tapped").toEqual(["travel"]);
      // + says plainly that a new one is wanted
      await press("Add label");
      await settle();
      expect(getTags(await disk(IDEAS))).toEqual(["trav"]);
      expect(box().value).toBe("");
    });

    it("starts with all of them when the sheet is opened again", async () => {
      await hold("Ideas");
      await press("Labels");
      const all = rows();
      await type("tra");
      click(q(".sheet-backdrop"));
      await settle(2);
      await press("Labels");
      expect(box().value).toBe("");
      expect(rows()).toEqual(all);
    });

    it("the sheet keeps its height from the first tap into the box, so that the box stays put", async () => {
      await hold("Ideas");
      await press("Labels");
      const tall = () => q(".sheet")!.classList.contains("tall");
      expect(tall()).toBe(false);
      box().dispatchEvent(new FocusEvent("focus"));
      await settle(1);
      expect(tall()).toBe(true);
      box().dispatchEvent(new FocusEvent("blur"));
      await settle(1);
      expect(tall(), "a tap on a label must not move the label").toBe(true);
      click(q(".sheet-backdrop"));
      await settle(2);
      await press("Labels");
      expect(tall()).toBe(false);
    });
  });

  it("says when a note could not be changed, and keeps only that one selected", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = mockBackend.writeFile.bind(mockBackend);
    vi.spyOn(mockBackend, "writeFile").mockImplementation(async (path, content) => {
      if (path === IDEAS) throw new Error("no");
      return real(path, content);
    });
    await hold("Ideas");
    await tap("Book list");
    await press("Pin");
    expect(dialogStore.current?.title).toBe("1 note could not be changed.");
    await answer(true);
    expect(count()).toBe("1 selected");
    expect(isSelected("Ideas")).toBe(true);
    expect(isPinned(await disk(BOOKS))).toBe(true);
  });
});

describe("deleting", () => {
  it("asks once with the number; Cancel changes nothing and keeps the selection", async () => {
    await hold("Ideas");
    await tap("Book list");
    await press("Delete");
    expect(dialogStore.current?.title).toBe("Delete 2 notes? They stay in Recently deleted for 30 days.");
    await answer(false);
    expect(count()).toBe("2 selected");
    expect(await exists(IDEAS)).toBe(true);
  });

  it("deletes what the question was about, not what vanished or was added while it was up", async () => {
    await hold("Ideas");
    await press("Delete");
    expect(dialogStore.current?.title).toContain('"Ideas"');
    mockBackend.setExternal(`${V}\\Late.md`, "x");
    await vaultStore.refreshFromDisk();
    await settle();
    await answer(true);
    expect(await exists(IDEAS)).toBe(false);
    expect(await exists(`${V}\\Late.md`)).toBe(true);
    expect(await mockBackend.deletedList()).toHaveLength(1);
  });

  it("Undo brings them back", async () => {
    await hold("Ideas");
    await tap("Book list");
    await press("Delete");
    await answer(true);
    expect(card("Ideas")).toBeNull();
    expect(count()).toBeUndefined();
    expect(text()).toContain("2 notes deleted");
    await press("Undo");
    expect(card("Ideas")).not.toBeNull();
    expect(card("Book list")).not.toBeNull();
    expect(text()).not.toContain("notes deleted");
  });

  it("a note that could not be deleted stays, stays selected, and is spoken of", async () => {
    const real = mockBackend.deletedPut.bind(mockBackend);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      const rest = await real(paths.filter((p) => p !== IDEAS));
      return paths.map((p) => (p === IDEAS ? { done: null, error: "no", gone: false, forGood: false, files: [] } : rest.shift()!));
    });
    await hold("Ideas");
    await tap("Book list");
    await press("Delete");
    await answer(true);
    expect(dialogStore.current?.title).toBe("1 note could not be deleted. It is still where it was.");
    await answer(true);
    expect(isSelected("Ideas")).toBe(true);
    expect(count()).toBe("1 selected");
    expect(card("Book list")).toBeNull();
  });

  it("from inside a note it goes to Recently deleted too, with Undo on the home screen", async () => {
    await tap("Ideas");
    await press("More");
    await press("Delete");
    expect(dialogStore.current?.title).toContain("Recently deleted");
    await answer(true);
    expect(q(".m-note")).toBeNull();
    expect(text()).toContain("Note deleted");
    expect(await mockBackend.deletedList()).toHaveLength(1);
  });
});

describe("the Recently deleted screen", () => {
  const rows = () => [...target.querySelectorAll(".deleted-row")];
  const row = (title: string) => rows().find((r) => r.textContent?.includes(title));

  async function open() {
    await deletedStore.deleteNotes([IDEAS, BOOKS, TRIP]);
    await settle();
    await press("Menu");
    await press("Recently deleted");
  }

  it("lists what was deleted, with when and where", async () => {
    await open();
    expect(rows()).toHaveLength(3);
    expect(row("Book list")?.textContent).toContain("Deleted today");
    expect(row("Book list")?.textContent).toContain("inbox");
    expect(text()).toContain("30 days");
    // Nothing chosen yet, nothing to do
    expect(button("Put back")?.disabled).toBe(true);
    expect(button("Delete for good")?.disabled).toBe(true);
  });

  it("puts back the chosen ones", async () => {
    await open();
    click(row("Ideas"));
    await settle(2);
    await press("Put back");
    expect(await exists(IDEAS)).toBe(true);
    expect(await exists(BOOKS)).toBe(false);
    expect(rows()).toHaveLength(2);
    await press("Back");
    expect(card("Ideas")).not.toBeNull();
  });

  it("deletes for good only after a question that says so", async () => {
    await open();
    await press("Select all");
    await press("Delete for good");
    expect(dialogStore.current?.title).toBe("Delete 3 notes for good? This cannot be undone.");
    await answer(false);
    expect(await mockBackend.deletedList()).toHaveLength(3);
    await press("Delete for good");
    await answer(true);
    expect(await mockBackend.deletedList()).toHaveLength(0);
    expect(text()).toContain("Nothing here");
  });

  it("a list that cannot be read says so instead of being empty", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(mockBackend, "deletedList").mockRejectedValue(new Error("no"));
    await press("Menu");
    await press("Recently deleted");
    expect(text()).toContain("could not be read");
    expect(text()).not.toContain("Nothing here");
  });
});
