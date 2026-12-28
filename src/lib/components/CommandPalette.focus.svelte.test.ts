// @vitest-environment jsdom
// Closing the command palette gives keyboard focus back to whatever had it
// (#129). The palette takes focus for its text box when it opens; it used to
// hand nothing back, so after Esc the note had no cursor and typing went
// nowhere until the note was clicked again.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { EditorView } from "@codemirror/view";
import CommandPalette from "./CommandPalette.svelte";
import { settingsStore } from "../stores/settings.svelte";

let app: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
/** Stands in for the note: any element that can hold keyboard focus. */
let note: HTMLTextAreaElement;
let view: EditorView | undefined;

/** The palette, closed, with `onclose` wired the way App.svelte wires it. */
function mountPalette() {
  const props = $state({
    open: false,
    onclose: () => {
      props.open = false;
    },
    onsearch: vi.fn(),
    ongraph: vi.fn(),
    onsettings: vi.fn(),
    ondeleted: vi.fn(),
  });
  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(CommandPalette, { target, props });
  flushSync();
  return props;
}

const input = () => target.querySelector("input") as HTMLInputElement;
const backdrop = () => target.firstElementChild as HTMLElement;

/** Open the palette. It takes focus as it opens: no timer is advanced here (#147). */
function open(props: { open: boolean }) {
  props.open = true;
  flushSync();
  expect(document.activeElement).toBe(input());
}

function press(key: string) {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
}

function type(text: string) {
  input().value = text;
  input().dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  settingsStore.reset();
  // jsdom has no layout, so it does not implement scrollIntoView (arrow keys use it).
  Element.prototype.scrollIntoView = vi.fn();
  note = document.createElement("textarea");
  document.body.appendChild(note);
  note.focus();
  expect(document.activeElement).toBe(note);
});

afterEach(() => {
  if (app) unmount(app);
  app = undefined;
  view?.destroy();
  view = undefined;
  target?.remove();
  note.remove();
  vi.useRealTimers();
});

describe("CommandPalette focus", () => {
  it("Escape gives focus back to what had it before the palette opened", () => {
    const props = mountPalette();
    open(props);

    press("Escape");

    expect(target.querySelector("input")).toBeNull(); // closed
    expect(document.activeElement).toBe(note);
  });

  it("a click outside the palette gives focus back", () => {
    const props = mountPalette();
    open(props);

    backdrop().click();
    flushSync();

    expect(document.activeElement).toBe(note);
  });

  it("closing it from outside (Ctrl+K again) gives focus back", () => {
    const props = mountPalette();
    open(props);

    props.open = false; // App.svelte toggles the palette on Ctrl+K
    flushSync();

    expect(document.activeElement).toBe(note);
  });

  it("a command that does not move focus itself leaves it in the note", () => {
    const props = mountPalette();
    open(props);
    type("View: split");

    press("Enter");

    expect(settingsStore.settings.viewMode).toBe("split"); // the command ran
    expect(props.open).toBe(false);
    expect(document.activeElement).toBe(note);
  });

  it("opening it a second time gives focus back again", () => {
    const props = mountPalette();
    open(props);
    press("Escape");
    expect(document.activeElement).toBe(note);

    open(props);
    press("Escape");

    expect(document.activeElement).toBe(note);
  });

  // "Settings", "Search notes" and the "New note" dialog put focus in their
  // own text box. The palette must not pull it back out to the note.
  it("leaves focus where a command put it", () => {
    const props = mountPalette();
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);
    props.onsettings = vi.fn(() => {
      elsewhere.focus();
      props.open = false;
    });
    open(props);
    type("Settings");

    press("Enter");

    expect(props.onsettings).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("does nothing when what had focus is gone", () => {
    const props = mountPalette();
    open(props);
    note.remove(); // the tab was closed, or another note replaced it

    expect(() => press("Escape")).not.toThrow();

    expect(target.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  // A CodeMirror editor has to be focused through its own focus(): that call
  // also puts the cursor back where the editor's state has it. Focusing the
  // editable element directly lets the browser choose where the cursor goes
  // (Chromium: the start of the note), and the editor then adopts that.
  it("focuses a CodeMirror editor through the editor, cursor where it was", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    view = new EditorView({ doc: "hello world", parent: host });
    view.dispatch({ selection: { anchor: 5 } });
    view.focus();
    expect(document.activeElement).toBe(view.contentDOM);
    const focus = vi.spyOn(view, "focus");

    const props = mountPalette();
    open(props);
    press("Escape");

    expect(focus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.main.head).toBe(5);
    host.remove();
  });
});
