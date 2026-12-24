// @vitest-environment jsdom
// Keyboard focus in the things that open over the app (#131): search,
// Settings, the graph and the in-app dialogs take focus while they are up and
// give it back to whatever had it when they close, also when the command
// palette opened them. The palette on its own is CommandPalette.focus.svelte.test.ts;
// the rules are services/focusReturn.test.ts.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, type Component } from "svelte";
import CommandPalette from "./CommandPalette.svelte";
import SearchModal from "./SearchModal.svelte";
import SettingsPanel from "./SettingsPanel.svelte";
import GraphView from "./GraphView.svelte";
import DialogHost from "./DialogHost.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { settingsStore } from "../stores/settings.svelte";

let mounted: { app: Record<string, unknown>; target: HTMLElement }[] = [];
/** Stands in for the note: any element that can hold keyboard focus. */
let note: HTMLTextAreaElement;

function render(component: Component<any>, props: Record<string, unknown> = {}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(component, { target, props });
  flushSync();
  mounted.push({ app, target });
  return target;
}

/**
 * The overlays as App.svelte holds them: in the same order in the page, with
 * the same wiring between the palette and the others.
 */
function renderApp() {
  const state = $state({ search: false, palette: false, settings: false, graph: false });
  const search = render(SearchModal, {
    get open() {
      return state.search;
    },
    onclose: () => (state.search = false),
  });
  const palette = render(CommandPalette, {
    get open() {
      return state.palette;
    },
    onclose: () => (state.palette = false),
    onsearch: () => {
      state.palette = false;
      state.search = true;
    },
    ongraph: () => {
      state.palette = false;
      state.graph = true;
    },
    onsettings: () => {
      state.palette = false;
      state.settings = true;
    },
  });
  const settings = render(SettingsPanel, {
    get open() {
      return state.settings;
    },
    onclose: () => (state.settings = false),
  });
  const dialogs = render(DialogHost);
  return { state, search, palette, settings, dialogs };
}

/** A key pressed on whatever has focus, bubbling like a real one. */
function press(key: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
}

function type(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

/** Let the page settle, timers included (only the phone's prompt still focuses from one, #147). */
function settle() {
  flushSync();
  vi.advanceTimersByTime(60);
  flushSync();
}

const paletteInput = (root: HTMLElement) => root.querySelector("input") as HTMLInputElement;
const settingsPanel = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]');
const dialogPanel = (root: HTMLElement) => root.querySelector<HTMLElement>('[role="dialog"]');

/** Open the palette from the note and run the command with this label. */
function runCommand(app: ReturnType<typeof renderApp>, label: string) {
  app.state.palette = true;
  settle();
  expect(document.activeElement).toBe(paletteInput(app.palette));
  type(paletteInput(app.palette), label);
  press("Enter");
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  settingsStore.reset();
  window.history.replaceState(null, "", "/");
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has no layout
  note = document.createElement("textarea");
  document.body.appendChild(note);
  note.focus();
});

