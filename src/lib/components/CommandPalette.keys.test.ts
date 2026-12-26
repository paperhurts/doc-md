// @vitest-environment jsdom
// Keyboard use of the command palette (#106). The palette used to bind its key
// handler on the text box AND on the backdrop around it, so a key typed in the
// text box was handled twice: arrows moved two rows, Enter ran two commands.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import CommandPalette from "./CommandPalette.svelte";

let app: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

function openPalette() {
  const callbacks = { onclose: vi.fn(), onsearch: vi.fn(), ongraph: vi.fn(), onsettings: vi.fn(), ondeleted: vi.fn() };
  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(CommandPalette, { target, props: { open: true, ...callbacks } });
  flushSync();
  return callbacks;
}

// jsdom has no layout, so it does not implement scrollIntoView. A stub records
// which row the palette asks the browser to bring into view.
const scrollIntoView = vi.fn<(this: Element, options?: ScrollIntoViewOptions) => void>();
beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
});
beforeEach(() => scrollIntoView.mockClear());

afterEach(() => {
  if (app) unmount(app);
  app = undefined;
  target?.remove();
});

const input = () => target.querySelector("input") as HTMLInputElement;
const list = () => target.querySelector(".overflow-y-auto") as HTMLElement;
const rows = () => [...target.querySelectorAll<HTMLButtonElement>(".overflow-y-auto button")];
const rowLabel = (row: HTMLButtonElement) => row.querySelector("span")?.textContent ?? "";

/** The highlighted row (the one Enter would run). */
function highlightedRow(): HTMLButtonElement | undefined {
  return rows().find((r) => (r.getAttribute("style") ?? "").includes("var(--bg-surface)"));
}

function highlighted(): string {
  const row = highlightedRow();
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
    expect(input().getAttribute("autocorrect")).toBe("off");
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

  // The list shows about eight rows; the rest are below the fold. Moving the
  // highlight is not enough: the list has to scroll with it (#106, second report).
  it("brings the highlighted row into view on every arrow press", () => {
    openPalette();
    const last = rows().length - 1;

    for (let i = 1; i <= last; i++) {
      press("ArrowDown");
      expect(scrollIntoView).toHaveBeenCalledTimes(i);
      expect(scrollIntoView.mock.contexts[i - 1]).toBe(highlightedRow());
      // "nearest": scroll only as far as needed, and not at all for a row already in view.
      expect(scrollIntoView.mock.calls[i - 1]).toEqual([{ block: "nearest" }]);
    }
    expect(highlightedRow()).toBe(rows()[last]);

    press("ArrowUp");
    const contexts = scrollIntoView.mock.contexts;
    expect(contexts[contexts.length - 1]).toBe(rows()[last - 1]);
  });

  it("does not scroll when the mouse highlights a row", () => {
    openPalette();

    rows()[3].dispatchEvent(new MouseEvent("mouseenter"));
    flushSync();

    expect(highlightedRow()).toBe(rows()[3]);
    // The pointer is already over that row. Scrolling here would fight the mouse wheel.
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  // After the arrows have scrolled the list, a new filter or a different list
  // puts the highlight back on the first row. The list has to go back to the
  // top with it, or the highlighted row is out of sight again.
  it("goes back to the top of the list when the filter changes", () => {
    openPalette();
    list().scrollTop = 120;
    expect(list().scrollTop).toBe(120); // jsdom keeps the value, so the reset below is observable

    type("e");

    expect(highlightedRow()).toBe(rows()[0]);
    expect(list().scrollTop).toBe(0);
  });

  it("goes back to the top of the list when Escape leaves a sub-list", () => {
    openPalette();
    type("Switch theme");
    rows()[0].click();
    flushSync();
    press("ArrowDown");
    press("ArrowDown");
    list().scrollTop = 60;

    press("Escape");

    expect(input().placeholder).toBe("Type a command...");
    expect(highlightedRow()).toBe(rows()[0]);
    expect(list().scrollTop).toBe(0);
  });
});
