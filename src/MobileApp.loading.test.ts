// @vitest-environment jsdom
// Opening the app on the phone (#165): the file tree is known before the
// notes have been read, and the home grid used to draw a card for every note
// from the tree alone: a title and "Empty note", for notes that are not
// empty. Until the notes have been read once, the grid shows no cards.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import MobileApp from "./MobileApp.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { mockBackend, resetMock } from "./lib/services/mock";

beforeAll(() => {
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
/** Lets the held file reads go on. */
let finishReading: () => void;
/** When set, reading a note fails. */
let readingFails: boolean;

/** Let stores, effects and the (async) mock backend settle. */
async function settle(rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
}

const cards = () => [...target.querySelectorAll<HTMLElement>(".card")];
const opening = () =>
  [...target.querySelectorAll(".empty")].some((p) => p.textContent?.includes("Opening your notes"));

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  window.history.replaceState(null, "", "/?mobile=1");

  // The phone reads the notes through the Rust side, many per call (#168).
  // Here those calls wait until the test lets them go.
  readingFails = false;
  const reading = new Promise<void>((resolve) => (finishReading = resolve));
  const read = mockBackend.readFiles.bind(mockBackend);
  vi.spyOn(mockBackend, "readFiles").mockImplementation(async (paths: string[]) => {
    await reading;
    if (readingFails) throw new Error("could not read");
    return read(paths);
  });

  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(MobileApp, { target });
  await settle();
});

afterEach(async () => {
  finishReading();
  await settle();
  await unmount(app);
  target.remove();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("home grid while the notes are being read (#165)", () => {
  it("knows the files but draws no cards yet, and says it is opening the notes", () => {
    // The tree is loaded: this is the moment the bare cards used to show
    expect(vaultStore.notes.length).toBeGreaterThan(0);

    expect(cards()).toHaveLength(0);
    expect(opening()).toBe(true);
    expect(target.textContent).not.toContain("Empty note");
  });

  it("shows the notes with their text once they have been read", async () => {
    finishReading();
    await settle();

    expect(opening()).toBe(false);
    expect(cards().length).toBeGreaterThan(0);
    // The demo vault's notes all have text: none may be drawn as empty
    expect(target.textContent).not.toContain("Empty note");
    expect(target.querySelectorAll(".card .card-line, .card .card-task").length).toBeGreaterThan(0);
  });

  it("still lists the notes when they could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    readingFails = true;
    finishReading();
    await settle();

    // Nothing was read, so the cards are bare; but the notes are not hidden
    expect(opening()).toBe(false);
    expect(cards().length).toBeGreaterThan(0);
  });
});