afterEach(() => {
  dialogStore.cancel();
  flushSync();
  for (const { app, target } of mounted) {
    unmount(app);
    target.remove();
  }
  mounted = [];
  note.remove();
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

describe("search", () => {
  it("gives focus back to the note on Escape", () => {
    const app = renderApp();
    app.state.search = true;
    settle();
    expect(document.activeElement).toBe(app.search.querySelector("input"));

    press("Escape");

    expect(app.state.search).toBe(false);
    expect(document.activeElement).toBe(note);
  });

  it("opened from the palette, still gives focus back to the note", () => {
    const app = renderApp();
    runCommand(app, "Search notes");
    settle();
    expect(app.state.palette).toBe(false);
    expect(document.activeElement).toBe(app.search.querySelector("input"));

    press("Escape");

    expect(document.activeElement).toBe(note);
  });
});

describe("Settings", () => {
  it("takes focus when it opens, so keys stop reaching the note", () => {
    const app = renderApp();

    app.state.settings = true; // Ctrl+, with the cursor in a note
    flushSync();

    expect(settingsPanel()).not.toBeNull();
    expect(document.activeElement).toBe(settingsPanel());
  });

  it("closes on Escape and gives focus back to the note", () => {
    const app = renderApp();
    app.state.settings = true;
    flushSync();

    press("Escape"); // used to go to the note, never to the panel

    expect(app.state.settings).toBe(false);
    expect(document.activeElement).toBe(note);
  });

  it("opened from the palette, takes focus and gives it back to the note", () => {
    const app = renderApp();
    runCommand(app, "Settings");
    settle();
    expect(app.state.palette).toBe(false);
    expect(document.activeElement).toBe(settingsPanel());

    press("Escape");

    expect(document.activeElement).toBe(note);
  });
});

describe("graph view", () => {
  it("takes focus while it is open and gives it back when it closes", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const app = mount(GraphView, { target, props: { onclose: () => {} } });
    flushSync();

    const graph = target.querySelector<HTMLElement>('[role="dialog"][aria-label="Graph view"]');
    expect(graph).not.toBeNull();
    expect(document.activeElement).toBe(graph);

    unmount(app); // App.svelte takes the graph out of the page to close it
    flushSync();
    target.remove();

    expect(document.activeElement).toBe(note);
  });
});

describe("in-app dialogs", () => {
  it("a prompt gives focus back to the note on Escape", async () => {
    const app = renderApp();
    const answer = dialogStore.prompt("Note name:");
    settle();
    expect(document.activeElement).toBe(app.dialogs.querySelector("input"));

    press("Escape");

    expect(await answer).toBeNull();
    expect(document.activeElement).toBe(note);
  });

  it("a confirm takes focus, so Enter answers it, and gives focus back", async () => {
    const app = renderApp();
    const answer = dialogStore.confirm("Delete note?");
    flushSync();
    expect(document.activeElement).toBe(dialogPanel(app.dialogs));

    press("Enter"); // used to go to whatever had focus before the dialog

    expect(await answer).toBe(true);
    expect(document.activeElement).toBe(note);
  });

  it("a confirm answers no on Escape", async () => {
    renderApp();
    const answer = dialogStore.confirm("Delete note?");
    flushSync();

    press("Escape");

    expect(await answer).toBe(false);
    expect(document.activeElement).toBe(note);
  });

  it("a second dialog waiting behind the first takes focus in its turn", async () => {
    const app = renderApp();
    const first = dialogStore.prompt("Note name:");
    const second = dialogStore.confirm("Delete note?");
    settle();
    expect(document.activeElement).toBe(app.dialogs.querySelector("input"));

    press("Escape"); // the prompt goes, the confirm takes its place

    expect(await first).toBeNull();
    expect(document.activeElement).toBe(dialogPanel(app.dialogs));
    press("Enter");
    expect(await second).toBe(true);
    expect(document.activeElement).toBe(note);
  });

  it('"New note" from the palette: cancelling the name ends with focus in the note', () => {
    const app = renderApp();
    runCommand(app, "New note");
    settle();
    expect(app.state.palette).toBe(false);
    expect(document.activeElement).toBe(app.dialogs.querySelector("input"));

    press("Escape");

    expect(document.activeElement).toBe(note);
  });

  // A focus made outside a tap does not raise the iOS keyboard, so the phone
  // keeps the behaviour it was tested with: the dialog leaves focus alone.
  it("on the phone, leaves focus where it is", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    renderApp();
    const answer = dialogStore.confirm("Delete this note?");
    flushSync();

    expect(document.activeElement).toBe(note);
    dialogStore.cancel();
    flushSync();
    expect(await answer).toBe(false);
    expect(document.activeElement).toBe(note);
  });
});

// The palette, search and a prompt used to focus their text box from a timer
// (50, 50 and 30 ms). Until it ran, the keyboard was still in the note: a key
// sent right behind the shortcut was typed into the note, and Esc did not
// close what had just opened (#147). Fake timers are on and none is advanced
// in these tests, so a focus that waits for a timer never happens here.
describe("the keyboard moves as the overlay appears, not a moment later (#147)", () => {
  it("the command palette", () => {
    const app = renderApp();
    app.state.palette = true;
    flushSync();

    expect(document.activeElement).toBe(paletteInput(app.palette));
  });

  it("search", () => {
    const app = renderApp();
    app.state.search = true;
    flushSync();

    expect(document.activeElement).toBe(app.search.querySelector("input"));
  });

  it("a prompt", async () => {
    const app = renderApp();
    const answer = dialogStore.prompt("Note name:");
    flushSync();

    expect(document.activeElement).toBe(app.dialogs.querySelector("input"));
    dialogStore.cancel();
    flushSync();
    expect(await answer).toBeNull();
  });

  it("Esc sent straight after the palette's shortcut closes the palette", () => {
    const app = renderApp();
    app.state.palette = true;
    flushSync();
    press("Escape");

    expect(app.state.palette).toBe(false);
    expect(document.activeElement).toBe(note);
  });

  // The phone focuses a prompt the way it was tested there: from the timer.
  it("on the phone, a prompt is still focused from its timer", async () => {
    window.history.replaceState(null, "", "/?mobile=1");
    const app = renderApp();
    const answer = dialogStore.prompt("Note name:");
    flushSync();
    expect(document.activeElement).toBe(note);

    vi.advanceTimersByTime(30);
    expect(document.activeElement).toBe(app.dialogs.querySelector("input"));
    dialogStore.cancel();
    flushSync();
    expect(await answer).toBeNull();
  });
});
