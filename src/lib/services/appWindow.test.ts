// @vitest-environment jsdom
// Closing the main window and quitting (#190, #191), from the page's side.
// Who is asked and when doc-md ends is decided and tested in quit.rs.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const app = vi.hoisted(() => ({
  label: "main",
  calls: [] as unknown[][],
  /** What the backend says to `close_main_window`: doc-md ends now. */
  ends: false,
  /** What the backend says to `is_quitting`. */
  quitting: async () => false,
  onClose: null as null | ((event: { preventDefault(): void }) => Promise<void>),
  heard: new Map<string, () => Promise<void>>(),
}));

vi.mock("./env", () => ({ isTauri: () => true }));
vi.mock("./events", () => ({
  listenEvent: async (name: string, cb: () => Promise<void>) => void app.heard.set(name, cb),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (...call: unknown[]) => {
    if (call[0] === "is_quitting") return app.quitting();
    app.calls.push(call);
    if (call[0] === "close_main_window") return app.ends;
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: app.label,
    hide: async () => void app.calls.push(["hide"]),
    onCloseRequested: async (cb: typeof app.onClose) => void (app.onClose = cb),
  }),
}));

import { answerQuit, askBeforeReload, initCloseToTray } from "./appWindow";
import { settingsStore } from "../stores/settings.svelte";

const saveAll = vi.fn(async () => [] as string[]);

/** Press X. Resolves to whether the window was kept from closing by itself. */
async function pressX() {
  let kept = false;
  await app.onClose!({ preventDefault: () => (kept = true) });
  return kept;
}

beforeEach(() => {
  app.label = "main";
  app.calls = [];
  app.ends = false;
  app.quitting = async () => false;
  document.body.removeAttribute("inert");
  app.onClose = null;
  app.heard.clear();
  saveAll.mockReset().mockResolvedValue([]);
  settingsStore.reset();
});

describe("the main window's X", () => {
  it.each([
    [true, ["hide"]],
    [false, ["close_main_window"]],
  ])("with Close to tray %s: %s, and what was typed is saved", async (closeToTray, call) => {
    settingsStore.update({ closeToTray });
    await initCloseToTray(saveAll);
    expect(await pressX()).toBe(true);
    expect(app.calls).toEqual([call]);
    expect(saveAll).toHaveBeenCalledOnce();
  });

  it("leaves the saving to Quit if doc-md ends with it: a note that cannot be saved is said once (#238)", async () => {
    settingsStore.update({ closeToTray: false });
    app.ends = true;
    await initCloseToTray(saveAll);
    await pressX();
    expect(app.calls).toEqual([["close_main_window"]]);
    expect(saveAll).not.toHaveBeenCalled();
  });

  it("is only the main window's business", async () => {
    app.label = "sticky-1";
    await initCloseToTray(saveAll);
    expect(app.onClose).toBeNull();
  });
});

describe("a field that is still being typed in (#216)", () => {
  /** A field that puts its text into the note when the cursor leaves it, like a card on a board. */
  const field = (tag: "textarea" | "div" = "textarea") => {
    const el = document.createElement(tag);
    el.tabIndex = 0;
    const left = vi.fn();
    el.addEventListener("blur", left);
    document.body.append(el);
    el.focus();
    return { el, left };
  };
  afterEach(() => document.body.replaceChildren());

  it("is finished before X saves", async () => {
    const { left } = field();
    saveAll.mockImplementation(async () => (expect(left).toHaveBeenCalledOnce(), []));
    await initCloseToTray(saveAll);
    await pressX();
    expect(saveAll).toHaveBeenCalledOnce();
  });

  it("is finished before Quit saves", async () => {
    const { left } = field();
    saveAll.mockImplementation(async () => (expect(left).toHaveBeenCalledOnce(), []));
    await answerQuit(saveAll);
    await app.heard.get("quitting")!();
    expect(app.calls).toEqual([["ready_to_quit", { unsaved: [] }]]);
  });

  it("is finished before a reload looks for unsaved text", () => {
    const { left } = field();
    const stop = askBeforeReload(() => left.mock.calls.length > 0, saveAll);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    stop();
    expect(event.defaultPrevented).toBe(true);
  });

  it("the editor keeps the cursor: its text is in the note already", async () => {
    const { el, left } = field("div");
    await initCloseToTray(saveAll);
    await pressX();
    expect(left).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(el);
  });
});

describe("a page that starts over", () => {
  it("asks first while something is unsaved, and saves it meanwhile", () => {
    let unsaved = false;
    const stop = askBeforeReload(() => unsaved, saveAll);
    const reload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(reload()).toBe(false);
    expect(saveAll).not.toHaveBeenCalled();
    unsaved = true;
    expect(reload()).toBe(true);
    expect(saveAll).toHaveBeenCalledOnce();
    stop();
    expect(reload()).toBe(false);
  });
});

