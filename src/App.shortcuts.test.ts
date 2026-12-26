// @vitest-environment jsdom
// The desktop app's own keyboard shortcuts, end to end in mock mode (#137).
//
// A key event made up in a test proves nothing unless its `key` is the one a
// keyboard really sends, so each case below names the platform it copies:
//
// - macOS reports a letter WITHOUT Shift applied while ⌘ is held: ⌘Shift+F
//   arrives as key "f". With Control held it arrives as "F". (WebKit takes
//   `key` from NSEvent.characters, and from charactersIgnoringModifiers only
//   when Control is down; the keyboard layout leaves Shift out of the former
//   under ⌘.)
// - Caps Lock turns the letter around. On Windows and Linux Ctrl+K arrives as
//   "K" with shiftKey false, and Ctrl+Shift+F as "f". (Under ⌘ a Mac leaves
//   Caps Lock out as well, so ⌘K stays "k" there.)
//
// The handlers used to compare `e.key === "F"` / `=== "k"` exactly, so all of
// those were dead.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import App from "./App.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { resetMock, MOCK_VAULT_PATH } from "./lib/services/mock";

// Mounting the whole app with CodeMirror under jsdom is slow on a busy
// machine; the default 5 s is not a meaningful limit for these tests.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const WELCOME = `${MOCK_VAULT_PATH}\\Welcome.md`;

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

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;

  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(App, { target });
  await settle(); // App opens the demo vault itself
  await vaultStore.openFile(WELCOME, "Welcome.md");
  // "source" keeps the markdown preview pane out of these tests
  settingsStore.update({ viewMode: "source" });
  await settle();
});

afterEach(async () => {
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  settingsStore.reset();
});

type Mods = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

/** A key pressed somewhere in the page, bubbling up to `window` like a real one. */
async function press(key: string, mods: Mods): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  document.body.dispatchEvent(event);
  await settle();
  return event;
}

/**
 * A key typed with the cursor in the note: CodeMirror sees it first, then it
 * bubbles to `window`. CodeMirror reads Shift+letter combinations through the
 * legacy keyCode, so the event carries one, as a real one does.
 */
async function pressInNote(key: string, mods: Mods): Promise<KeyboardEvent> {
  const content = target.querySelector(".cm-content");
  if (!content) throw new Error("no editor on screen");
  const keyCode = key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
  const event = new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true, ...mods });
  content.dispatchEvent(event);
  await settle();
  return event;
}

const CTRL = { ctrlKey: true };
const CMD = { metaKey: true };
const CTRL_SHIFT = { ctrlKey: true, shiftKey: true };
const CMD_SHIFT = { metaKey: true, shiftKey: true };

// What each shortcut does, read from the screen or the stores.
/** With autocorrect it would search for another word than the one typed. */
const searchOpen = () => target.querySelector('input[placeholder="Search notes..."][autocorrect=off]') !== null;
const paletteOpen = () => target.querySelector('input[placeholder="Type a command..."]') !== null;
const graphOpen = () => [...target.querySelectorAll("span")].some((s) => s.textContent?.trim() === "Graph View");
const viewMode = () => settingsStore.settings.viewMode;
/** The editor's own find bar (CodeMirror's search panel). */
const findBarOpen = () => target.querySelector(".cm-search") !== null;
const dailyNoteOpen = () => /\\daily\\\d{4}-\d{2}-\d{2}\.md$/.test(vaultStore.activeFilePath ?? "");

describe("test harness", () => {
  it("starts with the demo vault open on a note and nothing else showing", () => {
    expect(vaultStore.activeFilePath).toBe(WELCOME);
    expect(target.querySelector(".cm-content")).not.toBeNull();
    expect(searchOpen()).toBe(false);
    expect(paletteOpen()).toBe(false);
    expect(graphOpen()).toBe(false);
    expect(viewMode()).toBe("source");
    expect(dailyNoteOpen()).toBe(false);
  });
});

