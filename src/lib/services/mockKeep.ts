/**
 * The Google Keep import commands for the app outside Tauri (plain browser,
 * Vitest): the same surface as `src-tauri/src/keep_import.rs`, served from
 * memory.
 *
 * "Choosing a folder" hands back the synthetic sample export in
 * `__fixtures__/keep-takeout/Keep/` (invented notes), so the whole flow can
 * be used in a browser: preview, import, report, and the imported notes in
 * the mock vault with their Keep edit times. Writes follow the backend's
 * rule: a file is only ever created, never replaced.
 */
import { sameBytes, utf8 } from "../sync/gitBlob";
import type { KeepSource } from "./keepImportBackend";
import type { PlaceResult } from "./keepImportRun";
import { MOCK_VAULT_PATH, mockBackend, onMockReset } from "./mock";
import { toAbsolute } from "./paths";

type Folder = Map<string, string | Uint8Array>;

/**
 * Eager on purpose: this whole module is only ever loaded on demand, outside
 * Tauri (see `keepImportBackend.ts`), so the sample travels with it as one
 * chunk instead of one tiny file per note in the app's build.
 */
const NOTE_FILES = import.meta.glob("./__fixtures__/keep-takeout/Keep/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** A 1×1 PNG: the sample's pictures only have to be pictures. */
const TINY_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkmP+/HgAEtAJJXIDTjwAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

/** The files Takeout puts beside the notes of the sample (see the fixture folder). */
const OTHER_FILES: [string, string | Uint8Array][] = [
  ["1890a1b2c3d.aa11bb22cc33.jpg", TINY_PNG],
  ["1890a1b2c3e.dd44ee55ff66.png", TINY_PNG],
  ["1890a1b2c3f.0a1b2c3d4e5f.3gp", new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70])],
  ["1890b2c3d4e.112233445566.jpg", TINY_PNG],
  ["Dinner plans.html", "<!DOCTYPE html><html><body></body></html>\n"],
  ["Labels.txt", "Home\nShopping\nTo read\n"],
];

async function sampleExport(): Promise<Folder> {
  const folder: Folder = new Map(OTHER_FILES);
  for (const [path, json] of Object.entries(NOTE_FILES)) {
    folder.set(path.slice(path.lastIndexOf("/") + 1), json);
  }
  return folder;
}

/** What the next "folder dialog" gives: a folder, or null for a cancelled dialog. */
let nextPick: (() => Promise<Folder | null>) | null = null;
/** The folder of the import in progress. */
let chosen: Folder | null = null;

onMockReset(() => {
  nextPick = null;
  chosen = null;
});

const abs = (rel: string) => toAbsolute(MOCK_VAULT_PATH, rel);

function place(rel: string, bytes: Uint8Array, modified: number | null): PlaceResult {
  const existing = mockBackend.getBytes(abs(rel));
  if (existing) return sameBytes(existing, bytes) ? "same" : "taken";
  mockBackend.putBytes(abs(rel), bytes, modified ?? Date.now());
  return "written";
}

function folder(): Folder {
  if (!chosen) throw new Error("No export folder is chosen. Start the import again.");
  return chosen;
}

export const mockKeep = {
  /** Test helper: the folder the next dialog "returns" (null = the user cancels). */
  setNextPick(next: Folder | null): void {
    nextPick = async () => next;
  },

  async pick(): Promise<KeepSource | null> {
    chosen = await (nextPick ?? sampleExport)();
    nextPick = null;
    if (!chosen) return null;
    // Like the backend: a folder without notes is not remembered, and nothing of it is listed
    if (![...chosen.keys()].some((name) => /\.json$/i.test(name))) {
      chosen = null;
      return { folder: "Takeout/Keep", leftOut: 0, files: [] };
    }
    return {
      folder: "Takeout/Keep",
      leftOut: 0,
      files: [...chosen]
        .map(([name, content]) => ({
          name,
          size: typeof content === "string" ? utf8(content).length : content.length,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },

  async read(name: string): Promise<string> {
    const content = folder().get(name);
    if (typeof content !== "string" || !/\.json$/i.test(name)) {
      throw new Error(`Not a note of the export: ${name}`);
    }
    return content;
  },

  async copy(name: string, dest: string, modified: number | null): Promise<PlaceResult> {
    const content = folder().get(name);
    // Like the backend: attachments are never hidden files
    if (content === undefined || name.startsWith(".")) throw new Error(`Not a file of the export: ${name}`);
    return place(dest, typeof content === "string" ? utf8(content) : content, modified);
  },

  async write(path: string, text: string, modified: number | null): Promise<PlaceResult> {
    return place(path, utf8(text), modified);
  },

  async close(): Promise<void> {
    chosen = null;
  },
};
