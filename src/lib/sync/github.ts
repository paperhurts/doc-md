/**
 * The GitHub REST calls sync makes, as typed functions over `SyncHost.api`.
 *
 * Only the Git Database API is used for content (refs, trees, blobs,
 * commits), plus one Contents API call to put the first commit into an empty
 * repository, which the Git Database API refuses to do. Paths here are
 * relative to the repo; the host adds `/repos/<owner>/<name>/` and the token.
 */
import { base64ToBytes } from "./gitBlob";
import type { ApiResponse, RelPath, Sha, SyncHost } from "./types";

export type GitHubErrorKind = "auth" | "rate-limited" | "http";

/** A GitHub answer the engine cannot carry on from. The message never holds note text. */
export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubErrorKind,
    readonly status: number,
    message: string,
    /** Seconds to wait, for "rate-limited". */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/**
 * GitHub could not be reached at all (no network, a timeout). A host throws
 * this from any call that needed the network; the pass then ends as
 * "offline" and is tried again later.
 */
export class NetworkError extends Error {
  constructor(message = "Could not reach GitHub.") {
    super(message);
    this.name = "NetworkError";
  }
}

/** GitHub's own one-line explanation from an error body, if it sent one. */
function apiMessage(res: ApiResponse): string {
  try {
    const parsed = JSON.parse(res.body) as { message?: unknown };
    return typeof parsed.message === "string" ? parsed.message.slice(0, 200) : "";
  } catch {
    return "";
  }
}

/** True for a 403/429 that is GitHub throttling us rather than refusing the token. */
export function isRateLimit(res: ApiResponse): boolean {
  if (res.status !== 403 && res.status !== 429) return false;
  return res.status === 429 || res.retryAfter != null || /rate limit/i.test(apiMessage(res));
}

/** Turn an unexpected response into the error the engine reports. */
export function toError(res: ApiResponse, doing: string): GitHubError {
  const detail = apiMessage(res);
  const suffix = detail ? `: ${detail}` : "";
  if (isRateLimit(res)) {
    return new GitHubError("rate-limited", res.status, `GitHub asked to slow down${suffix}`, res.retryAfter ?? null);
  }
  if (res.status === 401) {
    return new GitHubError("auth", 401, "GitHub rejected the token. Connect again with a new one.");
  }
  if (res.status === 403) {
    return new GitHubError("auth", 403, `The token is not allowed to ${doing}${suffix}`);
  }
  return new GitHubError("http", res.status, `GitHub answered ${res.status} when asked to ${doing}${suffix}`);
}

function parse<T>(res: ApiResponse, doing: string): T {
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new GitHubError("http", res.status, `GitHub sent an unreadable answer when asked to ${doing}`);
  }
}

// ----------------------------------------------------------------------- refs

export type RefResult =
  /** The ETag still matches: the head is the one we already know. */
  | { kind: "unchanged" }
  | { kind: "head"; sha: string; etag: string | null }
  /** No commits yet, or no such branch. */
  | { kind: "empty" };

/** Where the branch points. With `etag`, an unchanged head costs nothing against the rate limit. */
export async function getRef(host: SyncHost, branch: string, etag: string | null): Promise<RefResult> {
  const res = await host.api("GET", `git/ref/heads/${branch}`, undefined, etag);
  if (res.status === 304) return { kind: "unchanged" };
  // 409: "Git Repository is empty". 404: the repo has commits but not this branch.
  if (res.status === 409 || res.status === 404) return { kind: "empty" };
  if (res.status !== 200) throw toError(res, "read the branch");
  const body = parse<{ object?: { sha?: string } }>(res, "read the branch");
  if (!body.object?.sha) throw new GitHubError("http", 200, "GitHub sent a branch without a commit");
  return { kind: "head", sha: body.object.sha, etag: res.etag ?? null };
}

/** Move the branch to `sha`, only if that is a fast-forward. False when someone else pushed first. */
export async function updateRef(host: SyncHost, branch: string, sha: string): Promise<boolean> {
  const res = await host.api("PATCH", `git/refs/heads/${branch}`, { sha, force: false });
  if (res.status === 200) return true;
  // GitHub answers 422 "Update is not a fast forward"; 409 is documented for the same call
  if (res.status === 422 || res.status === 409) return false;
  throw toError(res, "update the branch");
}

// ---------------------------------------------------------------------- trees

export interface TreeEntry {
  path: RelPath;
  mode: string;
  type: string;
  sha: Sha;
  size?: number;
}

