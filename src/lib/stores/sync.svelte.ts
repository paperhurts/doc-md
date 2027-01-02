/**
 * Vault sync in the app (#21): when a pass runs, what the UI shows, and the
 * hand-off between the sync core and the vault store.
 *
 * The decisions of a pass are made by the pure core (`src/lib/sync/`). This
 * store gives it a host (Rust for the token, the network and file bytes;
 * the vault store for changes to notes, so a pull can never race a save),
 * runs one pass at a time, and turns results into status, a conflict notice
 * and a refreshed vault.
 *
 * Only the main window runs sync. Sticky notes and the capture overlay never
 * call `start()`.
 */
import { GitHubError, NetworkError } from "../sync/github";
import { putBack } from "../services/putBack";
import { ownChanges } from "../services/ownChanges";
import { previewSync, syncPass } from "../sync/engine";
import { describeSync, describeUnanswered, passLogLine, type SyncSummary } from "../sync/describe";
import { conflictSource } from "../sync/plan";
import type {
  ConflictInfo,
  MissingAnswer,
  MissingQuestion,
  PassResult,
  SyncConfig,
  SyncHost,
  SyncPreview,
  SyncState,
} from "../sync/types";
import {
  bindSyncVault,
  githubApi,
  syncConfirm,
  syncConnect,
  syncDisconnect,
  syncHash,
  syncLoadState,
  syncReadText,
  syncSaveState,
  syncScan,
  syncStatus,
  syncUploadBlob,
  type ConnectInfo,
  type DisconnectResult,
  type SyncStatusInfo,
} from "../services/syncBackend";
import { readFile } from "../services/tauri";
import { joinPath, toAbsolute, toRelative } from "../services/paths";
import {
  defaultDeviceName,
  hasCaseInsensitiveFiles,
  isMobile,
  isWindows,
} from "../services/platform";
import { collectFiles } from "../services/vaultTree";
import { onEnterBackground } from "../services/background";
import { listenEvent } from "../services/events";
import { settingsStore } from "./settings.svelte";
import { vaultStore } from "./vault.svelte";

/** Sync this long after the last change on this device (typing bursts become one commit). */
export const EDIT_DELAY_MS = 20_000;
/** Desktop: look for changes from other devices this often. */
export const INTERVAL_MS = 5 * 60_000;
/** Desktop: a window focus starts a pass at most this often. */
export const FOCUS_GAP_MS = 30_000;
/** Desktop: the app's own clock, one event a minute from Rust (`sync/heartbeat.rs`). */
export const HEARTBEAT_EVENT = "sync-heartbeat";
/**
 * The backend's late answer about the connection: a keychain read that
 * outlasted `syncStatus` (a permission prompt was open) has ended.
 */
export const STATUS_EVENT = "sync-status";
/** How often the page's own timer asks the same question as the heartbeat. */
const CLOCK_MS = 60_000;

const PREFS_KEY = "doc-md-sync";
const DISCONNECTED: SyncStatusInfo = {
  vaultId: "",
  connected: false,
  repo: null,
  branch: null,
  problem: null,
  keychain: "ok",
  hasState: false,
  unconfirmed: false,
};
/**
 * Before the backend has answered about a vault: not known yet. Not "not
 * connected", which would put the Connect form up for the seconds a
 * keychain prompt takes to appear.
 */
const UNKNOWN: SyncStatusInfo = { ...DISCONNECTED, keychain: "waiting" };

/** A conflict copy that is still in the vault. */
export interface ConflictCopy {
  /** Absolute path of the copy. */
  path: string;
  name: string;
  /** File name of the note it belongs to. */
  sourceName: string;
}

/** What the first-connect screen shows before anything is synced. */
export interface PendingConnect {
  info: ConnectInfo;
  preview: SyncPreview;
  /** Desktop: the vault folder is itself a git repository. */
  isGitRepo: boolean;
}

interface Prefs {
  /** When the last pass that reached GitHub and finished ended. */
  lastOkAt?: number;
  /**
   * This vault's token has to go. The backend keeps that itself, with the
   * connection (`SyncStatusInfo.unconfirmed`); this is what versions before
   * that left here, and a second place for the day its disk refuses too.
   */
  unconfirmed?: boolean;
}

/** Message of anything thrown, including the plain strings Tauri commands reject with. */
function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** True for the Rust side's "no network" answer (see `github::send`). */
function isUnreachable(e: unknown): boolean {
  return e instanceof NetworkError || messageOf(e).startsWith("Could not reach GitHub");
}

/** Rethrow a backend failure as what the sync core understands. */
function asSyncError(e: unknown): Error {
  if (e instanceof GitHubError || e instanceof NetworkError) return e;
  return isUnreachable(e) ? new NetworkError() : new Error(messageOf(e));
}

