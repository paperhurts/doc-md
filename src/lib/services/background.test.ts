// @vitest-environment jsdom
// The hook the native side calls when the app goes to the background (#21).
// iOS keeps the page running until the promise it gets back settles, so the
// promise has to mean "the work is finished", and it must always settle.
import { describe, it, expect, afterEach, vi } from "vitest";
import { BACKGROUND_HOOK, onEnterBackground } from "./background";

type Hook = () => Promise<null>;
const hook = () => (window as unknown as Record<string, Hook | undefined>)[BACKGROUND_HOOK];

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
});

describe("the hook the system calls when the app is put away", () => {
  it("does not exist until something asks for background time", () => {
    expect(hook()).toBeUndefined();
  });

  it("ends only when the work has ended", async () => {
    let finish!: () => void;
    let settled = false;
    dispose = onEnterBackground(() => new Promise<void>((resolve) => (finish = resolve)));

    const waiting = hook()!().then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    finish();
    await waiting;
    expect(settled).toBe(true);
  });

  it("answers with nothing, whatever the work returned", async () => {
    dispose = onEnterBackground(async () => ({ big: "object" }));
    expect(await hook()!()).toBeNull();
  });

  it("lets the app go when the work fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    dispose = onEnterBackground(async () => {
      throw new Error("no network");
    });

    expect(await hook()!()).toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  it("lets the app go when the work cannot even start", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    dispose = onEnterBackground(() => {
      throw new Error("broken before the first await");
    });

    expect(await hook()!()).toBeNull();
  });

  it("is gone once nothing wants background time any more", () => {
    dispose = onEnterBackground(async () => {});
    dispose();
    dispose = undefined;
    expect(hook()).toBeUndefined();
  });
});