export interface Tree {
  sha: string;
  entries: TreeEntry[];
  truncated: boolean;
}

/** The whole tree of a commit (or tree), every folder included. */
export async function getTree(host: SyncHost, commitOrTree: string): Promise<Tree> {
  const res = await host.api("GET", `git/trees/${commitOrTree}?recursive=1`);
  if (res.status !== 200) throw toError(res, "list the repository");
  const body = parse<{ sha: string; tree?: TreeEntry[]; truncated?: boolean }>(res, "list the repository");
  // An answer without a listing is a broken answer. Reading it as "no files"
  // would make every local file look deleted in the repository.
  if (typeof body.sha !== "string" || !Array.isArray(body.tree)) {
    throw new GitHubError("http", 200, "GitHub sent a listing of the repository that sync cannot read");
  }
  return { sha: body.sha, entries: body.tree, truncated: body.truncated === true };
}

/**
 * True when `head` is `ancestor` or was built on top of it: the branch only
 * moved forward since `ancestor`. False when the history was rewritten (a
 * force push), the branch was moved back, or `ancestor` is no longer in the
 * repository at all (it was deleted and created again).
 */
export async function descendsFrom(host: SyncHost, ancestor: string, head: string): Promise<boolean> {
  const res = await host.api("GET", `compare/${ancestor}...${head}?per_page=1`);
  if (res.status === 404) return false;
  if (res.status !== 200) throw toError(res, "read the history");
  const status = parse<{ status?: string }>(res, "read the history").status;
  return status === "ahead" || status === "identical";
}

/**
 * One change to a tree: a blob by SHA, new text written by GitHub, or a delete
 * (`sha: null`). Whatever it was before, it is a plain file then: the backend
 * lets nothing else through (`check_tree_body` in src-tauri/src/sync/github.rs).
 */
export type TreeChange =
  | { path: RelPath; sha: Sha }
  | { path: RelPath; content: string }
  | { path: RelPath; sha: null };

/** A new tree: `baseTree` with `changes` applied. Resolves to its SHA. */
export async function createTree(
  host: SyncHost,
  baseTree: string | null,
  changes: TreeChange[],
): Promise<string> {
  const tree = changes.map((change) => ({ mode: "100644", type: "blob", ...change }));
  const res = await host.api("POST", "git/trees", baseTree ? { base_tree: baseTree, tree } : { tree });
  if (res.status !== 201) throw toError(res, "write files");
  return parse<{ sha: string }>(res, "write files").sha;
}

// ---------------------------------------------------------------------- blobs

/** The bytes of a blob. */
export async function getBlob(host: SyncHost, sha: Sha): Promise<Uint8Array> {
  const res = await host.api("GET", `git/blobs/${sha}`);
  if (res.status !== 200) throw toError(res, "read a file");
  const body = parse<{ content?: string; encoding?: string }>(res, "read a file");
  if (body.encoding !== "base64" || typeof body.content !== "string") {
    throw new GitHubError("http", 200, "GitHub sent a file in an encoding sync does not know");
  }
  return base64ToBytes(body.content);
}

// -------------------------------------------------------------------- commits

/** A commit on top of `parent`. Resolves to its SHA. */
export async function createCommit(
  host: SyncHost,
  message: string,
  tree: string,
  parent: string,
): Promise<string> {
  const res = await host.api("POST", "git/commits", { message, tree, parents: [parent] });
  if (res.status !== 201) throw toError(res, "record the change");
  return parse<{ sha: string }>(res, "record the change").sha;
}

/** What a commit list tells sync about one commit. */
export interface CommitSummary {
  sha: string;
  message: string;
  /** Committer date in ms since the epoch; 0 when unreadable. */
  date: number;
}

interface RawCommit {
  sha: string;
  commit?: { message?: string; committer?: { date?: string } };
}

function summarize(raw: RawCommit): CommitSummary {
  const date = Date.parse(raw.commit?.committer?.date ?? "");
  return { sha: raw.sha, message: raw.commit?.message ?? "", date: Number.isNaN(date) ? 0 : date };
}

const PAGE = 100;

/** Commits reachable from `head` but not from `base`, at most `maxPages` pages of them. */
export async function commitsBetween(
  host: SyncHost,
  base: string,
  head: string,
  maxPages: number,
): Promise<CommitSummary[]> {
  const out: CommitSummary[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await host.api("GET", `compare/${base}...${head}?per_page=${PAGE}&page=${page}`);
    // The old head is gone from the repo (history rewritten): no times to read
    if (res.status === 404) return out;
    if (res.status !== 200) throw toError(res, "read the history");
    const commits = parse<{ commits?: RawCommit[] }>(res, "read the history").commits ?? [];
    out.push(...commits.map(summarize));
    if (commits.length < PAGE) break;
  }
  return out;
}

