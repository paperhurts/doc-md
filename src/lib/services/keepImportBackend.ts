/**
 * The Google Keep import commands of the Rust backend
 * (`src-tauri/src/keep_import.rs`), with an in-memory stand-in outside Tauri
 * (plain browser, Vitest) that serves the synthetic sample export.
 *
 * The page never names the folder to read: `keepImportPick` has the backend
 * open the system's folder dialog, and the other commands only read the
 * folder chosen there. Writes name the vault they are meant for (its id
 * comes from `syncStatus`), so an import cannot continue into another vault.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./env";
import type { PlaceResult, SourceFile } from "./keepImportRun";
import { wholeMs } from "./syncBackend";

/** The chosen export folder. */
export interface KeepSource {
  /** The end of its path (`Takeout/Keep`), for showing. */
  folder: string;
  /** Every plain file directly in it. */
  files: SourceFile[];
  /** Entries that were not listed: links, and names that are not readable text. */
  leftOut: number;
}

/** Loaded on first use, so the sample export is not part of the app's main bundle. */
const mock = () => import("./mockKeep").then((m) => m.mockKeep);

/** Let the user choose the export folder. Null when they cancel. */
export async function keepImportPick(): Promise<KeepSource | null> {
  if (!isTauri()) return (await mock()).pick();
  return await invoke("keep_import_pick");
}

/** The text of one `.json` file in the chosen folder. */
export async function keepImportRead(name: string): Promise<string> {
  if (!isTauri()) return (await mock()).read(name);
  return await invoke("keep_import_read", { name });
}

/** Copy a file of the chosen folder to a vault-relative path, if the name is free. */
export async function keepImportCopy(
  vault: string,
  name: string,
  dest: string,
  modified: number | null,
): Promise<PlaceResult> {
  if (!isTauri()) return (await mock()).copy(name, dest, modified);
  return await invoke("keep_import_copy", { vault, name, dest, modified: wholeMs(modified) });
}

/** Write a new note at a vault-relative path, if the name is free. */
export async function keepImportWrite(
  vault: string,
  path: string,
  text: string,
  modified: number | null,
): Promise<PlaceResult> {
  if (!isTauri()) return (await mock()).write(path, text, modified);
  return await invoke("keep_import_write", { vault, path, text, modified: wholeMs(modified) });
}

/** The import is over: the backend forgets the chosen folder. */
export async function keepImportClose(): Promise<void> {
  if (!isTauri()) return (await mock()).close();
  return await invoke("keep_import_close");
}
