/**
 * Types shared by the sync core (docs/MOBILE.md → Sync engine, issue #21).
 *
 * The core is pure TypeScript: it decides what to do and talks to the outside
 * world only through `SyncHost`. In the app the host is Rust (token, HTTPS,
 * file bytes) plus the vault store (so a pull can never race a save); in
 * tests and in browser mock mode it is an in-memory fake.
 */
import type { OwnChange } from "./ownChanges";

/** A vault-relative path with `/` separators, e.g. `inbox/Groceries.md`. */
export type RelPath = string;

/** A git blob SHA: 40 hex characters. */
export type Sha = string;

/** path → blob SHA for one side (local, remote or the last-synced base). */
export type Manifest = Map<RelPath, Sha>;

/** One file as the local scan reports it. */
export interface LocalFile {
  path: RelPath;
  size: number;
  /** Last-modified time in ms since the epoch. */
  modified: number;
}

/**
 * What the local scan found. A path from the last sync that is not in `files`
 * counts as deleted here, and is then deleted everywhere. So whatever the scan
 * skipped although it is there has to be in `leftOut` (#200).
 */
export interface LocalScan {
  files: LocalFile[];
  /**
   * A file, or a folder with everything in it: a link, something that could
   * not be looked at, or a file that iCloud has moved off the disk (#209).
   * `gone`: listed, and no longer there a moment later, so probably being
   * deleted or renamed. `hidden`: a folder whose name doc-md hides (#217).
   */
  leftOut: { path: RelPath; why: "link" | "unreadable" | "cloud" | "gone" | "hidden" }[];
}

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT";

/** A GitHub response. HTTP errors are data here; only a failed transport throws. */
export interface ApiResponse {
  status: number;
  body: string;
  etag?: string | null;
  /** Seconds GitHub asked us to wait (`retry-after`), when it said so. */
  retryAfter?: number | null;
}

/**
 * A change the engine wants made in the vault. Every change names the blob
 * SHA the plan saw at that path (`expect`, null = no file): the host makes
 * the change only if that is still what is there and no unsaved text is
 * waiting for the file. Otherwise it answers `skipped` and the path is
 * looked at again on the next pass.
 */
export type LocalChange =
  | {
      kind: "writeText";
      path: RelPath;
      text: string;
      expect: Sha | null;
      /** Modified time to give the file, in ms; omitted = now. */
      modified?: number;
    }
  | {
      kind: "download";
      path: RelPath;
      /** Blob to fetch from the repo and write to `path`. */
      sha: Sha;
      expect: Sha | null;
      modified?: number;
    }
  | {
      kind: "delete";
      path: RelPath;
      expect: Sha;
      /** A note with the same text arrived under another name: it was moved there, not deleted. */
      moved: boolean;
    }
  | {
      /**
       * Rename a file or folder to the same name in other capitals: `to` is
       * `path` with its last part spelled differently. Whatever is in it, and
       * text that is not saved yet, goes along. `skipped` if that is not
       * possible just now.
       */
      kind: "respell";
      path: RelPath;
      to: RelPath;
    };

export type ApplyResult = "applied" | "skipped";

