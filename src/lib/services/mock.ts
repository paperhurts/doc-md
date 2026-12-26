/**
 * In-memory mock backend used when the app runs outside Tauri (plain browser,
 * Vitest). Implements the same command surface as the Rust backend so the UI
 * and tests can exercise real flows without IPC.
 */
import type { DeletedNote, DeletedOutcome, FileRead, VaultEntry } from "../types";
import type { SaveAnswer } from "./tauri";
import { noteExt } from "./paths";

export const MOCK_VAULT_PATH = "C:\\demo-vault";
export const MOCK_VAULT_NAME = "demo-vault";

/** path -> text content for text files */
const textFiles = new Map<string, string>();
/** path -> binary content for pasted images etc. */
const binaryFiles = new Map<string, Uint8Array>();
/** explicit directories (dirs also implied by file paths) */
const dirs = new Set<string>();
/** path -> last-modified time (ms), like the real backend reports */
const mtimes = new Map<string, number>();
/**
 * Recently deleted: entry id -> the item as it was (`src-tauri/src/deleted.rs`).
 * `inside` maps what it consists of, by the path below it ("" is the item
 * itself), to its text, its bytes, or null for a folder.
 */
interface DeletedItem {
  path: string;
  deletedAt: number;
  inside: Map<string, { content: string | Uint8Array | null; modified: number }>;
}
const deleted = new Map<string, DeletedItem>();
let deletedCount = 0;

function newDeletedId(deletedAt: number): string {
  return `${String(deletedAt).padStart(13, "0")}-${String(++deletedCount).padStart(6, "0")}`;
}

/** Seeded notes get fixed times, so "last edited" order is the same on every run. */
const SEED_TIME = new Date(2026, 11, 9, 15, 42).getTime();
const HOUR = 3_600_000;

/** 48x32 PNG (a soft gradient): the demo note's "photo". */
const DEMO_PHOTO =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAADe0lEQVR42rXX918ScRzH8e/fmZWVNi0Z4gaRIYg4wAEqIHu7JwjuheLAkWZpmqO0zLKyrJ/63nmRHsd5d8B/8Ho8vz+8vx/wx3PrtzvtwnX7l+vOT2f6uePeD8f97/YH32yZZ7aHX62PvlienFqefjY/OzFnfTK9+GjMPjayjlrYHwzc94acQz3vQJe3r8vfby7Yay5811S828jfaRS81Qq3NaVbGtGbBvHreulmfdmrOtlGnXy9VvFSXbGmVq6qqlZqqpdraiLVqqWq2sWquoXK+oVKDbhwp6Epd8+d6ViKPePMlomkWB+fYjVZJ6bnaA3ruIV91MJBavS8Q30uUoOlFO02FaMpJdta4ZamFElpkGzWSy9TNmrL0RrlmqoSq6lWRarVSA2S0jCv1ISVWkAThoOD2UsGDEyZV2rDFY1zFU0gHgxMSQ1MDSEMTJlVNIcUOoDWZKQEBkshgwn/g5lV6ELl+plyA4iFOWECI8LBrFOBwVIQGJgyLW+ZkhsBXRiYwghGjYOZuw4zLTdOyUyTMjMghclhAANTGMBMykwTZZbxMivAYLAUMphdAhhJsmCQGqltTGoH6BtRgMFSyGDWmMCYL2HGpLZRiWNE4gREMLk4mJ1kwMAUEhikRuwaFrtBamDq6MIMi11DIs+QyAsShYnuQHyYEAGMFQcDa4Iib6C0DdCBKcPBrFKBwVJugAmWtsKaQWEHIISBKYxgGnAwM5RhBoXtfmGHr6QLHPz/OdCAgSmJwwSvwPhLOmHNgKAH4GC2CWDkKYHBUjCYAUF3v6Cnj98LrsFEdyDJMHYcTCAGpp/f28fv6y3uB1GYrWTAwBRGMEhKT/FAd5EPUIRZJoDRMoCBKYQwPUW+7iJ/V+EgoAQT3YH4MFMEME7qMDClszDQURAEMTAKHEyECkx0B5jCdBYEOwqG2vOHAX2YplTAwJT2/JG2vFFAAgNTEofxE8AMxMK05Y+05o15c8cB2XVCCjNJBQZLIYNpQ2HQmgkPbxIkD8aNg/FRgcFSxj25E27elCtnGjCAgSmMYPwkMGjNjJMbArjrJAZGxwAGptCFcebMOLghO2cOkJ9tOJhxAhgvXZhWIhgHdxbW2Njz4MqhfxNMdAeSDIOmcMJW9ryFtQjiwBhSAQNT4sFY2QuwxpwdAQuVmsRh+glgArRgzKwlU3bElL3yF09hkawPdawnAAAAAElFTkSuQmCC";

