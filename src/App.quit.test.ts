// @vitest-environment jsdom
// Quit as App.svelte wires it up (#191). The parts have tests of their own
// (appWindow.test.ts); App.svelte itself once held a name that did not exist.
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";

const quit = vi.hoisted(() => ({
  saves: async (): Promise<string[]> => [],
  goesOn: (_unsaved: string[]) => {},
}));

vi.mock("./lib/services/appWindow", async (original) => ({
  ...(await original<typeof import("./lib/services/appWindow")>()),
  answerQuit: async (saves: typeof quit.saves, goesOn: typeof quit.goesOn) => void Object.assign(quit, { saves, goesOn }),
}));
import App from "./App.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";

let app: Record<string, unknown>;
beforeEach(() => {
  app = mount(App, { target: document.body });
  flushSync();
});
afterEach(() => unmount(app));

it("waits for the last words of a recording (#237)", async () => {
  let done!: () => void;
  const stop = vi.fn();
  const note = { path: "C:\\vault\\Meeting.md", name: "Meeting.md", content: "", lastSynced: "", dirty: false };
  vaultStore.expectWords({ note, stop, done: new Promise((resolve) => (done = () => resolve(true))) });
  const saved = vi.fn();
  const saving = quit.saves().then(saved);
  await vi.waitFor(() => expect(stop).toHaveBeenCalled());
  expect(saved).not.toHaveBeenCalled();
  done();
  await saving;
});

it("names the notes that could not be saved", async () => {
  quit.goesOn(["Plan.md", "Ideas.md"]);
  flushSync();
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain("Could not save Plan.md, Ideas.md.");
});
