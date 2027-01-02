/**
 * Words for the sync status row (phone and desktop). Pure, so every state is
 * tested: this is the only place the user learns what sync is doing.
 */
import type { MissingAnswer, MissingQuestion, PassResult, SyncPreview } from "./types";

/** The ways a vault's connection can be unknown (`SyncStatusInfo.keychain`, without "ok"). */
export type Unread = "failed" | "refused" | "waiting" | "unasked";

/** How the row should look: quiet, working, or asking for attention. */
export type SyncTone = "off" | "ok" | "busy" | "warn" | "error";

export interface SyncSummary {
  /** The row's main line, e.g. "Synced 2 min ago". */
  label: string;
  tone: SyncTone;
  /** A second line, when there is more to say. */
  detail?: string;
}

export interface SyncSnapshot {
  connected: boolean;
  repo: string | null;
  /** Why there is no usable connection (the keychain's reason, or a damaged entry). */
  problem: string | null;
  /**
   * What the keychain said when asked for the connection; "ok" when left
   * out. Anything else means the connection is not known, which is not the
   * same as not connected (#158). See `SyncStatusInfo.keychain`.
   */
  keychain?: Unread | "ok";
  /** The vault itself is still being listed and read; only then is its connection looked up. */
  opening?: boolean;
  syncing: boolean;
  /** When the last pass that reached GitHub and finished ended, ms; null if never. */
  lastOkAt: number | null;
  /** The last finished pass, whatever its outcome. */
  lastResult: PassResult | null;
  /**
   * Files the last pass tried to change here and could not (disk full, a
   * read-only file): the reason for each. Not the same as "waiting": these
   * will keep failing until something is done about them.
   */
  writeProblems?: string[];
  /** Many files are missing here, and nothing syncs until the user has said what about them (#188). */
  question?: MissingQuestion | null;
  /** The answer to that which is being carried out. */
  answering?: MissingAnswer["kind"] | null;
  now: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "just now", "5 min ago", "3 h ago", "yesterday", "Dec 9". */
export function ago(then: number, now: number): string {
  const elapsed = Math.max(0, now - then);
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  if (elapsed < 2 * DAY) return "yesterday";
  const date = new Date(then);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** "14:05" in local time. */
function clock(time: number): string {
  const date = new Date(time);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function lastSynced(snapshot: SyncSnapshot): string {
  return snapshot.lastOkAt === null
    ? "Not synced yet"
    : `Last synced ${ago(snapshot.lastOkAt, snapshot.now)}`;
}

/** What the status row says for a given state. */
export function describeSync(snapshot: SyncSnapshot): SyncSummary {
  const { lastResult } = snapshot;

  if (!snapshot.connected) {
    // Nobody has asked the keychain yet
    if (snapshot.keychain === "waiting" && snapshot.opening) {
      return { label: "Opening your notes…", tone: "busy" };
    }
    // The keychain was not read: nothing is known about the connection, and
    // a saved one is still there. Never "Not connected".
    if (snapshot.keychain === "waiting") {
      return { label: "Waiting for the keychain", tone: "warn", detail: snapshot.problem ?? undefined };
    }
    if (snapshot.keychain === "failed" || snapshot.keychain === "refused") {
      return { label: "Keychain could not be read", tone: "error", detail: snapshot.problem ?? undefined };
    }
    // The backend itself could not be asked: nothing is known, and the keychain is not to blame
    if (snapshot.keychain === "unasked") {
      return { label: "Sync status unavailable", tone: "error", detail: snapshot.problem ?? undefined };
    }
    // A saved connection that is damaged
    if (snapshot.problem) return { label: "Needs attention", tone: "error", detail: snapshot.problem };
    return { label: "Not connected", tone: "off" };
  }

  if (snapshot.answering) {
    return { label: snapshot.answering === "restore" ? "Bringing files back…" : "Deleting files…", tone: "busy" };
  }
  // Before "Syncing…": passes go on looking, and it stays true meanwhile. Not
  // before a refused token: without one, no answer can be carried out
  if (snapshot.question && lastResult?.status !== "auth") {
    return {
      label: "Sync needs an answer",
      tone: "error",
      detail: `${missingOf(snapshot.question)} here. Nothing syncs until you choose what to do.`,
    };
  }
  if (snapshot.syncing) return { label: "Syncing…", tone: "busy" };

  if (lastResult) {
    switch (lastResult.status) {
      case "offline":
        return { label: "Offline", tone: "warn", detail: `${lastSynced(snapshot)}. It will try again.` };
      case "auth":
        return {
          label: "Needs attention",
          tone: "error",
          detail: lastResult.message ?? "GitHub refused the token.",
        };
      case "rate-limited":
        return {
          label: "Waiting for GitHub",
          tone: "warn",
          detail: lastResult.retryAt
            ? `GitHub asked for a pause. It continues after ${clock(lastResult.retryAt)}.`
            : "GitHub asked for a pause. It will try again.",
        };
      case "busy":
        return { label: "Will try again", tone: "warn", detail: lastResult.message };
      case "error":
        return {
          label: "Sync problem",
          tone: "error",
          detail: lastResult.message ?? "Something went wrong. It will try again.",
        };
      case "missing": // `question`, above
      case "ok":
        break;
    }
  }

  // The pass finished, but some files could not be written here. Saying
  // "Synced" would be untrue, and it would stay untrue on every later pass.
  const failed = snapshot.writeProblems ?? [];
  if (failed.length > 0) {
    return {
      label: failed.length === 1 ? "1 file could not be updated" : `${failed.length} files could not be updated`,
      tone: "error",
      detail: `${failed[0]} The rest is in step; it will try again.`,
    };
  }

  const synced = snapshot.lastOkAt === null ? "Connected" : `Synced ${ago(snapshot.lastOkAt, snapshot.now)}`;
  const waiting = lastResult?.deferred.length ?? 0;
  const left = lastResult?.excluded.length ?? 0;
  const notes: string[] = [];
  if (waiting > 0) notes.push(`${waiting} ${waiting === 1 ? "file is" : "files are"} waiting for the next sync`);
  if (left > 0) notes.push(`${left} ${left === 1 ? "file or folder" : "files or folders"} cannot be synced on this device`);
  // Files still waiting are part of the headline, wherever only the headline is shown
  const label = waiting > 0 ? `${synced}, ${waiting} waiting` : synced;
  return { label, tone: waiting > 0 ? "warn" : "ok", detail: notes.length ? `${notes.join(". ")}.` : undefined };
}

/**
 * The paragraph under an unread keychain's status (Settings → Sync, both
 * screens): what is still safe, and who asks the keychain next. `place` is
 * "computer" or "phone".
 */
export function describeUnread(
  keychain: Unread,
  vault: { hasState: boolean; unconfirmed: boolean },
  place: "computer" | "phone",
): string {
  const it = place === "phone" ? "phone" : "vault";
  if (vault.unconfirmed) {
    // Disconnected, or never agreed to: here "sync carries on" would be a threat, not a comfort
    const then =
      keychain === "waiting"
        ? "as soon as the keychain answers"
        : keychain === "refused"
          ? "once you press Try again and the keychain can be read"
          : "as soon as the keychain can be read again";
    return `Sync is off for this ${it}. A token for it may still be in the keychain; doc-md removes it ${then}.`;
  }
  // Only what is known to be true: a vault that never synced here may never
  // have been connected at all
  const safe = vault.hasState
    ? `This ${it} has synced before, so its connection should still be saved, with nothing about it changed. There is nothing to set up again.`
    : `doc-md cannot tell whether this ${it} is connected until the keychain can be read. Nothing has been changed.`;
  const back = place === "phone" ? "when you come back to the app" : "when you come back to this window, and every few minutes";
  const next =
    keychain === "waiting"
      ? "Sync carries on by itself as soon as the keychain answers."
      : keychain === "refused"
        ? "After a no to its prompt, doc-md does not ask the keychain again by itself: press Try again when you want it to."
        : `doc-md asks again by itself ${back}.`;
  return `${safe} ${next}`;
}

/** What both Sync screens say while a disconnected vault's token could not be removed (`syncStore.tokenLeft`). */
export function describeTokenLeft(reason: string, place: "computer" | "phone"): string {
  return `Nothing syncs any more, but the token is still on this ${place}. doc-md tries to remove it again the next time it starts. (${reason})`;
}

/** "412 of 757 files are missing", "All 30 files are missing", "1 of 30 files is missing". */
function missingOf({ missing, of, intact }: MissingQuestion): string {
  const n = missing.length;
  if (n === 0) return `${intact > 0 ? "Some of the" : "The"} synced files are not`;
  if (of === 1) return "The only synced file is missing";
  if (n === of) return n === 2 ? "Both files are missing" : `All ${n} files are missing`;
  return `${n} of ${of} files ${n === 1 ? "is" : "are"} missing`;
}

/** One of the two answers to `MissingText`. */
export interface MissingChoice {
  label: string;
  /** What it does, under the button. */
  note: string;
  /** What to ask before it is done; null: it does nothing that needs asking. */
  confirm: { text: string; ok: string } | null;
}

/** The words of the question about missing files (#188). */
export interface MissingText {
  headline: string;
  body: string;
  /** What to do when neither answer is right; "" on a phone, whose folder cannot be another one. */
  hint: string;
  restore: MissingChoice;
  /** null: there is nothing to delete. GitHub has none of the missing files any more, or they were all changed there. */
  remove: MissingChoice | null;
}

/**
 * The question that both Sync screens ask when many files are missing. Nobody
 * has to know what sync would do: each answer says what happens to the files
 * here, on GitHub and on the other devices, and how many that are.
 */
export function describeMissing(question: MissingQuestion, place: "computer" | "phone"): MissingText {
  const n = question.missing.length;
  const isPhone = place === "phone";
  const where = isPhone ? "this phone" : "this folder";
  const files = count(n, "file");
  const [they, were, them] = n === 1 ? ["It", "was", "it"] : ["They", "were", "them"];

  // Either answer sends what is here. What it does to the files on GitHub is not the same
  const extra = question.onlyHere.length;
  const changed = question.changed.length;
  const uploads = count(extra + changed, "file");
  const added =
    extra === 0
      ? ""
      : ` ${count(extra, "file")} here that GitHub does not have ${extra === 1 ? "is uploaded, and comes" : "are uploaded, and come"} to your other devices.`;
  const different = `${count(changed, "file")} that ${changed === 1 ? "is" : "are"} different here`;
  const kept = changed === 0 ? "" : ` Of ${different}, both versions are kept.`;
  const replace =
    changed === 1
      ? "replaces the one on GitHub, unless it was changed there too"
      : "replace those on GitHub, unless they were changed there too";
  const replaced = changed === 0 ? "" : ` ${different} ${replace}: then both versions are kept.`;
  const ofThem = extra > 0 ? `${changed} of them` : changed === 1 ? "It" : "They";
  // What was edited on another device is not deleted (`plan.ts`)
  const { stay, had, intact } = question;
  const deleted = count(n - stay, "file");
  const except =
    stay === 0
      ? ""
      : stay === 1
        ? " 1 of them was changed on another device since then: it stays there, and comes back here."
        : ` ${stay} of them were changed on another device since then: they stay there, and come back here.`;
  const asBefore =
    intact === 0
      ? "None of the synced files is here as it was"
      : `Only ${intact} of the ${had} synced files ${intact === 1 ? "is here as it was" : "are here as they were"}`;

  const asUsual = "Nothing that you changed here is overwritten. Then sync goes on as usual.";
  const upload = extra + changed === 0 ? "" : `, and upload ${uploads} from it to GitHub and your other devices`;
  // On a computer always: files that are brought back to the place of a drive
  // that is not connected make an older copy of the ones on the drive (#293)
  const caution = isPhone ? "" : " If a drive is not connected, or this is the wrong folder, press Cancel.";
  const hint = isPhone
    ? ""
    : "Wrong drive or folder? Then choose nothing: connect the right drive, or put the folder back, and press Sync now.";

  if (n === 0) {
    return {
      headline: isPhone ? `${missingOf(question)} on this phone` : "This may not be the folder that was synced",
      body: `${asBefore}, and GitHub does not have the missing ones under those names any more. Until you choose, nothing syncs on this ${place}.`,
      hint,
      restore: {
        label: `Sync ${where}`,
        note: `Downloads what is on GitHub now. Only what you deleted in doc-md yourself is deleted there. ${asUsual}${added}${kept}`,
        confirm: { text: `Download what is on GitHub to ${where}${upload}?${caution}`, ok: "Download and upload" },
      },
      remove: null,
    };
  }
  return {
    headline: `${missingOf(question)} from ${where}`,
    body: `${they} ${were} here at the last sync, and GitHub still has ${them}. Until you choose, nothing syncs on this ${place}.`,
    hint,
    restore: {
      label: n === 1 ? "Bring it back" : "Bring them back",
      note: `Downloads ${them} from GitHub again, and deletes ${them} nowhere. ${asUsual}${added}${kept}`,
      confirm:
        isPhone && !upload
          ? null
          : { text: `Bring ${files} back to ${where}${upload}?${caution}`, ok: upload ? "Bring back and upload" : "Bring back" },
    },
    remove:
      n === stay
        ? null
        : {
            label: n === 1 ? "Delete it everywhere" : "Delete them everywhere",
            note: `Only if you deleted ${them} yourself. ${n === 1 ? "It is" : "They are"} deleted from GitHub and from your other devices too.${except}${added}${replaced}`,
            confirm: {
              text:
                `Delete ${deleted} from GitHub and from all your devices${upload && `, and upload ${uploads} from ${where}`}?` +
                `${changed === 0 ? "" : ` ${ofThem} ${replace}.`} ` +
                "Your other devices keep deleted notes in Recently deleted for 30 days, but not pictures and other files.",
              ok: `Delete ${deleted}`,
            },
          },
  };
}

/** Why the question is still there after an answer (`syncStore.answerProblem`). `result`: the pass that had it. */
export function describeUnanswered(result: PassResult | null): string {
  if (result?.status === "missing") {
    return "More has changed since then. Look at the numbers again, and choose once more.";
  }
  // Sync tries again, but without the answer: that was for one pass only
  const why = result?.message?.replace(/ It will try again\.$/, "");
  // No other answer helps against a token that GitHub does not take
  const next = result?.status === "auth" ? "" : " Choose again to have another try.";
  return `That could not be finished.${why ? ` (${why})` : ""}${next}`;
}

/** One line for the log about a finished pass. File counts only, never names or text. */
export function passLogLine(result: PassResult, ms: number): string {
  const counts =
    `pushed ${result.pushed}, pulled ${result.pulled}, merged ${result.merged}, ` +
    `conflicts ${result.conflicts.length}, waiting ${result.deferred.length}, left out ${result.excluded.length}`;
  const outcome = result.status === "ok" ? "ok" : `${result.status}${result.message ? ` (${result.message})` : ""}`;
  return `[sync] ${outcome}: ${counts} in ${(ms / 1000).toFixed(1)} s`;
}

/** "1.2 MB", "340 KB", "12 bytes": sizes for the first-connect screen. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** "1 note" / "12 notes". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The words of the first-connect screen. */
export interface PreviewText {
  /** What each side has. */
  headline: string;
  /** What connecting will do, one line per kind of file. */
  lines: string[];
  /** The promise that goes with it. */
  footer: string;
  /** The label of the button that starts the first sync. */
  action: string;
}

/**
 * Say what connecting would do, before anything is synced. `place` is how
 * the device is referred to ("phone", "computer").
 */
export function describePreview(
  preview: SyncPreview,
  repo: string,
  place: string,
): PreviewText {
  const others = preview.localFiles - preview.localNotes;
  const here =
    count(preview.localNotes, "note") +
    (others > 0 ? ` and ${count(others, "other file")}` : "") +
    (preview.localFiles > 0 ? ` (${formatBytes(preview.localBytes)})` : "");

  if (preview.emptyRepo && preview.localFiles === 0) {
    return {
      headline: `This ${place} and ${repo} are both empty.`,
      lines: [],
      footer: "Notes you write from now on are synced.",
      action: "Start syncing",
    };
  }
  if (preview.emptyRepo || preview.remoteFiles === 0) {
    return {
      headline: `${repo} is empty. This ${place} has ${here}.`,
      lines: [`${count(preview.upload, "file")} will be uploaded.`],
      footer: "Nothing is deleted.",
      action: "Upload and sync",
    };
  }
  if (preview.localFiles === 0) {
    return {
      headline: `This ${place} has no notes yet. ${repo} has ${count(preview.remoteFiles, "file")}.`,
      lines: [`${count(preview.download, "file")} will be downloaded.`],
      footer: "Nothing is deleted.",
      action: "Download and sync",
    };
  }

  const lines: string[] = [];
  if (preview.upload > 0) lines.push(`${count(preview.upload, "file")} only on this ${place}: uploaded.`);
  if (preview.download > 0) lines.push(`${count(preview.download, "file")} only in the repository: downloaded.`);
  if (preview.both > 0) {
    lines.push(
      `${count(preview.both, "file")} in both with different content: both versions are kept.`,
    );
  }
  if (preview.same > 0) lines.push(`${count(preview.same, "file")} already the same on both.`);
  return {
    headline: `This ${place} has ${here}. ${repo} has ${count(preview.remoteFiles, "file")}.`,
    lines,
    footer: "Nothing is deleted or overwritten.",
    action: "Combine and sync",
  };
}

/** A note's name as the user knows it: no folder, no `.md`. */
function noteTitle(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.(md|markdown)$/, "");
}

/**
 * The notice shown after a sync that kept two versions of some notes
 * (`paths`: the notes, vault-relative). "" when there is nothing to say.
 */
export function conflictNoticeText(paths: string[]): string {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return "";
  if (unique.length === 1) {
    return `“${noteTitle(unique[0])}” was different here and on GitHub. Both versions were kept.`;
  }
  return `${unique.length} notes were different here and on GitHub. Both versions of each were kept.`;
}