/** What is remembered between passes. Kept outside the vault, so it never syncs itself. */
export interface SyncState {
  version: 1;
  /** `owner/name` and branch this state belongs to; a different repo starts fresh. */
  repo: string;
  branch: string;
  /** Head commit at the end of the last pass; null before the first one. */
  lastCommitSha: string | null;
  /** ETag of the ref response that reported `lastCommitSha` (makes an unchanged head free). */
  refEtag: string | null;
  /** path → the blob SHA both sides had the last time they agreed. */
  base: Record<RelPath, Sha>;
  /** path → what the last scan saw, so unchanged files are not hashed again. */
  hashes: Record<RelPath, { size: number; modified: number; sha: Sha }>;
  /** False when the last pass left a path unresolved: the next pass must look at the remote tree. */
  settled: boolean;
  /**
   * Paths that this device left out while the repository had something new for
   * them. Once one of them can be synced again, the next pass must look, even
   * if nothing else has moved.
   */
  waiting?: RelPath[];
  /**
   * What the repository has and this device cannot hold, with the reason (#270).
   * Every full pass writes it, if only as `{}`: a record without it is of an
   * older doc-md (#262).
   */
  cannotHold?: Record<RelPath, string>;
  /**
   * What the last scan left out, hidden folders too. If it is gone by the next one (a link that
   * was renamed, say), that says nothing about the notes in it, and they must
   * not be taken for deleted.
   */
  leftOut?: RelPath[];
  /**
   * Only if the last pass saw something go (`gone`) and left the question to
   * this one, whether it was deleted. For that, this one has to know what the
   * last one knew (#234): what was left out in there `before`, and what had
   * just `arrived`, in which it may be now.
   */
  unsure?: { gone: RelPath[]; before: RelPath[]; arrived: Arrived[] };
  /**
   * The last pass stopped to ask about missing files (`MissingQuestion`), and
   * nobody has answered. What is still missing is not to be taken for deleted,
   * however little it is by now (#188).
   */
  asked?: boolean;
}

/** Something that a scan left out, and the one before did not. */
export interface Arrived {
  path: RelPath;
  /** A folder with a name that doc-md hides. */
  hidden: boolean;
}

/** Everything the engine needs from outside. */
export interface SyncHost {
  // Any method that needs the network throws `NetworkError` (github.ts) when
  // GitHub cannot be reached; the pass then ends as "offline".

  /** Call the GitHub REST API. `path` is relative to the repo: `git/ref/heads/main`. */
  api(method: HttpMethod, path: string, body?: unknown, etag?: string | null): Promise<ApiResponse>;

  /** Every file in the vault (the tree's own skip rules applied), and what is there but left out. */
  scan(): Promise<LocalScan>;
  /**
   * Git blob SHA of each file. A path that is gone is missing from the
   * result; a file that is there but cannot be read right now (locked by
   * another program, no permission) is `null`. The difference matters: "gone"
   * may mean a delete to pass on, "unreadable" never does.
   */
  hash(paths: RelPath[]): Promise<Record<RelPath, Sha | null>>;
  /** A file's text, or null when it is missing or not valid UTF-8. */
  readText(path: RelPath): Promise<string | null>;
  /**
   * Upload a file's bytes as a blob. Resolves to the SHA of the bytes that
   * were actually sent (the file may have been saved since the scan), to the
   * GitHub response when the upload was refused, or to `missing` when the
   * file is no longer there.
   */
  uploadBlob(path: RelPath): Promise<{ sha: Sha } | { error: ApiResponse } | { missing: true }>;
  /**
   * Make one change in the vault, guarded as described on `LocalChange`.
   * It may have to wait its turn; `wanted` is asked when the turn comes, and
   * a change that is not wanted any more is `skipped`.
   */
  applyLocal(change: LocalChange, wanted?: () => boolean): Promise<ApplyResult>;

  /**
   * What doc-md itself has done to the files since the last pass that ended
   * well, in order: deletes, renames and moves that were meant, so a pass does
   * not ask about them (#188).
   */
  ownChanges(): readonly OwnChange[];

  loadState(): Promise<SyncState | null>;
  saveState(state: SyncState): Promise<void>;

  /** Current time in ms (injected so tests control it). */
  now(): number;
  /** Wait `ms` (injected so tests do not). */
  sleep(ms: number): Promise<void>;
}

/** Per-connection settings for a pass. */
export interface SyncConfig {
  /** `owner/name`. */
  repo: string;
  branch: string;
  /** Name of this device, for commit messages and conflict copies. */
  device: string;
  /** True where file names follow Windows rules (no `:`, `?`, trailing dots…). */
  windowsPaths: boolean;
  /** True where `Note.md` and `note.md` are the same file (Windows, default macOS). */
  caseInsensitive: boolean;
  /**
   * Notes put back from Recently deleted since the last pass that ended well.
   * "Not in the repository" is no reason to delete one of these here. Each is
   * the path's `looseKey`: a pass may rename its folder, in capitals, on the way.
   */
  putBack?: ReadonlySet<string>;
  /** What the user said about the missing files. Good for this pass only. */
  answer?: MissingAnswer;
}