const listeners = new Map<string, Set<(payload: unknown) => void>>();

function seed() {
  textFiles.clear();
  binaryFiles.clear();
  dirs.clear();
  mtimes.clear();
  deleted.clear();
  const v = MOCK_VAULT_PATH;
  textFiles.set(
    `${v}\\Welcome.md`,
    `# Welcome to doc-md

This is a **demo vault** running in browser mode.

- [x] Try the *live preview* mode
- [ ] Link to [[Ideas]] and #tags
- [ ] Paste an image

> Blockquotes, \`inline code\`, and ~~strikethrough~~ all render.

## Section two

Some more text with a [link](https://example.com).
`,
  );
  textFiles.set(
    `${v}\\Ideas.md`,
    `# Ideas

Linked from [[Welcome]]. Has #ideas tag.
`,
  );
  textFiles.set(
    `${v}\\Project Board.md`,
    `---
kanban: true
---

## To Do

- [ ] Design sticky notes
- [ ] Write tests

## Doing

- [ ] Build kanban board

## Done

- [x] Set up project
`,
  );
  dirs.add(`${v}\\daily`);

  // Phone-style quick notes: what the mobile home grid (?mobile=1) is built
  // to show. Pinned, a checklist, labels, a photo, an untitled note and an
  // archived one.
  textFiles.set(
    `${v}\\inbox\\Groceries.md`,
    `---
pinned: true
tags: [shopping]
---

- [x] Oat milk
- [x] Eggs
- [ ] Sourdough
- [ ] Coffee beans
- [ ] Lemons
- [ ] Olive oil
- [ ] Dish soap
- [ ] Cat food
`,
  );
  textFiles.set(
    `${v}\\inbox\\2026-12-08 0915.md`,
    `Call the dentist before Friday
Ask about the night guard
`,
  );
  textFiles.set(
    `${v}\\inbox\\Trip to Lisbon.md`,
    `---
tags: [travel]
---

![](attachments/tram.png)

Tram 28 early, before the queues.

- Pastéis de Belém
- LX Factory on Sunday
- Sunset at Miradouro da Graça
`,
  );
  textFiles.set(
    `${v}\\inbox\\Book list.md`,
    `Next up, in **rough** order. #reading

- The Left Hand of Darkness
- Piranesi
- A Psalm for the Wild-Built
`,
  );
  textFiles.set(
    `${v}\\inbox\\Old receipts.md`,
    `---
archived: true
---

Scanned and filed. Safe to forget.
`,
  );
  binaryFiles.set(
    `${v}\\attachments\\tram.png`,
    Uint8Array.from(atob(DEMO_PHOTO), (c) => c.charCodeAt(0)),
  );

  // Newest first in the order a phone user would expect to see them
  const order = [
    `${v}\\inbox\\Groceries.md`,
    `${v}\\inbox\\2026-12-08 0915.md`,
    `${v}\\inbox\\Trip to Lisbon.md`,
    `${v}\\Welcome.md`,
    `${v}\\inbox\\Book list.md`,
    `${v}\\Ideas.md`,
    `${v}\\Project Board.md`,
    `${v}\\inbox\\Old receipts.md`,
    `${v}\\attachments\\tram.png`,
  ];
  order.forEach((path, i) => mtimes.set(path, SEED_TIME - i * 5 * HOUR));
}
seed();

