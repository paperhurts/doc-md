// @vitest-environment jsdom
// "Import from Google Keep…" on desktop (#74): the store and its dialog,
// against the mock backend and the synthetic sample export.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import KeepImportDialog from "./KeepImportDialog.svelte";
import { keepImportStore } from "../stores/keepImport.svelte";
import { vaultStore } from "../stores/vault.svelte";
import { settingsStore } from "../stores/settings.svelte";
import { syncStore } from "../stores/sync.svelte";
import { MOCK_VAULT_PATH, mockBackend, resetMock } from "../services/mock";
import { mockKeep } from "../services/mockKeep";
import { searchIndex } from "../services/search";
import { toAbsolute } from "../services/paths";
import { findEntry } from "../services/vaultTree";

let dialog: Record<string, unknown>;
let target: HTMLElement;

const abs = (rel: string) => toAbsolute(MOCK_VAULT_PATH, rel);
const text = () => (target.textContent ?? "").replace(/\s+/g, " ");
const button = (label: string) =>
  [...target.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(label));
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("element not found");
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  flushSync();
};
const rows = () =>
  Object.fromEntries(
    [...target.querySelectorAll('[data-testid="keep-report"] tr')].map((tr) => {
      const [label, value] = [...tr.querySelectorAll("td")].map((td) => (td.textContent ?? "").trim());
      return [label, value];
    }),
  );

