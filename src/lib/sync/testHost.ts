/**
 * An in-memory vault that implements `SyncHost` against a `FakeGitHub`:
 * the "device" in the sync core's tests. Two of them on one `FakeGitHub`
 * are two devices sharing a notes repo.
 *
 * Test support only; the app's real host is `stores/sync.svelte.ts` + Rust.
 */
import { base64ToBytes, bytesToBase64, decodeUtf8, gitBlobSha, utf8 } from "./gitBlob";
import type { FakeGitHub } from "./fakeGitHub";
import { NetworkError } from "./github";
import type { OwnChange } from "./ownChanges";
import { looseKey } from "./plan";
import type {
  ApiResponse,
  ApplyResult,
  HttpMethod,
  LocalChange,
  LocalScan,
  RelPath,
  Sha,
  SyncHost,
  SyncState,
} from "./types";

interface MemoryFile {
  bytes: Uint8Array;
  modified: number;
}

export class MemoryVault implements SyncHost {
  files = new Map<RelPath, MemoryFile>();
  state: SyncState | null = null;
  /** Paths with unsaved text in an editor: changes to them are skipped. */
  busy = new Set<RelPath>();
  /** The device's clock, ms. Tests move it by hand. */
  time = Date.UTC(2026, 11, 11, 12, 0, 0);
  /** When true, every GitHub call fails as if there were no network. */
  offline = false;
  /** Runs before each local change: the place to simulate a save landing mid-sync. */
  beforeApply: ((change: LocalChange) => void) | null = null;
  /** Files that exist but cannot be read right now (locked by another program, no permission). */
  unreadable = new Set<RelPath>();
  /** Files or folders that the scan leaves out, with everything in them: a link, or not to be looked at. */
  leftOut = new Map<RelPath, LocalScan["leftOut"][number]["why"]>();
  /** A disk that does not tell capitals apart, like that of Windows and macOS: a path spelled in another way is refused. */
  oneSpelling = false;
  /** Sizes to report from the scan instead of the real ones (a "60 MB" file without 60 MB). */
  reportedSize = new Map<RelPath, number>();
  /** What was done in doc-md itself (`take`, `move`). */
  own: OwnChange[] = [];
  /** Every change made to the vault by sync, in order. */
  applied: LocalChange[] = [];
  /** Paths given to `hash`, one entry per call. */
  hashed: RelPath[][] = [];
  /** Waits requested through `sleep`, ms. */
  slept: number[] = [];

  constructor(readonly github: FakeGitHub) {}

  // --------------------------------------------------------- test conveniences

  /** Save a file, as the user (or the app) would. */
  write(path: RelPath, content: string | Uint8Array, modified = this.time): void {
    this.files.set(path, { bytes: typeof content === "string" ? utf8(content) : content, modified });
  }

  remove(path: RelPath): void {
    this.files.delete(path);
  }

  /** Delete a file, or a folder with everything in it, as the user does in doc-md. */
  take(path: RelPath): void {
    const files = this.paths().filter((file) => file === path || file.startsWith(`${path}/`));
    this.own.push({ kind: "deleted", files: files.map((file) => [looseKey(file), this.shaOf(file) as Sha, null]) });
    for (const file of files) this.remove(file);
  }

