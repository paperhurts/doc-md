// @vitest-environment jsdom
// Settings → Sync on desktop (#21), against the mock backend.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import SyncSettings from "./SyncSettings.svelte";
import SyncNotice from "./SyncNotice.svelte";
import { syncStore } from "../stores/sync.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { resetMock } from "../services/mock";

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

    expect(noticeTarget.textContent).toContain("“Groceries” was edited on two devices. Both versions were kept.");
    const show = [...noticeTarget.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Show");
    click(show);
    await settle();
    expect(shown).toBe(1);
    expect(noticeTarget.textContent?.trim()).toBe("");

    await unmount(notice);
    noticeTarget.remove();
  });
});
