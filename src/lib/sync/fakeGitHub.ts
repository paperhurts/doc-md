/**
 * An in-memory GitHub repository that answers the REST calls sync makes.
 *
 * It backs the sync core's unit tests ("a fake GitHub", issue #21) and the
 * browser mock mode, where it plays the notes repo so the connect and sync
 * screens can be used without a network. It keeps real git blob SHAs, so the
 * engine's comparisons mean what they mean against the real thing; tree and
 * commit ids are only unique, not git's.
 *
 * Behaviour copied from GitHub where sync depends on it:
 * - an empty repository answers 409 to Git Database calls;
 * - a ref read with a matching `If-None-Match` answers 304;
 * - a ref update that is not a fast-forward answers 422;
 * - deleting a path that is not in the tree answers 422;
 * - blob content comes back base64 with line breaks.
 *
 * And from doc-md's own backend, which every call goes through: a tree may only
 * get plain files (`check_tree_body` in src-tauri/src/sync/github.rs).
 */
import { base64ToBytes, bytesToBase64, decodeUtf8, gitBlobSha, sha1Hex, utf8 } from "./gitBlob";
import type { ApiResponse, HttpMethod, RelPath, Sha } from "./types";

interface FakeCommit {
  tree: string;
  parents: string[];
  message: string;
  /** ms since the epoch */
  date: number;
}

type Files = Map<RelPath, Sha>;

const json = (status: number, body: unknown, extra: Partial<ApiResponse> = {}): ApiResponse => ({
  status,
  body: JSON.stringify(body),
  etag: null,
  retryAfter: null,
  ...extra,
});

const fail = (status: number, message: string): ApiResponse => json(status, { message });

/** GitHub wraps base64 blob content at 60 characters. */
function wrap(base64: string): string {
  return (base64.match(/.{1,60}/g) ?? []).join("\n") + (base64 ? "\n" : "");
}

export class FakeGitHub {
  private blobs = new Map<Sha, Uint8Array>();
  private trees = new Map<string, Files>();
  private commits = new Map<string, FakeCommit>();
  private refs = new Map<string, string>();
  private serial = 0;

  readonly defaultBranch: string;
  /** Every request received, oldest first. */
  requests: { method: HttpMethod; path: string }[] = [];
  /**
   * Runs before each request. Return a response to answer in the repo's
   * place (an outage, a rate limit), or nothing to let it through. It may
   * also change the repo first: that is another device pushing mid-sync.
   */
  intercept: ((method: HttpMethod, path: string, body: unknown) => ApiResponse | void) | null = null;
  /** A recursive tree listing with more entries than this reports `truncated`. */
  treeLimit = Infinity;
  /** Files that git does not take for plain ones: "100755" (executable), "120000" (a link), "160000" (a submodule). */
  modes = new Map<RelPath, string>();
  /** Time source for commit dates. */
  clock: () => number = () => Date.now();

  constructor(defaultBranch = "main") {
    this.defaultBranch = defaultBranch;
  }

  // ------------------------------------------------- helpers for tests / mock

  /** Head commit of a branch, or null when it has none. */
  head(branch = this.defaultBranch): string | null {
    return this.refs.get(branch) ?? null;
  }

  /** Every file on a branch as path → bytes. */
  files(branch = this.defaultBranch): Map<RelPath, Uint8Array> {
    const out = new Map<RelPath, Uint8Array>();
    const head = this.head(branch);
    if (!head) return out;
    for (const [path, sha] of this.trees.get(this.commits.get(head)!.tree)!) {
      out.set(path, this.blobs.get(sha)!);
    }
    return out;
  }

  /** A file's text on a branch, or null when it is not there (or not text). */
  text(path: RelPath, branch = this.defaultBranch): string | null {
    const bytes = this.files(branch).get(path);
    return bytes ? decodeUtf8(bytes) : null;
  }

  /** Paths on a branch, sorted. */
  paths(branch = this.defaultBranch): RelPath[] {
    return [...this.files(branch).keys()].sort();
  }

  /** Commit messages on a branch, newest first. */
  log(branch = this.defaultBranch): string[] {
    return this.chain(this.head(branch)).map((sha) => this.commits.get(sha)!.message);
  }

  /** Number of requests whose method and path start match. */
  count(method: HttpMethod, pathPrefix = ""): number {
    return this.requests.filter((r) => r.method === method && r.path.startsWith(pathPrefix)).length;
  }

