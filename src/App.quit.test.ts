// @vitest-environment jsdom
// What the main window says when doc-md goes on after Quit (#191). The parts
// have tests of their own (appWindow.test.ts); this one is for App.svelte
// itself, which held a name that did not exist.
import { it, expect, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";

const quit = vi.hoisted(() => ({ goesOn: (_unsaved: string[]) => {} }));
vi.mock("./lib/services/appWindow", async (original) => ({
  ...(await original<typeof import("./lib/services/appWindow")>()),
  answerQuit: async (_saveAll: unknown, tell: typeof quit.goesOn) => void (quit.goesOn = tell),
}));

import App from "./App.svelte";

it("names the notes that could not be saved", async () => {
  const app = mount(App, { target: document.body });
  flushSync();
  quit.goesOn(["Plan.md", "Ideas.md"]);
  flushSync();
  expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain("Could not save Plan.md, Ideas.md.");
  await unmount(app);
});
