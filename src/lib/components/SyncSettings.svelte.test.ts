// @vitest-environment jsdom
// Settings → Sync on desktop (#21), against the mock backend.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import SyncSettings from "./SyncSettings.svelte";
import SyncNotice from "./SyncNotice.svelte";
import { syncStore } from "../stores/sync.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { mockBackend, resetMock } from "../services/mock";
import { MOCK_ASLEEP, MOCK_DENIED, mockKeychain, mockSync } from "../services/mockSync";

const TOKEN = "github_pat_TESTONLY_not_a_real_token_1234567890";

let section: Record<string, unknown>;
let target: HTMLElement;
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
  const input = q<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}
async function connect(token = TOKEN) {
  type("#sync-repo", "sid/notes");
  type("#sync-token", token);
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

  opened = 0;
  target = document.createElement("div");
  document.body.appendChild(target);
  section = mount(SyncSettings, { target, props: { onopennote: () => opened++ } });
  await settle();
});

afterEach(async () => {
  await syncStore.idle();
  await unmount(section);
  target.remove();
});

describe("Settings → Sync (desktop)", () => {
  it("starts with the connect form", () => {
    expect(q("#sync-repo")).not.toBeNull();
    expect(q<HTMLInputElement>("#sync-token")?.type).toBe("password");
    expect(button("Connect")?.disabled).toBe(true);
    expect(text()).toContain("kept in this computer's keychain");
  });

  it("shows the preview for this computer and empties the token field", async () => {
    await connect();
    expect(q('[data-testid="sync-preview"]')).not.toBeNull();
    expect(text()).toContain("This computer has");
    expect(text()).toContain("Nothing is deleted or overwritten.");
    expect(target.innerHTML).not.toContain(TOKEN);
  });

  it("keeps the form up while the preview is worked out; the connected screen does not flash by (#180)", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const scan = mockSync.scan.bind(mockSync);
    const spy = vi.spyOn(mockSync, "scan").mockImplementationOnce(() => held.then(scan));
    await connect();
    expect(spy).toHaveBeenCalled();

    expect(q("#sync-device")).toBeNull();
    expect(button("Sync now")).toBeUndefined();
    expect(q("#sync-repo")).not.toBeNull();
    expect(button("Checking…")?.disabled).toBe(true);

    release();
    await settle();
    expect(button("Combine and sync")).toBeDefined();
    spy.mockRestore();
  });

  it("warns about a token that is not fine-grained", async () => {
    await connect("ghp_classicclassicclassicclassic00");
    expect(text()).toContain("not a fine-grained token");
  });

  it("connected: status, Sync now, conflict copies, disconnect", async () => {
    await connect();
    click(button("Combine and sync"));
    await settle();

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
    expect(button("Sync now")?.disabled).toBe(false);
    const copy = button("Groceries (conflict from");
    expect(copy).toBeDefined();
    click(copy);
    await settle();
    expect(opened).toBe(1);
    expect(vaultStore.activeFile?.name).toMatch(/^Groceries \(conflict from .*\)\.md$/);

    click(button("Disconnect"));
    await settle();
    expect(dialogStore.current?.title).toContain("removed from this computer");
    dialogStore.submit();
    await settle();
    expect(q("#sync-repo")).not.toBeNull();
  });

  it("shows why a connect attempt failed", async () => {
    type("#sync-repo", "public/notes");
    type("#sync-token", TOKEN);
    q("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(q('[role="alert"]')?.textContent).toContain("public repository");
  });
});

// #158: the Mac was asleep when the app started, the keychain could not be
// read, and this screen showed the empty Connect form with a red line above
// it. The natural reading was "enter everything again".
describe("a keychain that cannot be read (#158)", () => {
  /** Connected and synced; then the app is started again and cannot read its keychain. */
  async function restartedWith(keychain: () => void) {
    await connect();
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
    // It has synced here before, so the screen may say what that means
    expect(text()).toContain("has synced before, so its connection should still be saved");
    expect(text()).toContain("nothing to set up again");
    expect(text()).toContain("asks again by itself when you come back to this window");
    expect(q("#sync-repo")).toBeNull();
    expect(q("#sync-token")).toBeNull();
    expect(q("form")).toBeNull();
    expect(button("Connect")).toBeUndefined();
    expect(button("Disconnect")).toBeUndefined();

    click(button("Try again"));
    await settle();

    expect(q('[data-testid="sync-unread"]')).toBeNull();
    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
    expect(text()).toContain("sid/notes");
    expect(button("Sync now")).toBeDefined();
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

  it("while the keychain's prompt is open it says so, and carries on once it is answered", async () => {
    await restartedWith(() => mockKeychain.waits());

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Waiting for the keychain");
    expect(text()).toContain("answer that prompt");
    expect(text()).toContain("carries on by itself as soon as the keychain answers");
    expect(q("#sync-token")).toBeNull();
    expect(button("Try again")).toBeDefined();

    mockKeychain.answers();
    await settle();

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
  });

  it("after a no to the prompt it says that it will not ask again by itself", async () => {
    await restartedWith(() => mockKeychain.refuses(MOCK_DENIED, 1));

    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Keychain could not be read");
    expect(text()).toContain("its permission prompt was denied");
    expect(text()).toContain("does not ask the keychain again by itself: press Try again");
    expect(q("#sync-token")).toBeNull();

    click(button("Try again"));
    await settle();
    expect(q('[data-testid="sync-status"]')?.textContent).toBe("Synced just now");
  });

  it("a vault that never synced is not told that a connection is saved", async () => {
    // A system with no keychain to open says "unread" about every vault
    mockKeychain.fails("Could not open the system keychain: no Secret Service is running");
    syncStore.resetForTests();
    await vaultStore.init();
    await settle();

    expect(q('[data-testid="sync-unread"]')).not.toBeNull();
    expect(text()).toContain("no Secret Service is running");
    expect(text()).toContain("cannot tell whether this vault is connected until the keychain can be read");
    expect(text()).not.toContain("still be saved");
    // Still no form: connecting could not store its token either
    expect(q("#sync-token")).toBeNull();
  });
});

describe("a token that could not be removed (#187)", () => {
  const LOCKED = "Could not remove the token from the keychain: it is locked";

  it("is said above the form, also when the keychain cannot be read, until it is gone", async () => {
    await connect();
    click(button("Combine and sync"));
    await settle();
    vi.spyOn(mockSync, "disconnect").mockImplementationOnce(async (vault) => {
      return mockSync.leaveToken(vault, LOCKED);
    });
    mockKeychain.fails(LOCKED);
    await syncStore.disconnect();
    await settle();

    expect(text()).toContain("Nothing syncs any more, but the token is still on this computer.");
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

describe("the conflict notice", () => {
  it("appears after a sync that kept two versions, and Show leads on", async () => {
    let shown = 0;
    const noticeTarget = document.createElement("div");
    document.body.appendChild(noticeTarget);
    const notice = mount(SyncNotice, { target: noticeTarget, props: { onshow: () => shown++ } });
    await settle();
    expect(noticeTarget.textContent?.trim()).toBe("");

    await connect();
    click(button("Combine and sync"));
    await settle();

    expect(noticeTarget.textContent).toContain("“Groceries” was different here and on GitHub. Both versions were kept.");
    const show = [...noticeTarget.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Show");
    click(show);
    await settle();
    expect(shown).toBe(1);
    expect(noticeTarget.textContent?.trim()).toBe("");

    await unmount(notice);
    noticeTarget.remove();
  });
});
