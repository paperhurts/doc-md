// @vitest-environment jsdom
// Settings → Sync on the phone (#21), against the mock backend: the connect
// form, the first-connect preview, the connected screen, and disconnect.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import MobileSync from "./MobileSync.svelte";
import { syncStore } from "../stores/sync.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { mockBackend, resetMock } from "../services/mock";
import { MOCK_ASLEEP, mockKeychain, mockSync } from "../services/mockSync";

const TOKEN = "github_pat_TESTONLY_not_a_real_token_1234567890";

let screen: Record<string, unknown>;
let target: HTMLElement;
let closed = 0;
let opened = 0;

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
  await syncStore.idle();
  flushSync();
}

const q = <T extends Element = HTMLElement>(selector: string) => target.querySelector<T>(selector);
const text = () => (target.textContent ?? "").replace(/\s+/g, " ");
const button = (label: string) =>
  [...target.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(label));
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("element not found");
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};
function type(selector: string, value: string) {
  const input = q<HTMLInputElement>(selector);
  if (!input) throw new Error(`${selector} not found`);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}
async function submit() {
  q("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
}

syncStore.start();

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  syncStore.resetForTests();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  await syncStore.idle();
  window.history.replaceState(null, "", "/?mobile=1");

  closed = 0;
  opened = 0;
  target = document.createElement("div");
  document.body.appendChild(target);
  screen = mount(MobileSync, {
    target,
    props: { onclose: () => closed++, onopennote: () => opened++ },
  });
  await settle();
});

afterEach(async () => {
  await syncStore.idle();
  await unmount(screen);
  target.remove();
  window.history.replaceState(null, "", "/");
});

describe("not connected", () => {
  it("asks for a repository and a token, and cannot connect without both", () => {
    expect(q("#sync-repo")).not.toBeNull();
    expect(q<HTMLInputElement>("#sync-token")?.type).toBe("password");
    expect(button("Connect")?.disabled).toBe(true);

    type("#sync-repo", "sid/notes");
    expect(button("Connect")?.disabled).toBe(true);
    type("#sync-token", TOKEN);
    expect(button("Connect")?.disabled).toBe(false);
  });

  it("explains a refused token", async () => {
    type("#sync-repo", "sid/notes");
    type("#sync-token", "rejected-token-0000");
    await submit();
    expect(q('[role="alert"]')?.textContent).toContain("GitHub did not accept that token.");
    expect(q("#sync-repo")).not.toBeNull();
  });

  it("keeps the form up while the preview is worked out; the connected screen does not flash by (#180)", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const scan = mockSync.scan.bind(mockSync);
    const spy = vi.spyOn(mockSync, "scan").mockImplementationOnce(() => held.then(scan));
    type("#sync-repo", "sid/notes");
    type("#sync-token", TOKEN);
    await submit();
    expect(spy).toHaveBeenCalled();

    expect(button("Sync now")).toBeUndefined();
    expect(q("#sync-repo")).not.toBeNull();
    expect(button("Checking…")?.disabled).toBe(true);

    release();
    await settle();
    expect(button("Combine and sync")).toBeDefined();
    spy.mockRestore();
  });

  it("Back closes the screen", () => {
    click(q('[aria-label="Back to settings"]'));
    expect(closed).toBe(1);
  });
});