const resetHooks = new Set<() => void>();

/** Run `hook` whenever the mock goes back to its seeded state (mock sync keeps its own state). */
export function onMockReset(hook: () => void): void {
  resetHooks.add(hook);
}

/** Reset to the seeded demo state (used by tests). */
export function resetMock() {
  seed();
  for (const hook of resetHooks) hook();
}

export function emitMockEvent(name: string, payload: unknown) {
  for (const cb of listeners.get(name) ?? []) cb(payload);
}

export function listenMock(
  name: string,
  cb: (payload: unknown) => void,
): () => void {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name)!.add(cb);
  return () => listeners.get(name)?.delete(cb);
}

function parentOf(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i === -1 ? "" : path.slice(0, i);
}

function nameOf(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i === -1 ? path : path.slice(i + 1);
}

/** What the backend says to a file that is there and is not text. */
const NOT_TEXT = "Read error: stream did not contain valid UTF-8";

/** Give every path that is `path` or lies in that folder to `change`. */
function eachBelow(path: string, change: (path: string) => void) {
  for (const known of [...textFiles.keys(), ...binaryFiles.keys(), ...dirs]) {
    if (known === path || known.startsWith(`${path}\\`)) change(known);
  }
}

/** All known directory paths under root, implied by files + explicit dirs. */
function allDirs(root: string): Set<string> {
  const out = new Set<string>();
  const addChain = (dir: string) => {
    let d = dir;
    while (d && d.length > root.length && d.startsWith(root)) {
      out.add(d);
      d = parentOf(d);
    }
  };
  for (const p of [...textFiles.keys(), ...binaryFiles.keys()]) addChain(parentOf(p));
  for (const d of dirs) addChain(d);
  return out;
}

/** The folder the app has open. */
let openVaultPath = MOCK_VAULT_PATH;
onMockReset(() => (openVaultPath = MOCK_VAULT_PATH));

