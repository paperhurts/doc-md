import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { vaultStore } from "./vault.svelte";
import { emitMockEvent, mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { linkIndex } from "../services/indexer";
import { collectNotes } from "../services/vaultTree";
import { readFile } from "../services/tauri";

beforeEach(async () => {
  resetMock();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init(); // demo vault
});

describe("createNote", () => {
  it("creates at the vault root by default", async () => {
    await vaultStore.createNote("Root Note");
    const path = `${MOCK_VAULT_PATH}\\Root Note.md`;
    expect(vaultStore.activeFilePath).toBe(path);
    expect(await readFile(path)).toContain("Root Note");
  });

  it("creates inside the given subfolder", async () => {
    const folder = `${MOCK_VAULT_PATH}\\daily`;
    await vaultStore.createNote("Sub Note", undefined, folder);
    const path = `${folder}\\Sub Note.md`;
    expect(vaultStore.activeFilePath).toBe(path);
    expect(await readFile(path)).toContain("Sub Note");
  });
});

describe("opening a vault while another one is still being opened (#189)", () => {
  const OTHER = "C:\\other-vault";
  const listed = () => collectNotes(vaultStore.tree).map((note) => note.path);

  beforeEach(() => mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n"));
  afterEach(() => vi.restoreAllMocks());

  /** Open the other vault and hold back the given step; then open the demo vault again. */
  async function overtaken(step: "listFiles" | "readFiles") {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const real = mockBackend[step].bind(mockBackend) as (arg: never) => Promise<unknown>;
    const spy = vi
      .spyOn(mockBackend, step as "listFiles")
      .mockImplementationOnce((async (arg: never) => held.then(() => real(arg))) as never);
    const heard: string[] = [];
    const stopListening = vaultStore.onVaultReady(() => heard.push(vaultStore.vault!.path));
    heard.length = 0; // "now, if one already is"
    const first = vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const second = vaultStore.openVault(MOCK_VAULT_PATH);
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await Promise.all([first, second]);
    stopListening();
    return heard;
  }

  it.each(["listFiles", "readFiles"] as const)("shows, indexes and announces only the later one (%s)", async (step) => {
    const heard = await overtaken(step);
    expect(heard).toEqual([MOCK_VAULT_PATH]);
    expect(vaultStore.ready).toBe(true);
    expect(listed()).toContain(`${MOCK_VAULT_PATH}\\Welcome.md`);
    expect(listed()).not.toContain(`${OTHER}\\Elsewhere.md`);
    const indexed = [...linkIndex.contents()].map(([path]) => path);
    expect(indexed).toContain(`${MOCK_VAULT_PATH}\\Welcome.md`);
    expect(indexed).not.toContain(`${OTHER}\\Elsewhere.md`);
  });

  it.each(["listFiles", "readFiles"] as const)(
    "when the earlier one gets on first, the later one keeps its open notes and is not ready yet (%s)",
    async (step) => {
      const welcome = `${MOCK_VAULT_PATH}\\Welcome.md`;
      await vaultStore.openFile(welcome, "Welcome.md");
      // The list that is on screen when it starts is the other vault's
      await vaultStore.openVault(OTHER);
      const gates = [0, 1].map(() => {
        let open!: () => void;
        const shut = new Promise<void>((resolve) => (open = resolve));
        return { open, shut };
      });
      const list = mockBackend.listFiles.bind(mockBackend);
      const read = mockBackend.readFiles.bind(mockBackend);
      const listing = vi.spyOn(mockBackend, "listFiles");
      const reading = vi.spyOn(mockBackend, "readFiles");
      if (step === "listFiles") listing.mockImplementationOnce((path) => gates[0]!.shut.then(() => list(path)));
      else {
        listing.mockImplementationOnce(list);
        reading.mockImplementationOnce((paths) => gates[0]!.shut.then(() => read(paths)));
      }
      listing.mockImplementationOnce((path) => gates[1]!.shut.then(() => list(path)));

      const first = vaultStore.openVault(OTHER);
      await vi.waitFor(() => expect(step === "listFiles" ? listing : reading).toHaveBeenCalled());
      const second = vaultStore.openVault(MOCK_VAULT_PATH);
      await vi.waitFor(() => expect(listing).toHaveBeenCalledTimes(2));
      gates[0]!.open();
      await first;
      expect(vaultStore.ready).toBe(false);
      expect(vaultStore.indexed).toBe(false);
      gates[1]!.open();
      await second;
      expect(vaultStore.ready).toBe(true);
      expect(vaultStore.openFiles.map((file) => file.path)).toEqual([welcome]);
      expect(vaultStore.activeFilePath).toBe(welcome);
    },
  );

  it("a list that arrives after another vault was opened is not shown there", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const list = mockBackend.listFiles.bind(mockBackend);
    vi.spyOn(mockBackend, "listFiles").mockImplementationOnce((path) => held.then(() => list(path)));
    const late = vaultStore.refreshTree(); // after creating a note, say
    await vaultStore.openVault(OTHER);
    release();
    await late;
    expect(listed()).toEqual([`${OTHER}\\Elsewhere.md`]);
  });

  it("the later choice wins, also when the earlier one takes longer to be accepted", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const set = mockBackend.setCurrentVault.bind(mockBackend);
    vi.spyOn(mockBackend, "setCurrentVault").mockImplementationOnce((path) => held.then(() => set(path)));
    const first = vaultStore.openVault(OTHER); // on a network drive, say
    const second = vaultStore.openVault(MOCK_VAULT_PATH);
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await Promise.all([first, second]);
    expect(vaultStore.vault?.path).toBe(MOCK_VAULT_PATH);
    expect(mockBackend.vaultPath).toBe(MOCK_VAULT_PATH);
    expect(listed()).toContain(`${MOCK_VAULT_PATH}\\Welcome.md`);
  });

  it.each(["just before", "while the next one is being listed"])(
    "a change that the watcher reports about the old vault %s stays out of the new one",
    async (when) => {
      const changed = () => emitMockEvent("fs-change", { kind: "modify", paths: [`${MOCK_VAULT_PATH}\\Welcome.md`], vault: MOCK_VAULT_PATH });
      if (when === "just before") changed();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const list = mockBackend.listFiles.bind(mockBackend);
      const listing = vi.spyOn(mockBackend, "listFiles").mockImplementationOnce((path) => held.then(() => list(path)));
      const opening = vaultStore.openVault(OTHER);
      await vi.waitFor(() => expect(listing).toHaveBeenCalled());
      if (when !== "just before") changed();
      release();
      await opening;
      // The watcher's events are gathered for half a second
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect([...linkIndex.contents()].map(([path]) => path)).toEqual([`${OTHER}\\Elsewhere.md`]);
      // The new vault's own changes are still heard
      mockBackend.setExternal(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n\nmore\n");
      emitMockEvent("fs-change", { kind: "modify", paths: [`${OTHER}\\Elsewhere.md`], vault: OTHER });
      await vi.waitFor(() => expect(linkIndex.getContent(`${OTHER}\\Elsewhere.md`)).toContain("more"));
    },
  );

  it("a folder that cannot be opened leaves the open vault as it was", async () => {
    vi.spyOn(mockBackend, "setCurrentVault").mockRejectedValueOnce("Vault path does not exist");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vaultStore.openVault("C:\\gone");
    expect(vaultStore.vault?.path).toBe(MOCK_VAULT_PATH);
    expect(vaultStore.ready).toBe(true);
    // Notes that sync brings are still added to the list
    mockBackend.setExternal(`${MOCK_VAULT_PATH}\\From the Mac.md`, "# From the Mac\n");
    await vaultStore.refreshFromDisk();
    expect(listed()).toContain(`${MOCK_VAULT_PATH}\\From the Mac.md`);
  });
});