/**
 * Commits from `head` backwards, newest first, page by page, until `enough`
 * says so or `maxPages` is reached.
 */
export async function commitsFrom(
  host: SyncHost,
  head: string,
  maxPages: number,
  enough: (soFar: CommitSummary[]) => boolean,
): Promise<CommitSummary[]> {
  const out: CommitSummary[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await host.api("GET", `commits?sha=${head}&per_page=${PAGE}&page=${page}`);
    if (res.status !== 200) throw toError(res, "read the history");
    const commits = parse<RawCommit[]>(res, "read the history");
    out.push(...commits.map(summarize));
    if (commits.length < PAGE || enough(out)) break;
  }
  return out;
}

// ----------------------------------------------------------- empty repository

/** Sync leaves this file in every repo it writes to; see `seedRepo`. */
export const ATTRIBUTES_PATH = ".gitattributes";
/**
 * `* -text` tells git never to convert line endings. Without it, a clone of
 * the notes repo on Windows could rewrite every note's line endings, and
 * every note would then look edited.
 */
export const ATTRIBUTES_CONTENT = "* -text\n";

/**
 * Put the first commit into an empty repository. The Git Database API cannot
 * (it answers 409 until a commit exists), the Contents API can. The file is
 * a dot-file, so it never shows up in a vault.
 */
export async function seedRepo(host: SyncHost, branch: string): Promise<void> {
  const res = await host.api("PUT", `contents/${ATTRIBUTES_PATH}`, {
    message: "Set up notes sync",
    // base64 of ATTRIBUTES_CONTENT
    content: btoa(ATTRIBUTES_CONTENT),
    branch,
  });
  // 422: the file is already there, so another device got here first
  if (res.status !== 201 && res.status !== 200 && res.status !== 422) {
    throw toError(res, "set up the repository");
  }
}

// ------------------------------------------------------------ commit messages

const TIMES_PREFIX = "doc-md-times: ";
/** Characters of a blob SHA kept in a commit message: enough to tell versions of one file apart. */
const SHA_PREFIX = 10;

/** When one version of a file was last edited, as recorded by the device that pushed it. */
export interface EditStamp {
  /** ms since the epoch */
  time: number;
  /** Blob SHA of that version (in a parsed message: its first characters). */
  sha: Sha;
}

/**
 * The message of a sync commit: `Sync from <device>`, then one line a
 * pulling device can read: for each pushed file, when it was last edited and
 * which version that was. Git keeps no per-file times, and without them
 * every pulled note would look edited just now. The version is recorded so
 * a time is only ever attached to the exact content it describes: a later
 * edit made on github.com never inherits an older time.
 */
export function buildCommitMessage(device: string, stamps: Map<RelPath, EditStamp>): string {
  const subject = `Sync from ${device.replace(/\s+/g, " ").trim() || "doc-md"}`;
  if (stamps.size === 0) return subject;
  const sorted = [...stamps.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, stamp]) => [path, [stamp.time, stamp.sha.slice(0, SHA_PREFIX)]]);
  return `${subject}\n\n${TIMES_PREFIX}${JSON.stringify(Object.fromEntries(sorted))}`;
}

/** The device and edit stamps a sync commit recorded; empty for any other commit. */
export function parseCommitMessage(message: string): {
  device: string | null;
  stamps: Map<RelPath, EditStamp>;
} {
  const lines = message.split("\n");
  const subject = /^Sync from (.+)$/.exec(lines[0]?.trim() ?? "");
  const stamps = new Map<RelPath, EditStamp>();
  const line = lines.find((l) => l.startsWith(TIMES_PREFIX));
  if (line) {
    try {
      const parsed: unknown = JSON.parse(line.slice(TIMES_PREFIX.length));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [path, value] of Object.entries(parsed)) {
          if (!Array.isArray(value)) continue;
          const [time, sha] = value as unknown[];
          if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) continue;
          if (typeof sha !== "string" || !/^[0-9a-f]{4,40}$/.test(sha)) continue;
          stamps.set(path, { time, sha });
        }
      }
    } catch {
      // Not ours, or damaged: no times from this commit
    }
  }
  return { device: subject ? subject[1].trim() : null, stamps };
}
