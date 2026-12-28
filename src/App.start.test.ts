// @vitest-environment jsdom
// The start while the drive with the notes does not answer (#280): a busy USB
// stick, or a network drive that is switched off. The backend says which vault
// is open only once that drive has answered, and until then nobody may read
// that no vault is open.
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import App from "./App.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { mockBackend, resetMock } from "./lib/services/mock";

type Vault = { path: string; name: string } | null;

let app: Record<string, unknown>;
let answer: (vault: Vault) => void;
let fail: (e: Error) => void;

const text = () => {
  flushSync();
  return document.body.textContent ?? "";
};

beforeEach(() => {
  localStorage.clear();
  resetMock();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  vi.spyOn(mockBackend, "getCurrentVault").mockReturnValue(
    new Promise<Vault>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    }),
  );
  app = mount(App, { target: document.body });
});
afterEach(() => {
  unmount(app);
  vi.restoreAllMocks();
});

it("says that the notes are being opened, and opens them once the drive answers", async () => {
  expect(text()).toContain("Opening your notes…");
  // Neither in the list nor above it
  expect(text()).not.toMatch(/no vault/i);
  answer({ path: "C:\\Slow\\Notes", name: "Slow notes" });
  await vi.waitFor(() => expect(text()).toContain("Slow notes"));
});

it("says that no vault is open once that is known", async () => {
  answer(null);
  await vi.waitFor(() => expect(text()).toContain("No vault open"));
  expect(text()).not.toContain("Opening your notes…");
});

it("does not go on saying it when the question fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  fail(new Error("no answer"));
  await vi.waitFor(() => expect(text()).toContain("No vault open"));
});

it("keeps the folder that was chosen while the old one did not answer", async () => {
  expect(await vaultStore.openVault("C:\\Other")).toBeNull();
  const chosen = vaultStore.vault?.path;
  expect(chosen).toBeTruthy();
  answer({ path: "C:\\Slow\\Notes", name: "Slow notes" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(vaultStore.vault?.path).toBe(chosen);
  expect(text()).not.toContain("Slow notes");
});
