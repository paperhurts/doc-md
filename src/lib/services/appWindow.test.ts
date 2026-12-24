// @vitest-environment jsdom
// Closing the main window and quitting (#190, #191), from the page's side.
// Who is asked and when doc-md ends is decided and tested in quit.rs.
import { describe, it, expect, beforeEach, vi } from "vitest";

const app = vi.hoisted(() => ({
  label: "main",
  calls: [] as unknown[][],
  onClose: null as null | ((event: { preventDefault(): void }) => Promise<void>),
  heard: new Map<string, () => Promise<void>>(),
}));

vi.mock("./env", () => ({ isTauri: () => true }));
vi.mock("./events", () => ({
  listenEvent: async (name: string, cb: () => Promise<void>) => void app.heard.set(name, cb),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (...call: unknown[]) => void app.calls.push(call),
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

  it("is only the main window's business", async () => {
    app.label = "sticky-1";
    await initCloseToTray(saveAll);
    expect(app.onClose).toBeNull();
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
});