/**
 * The app's `SyncHost`: Rust commands, plus the vault store for changes to
 * notes. `onWriteProblem` hears about a file that could not be changed for a
 * reason of its own (not "it was edited meanwhile").
 */
function createHost(onWriteProblem: (reason: string) => void): SyncHost {
  return {
    api: (method, path, body, etag) =>
      githubApi(method, path, body, etag).catch((e) => {
        throw asSyncError(e);
      }),
    scan: () => syncScan(),
    hash: (paths) => syncHash(paths),
    readText: (path) => syncReadText(path),
    uploadBlob: async (path) => {
      const result = await syncUploadBlob(path).catch((e) => {
        throw asSyncError(e);
      });
      if (result.kind === "uploaded") return { sha: result.sha };
      return result.kind === "missing" ? { missing: true } : { error: result.response };
    },
    applyLocal: async (change, wanted) => {
      try {
        return await vaultStore.applySynced(change, wanted);
      } catch (e) {
        const error = asSyncError(e);
        if (error instanceof GitHubError || error instanceof NetworkError) throw error;
        // A file that could not be written (disk full, read-only) waits for the
        // next pass, and the status says so instead of "Synced"
        console.warn("[sync] could not change a file; it will be tried again:", error.message);
        onWriteProblem(error.message);
        return "skipped";
      }
    },
    ownChanges: () => ownChanges.get(vaultStore.vault?.path ?? ""),
    loadState: async () => {
      const text = await syncLoadState();
      if (!text) return null;
      try {
        const state = JSON.parse(text) as SyncState;
        return state && state.version === 1 && typeof state.base === "object" ? state : null;
      } catch {
        return null; // Unreadable: the pass starts as a first connect, which is safe
      }
    },
    saveState: (state) => syncSaveState(JSON.stringify(state)),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/**
 * `host`, for as long as `wanted` says so. After that, every call that talks
 * to GitHub or saves the sync state is refused, which ends a pass at its next
 * step, and a change to the vault is skipped, also one that was already
 * waiting for its turn. (A request already on its way cannot be called back.)
 * Reading the vault stays allowed: it goes nowhere.
 */
function whileWanted(host: SyncHost, wanted: () => boolean): SyncHost {
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (!wanted()) throw new Error("Sync was stopped.");
      return call(...args);
    };
  return {
    ...host,
    api: guard(host.api),
    uploadBlob: guard(host.uploadBlob),
    applyLocal: (change) => host.applyLocal(change, wanted),
    saveState: guard(host.saveState),
  };
}

class SyncStore {
  /** The open vault's connection. Never holds the token. */
  status = $state<SyncStatusInfo>({ ...UNKNOWN });
  syncing = $state(false);
  /** The last finished pass. */
  lastResult = $state<PassResult | null>(null);
  lastOkAt = $state<number | null>(null);
  /** Conflicts from recent passes that the user has not looked at yet. */
  notice = $state<ConflictInfo[]>([]);
  /** Set while the first-connect preview waits for the user's go-ahead. */
  pending = $state<PendingConnect | null>(null);
  /** True while a token is being checked. */
  connecting = $state(false);
  /** Why the last connect attempt failed. */
  connectError = $state<string | null>(null);
  /** True while the user's yes to the preview is being noted down. */
  confirming = $state(false);
  /**
   * This vault is disconnected, but its token could not be removed: why.
   * Nothing syncs. Both Sync screens say so and offer to try again.
   */
  tokenLeft = $state<string | null>(null);
  /** True while a token is being removed. */
  removing = $state(false);
  /** Why files could not be written during the last pass (one reason per file). */
  writeProblems = $state<string[]>([]);
  /** True while the backend is being asked for the connection ("Try again" shows it). */
  asking = $state(false);
  /**
   * A large part of the synced files is missing here, and nothing syncs until
   * the user has said whether they were deleted (#188). Passes still look: if
   * the files are back, the question goes by itself. One that could not look
   * (no network) leaves it as it is.
   */
  question = $state.raw<MissingQuestion | null>(null);
  /** The answer that is being carried out. */
  answering = $state<MissingAnswer["kind"] | null>(null);
  /** Why the question is still there after an answer. */
  answerProblem = $state<string | null>(null);
  /** Bumped every minute so "Synced 2 min ago" keeps counting. */
  private tick = $state(0);

  /**
   * The user's yes to syncing this vault. Set in two places only: when the
   * first-connect preview is agreed to, and when a saved connection that was
   * agreed to is loaded. (The backend keeps the yes, with the connection.)
   * Taken back before anything else on Cancel and Disconnect, so a token that
   * is slow to go, or does not go, syncs nothing.
   */
  private agreed = $state(false);
  /**
   * Stands for the open vault and what was last decided about it. `stop` puts
   * a new one in its place: on Cancel and Disconnect, when a connect starts,
   * and when another vault is opened. Whatever has to wait for an answer (a
   * pass, a connect, a question) keeps the one it started with, and when that
   * is no longer the one here, the answer is not for this vault or not wanted
   * any more. `active` alone would not do: it is true again after a
   * reconnect, and the old pass is not to go on then.
   */
  private permit = {};
  /** What the user has said about the missing files: for the next pass, and for no other. */
  private answer: MissingAnswer | undefined;
  /** What became of the pass that had it: others may have run since. */
  private answered: PassResult | null = null;
  /**
   * What is being carried out about a vault's connection (noting down a yes,
   * removing a token), by vault id: one thing at a time, in the order asked.
   * It goes on when another vault is opened: it was asked for in this one.
   */
  private turns = new Map<string, Promise<void>>();

  /**
   * Connected, and the user has agreed to it. Until then a token is stored
   * but nothing syncs, and the app says "Not connected". Whatever may start a
   * pass or shows the connected screen asks this and not `status.connected`,
   * which only says that a token is stored (#180).
   */
  active: boolean = $derived(this.status.connected && this.agreed);

  /** The vault is still being listed and read; its connection is looked up after that. */
  opening: boolean = $derived(!vaultStore.ready);

  /** The status row's words. */
  summary: SyncSummary = $derived.by(() => {
    void this.tick;
    return describeSync({
      connected: this.active,
      repo: this.active ? this.status.repo : null,
      problem: this.status.problem,
      keychain: this.status.keychain,
      opening: this.opening,
      syncing: this.syncing,
      lastOkAt: this.lastOkAt,
      lastResult: this.lastResult,
      writeProblems: this.writeProblems,
      question: this.question,
      answering: this.answering,
      now: Date.now(),
    });
  });

  /**
   * True when sync has something to say in the computer's top bar: the
   * vault is connected, or its keychain is unread and it has synced on this
   * device before. (A vault that never synced stays quiet: where there is
   * no keychain at all, every vault's keychain is "unread".)
   */
  inTopBar: boolean = $derived(
    this.active || (this.status.keychain !== "ok" && this.status.hasState),
  );

  /** Conflict copies still in the vault, newest name first. */
  conflictCopies: ConflictCopy[] = $derived.by(() => {
    const vault = vaultStore.vault;
    if (!vault) return [];
    const out: ConflictCopy[] = [];
    for (const path of collectFiles(vaultStore.tree)) {
      const rel = toRelative(vault.path, path);
      const source = rel === null ? null : conflictSource(rel);
      if (rel === null || source === null) continue;
      out.push({
        path,
        name: rel.slice(rel.lastIndexOf("/") + 1),
        sourceName: source.slice(source.lastIndexOf("/") + 1),
      });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  });

  private host = createHost((reason) => {
    this.writeProblems = [...this.writeProblems, reason];
  });
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  /** The work of picking up a newly opened vault's connection. */
  private following: Promise<void> = Promise.resolve();
  /** The question to the backend about the connection that is under way, and what follows from its answer. */
  private loading: Promise<void> | null = null;
  /** When the backend last answered about the connection. */
  private statusAt = 0;
  /** A late answer from the keychain that came in while a question was under way. */
  private heard: SyncStatusInfo | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private editTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFocusPass = 0;
  /** When this device last changed something no pass has looked at yet. */
  private changedAt: number | null = null;
  /** When the last pass started, whatever asked for it. */
  private lastPassAt = 0;
  /** The pass that runs as the app is put away, while it runs. */
  private suspending: Promise<void> | null = null;
  /** How many changes on this device have been announced so far. */
  private changes = 0;
  /** Do not start a pass before this time (GitHub asked for a pause). */
  private notBefore = 0;
  /** The token was refused: wait for the user instead of asking again and again. */
  private blocked = false;

  // ------------------------------------------------------------------ set-up

  /**
   * Begin syncing for this window: follow the vault, sync after edits and,
   * on desktop, on window focus and on a timer. Call once from the shell
   * (the phone shell also calls `request` when the app is shown or hidden).
   */
  start() {
    if (this.started) return;
    this.started = true;

    vaultStore.onVaultOpening(() => this.leaveVault());
    vaultStore.onVaultReady(() => {
      this.following = this.followVault().catch((e) =>
        console.error("[sync] could not load the connection:", messageOf(e)),
      );
    });
    vaultStore.onLocalChange(() => {
      this.changes++;
      this.scheduleAfterEdit();
    });
    setInterval(() => this.tick++, 60_000);
    // iOS: the native side calls this as the app goes to the background and
    // keeps the page running until it has finished (services/background.ts)
    onEnterBackground(() => this.beforeSuspend());

    if (!isMobile()) {
      window.addEventListener("focus", () => {
        if (Date.now() - this.lastFocusPass < FOCUS_GAP_MS) return;
        this.lastFocusPass = Date.now();
        void this.request();
      });
      // Two clocks ask the same question. The page's own timer is enough
      // while the window can be seen (and in a browser). Hidden or covered,
      // the system slows page timers down or stops them, so the app keeps
      // the time too and says so once a minute.
      setInterval(() => this.heartbeat(), CLOCK_MS);
      void listenEvent(HEARTBEAT_EVENT, () => this.heartbeat()).catch((e) =>
        console.warn("[sync] no heartbeat from the app:", messageOf(e)),
      );
    }
    // A keychain read that was still waiting for a person when `syncStatus`
    // answered has ended (desktop and phone)
    void listenEvent<SyncStatusInfo>(STATUS_EVENT, (status) => this.hearStatus(status)).catch((e) =>
      console.warn("[sync] no late answers from the keychain:", messageOf(e)),
    );
  }

  /**
   * Nothing syncs from here on, and whatever is waiting for an answer finds
   * itself out of date. What the screens show about syncing goes with it.
   */
  private stop() {
    this.permit = {};
    this.agreed = false;
    clearTimeout(this.editTimer);
    clearTimeout(this.retryTimer);
    this.pending = null;
    this.connecting = false;
    this.confirming = false;
    this.removing = false;
    this.asking = false;
    this.writeProblems = [];
    this.notice = [];
    this.question = null;
    this.answer = undefined;
    this.answering = null;
    this.answerProblem = null;
    this.lastResult = null;
    this.lastOkAt = null;
    this.changedAt = null;
    this.blocked = false;
    this.notBefore = 0;
  }

  /** Another vault is the open one now: what is known and shown here was about the one before. */
  private leaveVault() {
    this.stop();
    this.status = { ...UNKNOWN };
    this.connectError = null;
    this.tokenLeft = null;
    this.loading = null;
  }

  /** A vault is open (start-up, or a switch on desktop): load its connection and sync. */
  private async followVault() {
    const permit = this.permit;
    // A pass still running belongs to the vault that was open before. Its
    // commands are refused from here on (they name that vault); let it end
    // before anything about the new vault is loaded.
    while (this.running) await this.running.catch(() => {});
    if (this.permit !== permit) return;
    this.writeProblems = [];
    this.lastOkAt = this.prefs().lastOkAt ?? null;

    await this.loadConnection();
  }

  /**
   * Ask the backend for the open vault's connection and act on the answer.
   * One question at a time: whoever asks while one is under way gets that
   * one. (The backend would not read the keychain twice either, but its
   * answer and the window's focus event arrive in no fixed order, and the
   * focus event must not ask again behind an answer that is on its way.)
   *
   * Nobody asks before the vault is ready (`followVault` does then): the
   * answer can start a pass, and the notes it writes would be missing from
   * the list that is being made.
   */
  private loadConnection(): Promise<void> {
    if (this.loading) return this.loading;
    if (this.opening) return Promise.resolve();
    const loading = this.refreshStatus()
      .then((answered) => (answered ? this.followStatus() : undefined))
      .finally(() => {
        if (this.loading === loading) this.loading = null;
      });
    this.loading = loading;
    return loading;
  }

  /** The backend has answered about the connection: carry on from there. */
  private async followStatus() {
    const { connected, keychain, unconfirmed } = this.status;
    // Only a connection that was read leads to a pass. For an unread one,
    // `request()` would ask the keychain again, from inside its own answer.
    if (!connected) {
      // The token this page had to remember is gone
      if (keychain === "ok" && this.prefs().unconfirmed) this.savePrefs(null);
      if (keychain === "ok") this.forgetOwnChanges();
      return;
    }
    if (unconfirmed) {
      // Nothing was agreed to: the app closed on the first-connect preview,
      // or a token could not be removed when the user asked for it. Tried
      // once: after this nothing asks the keychain again by itself.
      await this.disconnect();
      return;
    }
    this.agreed = true;
    await this.request();
  }

  /** Ask the backend about the open vault. False when the answer is not wanted any more. */
  private async refreshStatus(): Promise<boolean> {
    const permit = this.permit;
    this.asking = true;
    this.heard = null;
    let status: SyncStatusInfo;
    try {
      status = await syncStatus();
      // A yes or no from an earlier visit to this vault is still being
      // carried out: what counts is what the vault is like after that
      const turn = this.turns.get(status.vaultId);
      if (turn) {
        // Not "carries on by itself" meanwhile, when what is under way is a removal
        const { vaultId, hasState, unconfirmed } = status;
        if (this.permit === permit) this.adopt({ ...UNKNOWN, vaultId, hasState, unconfirmed });
        await turn;
        status = await syncStatus();
      }
    } catch (e) {
      // "Could not ask" is not "not connected": the Connect form must not
      // come up for a vault whose connection is merely out of reach (#158)
      console.warn("[sync] status unavailable:", messageOf(e));
      status = {
        ...DISCONNECTED,
        vaultId: this.status.vaultId,
        keychain: "unasked",
        problem: `doc-md could not look up this vault's connection (${messageOf(e)}).`,
      };
    }
    // Another vault was opened, or this one disconnected, while the question was out
    if (this.permit !== permit) return false;
    this.asking = false;
    // "Still waiting", while the read's own answer arrived meanwhile
    // (`hearStatus`): the two travel separately, and that one is newer.
    // Only for the same vault: another one may have been opened since.
    const late = this.heard as SyncStatusInfo | null;
    this.heard = null;
    this.adopt(status.keychain === "waiting" && late?.vaultId === status.vaultId ? late : status);
    return true;
  }

  private adopt(status: SyncStatusInfo) {
    // A removal that the backend could not note down, or that an earlier
    // version left here, counts like the backend's own mark
    this.status = this.prefs().unconfirmed ? { ...status, unconfirmed: true, hasState: false } : status;
    this.statusAt = Date.now();
    // Every command from here on is meant for this vault and no other
    bindSyncVault(status.vaultId);
    if (vaultStore.vault) ownChanges.vaultIs(vaultStore.vault.path, status.vaultId);
  }

  /** The backend's late answer: the keychain read it was waiting for has ended. */
  private hearStatus(status: SyncStatusInfo) {
    if (this.asking) {
      // A question is on its way back and may still say "waiting": it
      // decides, and it knows which vault it asked about (on the first
      // question about a vault, this store does not know that yet)
      this.heard = status;
      return;
    }
    // Only while the keychain is unread, and only for the vault that is open
    if (this.status.keychain === "ok" || status.vaultId !== this.status.vaultId) return;
    this.adopt(status);
    const followed = this.followStatus().catch((e) =>
      console.error("[sync] could not carry on after the keychain answered:", messageOf(e)),
    );
    this.following = Promise.all([this.following, followed]).then(() => {});
  }

  /**
   * "Try again": ask the keychain for the connection now. While an earlier
   * question is still open (a permission prompt nobody has answered), this
   * waits for that one instead of opening a second prompt.
   */
  async retryKeychain(): Promise<void> {
    if (this.status.keychain === "ok") return;
    await this.loadConnection();
  }

  /**
   * The keychain could not be read the last time: ask again, unasked, if
   * that was at least `gap` ago. The gap is counted from the answer, so a
   * permission prompt that was just closed (which gives the window its
   * focus back) is not followed by the next one.
   */
  private askAgain(gap: number): Promise<void> {
    // A question that is already out is the answer to wait for
    if (this.loading) return this.loading;
    if (Date.now() - this.statusAt < gap) return Promise.resolve();
    return this.loadConnection();
  }

  /**
   * True when the connection is unknown for a reason that may pass by
   * itself, so asking again unasked is right. Not after a person said no
   * to the prompt ("refused"), and not while an answer is still out
   * ("waiting"): then only "Try again" asks.
   */
  private mayAskAgain(): boolean {
    return this.status.keychain === "failed" || this.status.keychain === "unasked";
  }

  private config(): SyncConfig | null {
    const { repo, branch } = this.status;
    if (!repo || !branch) return null;
    return {
      repo,
      branch,
      device: this.deviceName(),
      windowsPaths: isWindows(),
      caseInsensitive: hasCaseInsensitiveFiles(),
    };
  }

  /** What this device is called in commit messages and conflict copies. */
  deviceName(): string {
    return settingsStore.settings.syncDeviceName.trim() || defaultDeviceName();
  }

  // ------------------------------------------------------------------- prefs

  /** The vault's key in localStorage: its path, or one fixed key on a phone (the path moves there). */
  private prefsKey(): string | null {
    const vault = vaultStore.vault;
    if (!vault) return null;
    return isMobile() ? "mobile" : vault.path;
  }

  private allPrefs(): Record<string, Prefs> {
    try {
      const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  private prefs(): Prefs {
    const key = this.prefsKey();
    return (key && this.allPrefs()[key]) || {};
  }

  private savePrefs(change: Prefs | null, key = this.prefsKey()) {
    if (!key) return;
    const all = this.allPrefs();
    if (change === null) delete all[key];
    else all[key] = { ...all[key], ...change };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(all));
    } catch {
      // Storage full or unavailable: only "synced … ago" is lost
    }
  }

  // ----------------------------------------------------------------- connect

  /**
   * Check a token against a repository and show what connecting would do.
   * Nothing is synced until `confirmConnect`. The token is handed straight
   * to the backend and is not kept anywhere in JavaScript.
   */
  async connect(repo: string, token: string): Promise<boolean> {
    if (this.connecting) return false;
    if (this.status.keychain !== "ok") {
      // A connection may well be saved; connecting over it would start again
      // as a first connect and drop the sync state
      this.connectError =
        "The keychain has not been read yet, so this vault may already be connected. Use Try again first.";
      return false;
    }
    const { vaultId } = this.status;
    const key = this.prefsKey();
    this.stop();
    this.connecting = true;
    this.connectError = null;
    const permit = this.permit;
    /** Still the same vault, and nobody pressed Disconnect. */
    const wanted = () => this.permit === permit;
    let stored: ConnectInfo | null = null;
    try {
      // An earlier token that is still being removed: the removal would take the new one
      await this.turns.get(vaultId);
      if (!wanted()) return false;
      const info = await syncConnect(repo, token);
      stored = info;
      if (wanted()) {
        // From here on the backend keeps track of what was agreed to
        this.savePrefs(null, key);
        this.tokenLeft = null;
        this.adopt({
          ...DISCONNECTED,
          vaultId,
          connected: true,
          repo: info.repo,
          branch: info.branch,
          unconfirmed: true,
        });
        const preview = await previewSync(whileWanted(this.host, wanted), this.config()!);
        const isGitRepo = await this.vaultIsGitRepo();
        if (wanted()) {
          this.pending = { info, preview, isGitRepo };
          return true;
        }
      }
    } catch (e) {
      if (wanted()) {
        this.connectError = isUnreachable(e)
          ? "Could not reach GitHub. Check the connection and try again."
          : messageOf(e);
      }
    } finally {
      if (wanted()) this.connecting = false;
    }
    // Do not leave a half-made connection behind: not here, and not in the
    // vault this was started in when another one is open by now. In that case
    // only this one: the user may have been back and connected anew
    if (stored) await (wanted() ? this.disconnect() : this.removeToken(vaultId, key, stored));
    return false;
  }

  /**
   * The user agreed to the preview: start syncing, once the backend has
   * noted that down. The preview stays up until then.
   */
  async confirmConnect() {
    if (!this.pending || this.confirming) return;
    const { repo, branch } = this.pending.info;
    const permit = this.permit;
    this.confirming = true;
    try {
      await this.inTurn(this.status.vaultId, () => syncConfirm(repo, branch));
    } catch (e) {
      if (this.permit !== permit) return;
      this.connectError = messageOf(e);
      await this.disconnect();
      return;
    }
    // Cancelled, or another vault opened, in the meantime
    if (this.permit !== permit) return;
    this.confirming = false;
    this.pending = null;
    this.status = { ...this.status, unconfirmed: false };
    this.agreed = true;
    this.forgetOwnChanges();
    await this.request();
  }

  /** The user backed out of the preview: forget the token again. */
  async cancelConnect() {
    await this.disconnect();
  }

  /**
   * Stop syncing this vault and remove its token from this device. Notes stay.
   * Syncing stops at once, whatever becomes of the token: if the keychain does
   * not let go of it, the app says so (`tokenLeft`) and tries again at the
   * next start.
   */
  async disconnect() {
    const { vaultId } = this.status;
    // Nothing is known about this vault yet, so nothing of it was shown or agreed to
    if (!vaultId) return;
    this.stop();
    // Not asked back from the keychain: what stops a removal usually stops a
    // read as well, and "could not be read" is not what the user needs to hear
    this.adopt({ ...DISCONNECTED, vaultId });
    const permit = this.permit;
    this.removing = true;
    await this.removeToken(vaultId, this.prefsKey());
    if (this.permit === permit) this.removing = false;
  }

  /**
   * Have the backend forget a vault's token, whichever vault is open by then.
   * `key` is that vault's `prefsKey`. With `connect`, only if that was the
   * last word about the vault.
   */
  private removeToken(vaultId: string, key: string | null, connect?: ConnectInfo): Promise<void> {
    return this.inTurn(vaultId, async () => {
      const result = await syncDisconnect(vaultId, connect?.decision).catch(
        (e): DisconnectResult => ({ kind: "left", reason: messageOf(e), marked: false }),
      );
      if (result.kind === "superseded") return;
      const left = result.kind === "left" ? result : null;
      if (left) console.warn("[sync] the token could not be removed:", left.reason);
      // The backend keeps the no, next to the token it is about. Only when it
      // could not does this page: a second record elsewhere would outlive a
      // yes that is given later, in another build or under another path
      this.savePrefs(left && !left.marked ? { unconfirmed: true, lastOkAt: undefined } : null, key);
      if (this.status.vaultId === vaultId) this.tokenLeft = left?.reason ?? null;
    });
  }

  /** Run `task` once everything asked for earlier about this vault's connection is done. */
  private inTurn(vaultId: string, task: () => Promise<void>): Promise<void> {
    const run = (this.turns.get(vaultId) ?? Promise.resolve()).then(task);
    const turn: Promise<void> = run
      .catch(() => {}) // For whoever asked; the next in line goes on regardless
      .then(() => {
        if (this.turns.get(vaultId) === turn) this.turns.delete(vaultId);
      });
    this.turns.set(vaultId, turn);
    return run;
  }

  private async vaultIsGitRepo(): Promise<boolean> {
    const vault = vaultStore.vault;
    if (!vault || isMobile()) return false;
    return readFile(joinPath(vault.path, ".git", "HEAD")).then(
      () => true,
      () => false,
    );
  }

  // ------------------------------------------------------------------ passes

  private scheduleAfterEdit() {
    if (!this.active) return;
    this.changedAt = Date.now();
    clearTimeout(this.editTimer);
    this.editTimer = setTimeout(() => void this.request(), EDIT_DELAY_MS);
  }

  /** "Sync now": also tries when a refused token or a rate limit had paused sync. */
  syncNow(): Promise<void> {
    this.blocked = false;
    this.notBefore = 0;
    return this.request();
  }

  /**
   * The user's answer to `question`, which is the one that was on the screen:
   * it may be another one by now. Carried out by the next pass and no other, so
   * that it is never applied to what nobody has seen. If that pass does not get
   * to it, the question stays, and `answerProblem` says why.
   */
  async answerMissing(kind: MissingAnswer["kind"], question: MissingQuestion): Promise<void> {
    if (!this.question || this.answering) return;
    const permit = this.permit;
    this.answer = { kind, question };
    this.answered = null;
    this.answering = kind;
    this.answerProblem = null;
    try {
      await this.syncNow();
    } finally {
      // (`stop` has cleared all of it, and it may be about another vault by now)
      if (this.permit === permit) {
        this.answer = undefined;
        this.answering = null;
        if (this.question) this.answerProblem = describeUnanswered(this.answered);
      }
    }
  }

  /**
   * What was done in doc-md until now says nothing about what is missing at a
   * later sync: this vault does not sync, or it has only just been connected.
   * Left where it was, a delete from before would vouch for files that the
   * first sync brought back, and that are gone for another reason then.
   */
  private forgetOwnChanges() {
    const vaultPath = vaultStore.vault?.path ?? "";
    ownChanges.forget(vaultPath, ownChanges.upToNow(vaultPath));
  }

  /**
   * A minute has passed (desktop: the page's timer, or the app's own clock
   * when the window is hidden). Start whatever has come due: an edit that
   * has waited out its delay, or five minutes without a look at what the
   * other devices did. Anything else can wait for the next minute.
   */
  heartbeat() {
    const now = Date.now();
    const editIsDue = this.changedAt !== null && now - this.changedAt >= EDIT_DELAY_MS;
    // A keychain that could not be read is asked again on the same five
    // minutes as a look at the repository, counted from its last answer
    const last = this.mayAskAgain() ? this.statusAt : this.lastPassAt;
    // Half a tick of slack: a pass the clock started begins a few
    // milliseconds after its tick, and "4 min 59.98 s" would otherwise
    // wait a sixth minute, every time
    const lookIsDue = now - last >= INTERVAL_MS - CLOCK_MS / 2;
    if (editIsDue || lookIsDue) void this.request();
  }

  /**
   * The app is being put away and may be frozen at any moment (phone): write
   * what was typed, then sync it. Resolves when both are done, or the pass
   * gave up. Not held back by the delay after an edit: a note jotted down
   * and pocketed should be on its way before the screen is dark.
   */
  async beforeSuspend(): Promise<void> {
    // Always, and first: typed text has to be on disk before a freeze
    const heard = this.changes;
    // `saveAll`: a new note may be getting its title right now (#213)
    await vaultStore.saveAll();
    // The page's "hidden" event and the system's hook both land here, a
    // moment apart. One pass serves both, unless this save wrote something
    // the pass already under way may not have seen.
    if (this.suspending && this.changes === heard) return this.suspending;
    const pass = this.request().finally(() => {
      if (this.suspending === pass) this.suspending = null;
    });
    this.suspending = pass;
    return pass;
  }

  /**
   * Ask for a sync pass. One pass runs at a time; asking during a pass makes
   * exactly one more follow it. Resolves when the vault is in step again
   * (or the pass gave up).
   */
  request(): Promise<void> {
    // The connection is not known because the keychain could not be read:
    // ask it again first (window focus, the clock, the phone app being
    // shown all come through here). A pass follows by itself if it answers.
    if (this.mayAskAgain()) return this.askAgain(FOCUS_GAP_MS);
    if (!this.active || this.blocked) return Promise.resolve();
    if (Date.now() < this.notBefore) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.runPasses().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runPasses() {
    clearTimeout(this.editTimer);
    this.syncing = true;
    try {
      do {
        this.again = false;
        await this.runOnePass();
      } while (this.again && this.active && !this.blocked && Date.now() >= this.notBefore);
    } finally {
      this.syncing = false;
    }
  }

  private async runOnePass() {
    const config = this.config();
    if (!config) return;
    const permit = this.permit;
    const wanted = () => this.active && this.permit === permit;
    const started = Date.now();
    this.lastPassAt = started;
    // Changes from here on are for the next pass
    this.changedAt = null;
    this.writeProblems = [];

    // Everything typed goes to disk first, so the pass compares real files
    await vaultStore.flushAll();
    // Disconnected while that was being written: this pass is no longer wanted
    if (!wanted()) return;
    const vaultPath = vaultStore.vault?.path ?? "";
    const { answer } = this;
    this.answer = undefined;
    // What is done from here on is for the next pass: this one may not see it
    const before = ownChanges.upToNow(vaultPath);
    const result = await syncPass(whileWanted(this.host, wanted), {
      ...config,
      putBack: putBack.get(vaultPath),
      answer,
    });
    // Also after a Disconnect on the way: these are notes the pass has seen on
    // both sides and has recorded; a pass that was stopped before that names none
    putBack.remove(vaultPath, result.putBackSettled);
    if (result.status === "ok") ownChanges.forget(vaultPath, before, result.ownChangesLeft);
    try {
      await vaultStore.refreshAfterSync(result.written, result.removed);
    } catch (e) {
      console.error("[sync] refresh after sync failed:", messageOf(e));
    }
    if (!wanted()) {
      // Disconnected on the way: the files it wrote are shown (above), but
      // its outcome says nothing about a vault that is not connected
      console.log("[sync] stopped: the vault was disconnected during the pass");
      return;
    }

    this.lastResult = result;
    if (answer) this.answered = result;
    if (result.missing !== undefined) this.question = result.missing;
    if (result.missing === null) this.answerProblem = null;
    if (result.status === "ok" || result.status === "busy" || result.status === "rate-limited") {
      this.lastOkAt = Date.now();
      this.savePrefs({ lastOkAt: this.lastOkAt });
    }
    if (result.status === "auth") this.blocked = true;
    if (result.status === "rate-limited") {
      this.notBefore = result.retryAt ?? Date.now() + 60_000;
      // Carry on by itself once the pause is over (the phone has no timer of its own)
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => void this.request(), this.notBefore - Date.now() + 1000);
    }

    if (result.conflicts.length > 0) {
      const known = new Set(this.notice.map((c) => c.copyPath));
      this.notice = [...this.notice, ...result.conflicts.filter((c) => !known.has(c.copyPath))];
    }
    console.log(passLogLine(result, Date.now() - started));
  }

  /** The user has seen the conflict notice. */
  dismissNotice() {
    this.notice = [];
  }

  /** Open a conflict copy (from the notice or the list in Settings). */
  async openConflict(copyPath: string) {
    const vault = vaultStore.vault;
    if (!vault) return;
    const path = copyPath.includes(vault.path) ? copyPath : toAbsolute(vault.path, copyPath);
    const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
    if (isMobile()) await vaultStore.openOnly(path, name);
    else await vaultStore.openFile(path, name);
  }

  /** Test hook: forget everything, as a fresh window would. */
  resetForTests() {
    this.leaveVault();
    this.syncing = false;
    this.turns.clear();
    this.statusAt = 0;
    this.heard = null;
    this.running = null;
    this.again = false;
    this.lastFocusPass = 0;
    this.suspending = null;
    this.lastPassAt = 0;
  }

  /** Resolves once the vault's connection is loaded and no pass is running. */
  async idle(): Promise<void> {
    await this.following;
    while (this.loading || this.running) await (this.loading ?? this.running);
    await this.following;
  }
}

export const syncStore = new SyncStore();
