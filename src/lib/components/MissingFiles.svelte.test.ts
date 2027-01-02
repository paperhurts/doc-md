// @vitest-environment jsdom
// The question about missing files (#188) on both Sync screens, in the notice,
// and in the phone's menu: what is asked, what is asked once more, and that
// nothing happens without a yes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, unmount, flushSync, tick, type Component } from "svelte";
import SyncSettings from "./SyncSettings.svelte";
import SyncNotice from "./SyncNotice.svelte";
import SettingsPanel from "./SettingsPanel.svelte";
import DialogHost from "./DialogHost.svelte";
import MobileSync from "../mobile/MobileSync.svelte";
import Drawer from "../mobile/Drawer.svelte";
import { syncStore } from "../stores/sync.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { dialogStore } from "../stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";

let mounted: { app: Record<string, unknown>; target: HTMLElement }[] = [];

function render(component: Component<any>, props: Record<string, unknown> = {}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  mounted.push({ app: mount(component, { target, props }), target });
  flushSync();
  return target;
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
  await syncStore.idle();
  flushSync();
}

const card = (target: HTMLElement) => target.querySelector<HTMLElement>('[data-testid="sync-missing"]');
const textOf = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
function press(target: HTMLElement, label: string) {
  const button = [...target.querySelectorAll("button")].find((b) => textOf(b) === label);
  if (!button) throw new Error(`no button "${label}"`);
  button.focus();
  button.click();
  flushSync();
  return button;
}

const here = () => mockBackend.allFiles().map(({ path }) => path);
const inRepo = () => mockSync.github.paths().filter((path) => path !== ".gitattributes");

/** All files go, and `left` is there instead. */
async function lose(left: string[] = []) {
  for (const path of here()) await mockBackend.deleteFile(path);
  for (const name of left) await mockBackend.writeFile(`${MOCK_VAULT_PATH}\\${name}`, `${name}\n`);
  await syncStore.request();
  await settle();
}

const SCREENS = [
  ["computer", SyncSettings, { onopennote: () => {} }],
  ["phone", MobileSync, { onclose: () => {}, onopennote: () => {} }],
] as const;

syncStore.start();

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  syncStore.resetForTests();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  await syncStore.idle();
  await syncStore.connect("sid/notes", "github_pat_TESTONLY_not_a_real_token_1234567890");
  await syncStore.confirmConnect();
  await syncStore.idle();
});

afterEach(async () => {
  if (dialogStore.current) dialogStore.cancel();
  await syncStore.idle();
  for (const { app, target } of mounted) {
    await unmount(app);
    target.remove();
  }
  mounted = [];
  vi.restoreAllMocks();
});

