import { invoke } from "@tauri-apps/api/core";
import type { FileRead, VaultEntry } from "../types";
import { isTauri } from "./env";
import { mockBackend } from "./mock";
import { plainPaths } from "./vaultTree";

// Outside Tauri (plain browser, Vitest) every command is served by the
// in-memory mock backend so the full UI remains usable and testable.

// Vault commands
export async function getCurrentVault(): Promise<{ path: string; name: string } | null> {
  if (!isTauri()) return mockBackend.getCurrentVault();
  return await invoke("get_current_vault");
}

export async function setCurrentVault(path: string): Promise<{ path: string; name: string }> {
  if (!isTauri()) return mockBackend.setCurrentVault(path);
  return await invoke("set_current_vault", { path });
}

// File commands
export async function listFiles(vaultPath: string): Promise<VaultEntry[]> {
  const entries: VaultEntry[] = isTauri()
    ? await invoke("list_files", { vaultPath })
    : await mockBackend.listFiles(vaultPath);
  // On Windows the backend lists `\\?\C:\…`. This is the one place the tree
  // comes in, so it is the one place the prefix comes off: everything after
  // it (open notes, the indexes, the tree's own highlight) compares paths
  // with `===` and has to see a single spelling (#144).
  return plainPaths(entries);
}

export async function readFile(filePath: string): Promise<string> {
  if (!isTauri()) return mockBackend.readFile(filePath);
  return await invoke("read_file", { filePath });
}

/**
 * The text of many files in one backend call, answers in the order asked.
 * A file that cannot be read gets an error entry and the others are still
 * read; the call itself fails only when no vault is open. Use it wherever
 * more than a few files are read in a row: on the phone every call is a
 * round trip between the page and the backend (#168).
 */
export async function readFiles(filePaths: string[]): Promise<FileRead[]> {
  if (!isTauri()) return mockBackend.readFiles(filePaths);
  return await invoke("read_files", { filePaths });
}

/** What came of `saveFile`: `changed` and `gone` mean that nothing was written. */
export type SaveAnswer = { kind: "saved" } | { kind: "changed"; text: string } | { kind: "gone" };

/**
 * Write a note, but only if it still holds `seen`, the text it had when the
 * page last looked. If it holds something else by now, the answer is that
 * text. `saveNote` (noteSave.ts) knows what to do then; use it instead.
 */
export async function saveFile(filePath: string, content: string, seen: string): Promise<SaveAnswer> {
  if (!isTauri()) return mockBackend.saveFile(filePath, content, seen);
  return await invoke("save_file", { filePath, content, seen });
}

/**
 * Create a file, unless something has that name already: resolves to false
 * then, and nothing is written. Also when what is there cannot be read (#198).
 */
export async function createFile(filePath: string, content: string): Promise<boolean> {
  if (!isTauri()) return mockBackend.createFile(filePath, content);
  return await invoke("create_file", { filePath, content });
}

/** Write binary content (base64-encoded) — used for pasted images. */
export async function writeBinaryFile(filePath: string, contentsBase64: string): Promise<void> {
  if (!isTauri()) return mockBackend.writeBinaryFile(filePath, contentsBase64);
  return await invoke("write_binary_file", { filePath, contentsBase64 });
}

export async function deleteFile(filePath: string): Promise<void> {
  if (!isTauri()) return mockBackend.deleteFile(filePath);
  return await invoke("delete_file", { filePath });
}

export async function renameFile(oldPath: string, newPath: string): Promise<void> {
  if (!isTauri()) return mockBackend.renameFile(oldPath, newPath);
  return await invoke("rename_file", { oldPath, newPath });
}

export async function createDirectory(dirPath: string): Promise<void> {
  if (!isTauri()) return mockBackend.createDirectory(dirPath);
  return await invoke("create_directory", { dirPath });
}

// Watcher commands
export async function startWatching(vaultPath: string): Promise<void> {
  if (!isTauri()) return mockBackend.startWatching(vaultPath);
  return await invoke("start_watching", { vaultPath });
}

export async function stopWatching(): Promise<void> {
  if (!isTauri()) return mockBackend.stopWatching();
  return await invoke("stop_watching");
}