  /** Rename or move a file, or a folder with everything in it, as the user does in doc-md. */
  move(from: RelPath, to: RelPath): void {
    const files: [string, Sha, string][] = [];
    for (const path of this.paths()) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const target = to + path.slice(from.length);
      files.push([looseKey(path), this.shaOf(path) as Sha, looseKey(target)]);
      this.files.set(target, this.files.get(path) as MemoryFile);
      this.remove(path);
    }
    this.own.push({ kind: "moved", files });
  }

  text(path: RelPath): string | null {
    const file = this.files.get(path);
    return file ? decodeUtf8(file.bytes) : null;
  }

  modified(path: RelPath): number | undefined {
    return this.files.get(path)?.modified;
  }

  paths(): RelPath[] {
    return [...this.files.keys()].sort();
  }

  private shaOf(path: RelPath): Sha | null {
    const file = this.files.get(path);
    return file ? gitBlobSha(file.bytes) : null;
  }

  // ------------------------------------------------------------------ SyncHost

  async api(method: HttpMethod, path: string, body?: unknown, etag?: string | null): Promise<ApiResponse> {
    if (this.offline) throw new NetworkError();
    try {
      return this.github.handle(method, path, body, etag);
    } catch (e) {
      // A test's `intercept` threw: the connection dropped mid-request
      throw new NetworkError(e instanceof Error ? e.message : String(e));
    }
  }

  async scan(): Promise<LocalScan> {
    const left = [...this.leftOut.keys()];
    const files = [...this.files]
      .filter(([path]) => !left.some((out) => path === out || path.startsWith(`${out}/`)))
      .map(([path, file]) => ({
        path,
        size: this.reportedSize.get(path) ?? file.bytes.length,
        modified: file.modified,
      }));
    return { files, leftOut: [...this.leftOut].map(([path, why]) => ({ path, why })) };
  }

  async hash(paths: RelPath[]): Promise<Record<RelPath, Sha | null>> {
    this.hashed.push([...paths]);
    const entries: [RelPath, Sha | null][] = [];
    for (const path of paths) {
      const sha = this.shaOf(path);
      if (sha) entries.push([path, this.unreadable.has(path) ? null : sha]);
    }
    return Object.fromEntries(entries);
  }

  async readText(path: RelPath): Promise<string | null> {
    if (this.unreadable.has(path)) throw new Error(`Read error: ${path} is in use`);
    return this.text(path);
  }

  async uploadBlob(path: RelPath): Promise<{ sha: Sha } | { error: ApiResponse } | { missing: true }> {
    const file = this.files.get(path);
    if (!file) return { missing: true };
    const res = await this.api("POST", "git/blobs", {
      content: bytesToBase64(file.bytes),
      encoding: "base64",
    });
    if (res.status !== 201) return { error: res };
    return { sha: (JSON.parse(res.body) as { sha: Sha }).sha };
  }

  async applyLocal(change: LocalChange): Promise<ApplyResult> {
    this.beforeApply?.(change);
    // Like the real backend: a file that cannot be read cannot be checked, so it is not replaced
    if (this.unreadable.has(change.path)) return "skipped";
    if (this.busy.has(change.path)) return "skipped";
    if (change.kind === "respell") return this.respell(change);
    if (this.oneSpelling && this.spelledOtherwise(change.path)) return "skipped";
    if (this.shaOf(change.path) !== change.expect) return "skipped";

    if (change.kind === "delete") {
      this.files.delete(change.path);
    } else if (change.kind === "writeText") {
      this.write(change.path, change.text, change.modified ?? this.time);
    } else {
      const res = await this.api("GET", `git/blobs/${change.sha}`);
      if (res.status !== 200) throw new Error(`download failed: ${res.status}`);
      const body = JSON.parse(res.body) as { content: string };
      this.write(change.path, base64ToBytes(body.content), change.modified ?? this.time);
    }
    this.applied.push(change);
    return "applied";
  }

  /** Is `path`, or a folder on the way to it, here in other capitals? (`inside` in src-tauri/src/sync/files.rs) */
  private spelledOtherwise(path: RelPath): boolean {
    const parts = path.split("/");
    return [...this.paths(), ...this.leftOut.keys()].some((other) =>
      other.split("/").some((name, i, names) => {
        const [here, wanted] = [names, parts].map((all) => all.slice(0, i + 1).join("/"));
        return here !== wanted && here.toLowerCase() === wanted.toLowerCase();
      }),
    );
  }

  private respell(change: Extract<LocalChange, { kind: "respell" }>): ApplyResult {
    const { path: from, to } = change;
    if (this.leftOut.has(from)) throw new Error(`Path goes through a link: ${from}`);
    const all = [...this.paths(), ...this.leftOut.keys()];
    const within = (folder: RelPath) => all.filter((path) => path === folder || path.startsWith(`${folder}/`));
    if (within(from).length === 0 || within(to).length > 0 || from.toLowerCase() !== to.toLowerCase()) return "skipped";
    const move = <T>(entries: Map<RelPath, T>, path: RelPath) => {
      if (!entries.has(path)) return;
      const entry = entries.get(path)!;
      entries.delete(path);
      entries.set(to + path.slice(from.length), entry);
    };
    for (const path of within(from)) {
      move(this.files, path);
      move(this.leftOut, path);
    }
    this.applied.push(change);
    return "applied";
  }

  ownChanges(): readonly OwnChange[] {
    return this.own;
  }

  async loadState(): Promise<SyncState | null> {
    return this.state ? (JSON.parse(JSON.stringify(this.state)) as SyncState) : null;
  }

  async saveState(state: SyncState): Promise<void> {
    this.state = JSON.parse(JSON.stringify(state)) as SyncState;
  }

  now(): number {
    return this.time;
  }

  async sleep(ms: number): Promise<void> {
    this.slept.push(ms);
  }
}
