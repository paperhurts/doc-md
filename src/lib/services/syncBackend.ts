/**
 * The sync commands of the Rust backend (`src-tauri/src/sync/`), with the
 * in-memory stand-ins used outside Tauri (plain browser, Vitest).
 *
 * The token crosses this boundary exactly once, in `syncConnect`, on its way
 * from the password field to the OS keychain. Nothing here returns it, and
 * nothing here may log its arguments.
 */
import { invoke } from "@tauri-apps/api/core";
import type { ApiResponse, HttpMethod } from "../sync/types";
import { isTauri } from "./env";
import { mockSync } from "./mockSync";

/** What the app may know about a vault's connection. Never the token. */
export interface SyncStatusInfo {
  connected: boolean;
  /** `owner/name`, when a connection exists. */
  repo: string | null;
  branch: string | null;
  /** Why an existing connection cannot be used (token missing or unreadable). */
  problem: string | null;
}

export interface ConnectInfo {
  repo: string;
  branch: string;
  /** Something worth telling the user although the connection works. */
  warning: string | null;
}

export interface ScanEntry {
  /** Vault-relative, `/`-separated. */
  path: string;
  size: number;
  modified: number;
}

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
function wholeMs(modified: number | undefined): number | null {
  if (modified === undefined || !Number.isFinite(modified) || modified <= 0) return null;
  return Math.min(Math.trunc(modified), 8.64e15);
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
  if (!isTauri()) return mockSync.connect(repo, token);
  return await invoke("sync_connect", { repo, token });
}

export async function syncDisconnect(): Promise<void> {
  if (!isTauri()) return mockSync.disconnect();
  return await invoke("sync_disconnect");
}

/** One GitHub call inside the connected repository; `path` is relative to it. */
export async function githubApi(
  method: HttpMethod,
  path: string,
  body?: unknown,
  etag?: string | null,
): Promise<ApiResponse> {
  if (!isTauri()) return mockSync.api(method, path, body, etag);
  return await invoke("github_api", { method, path, body: body ?? null, etag: etag ?? null });
}

export async function syncScan(): Promise<ScanEntry[]> {
  if (!isTauri()) return mockSync.scan();
  return await invoke("sync_scan");
}

/** Blob SHA per path; a missing path is gone, `null` is a file that could not be read. */
export async function syncHash(paths: string[]): Promise<Record<string, string | null>> {
  if (!isTauri()) return mockSync.hash(paths);
  return await invoke("sync_hash", { paths });
}

export async function syncReadText(path: string): Promise<string | null> {
  if (!isTauri()) return mockSync.readText(path);
  return await invoke("sync_read_text", { path });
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
  if (!isTauri()) return mockSync.writeText(path, text, modified, expect);
  return await invoke("sync_write_text", { path, text, modified: wholeMs(modified), expect });
}

/** Delete a vault file if it is still the version with blob SHA `expect`. False when it was not. */
export async function syncDelete(path: string, expect: string): Promise<boolean> {
  if (!isTauri()) return mockSync.remove(path, expect);
  return await invoke("sync_delete", { path, expect });
}

export async function syncUploadBlob(path: string): Promise<UploadResult> {
  if (!isTauri()) return mockSync.uploadBlob(path);
  return await invoke("sync_upload_blob", { path });
}

export async function syncDownloadBlob(
  sha: string,
  path: string,
  modified: number | undefined,
  expect: string | null,
): Promise<DownloadResult> {
  if (!isTauri()) return mockSync.downloadBlob(sha, path, modified, expect);
  return await invoke("sync_download_blob", { sha, path, modified: wholeMs(modified), expect });
}

export async function syncLoadState(): Promise<string | null> {
  if (!isTauri()) return mockSync.loadState();
  return await invoke("sync_load_state");
}

export async function syncSaveState(state: string): Promise<void> {
  if (!isTauri()) return mockSync.saveState(state);
  return await invoke("sync_save_state", { state });
}