describe("⌘Shift shortcuts as macOS sends them: the letter in lower case (#137)", () => {
  it("⌘Shift+F opens Search", async () => {
    const event = await press("f", CMD_SHIFT);
    expect(searchOpen()).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("⌘Shift+G opens the graph", async () => {
    const event = await press("g", CMD_SHIFT);
    expect(graphOpen()).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("⌘Shift+E moves to the next view mode", async () => {
    const event = await press("e", CMD_SHIFT);
    expect(viewMode()).toBe("split");
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("shortcuts with Caps Lock on (#137, #102)", () => {
  it("Ctrl+K, arriving as K, opens the command palette", async () => {
    await press("K", CTRL);
    expect(paletteOpen()).toBe(true);
  });

  it("Ctrl+D, arriving as D, opens today's daily note", async () => {
    await press("D", CTRL);
    expect(dailyNoteOpen()).toBe(true);
  });

  it("Ctrl+Shift+F, arriving as f (Windows and Linux), opens Search", async () => {
    await press("f", CTRL_SHIFT);
    expect(searchOpen()).toBe(true);
  });

  it("Ctrl+Shift+G, arriving as g, opens the graph", async () => {
    await press("g", CTRL_SHIFT);
    expect(graphOpen()).toBe(true);
  });

  it("Ctrl+Shift+E, arriving as e, moves to the next view mode", async () => {
    await press("e", CTRL_SHIFT);
    expect(viewMode()).toBe("split");
  });
});

describe("the shortcuts as they always arrived still work", () => {
  it("Ctrl+Shift+F / G / E with the letter in upper case", async () => {
    await press("F", CTRL_SHIFT);
    expect(searchOpen()).toBe(true);
    await press("F", CTRL_SHIFT); // the same key closes it again
    expect(searchOpen()).toBe(false);

    await press("G", CTRL_SHIFT);
    expect(graphOpen()).toBe(true);
    await press("G", CTRL_SHIFT);
    expect(graphOpen()).toBe(false);

    await press("E", CTRL_SHIFT);
    expect(viewMode()).toBe("split");
  });

  it("Ctrl+K and ⌘K with the letter in lower case", async () => {
    await press("k", CTRL);
    expect(paletteOpen()).toBe(true);
    await press("k", CMD);
    expect(paletteOpen()).toBe(false);
  });

  it("Ctrl+D and ⌘D with the letter in lower case", async () => {
    await press("d", CTRL);
    expect(dailyNoteOpen()).toBe(true);

    await vaultStore.openFile(WELCOME, "Welcome.md");
    await settle();
    expect(dailyNoteOpen()).toBe(false);

    await press("d", CMD);
    expect(dailyNoteOpen()).toBe(true);
  });
});

describe("no shortcut answers to a combination that is not its own", () => {
  it("Search, the graph and the view mode still need Shift", async () => {
    // Ctrl+F is the editor's find bar, Ctrl+G its "find next", Ctrl+E inline code.
    // Checked after every key: these shortcuts toggle, so two wrong answers
    // would cancel out by the end.
    for (const mods of [CTRL, CMD]) {
      for (const key of ["f", "F", "g", "G", "e", "E"]) {
        await press(key, mods);
        expect(searchOpen(), `Search after ${key}`).toBe(false);
        expect(graphOpen(), `graph after ${key}`).toBe(false);
        expect(viewMode(), `view mode after ${key}`).toBe("source");
      }
    }
  });

  it("the palette and the daily note do not answer when Shift is held", async () => {
    // Ctrl+Shift+K (⌘Shift+K on a Mac) is the editor's "delete line". On a Mac
    // ⌘Shift+K and ⌘Shift+D arrive in lower case, and used to open the palette
    // and the daily note as well.
    for (const mods of [CTRL_SHIFT, CMD_SHIFT]) {
      for (const key of ["k", "K", "d", "D"]) {
        await press(key, mods);
        expect(paletteOpen(), `palette after ${key}`).toBe(false);
        expect(dailyNoteOpen(), `daily note after ${key}`).toBe(false);
      }
    }
  });

  it("a letter without Ctrl or ⌘ is just a letter", async () => {
    for (const mods of [{}, { shiftKey: true }]) {
      for (const key of ["f", "F", "g", "G", "e", "E", "k", "K", "d", "D"]) {
        const event = await press(key, mods);
        expect(event.defaultPrevented).toBe(false);
      }
    }
    expect(searchOpen()).toBe(false);
    expect(graphOpen()).toBe(false);
    expect(paletteOpen()).toBe(false);
    expect(viewMode()).toBe("source");
    expect(dailyNoteOpen()).toBe(false);
  });
});

describe("pressed with the cursor in the note (#101)", () => {
  // The editor runs its own binding for a key before `window` sees it.
  // Ctrl+Shift+G (⌘Shift+G on a Mac) is CodeMirror's "find previous", which
  // opens the find bar when nothing has been searched for yet: it opened
  // behind the graph, took the keyboard focus and showed through at the bottom.
  it("Ctrl+Shift+G opens the graph and not the editor's find bar", async () => {
    const event = await pressInNote("G", CTRL_SHIFT);
    expect(graphOpen()).toBe(true);
    expect(findBarOpen()).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it("Ctrl+F still opens the editor's find bar, and not Search", async () => {
    await pressInNote("f", CTRL);
    expect(findBarOpen()).toBe(true);
    expect(searchOpen()).toBe(false);
  });

  it("Ctrl+G (find next) still opens the editor's find bar, and not the graph", async () => {
    await pressInNote("g", CTRL);
    expect(findBarOpen()).toBe(true);
    expect(graphOpen()).toBe(false);
  });
});