export const mockBackend = {
  async getCurrentVault(): Promise<{ path: string; name: string } | null> {
    return { path: MOCK_VAULT_PATH, name: MOCK_VAULT_NAME };
  },

  async setCurrentVault(path: string): Promise<{ path: string; name: string }> {
    openVaultPath = path;
    return { path, name: nameOf(path) || path };
  },

  /** The open vault's folder (mock sync works in whichever is open). */
  get vaultPath(): string {
    return openVaultPath;
  },

  async listFiles(vaultPath: string): Promise<VaultEntry[]> {
    const root = vaultPath;
    const dirSet = allDirs(root);
    const buildDir = (dir: string): VaultEntry[] => {
      const entries: VaultEntry[] = [];
      for (const d of dirSet) {
        if (parentOf(d) === dir) {
          entries.push({ name: nameOf(d), path: d, is_dir: true, children: buildDir(d) });
        }
      }
      for (const p of [...textFiles.keys(), ...binaryFiles.keys()]) {
        if (parentOf(p) === dir) {
          entries.push({ name: nameOf(p), path: p, is_dir: false, modified: mtimes.get(p) });
        }
      }
      entries.sort((a, b) =>
        a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1,
      );
      return entries;
    };
    if (!dirSet.has(root) && ![...textFiles.keys()].some((p) => p.startsWith(root))) {
      throw new Error(`Directory not found: ${root}`);
    }
    return buildDir(root);
  },

  async readFile(filePath: string): Promise<string> {
    const content = textFiles.get(filePath);
    if (content !== undefined) return content;
    throw new Error(binaryFiles.has(filePath) ? NOT_TEXT : `File not found: ${filePath}`);
  },

  /** As the backend's `read_files`: answers in the order asked, an error entry for a file that is not there. */
  async readFiles(filePaths: string[]): Promise<FileRead[]> {
    return filePaths.map((path) => {
      const content = textFiles.get(path);
      return content === undefined
        ? { content: null, error: `File not found: ${path}` }
        : { content, error: null };
    });
  },

  /** As the backend's `save_file`: only over the text that was last seen there. */
  async saveFile(filePath: string, content: string, seen: string): Promise<SaveAnswer> {
    if (binaryFiles.has(filePath)) throw new Error(NOT_TEXT);
    const now = textFiles.get(filePath);
    if (now === undefined) return { kind: "gone" };
    if (now !== content) {
      if (now !== seen) return { kind: "changed", text: now };
      await mockBackend.writeFile(filePath, content);
    }
    return { kind: "saved" };
  },

  /** Not a command: every write of text ends here, so that a test can hold it back or let it fail. */
  async writeFile(filePath: string, content: string): Promise<void> {
    textFiles.set(filePath, content);
    mtimes.set(filePath, Date.now());
  },

  async createFile(filePath: string, content: string): Promise<boolean> {
    if (textFiles.has(filePath) || binaryFiles.has(filePath) || dirs.has(filePath)) return false;
    await mockBackend.writeFile(filePath, content);
    return true;
  },

  async writeBinaryFile(filePath: string, contentsBase64: string): Promise<void> {
    const bin = Uint8Array.from(atob(contentsBase64), (c) => c.charCodeAt(0));
    binaryFiles.set(filePath, bin);
    mtimes.set(filePath, Date.now());
  },

  async deleteFile(filePath: string): Promise<boolean> {
    // A folder goes with everything in it
    eachBelow(filePath, (path) => {
      for (const all of [mtimes, textFiles, binaryFiles, dirs]) all.delete(path);
    });
    return true;
  },

  // ---- Recently deleted, as `src-tauri/src/deleted.rs` does it: an item is
  // moved or left alone, and putting back replaces nothing

  async deletedPut(paths: string[]): Promise<DeletedOutcome[]> {
    const deletedAt = Date.now();
    return paths.map((path) => {
      const inside: DeletedItem["inside"] = new Map();
      if (path.startsWith(`${openVaultPath}\\`)) {
        eachBelow(path, (known) => {
          const content = textFiles.get(known) ?? binaryFiles.get(known) ?? null;
          inside.set(known.slice(path.length), { content, modified: mtimes.get(known) ?? 0 });
          for (const all of [mtimes, textFiles, binaryFiles, dirs]) all.delete(known);
        });
      }
      if (inside.size === 0) return { done: null, error: "it is not there any more", gone: true, forGood: false, files: [] };
      const id = newDeletedId(deletedAt);
      deleted.set(id, { path: path.slice(openVaultPath.length + 1).replace(/\\/g, "/"), deletedAt, inside });
      return { done: id, error: null, gone: false, forGood: false, files: [] };
    });
  },

  async deletedList(): Promise<DeletedNote[]> {
    return [...deleted]
      .map(([id, { path, deletedAt, inside }]): DeletedNote => {
        const file = inside.get("");
        const text = typeof file?.content === "string" && noteExt(path) !== "" ? file.content : null;
        return {
          id,
          kind: file?.content == null ? "folder" : text === null ? "file" : "note",
          path,
          deletedAt,
          modified: file?.content == null ? null : file.modified,
          text: text ?? "",
          files: [...inside.values()].filter(({ content }) => content !== null).length,
          hidden: false,
        };
      })
      .sort((a, b) => (a.id < b.id ? 1 : -1));
  },

  async deletedRestore(ids: string[]): Promise<DeletedOutcome[]> {
    return ids.map((id) => {
      const item = deleted.get(id);
      if (!item) return { done: null, error: "This note is no longer in Recently deleted.", gone: false, forGood: false, files: [] };
      const abs = (rel: string) => `${openVaultPath}\\${rel.replace(/\//g, "\\")}`;
      const isFolder = item.inside.get("")?.content == null;
      const ext = isFolder ? "" : (/\.[^./]+$/.exec(item.path)?.[0] ?? "");
      const stem = item.path.slice(0, item.path.length - ext.length);
      const taken = (path: string) =>
        textFiles.has(path) || binaryFiles.has(path) || allDirs(openVaultPath).has(path);
      let rel = item.path;
      for (let n = 2; taken(abs(rel)); n++) rel = `${stem} ${n}${ext}`;
      if (isFolder) dirs.add(abs(rel));
      const files: string[] = [];
      for (const [below, { content, modified }] of item.inside) {
        const path = abs(rel) + below;
        if (content === null) dirs.add(path);
        else {
          if (typeof content === "string") textFiles.set(path, content);
          else binaryFiles.set(path, content);
          mtimes.set(path, modified);
          files.push(rel + below.replace(/\\/g, "/"));
        }
      }
      deleted.delete(id);
      return { done: rel, error: null, gone: false, forGood: false, files };
    });
  },

  async deletedRemove(ids: string[]): Promise<number> {
    for (const id of ids) deleted.delete(id);
    return 0;
  },

  async deletedExpire(): Promise<number> {
    const old = [...deleted].filter(([, item]) => Date.now() - item.deletedAt > 30 * 24 * HOUR);
    for (const [id] of old) deleted.delete(id);
    return old.length;
  },

  /** Test helper: a note that was deleted at `deletedAt`. */
  setDeleted(path: string, text: string, deletedAt: number): string {
    const id = newDeletedId(deletedAt);
    deleted.set(id, { path, deletedAt, inside: new Map([["", { content: text, modified: deletedAt }]]) });
    return id;
  },

  async renameFile(oldPath: string, newPath: string): Promise<void> {
    // Like the real backend: a rename never replaces another file
    if (oldPath !== newPath && (textFiles.has(newPath) || binaryFiles.has(newPath))) {
      throw new Error(`"${nameOf(newPath)}" already exists`);
    }
    let found = false;
    // A folder takes everything in it along, and files keep their modified times
    eachBelow(oldPath, (path) => {
      found = true;
      const target = newPath + path.slice(oldPath.length);
      if (target === path) return;
      for (const all of [mtimes, textFiles, binaryFiles] as Map<string, unknown>[]) {
        if (!all.has(path)) continue;
        all.set(target, all.get(path));
        all.delete(path);
      }
      if (dirs.delete(path)) dirs.add(target);
    });
    if (!found) throw new Error(`File not found: ${oldPath}`);
  },

  async createDirectory(dirPath: string): Promise<void> {
    dirs.add(dirPath);
  },

  async startWatching(_vaultPath: string): Promise<void> {},
  async stopWatching(): Promise<void> {},

  /** Test helper: pretend another program wrote (or touched) a file at `time`. */
  setExternal(filePath: string, content: string, time: number = Date.now()) {
    textFiles.set(filePath, content);
    mtimes.set(filePath, time);
  },

  /** Test/browser helper: read binary file back. */
  getBinaryFile(filePath: string): Uint8Array | undefined {
    return binaryFiles.get(filePath);
  },

  // ---- raw access for mock sync (services/mockSync.ts), which works in bytes

  /** Every file as bytes, with its modified time. */
  allFiles(): { path: string; bytes: Uint8Array; modified: number }[] {
    const encoder = new TextEncoder();
    return [
      ...[...textFiles].map(([path, text]) => ({ path, bytes: encoder.encode(text) })),
      ...[...binaryFiles].map(([path, bytes]) => ({ path, bytes })),
    ].map((file) => ({ ...file, modified: mtimes.get(file.path) ?? 0 }));
  },

  /** A file's bytes, or undefined when it does not exist. */
  getBytes(filePath: string): Uint8Array | undefined {
    const text = textFiles.get(filePath);
    return text !== undefined ? new TextEncoder().encode(text) : binaryFiles.get(filePath);
  },

  /** Write bytes; valid UTF-8 is kept as text so `readFile` can open it. */
  putBytes(filePath: string, bytes: Uint8Array, modified: number = Date.now()): void {
    let text: string | null = null;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      // not text
    }
    if (text !== null) {
      binaryFiles.delete(filePath);
      textFiles.set(filePath, text);
    } else {
      textFiles.delete(filePath);
      binaryFiles.set(filePath, bytes);
    }
    mtimes.set(filePath, modified);
  },
};