describe.each(SCREENS)("on the %s's Sync screen", (place, screen, props) => {
  it("is not there while nothing is missing", () => {
    expect(card(render(screen, props))).toBeNull();
  });

  it("says what is missing, and what each answer does", async () => {
    const count = here().length;
    const target = render(screen, props);
    await lose();
    const words = textOf(card(target));
    expect(words).toContain(`All ${count} files are missing from this ${place === "phone" ? "phone" : "folder"}`);
    expect(words).toContain(`nothing syncs on this ${place}`);
    expect(words).toContain(`and ${count - 5} more`);
    expect(words.includes(MOCK_VAULT_PATH)).toBe(place === "computer");
    expect(words).not.toContain("Only in this folder");
    // What a button does is read out with it
    for (const button of card(target)!.querySelectorAll("button")) {
      const note = document.getElementById(button.getAttribute("aria-describedby")!);
      expect(textOf(note)).not.toBe("");
    }
  });

  it("Bring them back: at once, when nothing else is in the folder; the status line has the focus then", async () => {
    const before = here().length;
    const target = render(screen, props);
    await lose();
    press(target, "Bring them back");
    await settle();
    expect(dialogStore.current).toBeNull();
    expect(here()).toHaveLength(before);
    expect(card(target)).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
  });

  it("Bring them back: asks first when files of this folder would go to GitHub", async () => {
    const files = inRepo();
    const target = render(screen, props);
    await lose(["Tax.md"]);
    expect(textOf(card(target))).toContain("Tax.md");
    expect(textOf(card(target))).toContain("1 file here that GitHub does not have is uploaded");

    press(target, "Bring them back");
    await settle();
    expect(dialogStore.current).toMatchObject({ kind: "confirm", careful: true, ok: "Bring back and upload" });
    expect(dialogStore.current?.title).toContain("upload 1 file");
    dialogStore.cancel();
    await settle();
    expect(inRepo()).toEqual(files);
    expect(here()).toHaveLength(1);
    expect(card(target)).not.toBeNull();
  });

  it("Delete them everywhere: always asks once more", async () => {
    const files = inRepo();
    const target = render(screen, props);
    await lose();
    press(target, "Delete them everywhere");
    await settle();
    expect(dialogStore.current).toMatchObject({ careful: true, ok: `Delete ${files.length} files` });
    dialogStore.cancel();
    await settle();
    expect(inRepo()).toEqual(files);

    press(target, "Delete them everywhere");
    await settle();
    dialogStore.submit("");
    await settle();
    expect(inRepo()).toEqual([]);
    expect(card(target)).toBeNull();
  });

  it("the vault was disconnected while it asked once more: nothing is deleted", async () => {
    const files = inRepo();
    const target = render(screen, props);
    await lose();
    press(target, "Delete them everywhere");
    await settle();
    await syncStore.disconnect();
    dialogStore.submit("");
    await settle();
    expect(inRepo()).toEqual(files);
    expect(syncStore.answering).toBeNull();
  });

  it("says why an answer was not carried out", async () => {
    const target = render(screen, props);
    await lose();
    syncStore.answerProblem = "That could not be finished.";
    flushSync();
    expect(textOf(card(target)!.querySelector('[role="alert"].problem'))).toBe("That could not be finished.");
  });
});

it("the focus goes to the status line also after the dialog that asked", async () => {
  render(DialogHost);
  const target = render(SyncSettings, { onopennote: () => {} });
  await lose(["Tax.md"]);
  press(target, "Bring them back");
  await settle();
  dialogStore.submit("");
  await settle();
  expect(card(target)).toBeNull();
  expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
});

it("the notice stays for as long as the question does, and leads to it", async () => {
  const onshow = vi.fn();
  const target = render(SyncNotice, { onshow });
  const notice = () => target.querySelector<HTMLElement>('[data-testid="sync-question-notice"]');
  syncStore.dismissNotice();
  await settle();
  expect(notice()).toBeNull();
  await lose();
  expect(textOf(notice())).toContain("Nothing syncs until you choose what to do.");
  press(target, "Show");
  expect(onshow).toHaveBeenCalledOnce();
  expect(notice()).not.toBeNull();
  expect(notice()!.querySelector('[aria-label="Dismiss"]')).toBeNull();

  await syncStore.answerMissing("restore", syncStore.question!);
  await settle();
  expect(notice()).toBeNull();
});

it("the phone's menu leads to the question instead of syncing", async () => {
  const onsync = vi.fn();
  const nothing = () => {};
  const target = render(Drawer, {
    open: true, filter: { kind: "notes" }, labels: [], folders: [],
    onfilter: nothing, ondeleted: nothing, onsettings: nothing, onclose: nothing, onsync,
  });
  const row = () => target.querySelector<HTMLButtonElement>(".drawer-sync")!;
  const sync = vi.spyOn(syncStore, "syncNow").mockResolvedValue();
  row().click();
  expect(sync).toHaveBeenCalledOnce();
  await lose();
  expect(textOf(row())).toBe("Sync Sync needs an answer");
  row().click();
  expect(sync).toHaveBeenCalledOnce();
  expect(onsync).toHaveBeenCalledOnce();
});

it("Settings opens where the question is, when it is opened for it", () => {
  const shown: string[] = [];
  const scroll = (Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    shown.push(textOf(this.querySelector("h3")));
  }));
  render(SettingsPanel, { open: true, onclose: () => {} });
  expect(scroll).not.toHaveBeenCalled();
  render(SettingsPanel, { open: true, startOnSync: true, onclose: () => {} });
  expect(shown).toEqual(["Sync"]);
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});