  /**
   * Commit changes straight into the repo, as another device (or a person on
   * github.com) would: text or bytes to write, null to delete. Resolves to
   * the new commit's SHA.
   */
  commitFiles(
    changes: Record<RelPath, string | Uint8Array | null>,
    message = "Edited on github.com",
    branch = this.defaultBranch,
  ): string {
    const parent = this.head(branch);
    const files: Files = new Map(parent ? this.trees.get(this.commits.get(parent)!.tree)! : []);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) files.delete(path);
      else files.set(path, this.storeBlob(typeof content === "string" ? utf8(content) : content));
    }
    const commit = this.storeCommit({
      tree: this.storeTree(files),
      parents: parent ? [parent] : [],
      message,
      date: this.clock(),
    });
    this.refs.set(branch, commit);
    return commit;
  }

  /**
   * Replace the branch with a brand-new history holding only `files`: what a
   * force push, or deleting and recreating the repository, looks like to a
   * device that synced before.
   */
  rewriteHistory(files: Record<RelPath, string>, message = "Start over", branch = this.defaultBranch): string {
    const tree: Files = new Map();
    for (const [path, text] of Object.entries(files)) tree.set(path, this.storeBlob(utf8(text)));
    const commit = this.storeCommit({ tree: this.storeTree(tree), parents: [], message, date: this.clock() });
    this.refs.set(branch, commit);
    return commit;
  }

  // ------------------------------------------------------------ object store

  private storeBlob(bytes: Uint8Array): Sha {
    const sha = gitBlobSha(bytes);
    this.blobs.set(sha, bytes);
    return sha;
  }

  private storeTree(files: Files): string {
    const listing = [...files.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, sha]) => `${path}\0${sha}\n`)
      .join("");
    const id = sha1Hex(utf8(`tree\0${listing}`));
    this.trees.set(id, new Map(files));
    return id;
  }

  private storeCommit(commit: FakeCommit): string {
    const id = sha1Hex(utf8(`commit\0${JSON.stringify(commit)}\0${this.serial++}`));
    this.commits.set(id, commit);
    return id;
  }

  /** `sha` and its first-parent ancestors, newest first. */
  private chain(sha: string | null): string[] {
    const out: string[] = [];
    for (let at = sha; at; at = this.commits.get(at)?.parents[0] ?? null) out.push(at);
    return out;
  }

  private isAncestor(ancestor: string, of: string): boolean {
    const seen = new Set<string>();
    const stack = [of];
    while (stack.length) {
      const at = stack.pop()!;
      if (at === ancestor) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(this.commits.get(at)?.parents ?? []));
    }
    return false;
  }

  /** A commit SHA, tree id or branch name → the tree id it stands for. */
  private resolveTree(name: string): string | null {
    if (this.trees.has(name)) return name;
    const commit = this.commits.get(this.refs.get(name) ?? name);
    return commit ? commit.tree : null;
  }

  // ----------------------------------------------------------------- the API

  /** Answer one REST call. `path` is relative to the repo, as `SyncHost.api` takes it. */
  handle(method: HttpMethod, path: string, body?: unknown, etag?: string | null): ApiResponse {
    this.requests.push({ method, path });
    const early = this.intercept?.(method, path, body);
    if (early) return early;

    const [route, query = ""] = path.split("?");
    const params = new URLSearchParams(query);
    const data = (body ?? {}) as Record<string, unknown>;
    const empty = this.commits.size === 0;
    let m: RegExpExecArray | null;

    if (method === "GET" && (m = /^git\/ref\/heads\/(.+)$/.exec(route))) {
      if (empty) return fail(409, "Git Repository is empty.");
      const sha = this.refs.get(m[1]);
      if (!sha) return fail(404, "Not Found");
      const tag = `W/"${sha}"`;
      if (etag && etag === tag) return { status: 304, body: "", etag: tag, retryAfter: null };
      return json(200, { ref: `refs/heads/${m[1]}`, object: { type: "commit", sha } }, { etag: tag });
    }

    if (method === "PATCH" && (m = /^git\/refs\/heads\/(.+)$/.exec(route))) {
      const current = this.refs.get(m[1]);
      const sha = String(data.sha ?? "");
      if (!current) return fail(422, "Reference does not exist");
      if (!this.commits.has(sha)) return fail(422, "Object does not exist");
      if (data.force !== true && !this.isAncestor(current, sha)) {
        return fail(422, "Update is not a fast forward");
      }
      this.refs.set(m[1], sha);
      return json(200, { ref: `refs/heads/${m[1]}`, object: { type: "commit", sha } });
    }

    if (method === "GET" && (m = /^git\/trees\/(.+)$/.exec(route))) {
      if (empty) return fail(409, "Git Repository is empty.");
      const id = this.resolveTree(m[1]);
      if (!id) return fail(404, "Not Found");
      return json(200, this.listTree(id, params.get("recursive") === "1"));
    }

    if (method === "POST" && route === "git/trees") {
      if (empty) return fail(409, "Git Repository is empty.");
      return this.createTree(data);
    }

    if (method === "GET" && (m = /^git\/blobs\/([0-9a-f]{40})$/.exec(route))) {
      const bytes = this.blobs.get(m[1]);
      if (!bytes) return fail(404, "Not Found");
      return json(200, {
        sha: m[1],
        size: bytes.length,
        encoding: "base64",
        content: wrap(bytesToBase64(bytes)),
      });
    }

    if (method === "POST" && route === "git/blobs") {
      if (empty) return fail(409, "Git Repository is empty.");
      const content = String(data.content ?? "");
      const bytes = data.encoding === "base64" ? base64ToBytes(content) : utf8(content);
      return json(201, { sha: this.storeBlob(bytes) });
    }

    if (method === "POST" && route === "git/commits") {
      if (empty) return fail(409, "Git Repository is empty.");
      const tree = String(data.tree ?? "");
      const parents = Array.isArray(data.parents) ? data.parents.map(String) : [];
      if (!this.trees.has(tree)) return fail(422, "Tree SHA does not exist");
      if (parents.some((p) => !this.commits.has(p))) return fail(422, "Parent SHA does not exist");
      const sha = this.storeCommit({
        tree,
        parents,
        message: String(data.message ?? ""),
        date: this.clock(),
      });
      return json(201, { sha });
    }

    if (method === "GET" && route === "commits") {
      if (empty) return fail(409, "Git Repository is empty.");
      const start = params.get("sha") ?? this.defaultBranch;
      const from = this.commits.has(start) ? start : (this.refs.get(start) ?? null);
      if (!from) return fail(404, "Not Found");
      const perPage = Number(params.get("per_page") ?? 30);
      const page = Number(params.get("page") ?? 1);
      const all = this.chain(from);
      return json(
        200,
        all.slice((page - 1) * perPage, page * perPage).map((sha) => this.describe(sha)),
      );
    }

    if (method === "GET" && (m = /^compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(route))) {
      const [, base, head] = m;
      if (!this.commits.has(base) || !this.commits.has(head)) return fail(404, "Not Found");
      const status =
        base === head
          ? "identical"
          : this.isAncestor(base, head)
            ? "ahead"
            : this.isAncestor(head, base)
              ? "behind"
              : "diverged";
      return json(200, { status, commits: [] });
    }

    if (method === "PUT" && (m = /^contents\/(.+)$/.exec(route))) {
      const branch = String(data.branch ?? this.defaultBranch);
      const filePath = m[1];
      const parent = this.refs.get(branch) ?? null;
      const files: Files = new Map(parent ? this.trees.get(this.commits.get(parent)!.tree)! : []);
      // Without the file's current SHA, GitHub refuses to replace an existing file
      if (files.has(filePath) && data.sha === undefined) return fail(422, '"sha" wasn\'t supplied.');
      files.set(filePath, this.storeBlob(base64ToBytes(String(data.content ?? ""))));
      const commit = this.storeCommit({
        tree: this.storeTree(files),
        parents: parent ? [parent] : [],
        message: String(data.message ?? ""),
        date: this.clock(),
      });
      this.refs.set(branch, commit);
      return json(201, { content: { path: filePath }, commit: { sha: commit } });
    }

    return fail(404, `Not Found (the fake has no route for ${method} ${route})`);
  }

  private describe(sha: string) {
    const commit = this.commits.get(sha)!;
    return {
      sha,
      commit: {
        message: commit.message,
        committer: { date: new Date(commit.date).toISOString() },
      },
    };
  }

  private listTree(id: string, recursive: boolean) {
    const files = this.trees.get(id)!;
    const entries: { path: string; mode: string; type: string; sha: string; size?: number }[] = [];
    const folders = new Set<string>();
    for (const [path, sha] of files) {
      const parts = path.split("/");
      for (let depth = 1; depth < parts.length; depth++) folders.add(parts.slice(0, depth).join("/"));
      const mode = this.modes.get(path) ?? "100644";
      entries.push({ path, mode, type: mode === "160000" ? "commit" : "blob", sha, size: this.blobs.get(sha)!.length });
    }
    // Like GitHub, a recursive listing names the folders too
    for (const folder of folders) {
      entries.push({ path: folder, mode: "040000", type: "tree", sha: sha1Hex(utf8(`dir\0${folder}`)) });
    }
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const shown = recursive ? entries : entries.filter((e) => !e.path.includes("/"));
    const truncated = shown.length > this.treeLimit;
    return { sha: id, tree: truncated ? shown.slice(0, this.treeLimit) : shown, truncated };
  }

  private createTree(data: Record<string, unknown>): ApiResponse {
    let files: Files = new Map();
    if (data.base_tree !== undefined) {
      const base = this.trees.get(String(data.base_tree));
      if (!base) return fail(404, "Not Found");
      files = new Map(base);
    }
    const changes = Array.isArray(data.tree) ? (data.tree as Record<string, unknown>[]) : [];
    for (const change of changes) {
      const path = String(change.path ?? "");
      if (!path) return fail(422, "Invalid tree info");
      if (change.mode !== "100644" || change.type !== "blob" || /[\\\u0000-\u001f\u007f]/.test(path)) {
        throw new Error("Not a tree sync writes");
      }
      if (typeof change.content === "string") {
        files.set(path, this.storeBlob(utf8(change.content)));
      } else if (change.sha === null) {
        if (!files.has(path)) return fail(422, "GitRPC::BadObjectState");
        files.delete(path);
      } else {
        const sha = String(change.sha ?? "");
        if (!this.blobs.has(sha)) return fail(422, "tree.sha is not a valid blob");
        files.set(path, sha);
      }
    }
    if (files.size === 0) return fail(422, "Invalid tree info");
    const id = this.storeTree(files);
    return json(201, this.listTree(id, false));
  }
}
