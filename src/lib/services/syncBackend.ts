/**
 * The sync commands of the Rust backend (`src-tauri/src/sync/`), with the
 * in-memory stand-ins used outside Tauri (plain browser, Vitest).
 *
 * The token crosses this boundary exactly once, in `syncConnect`, on its way
 * from the password field to the OS keychain. Nothing here returns it, and
 * nothing here may log its arguments.
 */
import { invoke } from "@tauri-apps/api/core";
import type { ApiResponse, HttpMethod, LocalScan } from "../sync/types";
import { isTauri } from "./env";
import { mockSync } from "./mockSync";

/** What the app may know about a vault's connection. Never the token. */
export interface SyncStatusInfo {
  /** Names the open vault; see `bindSyncVault`. */
  vaultId: string;
  connected: boolean;
  /** `owner/name`, when a connection exists. */
  repo: string | null;
  branch: string | null;
  /** Why there is no usable connection, in words for the user; null when there is nothing to say. */
  problem: string | null;
  /**
   * What the keychain said when it was asked for this vault's connection:
   *
   * - `ok`: it answered. The vault is connected, or has no saved connection,
   *   or has one that is damaged (`problem` says so).
   * - `failed`: it could not be read, for a reason that may pass by itself
   *   (the computer was asleep, the keychain is locked or not running yet).
   *   `problem` has the reason. The app asks again unasked, now and then.
   * - `refused`: a person said no to the system's permission prompt (denied
   *   or closed it). `problem` has the reason. Only "Try again" asks again.
   * - `waiting`: it has not answered yet, usually because the system is
   *   asking the user for permission. The answer follows as a `sync-status`
   *   event.
   * - `unasked`: never sent by the backend. The app's own word for "the
   *   backend could not be asked at all" (`sync_status` itself failed).
   *
   * Everything but `ok` says nothing about the connection: if one was saved
   * it is still there, unchanged. It must never be shown as "not connected",
   * and never lead to the Connect form: connecting again starts over as a
   * first connect and drops the sync state (#158).
   */
  keychain: "ok" | "failed" | "refused" | "waiting" | "unasked";
  /**
   * This device holds sync state for the vault: it was connected and has
   * synced here. With an unread keychain, that is what tells "a connection
   * is saved and out of reach" from "may never have been connected" (a
   * system without a keychain reports every vault as unread).
   */
  hasState: boolean;
  /**
   * The vault must not sync, whether or not a token is stored for it: the
   * user has not agreed to the first-connect preview, or has disconnected
   * and the token could not be removed. The backend keeps this beside the
   * sync state, under the vault's own id, and sends nothing while it is set.
   */
  unconfirmed: boolean;
}

/**
 * The vault the commands below are meant for (its id comes from
 * `syncStatus`). The backend refuses a command when another vault is open by
 * then, so a pass that started on one vault can never read, write or push
 * another one after a vault switch.
 */
let vault = "";

export function bindSyncVault(vaultId: string): void {
  vault = vaultId;
}

/** Outside Tauri: the mock, which refuses a command for another vault as the backend does. */
function mockFor(vaultId: string): typeof mockSync {
  mockSync.mustBeOpen(vaultId);
  return mockSync;
}

export interface ConnectInfo {
  repo: string;
  branch: string;
  /** Something worth telling the user although the connection works. */
  warning: string | null;
  /** Names this connect, for taking it back (`syncDisconnect`). */
  decision: number;
}

export type DisconnectResult =
  /** The token is not in the keychain any more. */
  | { kind: "gone" }
  /**
   * The keychain did not let go of it: `reason` says why. Nothing syncs with
   * it. `marked`: the backend has noted that down for later runs; if not
   * even that worked, the page has to remember it.
   */
  | { kind: "left"; reason: string; marked: boolean }
  /** The connect to take back was not the last word about the vault. Nothing was done. */
  | { kind: "superseded" };

export type UploadResult =
  | { kind: "uploaded"; sha: string }
  | { kind: "missing" }
  | { kind: "refused"; response: ApiResponse };

export type DownloadResult =
  | { kind: "applied" }
  | { kind: "skipped" }
  | { kind: "refused"; response: ApiResponse };

/**
 * A modified time as the backend takes it: whole milliseconds, or null for
 * "now". A time that is not a sane number (it can come from a commit message
 * someone edited) is dropped rather than failing the whole write.
 */
export function wholeMs(modified: number | null | undefined): number | null {
  if (modified == null || !Number.isFinite(modified) || modified <= 0) return null;
  // Year 9999 at most: later than any real edit, early enough for every platform's clock
  return Math.min(Math.trunc(modified), 253_402_300_799_000);
}

