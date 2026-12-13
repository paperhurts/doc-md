/**
 * Link index: builds and queries forward links and backlinks across a vault.
 * Ported from Python sidecar/src/doc_md/indexer.py.
 */

import type { Backlink, ForwardLink, NoteName, GraphData, VaultEntry } from "../types";
import { parseNote, extractLinkContext } from "./parser";
import { readFile } from "./tauri";
import { collectNotes } from "./vaultTree";

export class LinkIndex {
  forwardLinks = new Map<string, string[]>();   // path -> [target names]
  backlinks = new Map<string, string[]>();       // lowercase target -> [source paths]
  noteNames = new Map<string, string>();         // lowercase stem -> path
  noteTags = new Map<string, string[]>();        // path -> [tags]
  allTags = new Map<string, string[]>();         // tag -> [note paths]

  /** Cache of file contents for context extraction. */
  private contentCache = new Map<string, string>();
  /** path -> the modified time the file had when its content was last read from disk. */
  private readAt = new Map<string, number>();
  /** Tail of the syncWithTree queue: syncs run one at a time. */
  private syncQueue: Promise<unknown> = Promise.resolve();

  clear() {
    this.forwardLinks.clear();
    this.backlinks.clear();
    this.noteNames.clear();
    this.noteTags.clear();
    this.allTags.clear();
    this.contentCache.clear();
    this.readAt.clear();
  }

  /** The indexed text of a note, or undefined when it is not in the index. */
  getContent(filePath: string): string | undefined {
    return this.contentCache.get(filePath);
  }

  /** Every indexed note as [path, text]. */
  contents(): IterableIterator<[string, string]> {
    return this.contentCache.entries();
  }

  /** Build the full index for a vault. Reads all files via Rust IPC. */
  async indexVault(
    tree: VaultEntry[],
  ): Promise<{ notesIndexed: number; totalLinks: number; totalTags: number }> {
    this.clear();

    const notes = collectNotes(tree);
    const mdPaths = notes.map((n) => n.path);
    const modifiedOf = new Map(notes.map((n) => [n.path, n.modified]));

    // First pass: register all note names
    for (const filePath of mdPaths) {
      const parts = filePath.replace(/\\/g, "/").split("/");
      const fileName = parts[parts.length - 1] ?? "";
      const stem = fileName.replace(/\.(md|markdown)$/, "");
      this.noteNames.set(stem.toLowerCase(), filePath);
    }

    // Second pass: read and parse each file
    for (const filePath of mdPaths) {
      try {
        const content = await readFile(filePath);
        this.contentCache.set(filePath, content);
        this.readAt.set(filePath, modifiedOf.get(filePath) ?? 0);
        const parsed = parseNote(content, filePath);

        this.forwardLinks.set(filePath, parsed.links);
        this.noteTags.set(filePath, parsed.tags);

        for (const tag of parsed.tags) {
          const existing = this.allTags.get(tag) ?? [];
          existing.push(filePath);
          this.allTags.set(tag, existing);
        }

        for (const target of parsed.links) {
          const key = target.toLowerCase();
          const existing = this.backlinks.get(key) ?? [];
          existing.push(filePath);
          this.backlinks.set(key, existing);
        }
      } catch (e) {
        console.error(`[indexer] Failed to index ${filePath}:`, e);
      }
    }

    return {
      notesIndexed: mdPaths.length,
      totalLinks: [...this.forwardLinks.values()].reduce((s, v) => s + v.length, 0),
      totalTags: this.allTags.size,
    };
  }

  /** Re-index a single file after it's been modified or created. */
  async indexFile(filePath: string, content: string) {
    const parts = filePath.replace(/\\/g, "/").split("/");
    const fileName = parts[parts.length - 1] ?? "";
    const stem = fileName.replace(/\.(md|markdown)$/, "");

    // Update name registry
    this.noteNames.set(stem.toLowerCase(), filePath);

    // Remove old entries for this file
    this.dropLinksAndTags(filePath);

    // Re-parse
    this.contentCache.set(filePath, content);
    const parsed = parseNote(content, filePath);

    this.forwardLinks.set(filePath, parsed.links);
    this.noteTags.set(filePath, parsed.tags);

    for (const tag of parsed.tags) {
      const existing = this.allTags.get(tag) ?? [];
      existing.push(filePath);
      this.allTags.set(tag, existing);
    }

    for (const target of parsed.links) {
      const key = target.toLowerCase();
      const existing = this.backlinks.get(key) ?? [];
      existing.push(filePath);
      this.backlinks.set(key, existing);
    }
  }

