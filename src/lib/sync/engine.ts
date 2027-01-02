/**
 * One sync pass between a vault and its GitHub repo (docs/MOBILE.md → Sync
 * engine, issue #21).
 *
 * The pass compares three things per file: what both sides had at the last
 * sync (the base), what the vault has now, and what the repo has now. From
 * that it pulls, pushes, merges, or keeps both versions. The rules it never
 * breaks:
 *
 * - A local file is only replaced or deleted through `host.applyLocal`,
 *   which refuses when the file changed since the scan or has unsaved text.
 * - The base only ever records a path when both sides hold the same bytes.
 *   Anything else is looked at again next pass, so stopping anywhere (no
 *   network, the app killed, a rate limit) leaves a state the next pass
 *   reads correctly.
 * - Without a base entry a file on one side only is new, never a delete.
 * - The branch is only moved forward (no force). If another device pushed
 *   first, the pass starts over.
 * - If a large part of the files is missing here, nothing is changed anywhere
 *   until the user has said whether they were deleted (`missing.ts`).
 */
import { decodeUtf8, gitBlobSha } from "./gitBlob";
import {
  ATTRIBUTES_CONTENT,
  ATTRIBUTES_PATH,
  GitHubError,
  NetworkError,
  buildCommitMessage,
  commitsFrom,
  createCommit,
  descendsFrom,
  createTree,
  getBlob,
  getRef,
  getTree,
  isRateLimit,
  parseCommitMessage,
  seedRepo,
  toError,
  updateRef,
  type EditStamp,
  type TreeChange,
} from "./github";
import { merge3 } from "./merge3";
import { agreedTo, countMissing, mustAsk, type MissingCount } from "./missing";
import { whereNow } from "./ownChanges";
import {
  MAX_FILE_BYTES,
  caseClashes,
  conflictCopyPath,
  isCopyOf,
  isIgnoredPath,
  isNotePath,
  looseKey,
  oneSpelling,
  pathProblem,
  plan,
  respellBase,
  upTo,
  type Action,
} from "./plan";
import type {
  Arrived,
  ConflictInfo,
  LocalChange,
  LocalFile,
  LocalScan,
  Manifest,
  PassResult,
  RelPath,
  Sha,
  SyncConfig,
  SyncHost,
  SyncPreview,
  SyncState,
} from "./types";

/** How often a pass starts over when other devices keep pushing first. */
const MAX_ATTEMPTS = 3;
/** Pages of 100 commits read to find when pulled files were last edited. */
const MAX_HISTORY_PAGES = 10;
const DOWNLOADS_AT_ONCE = 4;
/** Files hashed per host call. */
const HASH_BATCH = 200;
/** A tree request carries at most this many changes, or this much note text. */
const TREE_CHUNK_ENTRIES = 200;
const TREE_CHUNK_CHARS = 1_500_000;
/** Notes up to this size travel as text inside the tree request; larger ones as blobs. */
const INLINE_MAX_BYTES = 1024 * 1024;
/** Past this many blob uploads in one pass, pause between them, as GitHub asks for many writes in a row. */
const UPLOAD_PAUSE_AFTER = 20;
const UPLOAD_PAUSE_MS = 1000;
/** Wait this long after a rate limit when GitHub did not say how long. */
const DEFAULT_RETRY_SECONDS = 60;
/**
 * A file's cached SHA is only trusted once the file is at least this much
 * older than the scan that hashed it. A file saved in the same clock tick as
 * a scan can be saved again without its size or time changing (file systems
 * keep times to anything from nanoseconds to two seconds), and a stale SHA
 * would hide that edit from sync for good. Same idea as git's "racy" check.
 */
const RACY_WINDOW_MS = 2500;

/** State for a connection that has never synced. */
export function emptyState(config: Pick<SyncConfig, "repo" | "branch">): SyncState {
  return {
    version: 1,
    repo: config.repo,
    branch: config.branch,
    lastCommitSha: null,
    refEtag: null,
    base: {},
    hashes: {},
    settled: true,
  };
}

/** The saved state if it belongs to this repo and branch, otherwise a fresh one. */
async function loadState(host: SyncHost, config: SyncConfig): Promise<SyncState> {
  const saved = await host.loadState();
  if (saved && saved.version === 1 && saved.repo === config.repo && saved.branch === config.branch) {
    return saved;
  }
  return emptyState(config);
}