describe("connecting", () => {
  beforeEach(async () => {
    type("#sync-repo", "sid/notes");
    type("#sync-token", TOKEN);
    await submit();
  });

  it("shows what will happen before anything is synced, and holds no token", () => {
    const preview = q('[data-testid="sync-preview"]');
    expect(preview).not.toBeNull();
    expect(text()).toContain("Connect to sid/notes");
    expect(text()).toContain("only in the repository: downloaded");
    expect(text()).toContain("both versions are kept");
    expect(text()).toContain("Nothing is deleted or overwritten.");
    expect(button("Combine and sync")).toBeDefined();
    // The token is nowhere in the page any more
    expect(target.innerHTML).not.toContain(TOKEN);
    expect([...target.querySelectorAll("input")].some((i) => i.value.includes("TESTONLY"))).toBe(false);
    // Nothing was written to the repository
    expect(mockSync.github.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("Cancel goes back to the form, disconnected", async () => {
    click(button("Cancel"));
    await settle();
    expect(q("#sync-repo")).not.toBeNull();
    expect(q<HTMLInputElement>("#sync-token")?.value).toBe("");
    expect(syncStore.status.connected).toBe(false);
  });

  it("after the go-ahead shows status, Sync now and the conflict copy", async () => {
    click(button("Combine and sync"));
    await settle();

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
    expect(text()).toContain("sid/notes");
    expect(button("Sync now")).toBeDefined();
    expect(text()).toContain("Edited on two devices");
    const copy = button("Groceries (conflict from");
    expect(copy).toBeDefined();

    click(copy);
    await settle();
    expect(opened).toBe(1);
    expect(vaultStore.activeFile?.name).toMatch(/^Groceries \(conflict from .*\)\.md$/);
  });

  it("Disconnect asks first, then goes back to the form", async () => {
    click(button("Combine and sync"));
    await settle();

    click(button("Disconnect"));
    await settle();
    expect(dialogStore.current?.kind).toBe("confirm");
    expect(dialogStore.current?.title).toContain("Your notes stay here");
    dialogStore.submit();
    await settle();

    expect(q("#sync-repo")).not.toBeNull();
    expect(syncStore.status.connected).toBe(false);
  });

  it("the device name is used for the next sync", async () => {
    click(button("Combine and sync"));
    await settle();
    const name = q<HTMLInputElement>('[aria-label="Name of this phone"]')!;
    name.value = "Sid's iPhone";
    name.dispatchEvent(new Event("change", { bubbles: true }));
    expect(settingsStore.settings.syncDeviceName).toBe("Sid's iPhone");
    expect(syncStore.deviceName()).toBe("Sid's iPhone");
  });
});

// #158, on the phone: its keychain is closed until the phone has been
// unlocked once after a restart, and a read can fail for other reasons too.
describe("a keychain that cannot be read (#158)", () => {
  /** Connected and synced; then the app is started again and cannot read its keychain. */
  async function restartedWith(keychain: () => void) {
    type("#sync-repo", "sid/notes");
    type("#sync-token", TOKEN);
    await submit();
    click(button("Combine and sync"));
    await settle();
    keychain();
    syncStore.resetForTests();
    await vaultStore.init();
    await settle();
  }

  it("says why and offers Try again, and nowhere to type the token", async () => {
    await restartedWith(() => mockKeychain.fails(MOCK_ASLEEP, 1));

    expect(q('[data-testid="sync-unread"]')).not.toBeNull();
    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Keychain could not be read");
    expect(text()).toContain(MOCK_ASLEEP);
    expect(text()).toContain("This phone has synced before");
    expect(text()).toContain("nothing to set up again");
    expect(text()).toContain("asks again by itself when you come back to the app");
    expect(q("#sync-repo")).toBeNull();
    expect(q("#sync-token")).toBeNull();
    expect(q("form")).toBeNull();
    expect(button("Connect")).toBeUndefined();

    click(button("Try again"));
    await settle();

    expect(q('[data-testid="sync-unread"]')).toBeNull();
    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
    expect(text()).toContain("sid/notes");
  });

  let opened: { label?: string | null; keychain: boolean; tryAgain?: boolean } | null = null;
  it("while the vault is still being opened it says that, and does not speak of the keychain", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const list = mockBackend.listFiles.bind(mockBackend);
    await restartedWith(() => {
      vi.spyOn(mockBackend, "listFiles").mockImplementationOnce((path) => held.then(() => list(path)));
      // Once it can be asked, it has nothing to say for itself
      setTimeout(() => {
        opened = {
          label: q('[data-testid="sync-status"]')?.textContent,
          keychain: text().includes("keychain"),
          tryAgain: button("Try again")?.disabled,
        };
        release();
      }, 20);
    });
    expect(opened).toEqual({ label: "Opening your notes…", keychain: false, tryAgain: true });
    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
  });

  it("while the keychain has not answered it says so, and carries on once it has", async () => {
    await restartedWith(() => mockKeychain.waits());

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Waiting for the keychain");
    expect(q("#sync-token")).toBeNull();

    mockKeychain.answers();
    await settle();

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
  });
});

describe("a token that could not be removed (#187)", () => {
  const LOCKED = "Could not remove the token from the keychain: it is locked";

  it("is said above the form, also when the keychain cannot be read, until it is gone", async () => {
    type("#sync-repo", "sid/notes");
    type("#sync-token", TOKEN);
    await submit();
    click(button("Combine and sync"));
    await settle();
    vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
      return mockSync.leaveToken(vault, LOCKED);
    });
    mockKeychain.fails(LOCKED);
    await syncStore.disconnect();
    await settle();

    expect(text()).toContain("Nothing syncs any more, but the token is still on this phone.");
    expect(text()).toContain(LOCKED);
    // Not the keychain's own screen, which says that nothing was changed
    expect(q('[data-testid="sync-unread"]')).toBeNull();
    expect(q("#sync-token")).not.toBeNull();

    click(button("Remove token"));
    await settle();
    expect(q('[data-testid="sync-token-left"]')).toBeNull();
    mockKeychain.answers();
    expect((await mockSync.status()).connected).toBe(false);
  });
});
