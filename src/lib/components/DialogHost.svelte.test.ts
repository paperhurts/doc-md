// @vitest-environment jsdom
// What answers a question (#174): Enter on "Cancel" is a no, and a question
// that comes up by itself is not answered by a click or a key that was meant
// for the one before.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import DialogHost from "./DialogHost.svelte";
import { dialogStore } from "../stores/dialogs.svelte";

let host: Record<string, unknown>;
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

/** Enter on what has focus. As in a browser, a button is pressed by it unless somebody prevents that. */
function enter() {
  const target = document.activeElement!;
  const on = target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  if (on && target instanceof HTMLButtonElement) target.click();
  flushSync();
}

beforeEach(() => {
  vi.useFakeTimers();
  host = mount(DialogHost, { target: document.body });
  flushSync();
});

afterEach(() => {
  while (dialogStore.current) dialogStore.cancel();
  void unmount(host);
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("a question", () => {
  it("Enter agrees, unless Cancel has the keyboard", async () => {
    const first = dialogStore.confirm("Delete it?", { ok: "Delete" });
    flushSync();
    expect(button("Delete")).toBeDefined();
    enter();
    expect(await first).toBe(true);

    const second = dialogStore.confirm("Delete it?");
    flushSync();
    button("Cancel").focus();
    enter();
    expect(await second).toBe(false);
  });

  it("a careful one: not by Enter, and not in its first moment", async () => {
    const answered = vi.fn();
    void dialogStore.confirm("First?").then(() => dialogStore.confirm("For good?", { careful: true }).then(answered));
    flushSync();
    button("OK").click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(document.body.textContent).toContain("For good?");
    button("OK").click(); // the second half of a double-click
    enter();
    await vi.advanceTimersByTimeAsync(699);
    button("OK").click();
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    flushSync();
    enter();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered, "still not by Enter").not.toHaveBeenCalled();
    button("OK").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toHaveBeenCalledWith(true);
  });
});