describe("Quit", () => {
  it("is answered once everything is saved, with what could not be", async () => {
    let done!: (unsaved: string[]) => void;
    saveAll.mockReturnValue(new Promise((resolve) => (done = resolve)));
    await answerQuit(saveAll);
    const answered = app.heard.get("quitting")!();
    await new Promise((resolve) => setTimeout(resolve));
    expect(app.calls).toEqual([]);
    done(["Plan.md"]);
    await answered;
    expect(app.calls).toEqual([["ready_to_quit", { unsaved: ["Plan.md"] }]]);
  });

  it("is answered also when saving goes wrong altogether, and not as if all were well", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    saveAll.mockRejectedValue(new Error("?"));
    await answerQuit(saveAll);
    await app.heard.get("quitting")!();
    expect(app.calls).toEqual([["ready_to_quit", { unsaved: ["your last changes"] }]]);
  });

  it("nothing can be typed from the question on, until doc-md goes on after all", async () => {
    const editor = document.body.appendChild(document.createElement("textarea"));
    editor.focus();
    const locked = () => document.body.hasAttribute("inert");
    // Locked before it is saved: what is typed in between would be in neither
    saveAll.mockImplementation(async () => (expect(locked()).toBe(true), []));
    await answerQuit(saveAll);
    expect(locked()).toBe(false);
    await app.heard.get("quitting")!();
    expect(saveAll).toHaveBeenCalledOnce();
    expect(locked()).toBe(true);

    editor.blur(); // what a browser does with an editor that is locked
    app.heard.get("staying")!();
    expect(locked()).toBe(false);
    expect(document.activeElement).toBe(editor);
    editor.remove();
  });

  it("a message that came up meanwhile gets the keyboard when doc-md goes on, not the note behind it", async () => {
    document.body.innerHTML = `<textarea></textarea><div aria-modal="true" tabindex="-1"></div>`;
    const [note, message] = document.body.children as unknown as HTMLElement[];
    note.focus();
    await answerQuit(saveAll);
    await app.heard.get("quitting")!();
    app.heard.get("staying")!();
    expect(document.activeElement).toBe(message);

    // One with a text box: the box, and the place it had there
    message.innerHTML = "<input /><button></button>";
    note.focus();
    await app.heard.get("quitting")!();
    app.heard.get("staying")!();
    expect(document.activeElement).toBe(message.querySelector("input"));
    message.querySelector("button")!.focus();
    await app.heard.get("quitting")!();
    app.heard.get("staying")!();
    expect(document.activeElement).toBe(message.querySelector("button"));
    document.body.replaceChildren();
  });

  it("says what could not be saved when doc-md goes on after all", async () => {
    const tell = vi.fn();
    saveAll.mockResolvedValue(["Plan.md"]);
    await answerQuit(saveAll, tell);
    await app.heard.get("quitting")!();
    expect(tell).not.toHaveBeenCalled();
    app.heard.get("staying")!();
    expect(tell.mock.calls).toEqual([[["Plan.md"]]]);
    // Once, and not when all is saved
    app.heard.get("staying")!();
    saveAll.mockResolvedValue([]);
    await app.heard.get("quitting")!();
    app.heard.get("staying")!();
    expect(tell).toHaveBeenCalledOnce();
  });

  it("says it also when that turns out after doc-md went on, and does not answer the next Quit with it", async () => {
    const tell = vi.fn();
    let saved = (_: string[]) => {};
    saveAll.mockReturnValue(new Promise((resolve) => (saved = resolve)));
    await answerQuit(saveAll, tell);
    const slow = app.heard.get("quitting")!();
    app.heard.get("staying")!();
    saved(["Plan.md"]);
    await slow;
    expect(tell.mock.calls).toEqual([[["Plan.md"]]]);
    expect(app.calls).toEqual([]);
  });

  it("is answered by a page that was loading when it was asked", async () => {
    app.quitting = async () => true;
    await answerQuit(saveAll);
    expect(app.calls).toEqual([["ready_to_quit", { unsaved: [] }]]);
    expect(document.body.hasAttribute("inert")).toBe(true);
  });

  it("and not if doc-md went on before the answer to that was here", async () => {
    app.quitting = async () => {
      app.heard.get("staying")!();
      return true;
    };
    await answerQuit(saveAll);
    expect(app.calls).toEqual([]);
    expect(document.body.hasAttribute("inert")).toBe(false);
  });
});
