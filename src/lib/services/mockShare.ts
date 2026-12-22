/**
 * The share inbox commands for the app outside Tauri (plain browser,
 * Vitest): the same surface as `src-tauri/src/share_inbox.rs`, served from
 * memory. There is no share extension in a browser, so the inbox starts
 * empty; a test, or a person at the browser's console
 * (`window.__docmdMockShare.put(…)`), puts items in the way the extension
 * would.
 */
import { sameBytes, utf8 } from "../sync/gitBlob";
import type { PlaceResult } from "./keepImportRun";
import { MOCK_VAULT_PATH, mockBackend, onMockReset } from "./mock";
import { toAbsolute } from "./paths";
import type { ShareFile } from "./shareInbox";
import type { ShareListing } from "./shareInboxBackend";

interface Stored {
  json: string;
  files: Map<string, Uint8Array>;
}

let inbox = new Map<string, Stored>();
let aside = new Map<string, Stored>();
let available = true;
/** Commands that reject once, by name: for tests of what happens then. */
let failing = new Set<string>();

onMockReset(() => {
  inbox = new Map();
  aside = new Map();
  available = true;
  failing = new Set();
});

function step(name: string): void {
  if (failing.delete(name)) throw new Error(`${name} failed`);
}

function item(id: string): Stored {
  const stored = inbox.get(id);
  if (!stored) throw new Error("No such shared item.");
  return stored;
}

export const mockShare = {
  /** Put a finished item into the inbox, as the extension's rename does. */
  put(id: string, json: string, files: Record<string, Uint8Array> = {}): void {
    inbox.set(id, { json, files: new Map(Object.entries(files)) });
  },

  /** Test helper: a device without an inbox. */
  setAvailable(value: boolean): void {
    available = value;
  },

  /** Test helper: the named command rejects the next time it is called. */
  failOnce(command: string): void {
    failing.add(command);
  },

  /** Test helper: the ids that are set aside. */
  asideIds(): string[] {
    return [...aside.keys()].sort();
  },

  async list(): Promise<ShareListing> {
    step("list");
    if (!available) return { available: false, waiting: [], setAside: [] };
    return { available: true, waiting: [...inbox.keys()].sort(), setAside: [...aside.keys()].sort() };
  },

  async read(id: string): Promise<{ json: string; files: ShareFile[] }> {
    step("read");
    const stored = item(id);
    return {
      json: stored.json,
      files: [...stored.files].map(([name, bytes]) => ({ name, size: bytes.length })),
    };
  },

  async picture(id: string, name: string): Promise<Uint8Array> {
    step("picture");
    const bytes = item(id).files.get(name);
    if (!bytes) throw new Error("No such picture in the shared item.");
    return bytes;
  },

  /** The backend's rule: a file is only ever created, never replaced. */
  async writeNote(path: string, text: string, modified: number | null): Promise<PlaceResult> {
    step("writeNote");
    const abs = toAbsolute(MOCK_VAULT_PATH, path);
    const bytes = utf8(text);
    const existing = mockBackend.getBytes(abs);
    if (existing) return sameBytes(existing, bytes) ? "same" : "taken";
    mockBackend.putBytes(abs, bytes, modified ?? Date.now());
    return "written";
  },

  async done(id: string): Promise<void> {
    step("done");
    inbox.delete(id);
  },

  async setAside(id: string): Promise<void> {
    step("setAside");
    const stored = item(id);
    if (aside.has(id)) throw new Error("An item with this id is already set aside.");
    inbox.delete(id);
    aside.set(id, stored);
  },

  async retry(): Promise<number> {
    step("retry");
    let moved = 0;
    for (const [id, stored] of [...aside]) {
      if (inbox.has(id)) continue;
      aside.delete(id);
      inbox.set(id, stored);
      moved++;
    }
    return moved;
  },

  async discard(ids: string[]): Promise<number> {
    step("discard");
    let deleted = 0;
    for (const id of ids) if (aside.delete(id)) deleted++;
    return deleted;
  },
};

// In a browser, someone trying the app by hand has no share sheet: this is it
if (typeof window !== "undefined") {
  (window as unknown as { __docmdMockShare: typeof mockShare }).__docmdMockShare = mockShare;
}