/**
 * A large part of the synced files is missing here, and a pass has stopped for
 * that, before it changed anything on either side (`missing.ts`, #188).
 */
export interface MissingQuestion {
  /**
   * The synced files that are not here. The repository still has them. None, if
   * another device has renamed or deleted them all in the meantime, and what is
   * here still looks like another folder.
   */
  missing: RelPath[];
  /** How many synced files there are, with the missing ones. */
  of: number;
  /**
   * How many of the missing ones were changed in the repository since the last
   * sync. "Delete" does not delete these: an edit beats a delete.
   */
  stay: number;
  /** How many files the last sync had, also those that the repository has no longer; without what was deleted in doc-md. */
  had: number;
  /** How many of them are here with the text they had, if under another name. */
  intact: number;
  /** Files here that the repository does not have: either answer sends them. */
  onlyHere: RelPath[];
  /** Files here whose text is not that of the last sync, nor the repository's. Either answer sends these too. */
  changed: RelPath[];
}

export interface MissingAnswer {
  /** Fetch them from the repository again, or delete them there, and so everywhere. */
  kind: "restore" | "delete";
  /** The question as it was shown: what the answer is about. */
  question: MissingQuestion;
}

/** A note both devices edited in a way that could not be merged. */
export interface ConflictInfo {
  /** The note; it keeps this device's text. */
  path: RelPath;
  /** Where the other version was saved. */
  copyPath: RelPath;
  /** The device the other version came from; null when unknown. */
  device: string | null;
}

export type PassStatus =
  /** The pass ran to the end (it may still have left paths for next time). */
  | "ok"
  /** GitHub could not be reached. */
  | "offline"
  /** The token was rejected or lost its access. */
  | "auth"
  /** GitHub asked us to slow down. */
  | "rate-limited"
  /** Other devices kept pushing; gave up after a few tries. */
  | "busy"
  /** Many files are missing here. Nothing was changed; it waits for an answer (`PassResult.missing`). */
  | "missing"
  /** Anything else; see `message`. */
  | "error";

export interface PassResult {
  status: PassStatus;
  /** Files sent to the repo (deletes included). */
  pushed: number;
  /** Files written or deleted locally. */
  pulled: number;
  /** Notes merged line by line. */
  merged: number;
  conflicts: ConflictInfo[];
  /** Paths left for the next pass (changed mid-pass, unsaved text, deferred upload). */
  deferred: RelPath[];
  /** Files and folders that cannot be synced on this device, with the reason. */
  excluded: { path: RelPath; reason: string }[];
  /** Local paths the pass wrote, and ones it deleted: the store refreshes these. */
  written: RelPath[];
  removed: RelPath[];
  /** Of `SyncConfig.putBack`: the paths on which both sides agree now, and the state says so. */
  putBackSettled: string[];
  /**
   * Files that took no part in this pass, though doc-md itself has deleted or
   * moved them: a later one deals with them, and has to know that until then
   * (`SyncHost.ownChanges`).
   */
  ownChangesLeft: RelPath[];
  /**
   * For "missing": what to ask. null: there is nothing to ask, or the answer
   * has been carried out. Not there: the pass ended before it could tell, or
   * before it had done so; whatever was asked before still is.
   */
  missing?: MissingQuestion | null;
  /** For "rate-limited": when to try again, ms since the epoch. */
  retryAt?: number;
  /** For every status but "ok": a line for the status row and the log. Never contains note text. */
  message?: string;
}

/** What connecting would do, shown before anything is written. */
export interface SyncPreview {
  /** Files in the vault that sync would handle. */
  localFiles: number;
  /** Notes among them. */
  localNotes: number;
  /** Bytes in those files. */
  localBytes: number;
  /** Files in the repo that sync would handle. */
  remoteFiles: number;
  /** Only here: would be uploaded. */
  upload: number;
  /** Only in the repo: would be downloaded. */
  download: number;
  /** In both with the same content. */
  same: number;
  /** In both with different content: both kept. */
  both: number;
  /** True when the repo has no commits yet. */
  emptyRepo: boolean;
}
