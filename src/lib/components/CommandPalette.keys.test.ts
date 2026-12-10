// @vitest-environment jsdom
// Keyboard use of the command palette (#106). The palette used to bind its key
// handler on the text box AND on the backdrop around it, so a key typed in the
// text box was handled twice: arrows moved two rows, Enter ran two commands.
import { describe, it, expect, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import CommandPalette from "./CommandPalette.svelte";

let app: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

function openPalette() {
  const callbacks = { onclose: vi.fn(), onsearch: vi.fn(), ongraph: vi.fn(), onsettings: vi.fn() };
  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(CommandPalette, { target, props: { open: true, ...callbacks } });
  flushSync();
  return callbacks;
}

afterEach(() => {
  if (app) unmount(app);
  app = undefined;
  target?.remove();
});

const input = () => target.querySelector("input") as HTMLInputElement;
const rows = () => [...target.querySelectorAll<HTMLButtonElement>(".overflow-y-auto button")];
const rowLabel = (row: HTMLButtonElement) => row.querySelector("span")?.textContent ?? "";

/** Label of the highlighted row (the one Enter would run). */
function highlighted(): string {
  const row = rows().find((r) => (r.getAttribute("style") ?? "").includes("var(--bg-surface)"));
  return row ? rowLabel(row) : "";
}

/** A key typed in the text box, bubbling like a real one. */
function press(key: string) {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  flushSync();
}

function type(text: string) {
  input().value = text;
  input().dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

describe("CommandPalette keyboard", () => {
  it("moves the highlight one row per arrow press", () => {
    openPalette();
    const labels = rows().map(rowLabel);
    expect(highlighted()).toBe(labels[0]);

    press("ArrowDown");
    expect(highlighted()).toBe(labels[1]); // "New note": unreachable when a press moved two rows

    press("ArrowDown");
    expect(highlighted()).toBe(labels[2]);

    press("ArrowUp");
    expect(highlighted()).toBe(labels[1]);
  });

  it("runs the highlighted command once on Enter", () => {
    const { onsettings } = openPalette();
    type("Settings");
    expect(highlighted()).toBe("Settings");

    press("Enter");

    expect(onsettings).toHaveBeenCalledTimes(1);
  });

  it("Enter on a command that opens a sub-list stops at the sub-list", () => {
    const { onclose } = openPalette();
    type("Switch theme");

    press("Enter");

    // The second, bubbled Enter used to pick the first theme and close the palette.
    expect(input().placeholder).toBe("Choose theme...");
    expect(onclose).not.toHaveBeenCalled();
  });

  it("Escape in a sub-list goes back to the commands and keeps the palette open", () => {
    const { onclose } = openPalette();
    type("Switch theme");
    rows()[0].click();
    flushSync();
    expect(input().placeholder).toBe("Choose theme...");

    press("Escape");

    expect(input().placeholder).toBe("Type a command...");
    expect(onclose).not.toHaveBeenCalled();

    press("Escape");
    expect(onclose).toHaveBeenCalledTimes(1);
  });
});
