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

  // On a computer the folder may be that of a drive which is not connected. Brought back into
  // that one, the files on the drive would be an older copy by the time it is there again (#293)
  it("Bring them back: a computer asks once more, a phone need not; the status line has the focus then", async () => {
    const before = here().length;
    const target = render(screen, props);
    await lose();
    press(target, "Bring them back");
    await settle();
    if (place === "computer") {
      expect(dialogStore.current).toMatchObject({ kind: "confirm", careful: true, ok: "Bring back" });
      expect(here()).toEqual([]);
      dialogStore.submit("");
      await settle();
    }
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

  it("lists the files that differ here by themselves: GitHub has them", async () => {
    const target = render(screen, props);
    await lose(["Ideas.md", "Tax.md"]);
    const lists = [...card(target)!.querySelectorAll(".names")].map(textOf);
    expect(lists.slice(1)).toEqual([
      `Only ${place === "phone" ? "on this phone" : "in this folder"}Tax.md`.replace("phoneT", "phone T").replace("folderT", "folder T"),
      "Different here than on GitHub Ideas.md",
    ]);
  });

  it("while an answer is carried out, it does not ask for one", async () => {
    const target = render(screen, props);
    await lose();
    syncStore.answering = "restore";
    flushSync();
    const words = textOf(card(target));
    expect(words).toContain("files are missing");
    expect(words).not.toContain("Until you choose");
    expect(words).not.toContain("choose nothing");
    syncStore.answering = null;
  });

  it("the files are back by themselves: who was on the card is not left without the keyboard focus", async () => {
    const files = mockBackend.allFiles().filter(({ path }) => path.endsWith(".md"));
    const pictures = here().filter((path) => !path.endsWith(".md"));
    for (const path of pictures) await mockBackend.deleteFile(path);
    await syncStore.request();
    await settle();
    const target = render(screen, props);
    await lose();
    press(target, "Delete them everywhere");
    await settle();
    dialogStore.cancel();
    await settle();
    card(target)!.querySelector("button")!.focus();
    for (const { path, bytes } of files) await mockBackend.writeFile(path, new TextDecoder().decode(bytes));
    await syncStore.request();
    await settle();
    expect(card(target)).toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
  });

  it("nor if that was while it asked once more", async () => {
    render(DialogHost);
    const target = render(screen, props);
    await lose();
    press(target, "Delete them everywhere");
    await settle();
    syncStore.question = null;
    await settle();
    dialogStore.cancel();
    await settle();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
  });

  it("nor if only the button goes, because GitHub has none of the missing files any more", async () => {
    const target = render(screen, props);
    await lose(["Tax.md"]);
    [...card(target)!.querySelectorAll("button")].find((button) => textOf(button) === "Delete them everywhere")!.focus();
    mockSync.github.commitFiles(Object.fromEntries(inRepo().map((path) => [path, null])), "Sync from another device");
    await syncStore.request();
    await settle();
    expect(syncStore.question).toMatchObject({ missing: [], onlyHere: ["Tax.md"] });
    expect(card(target)).not.toBeNull();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
  });

  it("a message was waiting behind the question: it has the focus first, and the status line after it", async () => {
    render(DialogHost);
    const target = render(screen, props);
    await lose(["Tax.md"]);
    press(target, "Bring them back");
    await settle();
    void dialogStore.alert("Plan.md could not be saved: the disk is full.");
    dialogStore.submit("");
    await settle();
    expect(dialogStore.current?.kind).toBe("alert");
    expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
    dialogStore.submit("");
    await settle();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
  });

  it("another device has renamed what is missing: one answer, and it asks once more", async () => {
    const target = render(screen, props);
    syncStore.question = { missing: [], of: 1, stay: 0, had: 1, intact: 0, onlyHere: ["Diary.md"], changed: ["README.md"] };
    flushSync();
    const buttons = [...card(target)!.querySelectorAll("button")].map(textOf);
    expect(buttons).toEqual([`Sync this ${place === "phone" ? "phone" : "folder"}`]);
    press(target, buttons[0]);
    await settle();
    expect(dialogStore.current?.title).toContain("upload 2 files");
    dialogStore.cancel();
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
  expect(textOf(notice())).toContain("Files are missing here. Nothing syncs until you choose what to do.");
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

describe.each(SCREENS)("on the %s's Sync screen, what no test guarded before (#188)", (place, screen, props) => {
  it("a pass found more while it asked once more: the yes is for what was shown, so it asks again", async () => {
    const files = inRepo();
    const all = here();
    const target = render(screen, props);
    for (const path of all.slice(0, Math.ceil(all.length / 2))) await mockBackend.deleteFile(path);
    await syncStore.request();
    await settle();
    press(target, "Delete them everywhere");
    await settle();
    await lose();
    dialogStore.submit("");
    await settle();
    expect(inRepo()).toEqual(files);
    expect(syncStore.question?.missing).toHaveLength(all.length);
  });

  it("another vault was opened while it asked once more, and that one asks as well: nothing is deleted", async () => {
    const files = inRepo();
    const target = render(screen, props);
    await lose();
    press(target, "Delete them everywhere");
    await settle();
    syncStore.status = { ...syncStore.status, vaultId: "another vault" };
    dialogStore.submit("");
    await settle();
    expect(inRepo()).toEqual(files);
  });

  it("Cancel: the focus stays on the button", async () => {
    render(DialogHost);
    const target = render(screen, props);
    await lose();
    const button = press(target, "Delete them everywhere");
    await settle();
    dialogStore.cancel();
    await settle();
    expect(document.activeElement).toBe(button);
  });

  it("after the answer, a dialog about something else gives the focus back to where it was", async () => {
    render(DialogHost);
    const target = render(screen, props);
    await lose(["Tax.md"]);
    press(target, "Bring them back");
    await settle();
    dialogStore.submit("");
    await settle();
    expect(document.activeElement).toBe(target.querySelector('[data-testid="sync-status"]'));
    const other = press(target, "Sync now");
    await settle();
    void dialogStore.alert("Plan.md could not be saved: the disk is full.");
    await settle();
    dialogStore.submit("");
    await settle();
    expect(document.activeElement).toBe(other);
  });

  it("only the other button goes: who was on this one stays there", async () => {
    const target = render(screen, props);
    await lose(["Tax.md"]);
    const button = [...card(target)!.querySelectorAll("button")].find((b) => textOf(b) === "Bring them back")!;
    button.focus();
    mockSync.github.commitFiles(Object.fromEntries(inRepo().map((path) => [path, null])), "Sync from another device");
    await syncStore.request();
    await settle();
    expect(card(target)!.querySelectorAll("button")).toHaveLength(1);
    expect(document.activeElement).toBe(button);
  });

  it("five missing files are all named, and there are no more", async () => {
    const target = render(screen, props);
    const missing = Array.from({ length: 5 }, (_, i) => `Note ${i + 1}.md`);
    syncStore.question = { missing, of: 10, stay: 0, had: 10, intact: 5, onlyHere: [], changed: [] };
    flushSync();
    expect([...card(target)!.querySelectorAll(".names li")].map(textOf)).toEqual(missing);
  });

  it("while an answer is carried out, no button can be pressed", async () => {
    const target = render(screen, props);
    await lose();
    syncStore.answering = "restore";
    flushSync();
    expect([...card(target)!.querySelectorAll("button")].map((button) => button.disabled)).toEqual([true, true]);
    syncStore.answering = null;
  });
});

it("the notice does not ask for an answer while one is carried out", async () => {
  const target = render(SyncNotice, { onshow: () => {} });
  await lose();
  syncStore.answering = "restore";
  flushSync();
  expect(target.querySelector('[data-testid="sync-question-notice"]')).toBeNull();
  syncStore.answering = null;
});

it("the phone's menu leads to the question also while a pass looks again", async () => {
  const nothing = () => {};
  const target = render(Drawer, {
    open: true, filter: { kind: "notes" }, labels: [], folders: [],
    onfilter: nothing, ondeleted: nothing, onsettings: nothing, onclose: nothing, onsync: nothing,
  });
  await lose();
  syncStore.syncing = true;
  flushSync();
  expect(target.querySelector<HTMLButtonElement>(".drawer-sync")!.disabled).toBe(false);
  syncStore.syncing = false;
});