export async function syncStatus(): Promise<SyncStatusInfo> {
  if (!isTauri()) return mockSync.status();
  return await invoke("sync_status");
}

/**
 * Check a token against a repository and store both for the open vault.
 * Rejects with a message for the user when the token or repository will not do.
 */
export async function syncConnect(repo: string, token: string): Promise<ConnectInfo> {
  if (!isTauri()) return mockFor(vault).connect(repo, token);
  return await invoke("sync_connect", { vault, repo, token });
}

/**
 * Forget a vault's connection and token. The only command that names its
 * vault itself: a no belongs to the vault it was said in, also when another
 * one is open by the time it is carried out.
 *
 * With `decision` (from `ConnectInfo`) it takes back that one connect and
 * leaves a later one alone.
 */
export async function syncDisconnect(vaultId: string, decision?: number): Promise<DisconnectResult> {
  if (!isTauri()) return mockSync.disconnect(vaultId, decision);
  return await invoke("sync_disconnect", { vault: vaultId, decision: decision ?? null });
}

/**
 * The user has agreed to the preview of this repository: the open vault may
 * sync from here on. Rejects when that is not what is connected any more.
 */
export async function syncConfirm(repo: string, branch: string): Promise<void> {
  if (!isTauri()) return mockFor(vault).confirm(repo, branch);
  return await invoke("sync_confirm", { vault, repo, branch });
}

/** One GitHub call inside the connected repository; `path` is relative to it. */
export async function githubApi(
  method: HttpMethod,
  path: string,
  body?: unknown,
  etag?: string | null,
): Promise<ApiResponse> {
  if (!isTauri()) return mockFor(vault).api(method, path, body, etag);
  return await invoke("github_api", { vault, method, path, body: body ?? null, etag: etag ?? null });
}

/** Like `syncHash` and `syncLoadState`, also for the vault with this id, before sync is bound to it. */
export async function syncScan(vaultId = vault): Promise<LocalScan> {
  if (!isTauri()) return mockFor(vaultId).scan();
  return await invoke("sync_scan", { vault: vaultId });
}

/** Blob SHA per path; a missing path is gone, `null` is a file that could not be read. */
export async function syncHash(paths: string[], vaultId = vault): Promise<Record<string, string | null>> {
  if (!isTauri()) return mockFor(vaultId).hash(paths);
  return await invoke("sync_hash", { vault: vaultId, paths });
}

export async function syncReadText(path: string): Promise<string | null> {
  if (!isTauri()) return mockFor(vault).readText(path);
  return await invoke("sync_read_text", { vault, path });
}

/**
 * Write `text` to a vault file, atomically, if the file is still the version
 * with blob SHA `expect` (null = no file there). False when it was not.
 */
export async function syncWriteText(
  path: string,
  text: string,
  modified: number | undefined,
  expect: string | null,
): Promise<boolean> {
  if (!isTauri()) return mockFor(vault).writeText(path, text, modified, expect);
  return await invoke("sync_write_text", { vault, path, text, modified: wholeMs(modified), expect });
}

/**
 * Delete a vault file if it is still the version with blob SHA `expect`.
 * False when it was not. `keep`: move it to Recently deleted instead; if that
 * fails, it stays in the vault and this throws.
 */
export async function syncDelete(path: string, expect: string, keep: boolean): Promise<boolean> {
  if (!isTauri()) return mockFor(vault).remove(path, expect, keep);
  return await invoke("sync_delete", { vault, path, expect, keep });
}

/**
 * Rename a file or folder to the same name in other capitals. False, and
 * nothing is renamed, when it is not there or something else has the name.
 */
export async function syncRespell(path: string, to: string): Promise<boolean> {
  if (!isTauri()) return mockFor(vault).respell(path, to);
  return await invoke("sync_respell", { vault, path, to });
}

export async function syncUploadBlob(path: string): Promise<UploadResult> {
  if (!isTauri()) return mockFor(vault).uploadBlob(path);
  return await invoke("sync_upload_blob", { vault, path });
}

export async function syncDownloadBlob(
  sha: string,
  path: string,
  modified: number | undefined,
  expect: string | null,
): Promise<DownloadResult> {
  if (!isTauri()) return mockFor(vault).downloadBlob(sha, path, modified, expect);
  return await invoke("sync_download_blob", { vault, sha, path, modified: wholeMs(modified), expect });
}

export async function syncLoadState(vaultId = vault): Promise<string | null> {
  if (!isTauri()) return mockFor(vaultId).loadState();
  return await invoke("sync_load_state", { vault: vaultId });
}

export async function syncSaveState(state: string): Promise<void> {
  if (!isTauri()) return mockFor(vault).saveState(state);
  return await invoke("sync_save_state", { vault, state });
}