/**
 * Run `work` over `items`, a few at a time. After a failure no more work is
 * handed out, but work already under way is waited for before the failure is
 * reported: the caller records what was done, and must not do that while
 * files are still being written.
 */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];
  const runner = async () => {
    while (failures.length === 0 && next < items.length) {
      const item = items[next++];
      try {
        await work(item);
      } catch (e) {
        failures.push(e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  if (failures.length > 0) throw failures[0];
}

// ------------------------------------------------------------ reading a side

/** Why a path that the scan left out does not sync, in words for the user. */
const LEFT_OUT = {
  link: "a link; what it leads to is not synced",
  unreadable: "could not be read",
  cloud: "in iCloud only at the moment",
  gone: "was being changed just then",
  hidden: "hidden in doc-md because of its name",
  /** Not from the scan: `spellAlike`. */
  renamed: "renamed on another device, which was not possible here yet",
} as const;

/** Files and folders with everything in them, and why sync leaves them out. */
type LeftOut = { path: RelPath; why: keyof typeof LEFT_OUT }[];

interface LocalSide {
  /** Every file here, also one that sync leaves out. Not what doc-md hides. */
  seen: RelPath[];
  /** Folders with something in them that the scan left out, each ending in "/". There may be nothing else in them (#253). */
  folders: RelPath[];
  /** The ones that take part. */
  files: Map<RelPath, LocalFile>;
  manifest: Manifest;
  /** Refreshed hash cache, for the next state. */
  hashes: SyncState["hashes"];
  /** Paths this device cannot sync, with the reason. */
  excluded: Map<RelPath, string>;
  /**
   * Why a path is in something the scan left out (a linked folder, say), or
   * undefined if it is not. For paths that only the repository knows.
   */
  leftOut: (path: RelPath) => string | undefined;
  /** What the next pass has to know about this scan. */
  remember: Pick<SyncState, "leftOut" | "unsure">;
  /** Paths of the last sync that are missing, which may not mean that they were deleted (`outOfSight`). */
  lostSight: RelPath[];
  /** Where a file of the last sync went, as far as doc-md itself moved or deleted it until this scan. */
  whereNow: ReturnType<typeof whereNow>;
}

const cannotSync = (local: LocalSide, path: RelPath) => local.excluded.has(path) || local.leftOut(path) !== undefined;

/**
 * Answers whether a path is one of `left`, or below one that is a folder.
 * Spelling is compared as the file system does, or more loosely: leaving out
 * too much costs a while without sync, too little deletes notes. Only what
 * the scan did find (`files`) under its own spelling is something else: a
 * folder `Projects` next to a link `projects`.
 */
function insideAny(left: LeftOut, files: LocalFile[]): (path: RelPath) => string | undefined {
  if (left.length === 0) return () => undefined;
  const exact = new Map(left.map(({ path, why }) => [path, LEFT_OUT[why]]));
  const loose = new Map(left.map(({ path, why }) => [looseKey(path), LEFT_OUT[why]]));
  const found = new Set(files.flatMap((file) => [...upTo(file.path)]));
  return (path) => {
    for (const part of upTo(path)) {
      const reason = exact.get(part) ?? (found.has(part) ? undefined : loose.get(looseKey(part)));
      if (reason) return reason;
    }
    return undefined;
  };
}

/** The last name in a path, for comparing. */
const nameOf = (path: RelPath) => looseKey(path.slice(path.lastIndexOf("/") + 1));

/** The folder that `path` is in, ending in "/"; "" at the top. */
const folderOf = (path: RelPath) => path.slice(0, path.lastIndexOf("/") + 1);

/** What tells two places apart on this device's disk. */
const placeOn = ({ caseInsensitive }: SyncConfig) => (path: RelPath) => (caseInsensitive ? looseKey(path) : path);

/** What the scan left out that the last pass neither left out nor had in step. */
function arrivedNow(found: LocalScan, state: SyncState): Arrived[] {
  const before = state.leftOut ?? [];
  const known = new Set([...before, ...Object.keys(state.base).flatMap((path) => [...upTo(path)])]);
  // Nor is it new if it, or a folder it is in, was renamed in nothing but capitals (#252)
  const now = new Set(found.leftOut.map(({ path }) => path));
  const renamed = new Set(before.filter((path) => !now.has(path)).map(looseKey));
  return found.leftOut
    .filter(({ path, why }) => why !== "gone" && !known.has(path) && !renamed.has(looseKey(path)))
    .map(({ path, why }) => ({ path, hidden: why === "hidden" }));
}

/**
 * What the next pass has to know. What was gone when the scan got to it, or
 * right after (`vanished`), was not left out: if it is still missing then, it
 * was deleted (#200). But the next pass is the one to decide about that, and
 * must know what this one knew (`SyncState.unsure`).
 */
function toRemember(found: LocalScan, vanished: RelPath[], state: SyncState): LocalSide["remember"] {
  const left = found.leftOut.filter(({ why }) => why !== "gone").map(({ path }) => path);
  const arrived = arrivedNow(found, state);
  // Listed, and a new link by the same name somewhere else: moved while the
  // scan was under way. Only links, which somebody makes: iCloud takes notes
  // off the disk all the time, and "Plan.md" may be the name of many
  const links = new Set(found.leftOut.filter(({ why }) => why === "link").map(({ path }) => path));
  const names = new Set(arrived.filter(({ path }) => links.has(path)).map(({ path }) => nameOf(path)));
  const parts = names.size > 0 ? Object.keys(state.base).flatMap((path) => [...upTo(path)]) : [];
  const gone = [
    ...found.leftOut.filter(({ why }) => why === "gone").map(({ path }) => path),
    ...vanished,
    ...new Set(parts.filter((part) => names.has(nameOf(part)))),
  ];
  if (gone.length === 0) return { leftOut: left, unsure: undefined };

  const within = (path: RelPath, folder: RelPath) => path === folder || path.startsWith(`${folder}/`);
  const concerned = (path: RelPath) => gone.some((at) => within(path, at) || within(at, path));
  const before = [...(state.leftOut ?? []), ...(state.unsure?.before ?? [])].filter(concerned);
  const earlier = state.unsure?.gone.some(concerned) ? state.unsure.arrived : [];
  return { leftOut: left, unsure: { gone, before: [...new Set(before)], arrived: [...arrived, ...earlier] } };
}

/**
 * Which of the `missing` paths of the last sync may well be there still, just
 * not where the scan could see them. Taken for deleted, they would be deleted
 * everywhere; so rather one that comes back once too often.
 *
 * - It was in something left out last time (#200).
 * - Something is left out that was not there before, and has its name, or that
 *   of a folder it was in: moved and then left out, all since the last pass (#209).
 * - There is a hidden folder that was not there before, and beside it the
 *   whole folder is missing that this path was in: renamed (#217). If what
 *   the hidden one is in is new as well, it may have been in any folder that
 *   is missing now (#252).
 * - Either of these two was so in the last pass, which saw the path go (#234).
 *
 * `renamedTo` are the hidden folders that are there now.
 */
function outOfSight(
  missing: RelPath[],
  found: LocalScan,
  state: SyncState,
  config: SyncConfig,
): { lostSight: RelPath[]; renamedTo: Set<RelPath> } {
  const renamedTo = new Set<RelPath>();
  if (missing.length === 0) return { lostSight: [], renamedTo };
  const before = [...(state.leftOut ?? []), ...(state.unsure?.before ?? [])];
  // Where capitals do not count, a folder that is back is the one that was left out, however spelled
  const others = config.caseInsensitive ? [] : found.files;
  const hiddenNow = new Set(found.leftOut.filter(({ why }) => why === "hidden").map(({ path }) => path));
  // Where capitals do count, a hidden folder that is still there is no other one (#235)
  const wasThere = config.caseInsensitive ? before : before.filter((path) => !hiddenNow.has(path));
  const wasLeftOut = insideAny(wasThere.map((path) => ({ path, why: "link" })), others);

  const place = placeOn(config);
  // What the last pass itself wrote does not show that its folder is still
  // the one it was: that may have been renamed just before (#252)
  const written = (path: RelPath) => path in state.base && !(path in state.hashes);
  const there = new Set(
    found.files.filter((file) => !written(file.path)).flatMap((file) => [...upTo(file.path)].map(place)),
  );
  const inStep = new Set(Object.keys(state.base).flatMap((path) => [...upTo(path)].map((part) => place(folderOf(part)))));
  /** Answers whether a missing path may be in one of `arrived`, as far as nothing `isHere` in its place. */
  const mayBeIn = (arrived: Arrived[], isHere: (path: RelPath) => boolean) => {
    const names = new Set(arrived.filter(({ hidden }) => !hidden).map(({ path }) => nameOf(path)));
    const folders = arrived.filter(({ hidden }) => hidden).map(({ path }) => path);
    return (path: RelPath): boolean => {
      const above = [...upTo(path)].slice(0, -1);
      const renamed = folders.filter((folder) => {
        const parent = place(folderOf(folder));
        if (!inStep.has(parent)) return above.slice(0, -1).some((dir) => !isHere(dir));
        return above.some((dir) => place(folderOf(dir)) === parent && !isHere(dir));
      });
      for (const folder of renamed) if (hiddenNow.has(folder)) renamedTo.add(folder);
      return renamed.length > 0 || [...upTo(path)].some((part) => !isHere(part) && names.has(nameOf(part)));
    };
  };
  const wasGone = insideAny((state.unsure?.gone ?? []).map((path) => ({ path, why: "gone" })), []);
  const now = mayBeIn(arrivedNow(found, state), (path) => there.has(place(path)));
  const then = mayBeIn(state.unsure?.arrived ?? [], (path) => there.has(place(path)) && !wasGone(path));
  const lostSight = missing.filter((path) => wasLeftOut(path) || now(path) || (wasGone(path) && then(path)));
  return { lostSight, renamedTo };
}

/** What the user is told was left out: a folder, and not each file in it as well. */
function toReport(excluded: Map<RelPath, string>, local: LocalSide): PassResult["excluded"] {
  const inFolder = (path: RelPath) => path.includes("/") && local.leftOut(path.slice(0, path.lastIndexOf("/")));
  return [...excluded].filter(([path]) => !inFolder(path)).map(([path, reason]) => ({ path, reason }));
}

/** Scan the vault and work out each file's blob SHA, reusing SHAs of files that did not change. */
async function readLocal(host: SyncHost, state: SyncState, config: SyncConfig): Promise<LocalSide> {
  const cached = new Map(Object.entries(state.hashes));
  // Before the scan: anything saved from here on is too fresh to cache
  const scannedAt = host.now();
  const files = new Map<RelPath, LocalFile>();
  const excluded = new Map<RelPath, string>();
  const manifest: Manifest = new Map();
  const toHash: RelPath[] = [];

  const found = await host.scan();
  // At once: what is put back from here on is not in the scan, and has to be on the list as deleted
  const went = whereNow(host.ownChanges());
  // What has a hidden name does not sync on any side (`isIgnoredPath`), and nobody needs to be told
  const left = found.leftOut.filter(({ why }) => why !== "hidden");
  // But where capitals do not count, a hidden `target` is where `Target` would have to be (#235)
  const leftOut = insideAny(config.caseInsensitive ? found.leftOut : left, found.files);
  for (const { path, why } of left) excluded.set(path, LEFT_OUT[why]);
  // In step until now, so without this they would count as deleted (#200)
  // Where capitals do not count, a file that was renamed in nothing else is not missing (#230)
  const place = placeOn(config);
  const here = new Set(found.files.map((file) => place(file.path)));
  const missing: RelPath[] = [];
  for (const path of Object.keys(state.base)) {
    const reason = leftOut(path);
    if (reason) excluded.set(path, reason);
    else if (!here.has(place(path))) missing.push(path);
  }
  const { lostSight, renamedTo } = outOfSight(missing, found, state, config);
  if (config.caseInsensitive) {
    const inStep = new Set(Object.keys(state.base).flatMap((path) => [...upTo(path)]).map(looseKey));
    for (const { path, why } of found.leftOut) if (why === "hidden" && inStep.has(looseKey(path))) renamedTo.add(path);
  }
  for (const folder of renamedTo) excluded.set(folder, LEFT_OUT.hidden);

  for (const file of found.files) {
    if (isIgnoredPath(file.path)) continue;
    const problem = pathProblem(file.path, config.windowsPaths);
    if (problem) {
      excluded.set(file.path, problem);
    } else if (file.size > MAX_FILE_BYTES) {
      excluded.set(file.path, "larger than 50 MB");
    } else {
      files.set(file.path, file);
      const known = cached.get(file.path);
      if (known && known.size === file.size && known.modified === file.modified) {
        manifest.set(file.path, known.sha);
      } else {
        toHash.push(file.path);
      }
    }
  }

  for (let i = 0; i < toHash.length; i += HASH_BATCH) {
    const hashed = new Map(Object.entries(await host.hash(toHash.slice(i, i + HASH_BATCH))));
    for (const [path, sha] of hashed) {
      if (sha !== null) manifest.set(path, sha);
      // There, but unreadable: leave it out of the pass on both sides. Taking
      // it for "gone" would delete it from the repository.
      else excluded.set(path, "could not be read");
    }
  }
  // One that vanished between the scan and the hash is not there. Whether it
  // was deleted is for the next pass to say, as for what the scan saw go (#234)
  const vanished = [...files.keys()].filter((path) => !manifest.has(path));
  for (const path of vanished) {
    files.delete(path);
    if (path in state.base && !excluded.has(path)) excluded.set(path, LEFT_OUT.gone);
  }

  const hashes: SyncState["hashes"] = Object.fromEntries(
    [...files.values()]
      .filter((f) => scannedAt - f.modified >= RACY_WINDOW_MS)
      .map((f) => [f.path, { size: f.size, modified: f.modified, sha: manifest.get(f.path) as Sha }]),
  );
  const seen = found.files.map((file) => file.path).filter((path) => !isIgnoredPath(path));
  const folders = [...new Set(found.leftOut.map(({ path }) => folderOf(path)))];
  const remember = toRemember(found, vanished, state);
  return { seen, folders, files, manifest, hashes, excluded, leftOut, remember, lostSight, whereNow: went };
}

interface RemoteSide {
  /** Tree SHA of the head commit; null for an empty repo. */
  tree: string | null;
  /** The plain files that doc-md does not hide, also those that this device cannot hold. */
  files: { path: RelPath; sha: Sha }[];
  /** The ones among these that sync handles. */
  manifest: Manifest;
  excluded: Map<RelPath, string>;
  /** True when the repo already carries sync's `.gitattributes`. */
  hasAttributes: boolean;
}

/** Turn a tree listing into the files sync handles. */
function readTree(
  tree: Awaited<ReturnType<typeof getTree>>,
  config: SyncConfig,
): RemoteSide {
  if (tree.truncated) {
    throw new GitHubError("http", 200, "The repository has too many files for sync to list");
  }
  const files: RemoteSide["files"] = [];
  const manifest: Manifest = new Map();
  const excluded = new Map<RelPath, string>();
  let hasAttributes = false;
  for (const entry of tree.entries) {
    if (entry.type === "tree") continue; // a folder
    if (entry.path === ATTRIBUTES_PATH) hasAttributes = true;
    if (isIgnoredPath(entry.path)) continue;
    const isPlain = entry.type === "blob" && entry.mode !== "120000";
    // Nothing else can be sent back under another name (`check_tree_body` in src-tauri/src/sync/github.rs, #250)
    if (isPlain && !pathProblem(entry.path, false)) files.push({ path: entry.path, sha: entry.sha });
    const problem = pathProblem(entry.path, config.windowsPaths);
    if (entry.type !== "blob") excluded.set(entry.path, "not a plain file (a submodule)");
    else if (entry.mode === "120000") excluded.set(entry.path, "not a plain file (a link)");
    else if (problem) excluded.set(entry.path, problem);
    else if ((entry.size ?? 0) > MAX_FILE_BYTES) excluded.set(entry.path, "larger than 50 MB");
    else manifest.set(entry.path, entry.sha);
  }
  return { tree: tree.sha, files, manifest, excluded, hasAttributes };
}

async function readRemote(host: SyncHost, head: string | null, config: SyncConfig): Promise<RemoteSide> {
  if (!head) return { tree: null, files: [], manifest: new Map(), excluded: new Map(), hasAttributes: false };
  return readTree(await getTree(host, head), config);
}

/**
 * Every path left out of this pass, on either side. Clashing names count on
 * devices that cannot hold both, and are in here the way `spell` has them:
 * before `spellAlike` has run, a folder that merely got other capitals on one
 * side does not clash, and which of two stays is decided by the names to come.
 */
function exclusions(
  local: LocalSide,
  remote: RemoteSide,
  config: SyncConfig,
  spell: (path: RelPath) => RelPath = (path) => path,
): Map<RelPath, string> {
  const out = new Map([...remote.excluded, ...local.excluded]);
  for (const path of remote.manifest.keys()) {
    const reason = local.leftOut(path);
    if (reason) out.set(path, reason);
  }
  if (config.caseInsensitive) {
    const here = new Set([...local.manifest.keys()].map(spell));
    const all = new Set([...here, ...[...remote.manifest.keys()].map(spell)]);
    for (const path of caseClashes(all, (p) => here.has(p))) {
      out.set(path, "another file has the same name in different capitals");
    }
  }
  return out;
}

function without(manifest: Manifest, excluded: Map<RelPath, string>): Manifest {
  if (excluded.size === 0) return manifest;
  return new Map([...manifest].filter(([path]) => !excluded.has(path)));
}

function sameManifest(a: Manifest, b: Manifest): boolean {
  if (a.size !== b.size) return false;
  for (const [path, sha] of a) if (b.get(path) !== sha) return false;
  return true;
}

// -------------------------------------------------------------------- history

interface EditInfo {
  /** When the file was last edited on the device that pushed it, ms. */
  time: number;
  /** That device's name. */
  device: string | null;
}

interface History {
  edits: Map<RelPath, EditInfo>;
  /** Date of the head commit: the fallback time for a pulled file. */
  headDate: number;
}

/**
 * Find out when the versions about to be pulled were last edited, from the
 * sync commits that pushed them (`wanted` is path → the blob being pulled).
 * A commit's stamp counts only for the exact version it names. Reads newest
 * first and stops once every wanted version is found or, when nothing was
 * left over from earlier passes, once it reaches the commit already synced.
 */
async function readHistory(
  host: SyncHost,
  head: string,
  wanted: Map<RelPath, Sha>,
  state: SyncState,
): Promise<History> {
  const edits = new Map<RelPath, EditInfo>();
  // Everything up to the last synced commit is already here, unless an
  // earlier pass left something unfinished
  const boundary = state.settled && !state.waiting?.length ? state.lastCommitSha : null;
  let reachedBoundary = false;
  const consume = (commits: { sha: string; message: string }[]) => {
    for (const commit of commits) {
      if (reachedBoundary || commit.sha === boundary) {
        reachedBoundary = true;
        return;
      }
      const { device, stamps } = parseCommitMessage(commit.message);
      for (const [path, stamp] of stamps) {
        if (edits.has(path)) continue;
        if (wanted.get(path)?.startsWith(stamp.sha)) edits.set(path, { time: stamp.time, device });
      }
    }
  };

  let seen = 0;
  const commits = await commitsFrom(host, head, MAX_HISTORY_PAGES, (soFar) => {
    consume(soFar.slice(seen));
    seen = soFar.length;
    return reachedBoundary || [...wanted.keys()].every((path) => edits.has(path));
  });
  consume(commits.slice(seen));
  return { edits, headDate: commits[0]?.date ?? 0 };
}

// ---------------------------------------------------------------------- pass

function blankResult(): PassResult {
  return {
    status: "ok",
    pushed: 0,
    pulled: 0,
    merged: 0,
    conflicts: [],
    deferred: [],
    excluded: [],
    written: [],
    removed: [],
    putBackSettled: [],
    ownChangesLeft: [],
  };
}

/** A blob's text, or null when it is not text that can be written back byte for byte. */
async function fetchText(host: SyncHost, sha: Sha): Promise<string | null> {
  const text = decodeUtf8(await getBlob(host, sha));
  // Belt and braces: only hand text on when it re-encodes to the very same blob
  return text !== null && gitBlobSha(text) === sha ? text : null;
}

/**
 * The text both sides started from, or null when the repo no longer has that
 * blob (then there is nothing to merge against). Any other failure is thrown:
 * a network hiccup must stop the pass, not turn a merge into a conflict copy.
 */
async function fetchBaseText(host: SyncHost, sha: Sha): Promise<string | null> {
  try {
    return await fetchText(host, sha);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

/** Everything one attempt of a pass works with. */
interface Attempt {
  host: SyncHost;
  config: SyncConfig;
  state: SyncState;
  result: PassResult;
  head: string | null;
  refEtag: string | null;
  local: LocalSide;
  remote: RemoteSide;
  excluded: Map<RelPath, string>;
  /** What the vault holds as the pass goes on: starts as the scan, follows every change made. */
  localNow: Manifest;
  /** What the repo holds: the head's tree, replaced after a push. */
  remoteNow: Manifest;
  /** Paths whose repo copy should be made to match `localNow`. */
  toPush: Set<RelPath>;
  /** Note text the pass already holds for a path in `toPush` (a merge result). */
  heldText: Map<RelPath, string>;
  /** Edit times to record for pushed paths that the scan does not know (merges, copies). */
  heldTimes: Map<RelPath, number>;
  history: History;
}

/** Outcome of one attempt: finished, or the branch or some names have changed and the pass should start over. */
type AttemptOutcome = "done" | "moved";

/**
 * Sync the vault with its repo once. Never throws: problems come back as the
 * result's status, with whatever was done before them still reported.
 */
export async function syncPass(host: SyncHost, config: SyncConfig): Promise<PassResult> {
  const result = blankResult();
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const state = await loadState(host, config);
      if ((await runAttempt(host, config, state, result)) === "done") return result;
    }
    result.status = "busy";
    result.message = "Other devices kept syncing at the same moment. It will try again.";
  } catch (e) {
    if (e instanceof NetworkError) {
      result.status = "offline";
      result.message = "Could not reach GitHub.";
    } else if (e instanceof GitHubError && e.kind === "rate-limited") {
      result.status = "rate-limited";
      result.retryAt = host.now() + (e.retryAfter ?? DEFAULT_RETRY_SECONDS) * 1000;
      result.message = e.message;
    } else if (e instanceof GitHubError && e.kind === "auth") {
      result.status = "auth";
      result.message = e.message;
    } else {
      result.status = "error";
      result.message = e instanceof Error ? e.message : String(e);
    }
  }
  return result;
}

async function runAttempt(
  host: SyncHost,
  config: SyncConfig,
  state: SyncState,
  result: PassResult,
): Promise<AttemptOutcome> {
  // Leftovers are per attempt: a path deferred before a restart may be settled after it
  result.deferred = [];

  // --- where the repo is
  const ref = await getRef(host, config.branch, state.lastCommitSha ? state.refEtag : null);
  const head = ref.kind === "unchanged" ? state.lastCommitSha : ref.kind === "head" ? ref.sha : null;
  const refEtag = ref.kind === "unchanged" ? state.refEtag : ref.kind === "head" ? ref.etag : null;

  // The base means "both sides had this" only while the repository still
  // holds the history it came from. Two ways it can stop doing so, and in
  // neither may "not in the repository" be read as "delete it here":
  if (state.lastCommitSha && head === null) {
    // Synced before, and now there is no branch: the repository was deleted,
    // renamed or emptied, or the token can no longer see it.
    throw new GitHubError(
      "auth",
      404,
      "The repository, or its branch, is no longer there, or the token can no longer see it. " +
        "Nothing was changed here. Disconnect and connect again to start over.",
    );
  }
  // The branch was rewritten, moved back, or the repository recreated
  const isOtherHistory =
    !!state.lastCommitSha && !!head && head !== state.lastCommitSha && !(await descendsFrom(host, state.lastCommitSha, head));

  // An older doc-md called a pass settled although it had left out a note
  // renamed only in its capitals: look once at what the repository has (#262)
  if (state.lastCommitSha && !state.cannotHold) state = { ...state, settled: false };

  // --- what the vault has
  const local = await readLocal(host, state, config);

  // Nothing moved anywhere since a pass that left nothing open: done, for one free request
  const baseHere = without(new Map(Object.entries(state.base)), local.excluded);
  // (a note put back is settled only by a pass that has seen the repository)
  if (
    state.settled &&
    !config.putBack?.size &&
    head === state.lastCommitSha &&
    (state.waiting ?? []).every((path) => cannotSync(local, path)) &&
    sameManifest(without(local.manifest, local.excluded), baseHere)
  ) {
    await host.saveState({ ...state, refEtag, hashes: local.hashes, ...local.remember, asked: undefined });
    result.missing = null;
    result.ownChangesLeft = notDealtWith(state, local, (path) => local.excluded.has(path));
    result.excluded = toReport(new Map([...Object.entries(state.cannotHold ?? {}), ...local.excluded]), local);
    return "done";
  }

  // However this pass ends: the next one has to know what this scan left out (#252)
  const known = [...(state.leftOut ?? []), ...(state.unsure?.before ?? [])];
  const news = (local.remember.leftOut ?? []).filter((path) => !known.includes(path));
  if (news.length > 0) {
    const { gone, before, arrived } = state.unsure ?? { gone: [], before: [], arrived: [] };
    state = { ...state, unsure: { gone, before: [...before, ...news], arrived } };
    await host.saveState(state);
  }

  // --- what the repo has
  const remote = await readRemote(host, head, config);

  // Before anything is changed, here or there. What is counted has to be what
  // the pass would delete further down, so it goes by the names of then
  const inRepo = remote.files.map((file) => file.path);
  const spell = oneSpelling(Object.keys(state.base), local.seen, inRepo, config.caseInsensitive, local.folders);
  const noPart = exclusions(local, remote, config, spell);
  const takesNoPart = (path: RelPath) => noPart.has(path) || noPart.has(spell(path));
  const count = missingHere(state, local, remote, takesNoPart);
  result.ownChangesLeft = notDealtWith(state, local, takesNoPart);
  const { answer } = config;
  if (mustAsk(count, state.asked === true, answer)) {
    const { missing, of, stay, had, intact, onlyHere, changed } = count;
    result.status = "missing";
    result.missing = { missing, of, stay, had, intact, onlyHere, changed };
    result.message =
      `${missing.length} of ${of} files are missing here, ` +
      `${onlyHere.length} are only here, ${changed.length} are different`;
    result.excluded = toReport(noPart, local);
    // It looks again at every pass: the files that are only here need not be
    // read each time. The others stay unknown to the cache (see `written`)
    const others = Object.entries(local.hashes).filter(([path]) => !(path in state.base));
    await host.saveState({ ...state, hashes: { ...state.hashes, ...Object.fromEntries(others) }, asked: true });
    return "done";
  }
  // An answer is carried out further down: until then, the question stands
  if (!answer || (answer.kind === "delete" && count.missing.length === 0)) result.missing = null;

  if (isOtherHistory) {
    // Forget the base: this pass runs as a first connect, where a file on one
    // side only is new and nothing is deleted, except what the user has said
    const agreed = agreedTo(answer);
    const base = Object.fromEntries(Object.entries(state.base).filter(([path]) => agreed(path)));
    state = { ...state, base, lastCommitSha: null, refEtag: null, settled: false };
  }

  if (await spellAlike(host, config, state, local, remote, head, result, spell)) return "moved";
  const forget = toForget(state, local, count, answer);
  if (forget.length > 0) {
    // Nobody knows whether these were deleted. Forgotten, they count as new
    // in the repository, and come back from there. Not before here: a pass
    // that starts over has to find, and say, the same again
    const base = { ...state.base };
    for (const path of forget) delete base[path];
    state = { ...state, base, settled: false, asked: answer?.kind === "delete" ? state.asked : undefined };
    // And on the disk, before the first of them is back: if the app ends in the
    // middle, the next pass would take the others for deleted (#292)
    await host.saveState(state);
  }
  if (answer?.kind === "restore") result.missing = null;
  const excluded = exclusions(local, remote, config);
  result.excluded = toReport(excluded, local);

  const at: Attempt = {
    host,
    config,
    state,
    result,
    head,
    refEtag,
    local,
    remote,
    excluded,
    localNow: without(local.manifest, excluded),
    remoteNow: without(remote.manifest, excluded),
    toPush: new Set(),
    heldText: new Map(),
    heldTimes: new Map(),
    history: { edits: new Map(), headDate: 0 },
  };

  const base = without(new Map(Object.entries(state.base)), excluded);
  const actions = plan(base, at.localNow, at.remoteNow, config.putBack);

  try {
    await applyRemoteChanges(at, actions);
  } catch (e) {
    // Whatever was pulled before the failure is real: remember it
    await saveProgress(at, base);
    throw e;
  }
  // Remember the pulls before pushing: if the push has to start over, the
  // next attempt sees those files as already in step
  await saveProgress(at, base);

  for (const action of actions) {
    if (action.kind === "push" || action.kind === "pushDelete") at.toPush.add(action.path);
  }
  const outcome = await pushChanges(at);
  if (outcome === "moved") return "moved";

  result.missing = null;
  await saveProgress(at, base);
  // One by one, and only what was compared: a note that could not be read, or
  // that is left for the next pass, still has its old base
  if (config.putBack?.size) {
    const differs = [...at.localNow.keys(), ...at.remoteNow.keys()].filter(
      (path) => at.localNow.get(path) !== at.remoteNow.get(path),
    );
    const open = new Set([...at.excluded.keys(), ...differs].map(looseKey));
    result.putBackSettled = [...config.putBack].filter((key) => !open.has(key));
  }
  return "done";
}

/** What doc-md itself deleted or moved, and this pass does nothing about: a later one has to know it still. */
function notDealtWith(state: SyncState, local: LocalSide, takesNoPart: (path: RelPath) => boolean): RelPath[] {
  return Object.keys(state.base).filter(
    (path) => takesNoPart(path) && local.whereNow(path, state.base[path]) !== looseKey(path),
  );
}

/** The synced files that are not here. Not those that take no part in the pass: it does not delete them either. */
function missingHere(
  state: SyncState,
  local: LocalSide,
  remote: RemoteSide,
  takesNoPart: (path: RelPath) => boolean,
): MissingCount {
  const base = new Map(Object.entries(state.base).filter(([path]) => !takesNoPart(path)));
  return countMissing(base, local.seen, local.manifest, remote.manifest, local.whereNow, state.asked === true);
}

/**
 * The entries of the last sync that this pass must not go by: what is out of
 * sight, unless it is known to have been deleted or moved. And if the missing
 * files are to be brought back, every file that is not known to be here as it
 * was: so none of them is deleted, and a file that only has the name of a synced
 * one replaces nothing (both versions are kept), also when it can be read only
 * later. What was deleted or moved on purpose is not undone by that answer. And
 * what waits for its new name keeps its entry: nothing else says that it was
 * renamed (#251).
 */
function toForget(
  state: SyncState,
  local: LocalSide,
  { lost, intact, explained }: MissingCount,
  answer: SyncConfig["answer"],
): RelPath[] {
  const agreed = agreedTo(answer);
  local.lostSight = local.lostSight.filter((path) => !agreed(path) && !explained.has(path));
  // None is gone any more: the folder is back, and what differs in it was edited here
  if (answer?.kind !== "restore" || (lost === 0 && intact > 0)) return local.lostSight;
  const changed = Object.entries(state.base)
    .filter(([path, sha]) => local.manifest.get(path) !== sha && !explained.has(path))
    .map(([path]) => path)
    .filter((path) => local.excluded.get(path) !== LEFT_OUT.renamed);
  local.lostSight = [...new Set([...local.lostSight, ...changed])];
  return local.lostSight;
}

/**
 * Before anything is compared, both sides have to spell every name alike
 * (`spell`, from `oneSpelling`): one file would count as two otherwise, of which some disks
 * can hold one. So what was renamed on another device, in nothing but capitals,
 * is renamed here, and what was renamed here is in the repository.
 *
 * True if there was anything to do. The pass then starts over: the scan and
 * the tree are of before. If it is cut short in between, the next one finds
 * both sides alike and the old name in the record, and goes on from there.
 */
async function spellAlike(
  host: SyncHost,
  config: SyncConfig,
  state: SyncState,
  local: LocalSide,
  remote: RemoteSide,
  head: string | null,
  result: PassResult,
  spell: (path: RelPath) => RelPath,
): Promise<boolean> {
  const { caseInsensitive } = config;

  // Here: folders first, so that what is in them is found under the new name
  const done = new Set<RelPath>();
  const stuck = new Set<RelPath>();
  for (const path of [...local.seen, ...local.folders]) {
    const to = spell(path);
    const [old, now] = [path.split("/"), to.split("/")];
    let renamed = false;
    for (let i = 0; i < old.length; i++) {
      if (old[i] === now[i]) continue;
      const target = now.slice(0, i + 1).join("/");
      if (!done.has(target) && !stuck.has(target)) {
        const from = [...now.slice(0, i), old[i]].join("/");
        const outcome = await host.applyLocal({ kind: "respell", path: from, to: target });
        (outcome === "applied" ? done : stuck).add(target);
      }
      if (stuck.has(target)) break;
      renamed = true;
    }
    if (!renamed || path.endsWith("/")) continue;
    result.removed.push(path);
    result.written.push(to);
    result.pulled++;
  }
  // What could not be renamed takes no part, under either name: the old one
  // is not in the repository any more, and would be deleted here. Where
  // capitals count, that does no harm: the new one is written beside it.
  const isStuck = insideAny([...stuck].map((path) => ({ path, why: "renamed" })), []);
  if (stuck.size > 0 && caseInsensitive) {
    const { leftOut } = local;
    local.leftOut = (path) => leftOut(path) ?? isStuck(path);
    for (const path of [...stuck, ...local.seen, ...Object.keys(state.base)]) {
      const reason = isStuck(path);
      if (reason) local.excluded.set(path, reason);
    }
  }

  const changes: TreeChange[] = [];
  const stamps = new Map<RelPath, EditStamp>();
  for (const { path, sha } of remote.files) {
    const to = spell(path);
    if (to === path) continue;
    changes.push({ path, sha: null }, { path: to, sha });
    const time = local.files.get(to)?.modified;
    if (time !== undefined && local.manifest.get(to) === sha) stamps.set(to, { time, sha });
  }
  if (changes.length > 0 && head) {
    const tree = await createTrees(host, remote.tree, changes);
    const commit = await createCommit(host, buildCommitMessage(config.device, stamps), tree, head);
    if (!(await updateRef(host, config.branch, commit))) return true;
    result.pushed += changes.length / 2;
  }

  // What is stuck keeps the name it had: only that shows the next pass that it was renamed (#251)
  const [stays, goes] = [true, false].map((is) =>
    Object.fromEntries(Object.entries(state.base).filter(([path]) => (isStuck(path) !== undefined) === is)),
  );
  const base = { ...respellBase(goes, spell, local.seen, caseInsensitive), ...stays };
  const names = Object.keys(base);
  const asBefore = names.length === Object.keys(state.base).length && names.every((path) => path in state.base);
  if (done.size === 0 && changes.length === 0 && asBefore) return false;
  const hashes = Object.fromEntries(Object.entries(local.hashes).map(([path, seen]) => [spell(path), seen]));
  await host.saveState({ ...state, base, hashes, settled: false });
  return true;
}

/** Record every path both sides now agree on, and where the repo was. */
async function saveProgress(at: Attempt, base: Manifest): Promise<void> {
  const next = new Map(Object.entries(at.state.base)); // excluded paths keep their entry
  let settled = true;
  const paths = new Set([...base.keys(), ...at.localNow.keys(), ...at.remoteNow.keys()]);
  for (const path of paths) {
    const here = at.localNow.get(path);
    const there = at.remoteNow.get(path);
    if (here === there) {
      if (here === undefined) next.delete(path);
      else next.set(path, here);
    } else {
      settled = false;
    }
  }

  const repo = at.remote.manifest;
  const known = new Set([...next.keys(), ...repo.keys()]);
  const waiting = [...known].filter((path) => cannotSync(at.local, path) && repo.get(path) !== next.get(path));

  const cannotHold = Object.fromEntries([...at.excluded].filter(([path]) => !cannotSync(at.local, path)));

  // The scan's hash cache, minus files this pass changed
  const touched = new Set([...at.result.written, ...at.result.removed]);
  const hashes = Object.fromEntries(
    Object.entries(at.local.hashes).filter(([path]) => !touched.has(path)),
  );

  const state: SyncState = {
    version: 1,
    repo: at.config.repo,
    branch: at.config.branch,
    lastCommitSha: at.head,
    refEtag: at.refEtag,
    base: Object.fromEntries(next),
    hashes,
    settled,
    ...(waiting.length > 0 && { waiting }),
    // As long as the answer "delete" has not got through
    ...(at.result.missing === undefined && at.state.asked && { asked: true }),
    cannotHold,
    ...at.local.remember,
  };
  at.state = state;
  await at.host.saveState(state);
}

// ------------------------------------------------------- repo → vault changes

function timeFor(at: Attempt, path: RelPath): number {
  return at.history.edits.get(path)?.time ?? (at.history.headDate || at.host.now());
}

/** How often each SHA occurs. */
function tally(shas: Sha[]): Map<Sha, number> {
  const counts = new Map<Sha, number>();
  for (const sha of shas) counts.set(sha, (counts.get(sha) ?? 0) + 1);
  return counts;
}

/** Pull, merge and keep-both: everything that writes into the vault. */
async function applyRemoteChanges(at: Attempt, actions: Action[]): Promise<void> {
  const merges = actions.filter((a): a is Extract<Action, { kind: "merge" }> => a.kind === "merge");
  const pulls = actions.filter((a): a is Extract<Action, { kind: "pull" }> => a.kind === "pull");
  const deletes = actions.filter(
    (a): a is Extract<Action, { kind: "pullDelete" }> => a.kind === "pullDelete",
  );

  const wanted = new Map<RelPath, Sha>([
    ...merges.map((a): [RelPath, Sha] => [a.path, a.remote]),
    ...pulls.map((a): [RelPath, Sha] => [a.path, a.sha]),
  ]);
  if (wanted.size && at.head) at.history = await readHistory(at.host, at.head, wanted, at.state);

  for (const action of merges) await mergeOrKeepBoth(at, action);

  await pool(pulls, DOWNLOADS_AT_ONCE, async (action) => {
    const applied = await writeRemoteVersion(at, action.path, action.sha, action.localSha, timeFor(at, action.path));
    if (applied) at.result.pulled++;
    else at.result.deferred.push(action.path);
  });

  // A note renamed or moved on another device arrives as a new file and a
  // delete. So: did a note with this text arrive since the last sync, and is
  // it on both sides now? A note that was here all along is another note,
  // also when it says the same (many are only a title), and one that was out
  // of sight for a while was here all along. Each arrival accounts for one
  // delete; when there are too few, none of them counts as moved
  const back = new Set(at.local.lostSight);
  const arrived = tally(
    [...at.localNow]
      .filter(
        ([path, sha]) =>
          isNotePath(path) && !back.has(path) && at.state.base[path] !== sha && at.remoteNow.get(path) === sha,
      )
      .map(([, sha]) => sha),
  );
  const going = tally(deletes.map((action) => action.localSha));
  for (const action of deletes) {
    const outcome = await at.host.applyLocal({
      kind: "delete",
      path: action.path,
      expect: action.localSha,
      moved: (arrived.get(action.localSha) ?? 0) >= (going.get(action.localSha) ?? 0),
    });
    if (outcome === "applied") {
      at.localNow.delete(action.path);
      at.result.removed.push(action.path);
      at.result.pulled++;
    } else {
      at.result.deferred.push(action.path);
    }
  }
}

/** Write the repo's blob `sha` to `path`. Notes go as text, so an open editor can show them at once. */
async function writeRemoteVersion(
  at: Attempt,
  path: RelPath,
  sha: Sha,
  expect: Sha | null,
  modified: number,
  knownText?: string | null,
): Promise<boolean> {
  const text = knownText !== undefined ? knownText : isNotePath(path) ? await fetchText(at.host, sha) : null;
  const change: LocalChange =
    text !== null
      ? { kind: "writeText", path, text, expect, modified }
      : { kind: "download", path, sha, expect, modified };
  if ((await at.host.applyLocal(change)) !== "applied") return false;
  at.localNow.set(path, sha);
  at.result.written.push(path);
  return true;
}

async function mergeOrKeepBoth(
  at: Attempt,
  action: Extract<Action, { kind: "merge" }>,
): Promise<void> {
  const { path } = action;
  const { host } = at;
  let remoteText: string | null | undefined;

  if (isNotePath(path)) {
    const localText = await host.readText(path);
    const localSha =
      localText !== null ? gitBlobSha(localText) : (await host.hash([path]))[path];
    if (localSha !== action.local) {
      // Saved again (or removed) since the scan: plan it afresh next pass
      at.result.deferred.push(path);
      return;
    }
    remoteText = await fetchText(host, action.remote);
    const baseText = action.base ? await fetchBaseText(host, action.base) : null;

    if (localText !== null && remoteText !== null && baseText !== null) {
      const outcome = merge3(baseText, localText, remoteText);
      if (outcome.clean) {
        const mergedSha = gitBlobSha(outcome.text);
        if (mergedSha === action.local) {
          // The repo's changes are already in the local text: it only needs sending
          at.toPush.add(path);
          return;
        }
        const modified = Math.max(at.local.files.get(path)?.modified ?? 0, timeFor(at, path));
        const applied = await host.applyLocal({
          kind: "writeText",
          path,
          text: outcome.text,
          expect: action.local,
          modified,
        });
        if (applied !== "applied") {
          at.result.deferred.push(path);
          return;
        }
        at.localNow.set(path, mergedSha);
        at.result.written.push(path);
        at.result.merged++;
        if (mergedSha !== action.remote) {
          at.toPush.add(path);
          at.heldText.set(path, outcome.text);
          at.heldTimes.set(path, modified);
        }
        return;
      }
    }
  }

  // Not mergeable: this device's version stays in the note, the other is kept beside it
  const device = at.history.edits.get(path)?.device ?? null;
  let copyPath: RelPath | undefined;
  for (const [other, sha] of at.localNow) {
    // Already kept by a pass that could not finish
    if (sha === action.remote && isCopyOf(other, path)) copyPath = other;
  }
  if (!copyPath) {
    copyPath = conflictCopyPath(path, device, new Date(host.now()), [
      ...at.localNow.keys(),
      ...at.remoteNow.keys(),
    ]);
    const modified = timeFor(at, path);
    if (!(await writeRemoteVersion(at, copyPath, action.remote, null, modified, remoteText))) {
      // Without the copy on disk the repo's version must stay where it is
      at.result.deferred.push(path);
      return;
    }
    at.heldTimes.set(copyPath, modified);
  }
  at.toPush.add(path);
  at.toPush.add(copyPath);
  if (!at.result.conflicts.some((c) => c.path === path && c.copyPath === copyPath)) {
    at.result.conflicts.push({ path, copyPath, device });
  }
}

// ------------------------------------------------------- vault → repo changes

/** Make the repo match the vault for every path in `toPush`, as one commit. */
async function pushChanges(at: Attempt): Promise<AttemptOutcome> {
  const { host, config } = at;
  // Only paths that really differ
  const paths = [...at.toPush].filter((p) => at.localNow.get(p) !== at.remoteNow.get(p)).sort();
  if (paths.length === 0) return "done";

  if (!at.head) {
    // The Git Database API refuses an empty repository: give it a first commit
    await seedRepo(host, config.branch);
    const ref = await getRef(host, config.branch, null);
    if (ref.kind !== "head") throw new GitHubError("http", 409, "The repository is still empty after setting it up");
    at.head = ref.sha;
    at.refEtag = ref.etag;
    at.remote = await readRemote(host, at.head, config);
    at.remoteNow = without(at.remote.manifest, at.excluded);
  }

  // Blobs the repo certainly has: everything in its current tree
  const inRepo = new Set(at.remote.manifest.values());
  const changes: TreeChange[] = [];
  /** path → SHA the repo should end up with (null = gone). */
  const expected = new Map<RelPath, Sha | null>();
  const inline = new Set<RelPath>();
  const times = new Map<RelPath, number>();
  let uploads = 0;
  let throttled: GitHubError | null = null;

  for (const path of paths) {
    const sha = at.localNow.get(path);
    if (sha === undefined) {
      changes.push({ path, sha: null });
      expected.set(path, null);
      continue;
    }

    const file = at.local.files.get(path);
    const time = at.heldTimes.get(path) ?? file?.modified ?? host.now();

    if (inRepo.has(sha)) {
      changes.push({ path, sha });
      expected.set(path, sha);
      times.set(path, time);
      continue;
    }

    // Notes travel as text inside the tree request, when the text is exactly the file
    let text: string | null = at.heldText.get(path) ?? null;
    if (text === null && isNotePath(path) && (file?.size ?? Infinity) <= INLINE_MAX_BYTES) {
      const read = await host.readText(path);
      if (read !== null && gitBlobSha(read) === sha) text = read;
    }
    if (text !== null) {
      changes.push({ path, content: text });
      expected.set(path, sha);
      inline.add(path);
      times.set(path, time);
      continue;
    }

    if (throttled) {
      at.result.deferred.push(path);
      continue;
    }
    if (uploads >= UPLOAD_PAUSE_AFTER) await host.sleep(UPLOAD_PAUSE_MS);
    const uploaded = await host.uploadBlob(path);
    uploads++;
    if ("missing" in uploaded) {
      at.result.deferred.push(path);
    } else if ("error" in uploaded) {
      if (!isRateLimit(uploaded.error)) throw toError(uploaded.error, "upload a file");
      // Commit what is already uploaded; the rest waits for the next pass
      throttled = toError(uploaded.error, "upload a file");
      at.result.deferred.push(path);
    } else {
      // The bytes sent are the truth, even if the file was saved again since the scan
      at.localNow.set(path, uploaded.sha);
      changes.push({ path, sha: uploaded.sha });
      expected.set(path, uploaded.sha);
      times.set(path, time);
    }
  }

  if (changes.length > 0) {
    if (!at.remote.hasAttributes) changes.push({ path: ATTRIBUTES_PATH, content: ATTRIBUTES_CONTENT });

    let tree = await createTrees(host, at.remote.tree, changes);
    let after = readTree(await getTree(host, tree), config);

    // GitHub wrote the inline notes itself: make sure it stored our exact bytes
    const altered = [...inline].filter((path) => after.manifest.get(path) !== expected.get(path));
    if (altered.length > 0) {
      const fixes: TreeChange[] = [];
      for (const path of altered) {
        const uploaded = await host.uploadBlob(path);
        if (!("sha" in uploaded)) {
          throw "error" in uploaded
            ? toError(uploaded.error, "upload a file")
            : new GitHubError("http", 0, "A note changed while it was being sent");
        }
        at.localNow.set(path, uploaded.sha);
        expected.set(path, uploaded.sha);
        fixes.push({ path, sha: uploaded.sha });
      }
      tree = await createTrees(host, tree, fixes);
      after = readTree(await getTree(host, tree), config);
    }
    for (const [path, sha] of expected) {
      if ((after.manifest.get(path) ?? null) !== sha && !at.excluded.has(path)) {
        throw new GitHubError("http", 0, "GitHub did not store the files as they were sent");
      }
    }

    // Each pushed file's edit time, tied to the version that was pushed
    const stamps = new Map<RelPath, EditStamp>();
    for (const [path, time] of times) {
      const sha = expected.get(path);
      if (sha) stamps.set(path, { time, sha });
    }
    const commit = await createCommit(
      host,
      buildCommitMessage(config.device, stamps),
      tree,
      at.head as string,
    );
    if (!(await updateRef(host, config.branch, commit))) return "moved";

    // The deletions are in it, whatever becomes of the rest of the pass
    at.result.missing = null;
    at.head = commit;
    at.refEtag = null; // The next pass reads the ref once and gets a fresh ETag
    at.remote = after;
    at.remoteNow = without(after.manifest, at.excluded);
    at.result.pushed += expected.size;
  }

  if (throttled) {
    // Keep what was committed, then report the rate limit
    await saveProgress(at, without(new Map(Object.entries(at.state.base)), at.excluded));
    throw throttled;
  }
  return "done";
}

/** Create the tree in as many requests as its size needs, each building on the last. */
async function createTrees(host: SyncHost, baseTree: string | null, changes: TreeChange[]): Promise<string> {
  let tree = baseTree;
  let chunk: TreeChange[] = [];
  let chars = 0;
  const flush = async () => {
    if (chunk.length === 0) return;
    tree = await createTree(host, tree, chunk);
    chunk = [];
    chars = 0;
  };
  for (const change of changes) {
    const size = "content" in change ? change.content.length : 0;
    if (chunk.length >= TREE_CHUNK_ENTRIES || (chunk.length > 0 && chars + size > TREE_CHUNK_CHARS)) {
      await flush();
    }
    chunk.push(change);
    chars += size;
  }
  await flush();
  return tree as string;
}

// -------------------------------------------------------------------- preview

/**
 * What connecting would do, without changing anything on either side: used
 * for the first-connect screen. Throws `GitHubError`, or `NetworkError` when
 * GitHub cannot be reached.
 */
export async function previewSync(host: SyncHost, config: SyncConfig): Promise<SyncPreview> {
  const state = emptyState(config);
  const ref = await getRef(host, config.branch, null);
  const head = ref.kind === "head" ? ref.sha : null;
  const local = await readLocal(host, state, config);
  const remote = await readRemote(host, head, config);
  const excluded = exclusions(local, remote, config);
  const here = without(local.manifest, excluded);
  const there = without(remote.manifest, excluded);

  const preview: SyncPreview = {
    localFiles: here.size,
    localNotes: [...here.keys()].filter(isNotePath).length,
    localBytes: [...here.keys()].reduce((sum, path) => sum + (local.files.get(path)?.size ?? 0), 0),
    remoteFiles: there.size,
    upload: 0,
    download: 0,
    same: 0,
    both: 0,
    emptyRepo: head === null,
  };
  for (const action of plan(new Map(), here, there)) {
    if (action.kind === "push") preview.upload++;
    else if (action.kind === "pull") preview.download++;
    else if (action.kind === "settle") preview.same++;
    else if (action.kind === "merge") preview.both++;
  }

  // Keep the hashes, so the first real pass does not read every file again.
  // Never over a state that already has a history with this repo.
  const saved = await host.loadState();
  const inUse = saved?.repo === config.repo && saved.branch === config.branch && saved.lastCommitSha;
  if (!inUse) await host.saveState({ ...state, hashes: local.hashes });
  return preview;
}