  /** Remove a file's outgoing links and tags from the reverse maps. */
  private dropLinksAndTags(filePath: string) {
    for (const [key, sources] of this.backlinks) {
      const filtered = sources.filter((s) => s !== filePath);
      if (filtered.length > 0) this.backlinks.set(key, filtered);
      else this.backlinks.delete(key);
    }
    for (const [tag, paths] of this.allTags) {
      const filtered = paths.filter((p) => p !== filePath);
      if (filtered.length > 0) this.allTags.set(tag, filtered);
      else this.allTags.delete(tag);
    }
  }

  /** Forget a note that was deleted or renamed away. */
  removeFile(filePath: string) {
    this.dropLinksAndTags(filePath);
    for (const [name, path] of this.noteNames) {
      if (path === filePath) this.noteNames.delete(name);
    }
    this.forwardLinks.delete(filePath);
    this.noteTags.delete(filePath);
    this.contentCache.delete(filePath);
    this.readAt.delete(filePath);
  }

  /** Make the next `syncWithTree` read this note again, whatever its modified time says. */
  markStale(filePath: string) {
    this.readAt.delete(filePath);
  }

  /**
   * Bring the index in line with a freshly listed tree without re-reading the
   * whole vault: reads only notes that are new or whose modified time moved,
   * and forgets notes that are gone. This is the phone's stand-in for the
   * file watcher (it runs each time the app returns to the foreground), so
   * it has to stay cheap on a large vault. Calls queue up; they never overlap.
   */
  syncWithTree(tree: VaultEntry[]): Promise<{ changed: string[]; removed: string[] }> {
    const run = this.syncQueue.then(() => this.syncNow(tree));
    this.syncQueue = run.catch(() => {});
    return run;
  }

  private async syncNow(tree: VaultEntry[]): Promise<{ changed: string[]; removed: string[] }> {
    const notes = collectNotes(tree);
    const present = new Set(notes.map((n) => n.path));

    const removed = [...this.contentCache.keys()].filter((p) => !present.has(p));
    for (const path of removed) this.removeFile(path);

    const changed: string[] = [];
    for (const note of notes) {
      const known = this.contentCache.has(note.path);
      // A missing modified time (0) can't prove the file is unchanged: read it
      if (known && note.modified && this.readAt.get(note.path) === note.modified) continue;
      try {
        const content = await readFile(note.path);
        if (!known || this.contentCache.get(note.path) !== content) {
          await this.indexFile(note.path, content);
          changed.push(note.path);
        }
        this.readAt.set(note.path, note.modified);
      } catch (e) {
        console.error(`[indexer] Failed to read ${note.path}:`, e);
      }
    }
    return { changed, removed };
  }

  getBacklinks(noteName: string): Backlink[] {
    const sourcePaths = [...new Set(this.backlinks.get(noteName.toLowerCase()) ?? [])];
    return sourcePaths.map((srcPath) => {
      const content = this.contentCache.get(srcPath) ?? "";
      const contexts = extractLinkContext(content, noteName);
      const parts = srcPath.replace(/\\/g, "/").split("/");
      const fileName = parts[parts.length - 1] ?? "";
      const stem = fileName.replace(/\.(md|markdown)$/, "");
      return { path: srcPath, name: stem, contexts };
    });
  }

  getForwardLinks(filePath: string): ForwardLink[] {
    const targets = this.forwardLinks.get(filePath) ?? [];
    return targets.map((target) => {
      const resolved = this.noteNames.get(target.toLowerCase()) ?? null;
      return { target, resolved_path: resolved, exists: resolved !== null };
    });
  }

  getAllNoteNames(): NoteName[] {
    return [...this.noteNames.entries()].map(([name, path]) => ({ name, path }));
  }

  getAllTags(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [tag, paths] of this.allTags) {
      result[tag] = paths.length;
    }
    return result;
  }

  getGraphData(): GraphData {
    const nodes: GraphData["nodes"] = [];
    const nodeIds = new Set<string>();

    for (const [name, path] of this.noteNames) {
      const linkCount =
        (this.forwardLinks.get(path)?.length ?? 0) +
        (this.backlinks.get(name)?.length ?? 0);
      const parts = path.replace(/\\/g, "/").split("/");
      const fileName = parts[parts.length - 1] ?? "";
      const label = fileName.replace(/\.(md|markdown)$/, "");
      nodes.push({ id: path, label, links: linkCount });
      nodeIds.add(path);
    }

    const edges: GraphData["edges"] = [];
    for (const [sourcePath, targets] of this.forwardLinks) {
      if (!nodeIds.has(sourcePath)) continue;
      for (const target of targets) {
        const resolved = this.noteNames.get(target.toLowerCase());
        if (resolved && nodeIds.has(resolved)) {
          edges.push({ source: sourcePath, target: resolved });
        }
      }
    }

    return { nodes, edges };
  }
}

/** Module-level singleton. */
export const linkIndex = new LinkIndex();