/** Let the page and its promises run until `done` holds. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 400 && !done(); i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
  if (!done()) throw new Error(`timed out waiting for ${what}`);
  flushSync();
}

const phase = () => keepImportStore.phase.kind;

async function toPreview() {
  void keepImportStore.start();
  await until(() => phase() !== "scanning", "the scan");
}

async function importSample() {
  await toPreview();
  click(button("Import"));
  await until(() => phase() === "report", "the report");
}

beforeEach(async () => {
  // Untitled notes are named in local time
  vi.stubEnv("TZ", "UTC");
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  syncStore.resetForTests();
  keepImportStore.resetForTests();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();

  target = document.createElement("div");
  document.body.appendChild(target);
  dialog = mount(KeepImportDialog, { target });
  flushSync();
});

afterEach(async () => {
  await until(() => !keepImportStore.busy, "the import to end");
  await unmount(dialog);
  target.remove();
  vi.unstubAllEnvs();
});

describe("Import from Google Keep", () => {
  it("shows nothing until the command is run", () => {
    expect(target.querySelector('[data-testid="keep-import"]')).toBeNull();
  });

  it("shows what is in the folder before writing anything", async () => {
    await toPreview();

    expect(phase()).toBe("preview");
    expect(text()).toContain("In Takeout/Keep:");
    expect(text()).toContain("27 notes to import into keep/.");
    expect(text()).toContain("4 attachments to copy into attachments/keep/.");
    expect(text()).toContain("1 note in Keep's trash will be skipped.");
    expect(text()).toContain("1 empty note (no title, no text) will be skipped.");
    expect(text()).toContain("Nothing in your vault is replaced");
    expect(button("Import")?.textContent?.trim()).toBe("Import 27 notes");
    expect(mockBackend.allFiles().some((f) => f.path.includes("keep"))).toBe(false);
  });

  it("Cancel leaves the vault as it was", async () => {
    const before = mockBackend.allFiles().length;
    await toPreview();
    click(button("Cancel"));
    await until(() => phase() === "idle", "the dialog to close");

    expect(target.querySelector('[data-testid="keep-import"]')).toBeNull();
    expect(mockBackend.allFiles().length).toBe(before);
  });

  it("imports, reports, and the notes are in the vault with Keep's dates", async () => {
    let changes = 0;
    const unsubscribe = vaultStore.onLocalChange(() => changes++);

    await importSample();
    unsubscribe();

    expect(rows()).toEqual({
      "Notes imported": "27",
      Pictures: "3",
      "Other attachments": "1",
      "Skipped (in Keep's trash)": "1",
      "Skipped (empty)": "1",
      "Not imported": "2",
    });
    expect(text()).toContain("Broken.json: not valid JSON");
    expect(text()).toContain("Lost picture.json: attachment missing from the export");

    // On disk, with the right content
    expect(await mockBackend.readFile(abs("keep/Dinner plans.md"))).toContain("Friday: pasta");
    expect(mockBackend.getBinaryFile(abs("attachments/keep/1890a1b2c3e.dd44ee55ff66.png"))).toBeDefined();

    // The app knows about them: tree, note list, search, and sync was told
    expect(findEntry(vaultStore.tree, abs("keep/Groceries.md"))).toBeDefined();
    expect(searchIndex.search("ramen").some((hit) => hit.path === abs("keep/Dinner plans.md"))).toBe(true);
    expect(changes).toBeGreaterThan(0);

    // Sorted by the note's own time, which is Keep's edit time and not "now"
    const dinner = vaultStore.notes.find((n) => n.path === abs("keep/Dinner plans.md"));
    expect(dinner?.modified).toBe(Date.parse("2023-05-20T09:15:30Z"));
    const imported = vaultStore.notes.filter((n) => n.path.startsWith(abs("keep")));
    expect(imported).toHaveLength(27);
    expect(Math.max(...imported.map((n) => n.modified))).toBe(Date.parse("2024-06-11T08:00:00Z"));
  });

  it("does not replace a note that was already in keep/", async () => {
    await mockBackend.writeFile(abs("keep/Groceries.md"), "my own list\n");
    await vaultStore.refreshFromDisk();

    await importSample();

    expect(await mockBackend.readFile(abs("keep/Groceries.md"))).toBe("my own list\n");
    expect(await mockBackend.readFile(abs("keep/Groceries 2.md"))).toContain("- [ ] Milk");
  });

  it("uses the vault's own spelling of a folder that is already there", async () => {
    // Where capitals do not tell names apart, "keep/x" inside an existing "Keep" is refused as misspelled
    await mockBackend.writeFile(abs("Keep/Mine.md"), "already here\n");
    await mockBackend.writeFile(abs("Media/own.txt"), "x");
    settingsStore.update({ attachmentFolder: "media" });
    await vaultStore.refreshFromDisk();

    await toPreview();
    expect(text()).toContain("27 notes to import into Keep/.");
    expect(text()).toContain("4 attachments to copy into Media/keep/.");
    click(button("Import"));
    await until(() => phase() === "report", "the report");

    expect(await mockBackend.readFile(abs("Keep/Dinner plans.md"))).toContain("Friday: pasta");
    expect(await mockBackend.readFile(abs("Keep/Trip photo.md"))).toContain(
      "![](Media/keep/1890a1b2c3d.aa11bb22cc33.jpg)",
    );
    expect(mockBackend.allFiles().some((f) => f.path.startsWith(abs("keep")))).toBe(false);
    expect(text()).toContain("The notes are in Keep/.");
  });

  it("still shows the report when the vault cannot be refreshed afterwards", async () => {
    const refresh = vi.spyOn(vaultStore, "filesAdded").mockRejectedValue(new Error("list_files failed"));
    try {
      await importSample();
      expect(rows()).toMatchObject({ "Notes imported": "27" });
      expect(text()).toContain("could not refresh");
    } finally {
      refresh.mockRestore();
    }
  });

  it("a second import adds nothing", async () => {
    await importSample();
    click(button("Done"));
    await until(() => phase() === "idle", "the dialog to close");
    const before = mockBackend.allFiles().length;

    await importSample();

    expect(rows()).toMatchObject({ "Notes imported": "0", "Already in the vault": "27", Pictures: "0" });
    expect(mockBackend.allFiles().length).toBe(before);
  });

  it("puts attachments in the attachment folder from Settings", async () => {
    settingsStore.update({ attachmentFolder: "files/media" });
    await toPreview();
    expect(text()).toContain("4 attachments to copy into files/media/keep/.");
    click(button("Import"));
    await until(() => phase() === "report", "the report");

    expect(mockBackend.getBinaryFile(abs("files/media/keep/1890a1b2c3e.dd44ee55ff66.png"))).toBeDefined();
    expect(await mockBackend.readFile(abs("keep/Trip photo.md"))).toContain(
      "![](files/media/keep/1890a1b2c3d.aa11bb22cc33.jpg)",
    );
  });

  it("copies the report as text", async () => {
    let clipboard = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void (clipboard = value) },
    });
    await importSample();

    click(button("Copy report"));
    await until(() => button("Copied") !== undefined, "the button to say Copied");

    expect(clipboard).toContain("Notes imported: 27");
    expect(clipboard).toContain("- Broken.json: not valid JSON");
    expect(clipboard).not.toContain("pasta");
  });

  it("closing the folder dialog without choosing does nothing", async () => {
    mockKeep.setNextPick(null);
    void keepImportStore.start();
    await until(() => phase() === "idle", "the cancelled dialog");
    expect(target.querySelector('[data-testid="keep-import"]')).toBeNull();
  });

  it("says so when the folder has no notes, and offers to choose again", async () => {
    mockKeep.setNextPick(new Map([["holiday.jpg", new Uint8Array([1, 2, 3])]]));
    await toPreview();

    expect(phase()).toBe("empty");
    expect(text()).toContain("No Keep notes were found in Takeout/Keep.");

    click(button("Choose another folder"));
    await until(() => phase() === "preview", "the second scan");
    expect(text()).toContain("27 notes to import");
  });

  it("offers nothing to import when every file is unreadable or in the trash", async () => {
    mockKeep.setNextPick(new Map([["Gone.json", '{"title": "Gone", "isTrashed": true}']]));
    await toPreview();
    expect(phase()).toBe("preview");
    expect(text()).toContain("0 notes to import");
    expect(button("Import")?.disabled).toBe(true);
  });

  it("needs an open vault", async () => {
    vaultStore.vault = null;
    await toPreview();
    expect(phase()).toBe("error");
    expect(text()).toContain("Open a vault first");
    click(button("Close"));
    await until(() => phase() === "idle", "the dialog to close");
  });

  it("Stop ends the run after the current note, and what was imported stays", async () => {
    await toPreview();
    click(button("Import"));
    await until(() => phase() === "importing", "the import to start");
    click(button("Stop"));
    await until(() => phase() === "report", "the report");

    const report = keepImportStore.phase.kind === "report" ? keepImportStore.phase.report : null;
    expect(report?.stopped).toBe("stopped");
    expect(report && report.imported + report.remaining).toBe(27);
    expect(text()).toContain("Run the import again to bring in the rest");
  });

  it("Escape closes the report but not a running import", async () => {
    await toPreview();
    click(button("Import"));
    await until(() => phase() === "importing", "the import to start");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(phase()).toBe("importing");

    await until(() => phase() === "report", "the report");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => phase() === "idle", "the dialog to close");
  });

  it("forgets the export folder once the import is over", async () => {
    await importSample();
    await expect(mockKeep.read("Dinner plans.json")).rejects.toThrow("No export folder is chosen");
  });
});
