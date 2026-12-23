/**
 * The share inbox commands of the Rust backend (`src-tauri/src/share_inbox.rs`,
 * #76), with an in-memory stand-in outside Tauri (plain browser, Vitest).
 *
 * The page never names a folder: the backend finds the inbox itself, and an
 * item is only ever named by the id the backend listed. The note write names
 * the vault it is meant for (its id comes from `syncStatus`), so a run cannot
 * carry on into another vault.
 */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./env";
import type { PlaceResult } from "./keepImportRun";
import type { ShareFile } from "./shareInbox";
import { wholeMs } from "./syncBackend";

/** What is in the inbox. */
export interface ShareListing {
  /** False where there is no inbox: not an iPhone, or the app is not signed for it. */
  available: boolean;
  /** Ids of the items that are waiting, oldest first. */
  waiting: string[];
  /** Ids of the items that were set aside and are still kept. */
  setAside: string[];
}

/** Loaded on first use, so the stand-in is not part of the app's main bundle. */
const mock = () => import("./mockShare").then((m) => m.mockShare);

/**
 * Bytes as they come back from a command that answers with raw bytes: an
 * ArrayBuffer over Tauri's own protocol, a plain array of numbers when the
 * webview had to fall back to posting messages (a development build loaded
 * over plain http).
 */
function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return Uint8Array.from(raw as number[]);
  throw new Error("The picture did not arrive as bytes");
}

export async function shareInboxList(): Promise<ShareListing> {
  if (!isTauri()) return (await mock()).list();
  return await invoke("share_inbox_list");
}

/**
 * One waiting item: the text of its `item.json` and its other files.
 * `tooLarge`: the item file is larger than the backend reads; `json` is empty.
 */
export async function shareInboxRead(
  id: string,
): Promise<{ json: string; files: ShareFile[]; tooLarge?: boolean }> {
  if (!isTauri()) return (await mock()).read(id);
  return await invoke("share_inbox_read", { id });
}

/** The bytes of one picture of a waiting item, as they were shared. */
export async function shareInboxPicture(id: string, name: string): Promise<Uint8Array> {
  if (!isTauri()) return (await mock()).picture(id, name);
  return toBytes(await invoke("share_inbox_picture", { id, name }));
}

/** Write a shared item's note at a vault-relative path, if the name is free. */
export async function shareInboxWriteNote(
  vault: string,
  path: string,
  text: string,
  modified: number | null,
): Promise<PlaceResult> {
  if (!isTauri()) return (await mock()).writeNote(path, text, modified);
  return await invoke("share_inbox_write_note", { vault, path, text, modified: wholeMs(modified) });
}

/** The item's note is written: remove the item. */
export async function shareInboxDone(id: string): Promise<void> {
  if (!isTauri()) return (await mock()).done(id);
  return await invoke("share_inbox_done", { id });
}

/** The item cannot become a note: move it out of the inbox, and keep it. */
export async function shareInboxSetAside(id: string): Promise<void> {
  if (!isTauri()) return (await mock()).setAside(id);
  return await invoke("share_inbox_set_aside", { id });
}

/** Put the set-aside items back into the inbox. Resolves to how many moved. */
export async function shareInboxRetry(): Promise<number> {
  if (!isTauri()) return (await mock()).retry();
  return await invoke("share_inbox_retry");
}

/** Delete these set-aside items for good. Resolves to how many were deleted. */
export async function shareInboxDiscard(ids: string[]): Promise<number> {
  if (!isTauri()) return (await mock()).discard(ids);
  return await invoke("share_inbox_discard", { ids });
}
