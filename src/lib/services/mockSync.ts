/**
 * Sync commands for the app outside Tauri (plain browser, Vitest): the same
 * surface as `src-tauri/src/sync/`, served from memory.
 *
 * The "repository" is a `FakeGitHub` seeded with a few notes, so the connect
 * screen, the first-connect preview, a sync, a pull and a conflict can all be
 * used without a network or a token. Nothing here is persisted: the fake
 * token is only ever a yes/no.
 *
 * In a browser the fake repo is reachable as `window.__mockGitHub` (never
 * inside the real app), so a scripted check can play "the other device":
 * `__mockGitHub.commitFiles({ "Ideas.md": "edited elsewhere\n" }, "Sync from Mac")`.
 *
 * The pretend keychain can be made to fail or to keep its answer back
 * (`mockKeychain`, in a browser `window.__mockKeychain`), which is how the
 * real one behaves when the computer is asleep or its permission prompt is
 * left open (#158).
 */
import { FakeGitHub } from "../sync/fakeGitHub";
import { base64ToBytes, bytesToBase64, decodeUtf8, gitBlobSha, utf8 } from "../sync/gitBlob";
import type { ApiResponse, HttpMethod, LocalScan } from "../sync/types";
import { MOCK_VAULT_PATH, emitMockEvent, mockBackend, onMockReset } from "./mock";
import { toAbsolute, toRelative } from "./paths";
import type {
  ConnectInfo,
  DisconnectResult,
  DownloadResult,
  SyncStatusInfo,
  UploadResult,
} from "./syncBackend";

const HOUR = 3_600_000;

let github = new FakeGitHub();

/** What the backend keeps for one vault, as the Rust host does: the keychain entry, the sync state, the mark. */
interface MockVault {
  connection: { repo: string; branch: string } | null;
  hasToken: boolean;
  state: string | null;
  /** Not, or no longer, agreed to (`SyncStatusInfo.unconfirmed`). */
  unconfirmed: boolean;
}
let vaults = new Map<string, MockVault>();
/** vault id → how often somebody pressed Connect or Disconnect for it, as the Rust host counts (`decide`). */
const decisions = new Map<string, number>();
function decide(id: string): number {
  const decision = (decisions.get(id) ?? 0) + 1;
  decisions.set(id, decision);
  return decision;
}
/** The system's question "Connect this vault to …?" that the next connect waits for (`mockSync.asks`). */
let question: Promise<void> | null = null;

/** A vault's id: "mock" for the demo vault, derived from the path for any other. */
export function mockVaultId(path: string): string {
  return path === MOCK_VAULT_PATH ? "mock" : `mock:${path}`;
}

const openId = () => mockVaultId(mockBackend.vaultPath);

function vaultOf(id: string): MockVault {
  let vault = vaults.get(id);
  if (!vault) vaults.set(id, (vault = { connection: null, hasToken: false, state: null, unconfirmed: false }));
  return vault;
}
/** The open vault's. */
const mine = () => vaultOf(openId());

/** The event the backend sends when a keychain read it was still waiting for has ended. */
const STATUS_EVENT = "sync-status";

/** What the real backend says for a Mac that was asleep when the keychain was asked. */
export const MOCK_ASLEEP =
  "The Mac was asleep when doc-md asked the keychain, so macOS could not show its permission prompt.";
const MOCK_WAITING =
  "The keychain has not answered yet. If the system is asking for permission to use it, answer that prompt.";
/** What the real backend says after "Deny" on the Mac's keychain prompt. */
export const MOCK_DENIED =
  "The keychain did not hand it over: its permission prompt was denied, or the password typed into it was not right.";

/**
 * How the pretend keychain answers when asked for the saved connection:
 * at once, with a failure (`fails`: for that many reads), or not at all
 * (a permission prompt nobody has answered yet).
 */
let keychain:
  | { mood: "ok" }
  | { mood: "failed" | "refused"; reason: string; left: number }
  | { mood: "waiting" } = { mood: "ok" };
/** The vaults whose connection the app has read during this run and keeps in memory, as the Rust host does. */
const known = new Set<string>();
/** The vaults with a read that has started and not ended (the waiting mood). */
const reading = new Set<string>();
let keychainReads = 0;

/** What "the Mac" already pushed to the demo repo. */
function seedRepo() {
  const now = Date.now();
  const fromTheMac = "# From the Mac\n\nThis note only exists in the demo repo until you sync.\n";
  // Not the demo vault's Groceries: connecting keeps both versions
  const groceries =
    "---\npinned: true\ntags: [shopping]\n---\n\n- [x] Oat milk\n- [x] Eggs\n- [x] Sourdough\n- [ ] Parmesan\n";
  const stamp = (text: string, hoursAgo: number) => [now - hoursAgo * HOUR, gitBlobSha(text).slice(0, 10)];

  github = new FakeGitHub();
  github.clock = () => now - 26 * HOUR;
  github.commitFiles(
    { ".gitattributes": "* -text\n", "From the Mac.md": fromTheMac, "inbox/Groceries.md": groceries },
    `Sync from Mac\n\ndoc-md-times: ${JSON.stringify({
      "From the Mac.md": stamp(fromTheMac, 30),
      "inbox/Groceries.md": stamp(groceries, 27),
    })}`,
  );
  github.clock = () => Date.now();
  if (typeof window !== "undefined") {
    (window as unknown as { __mockGitHub?: FakeGitHub }).__mockGitHub = github;
  }
}

/** As a restart of the app: nothing is in memory, and no question is open. */
function forgetReads() {
  known.clear();
  reading.clear();
}

function reset() {
  vaults = new Map();
  decisions.clear();
  question = null;
  keychain = { mood: "ok" };
  forgetReads();
  keychainReads = 0;
  seedRepo();
}
reset();
onMockReset(reset);

const abs = (rel: string) => toAbsolute(mockBackend.vaultPath, rel);

function shaAt(rel: string): string | null {
  const bytes = mockBackend.getBytes(abs(rel));
  return bytes ? gitBlobSha(bytes) : null;
}

/** Same rule as the Rust scan: the file tree's hidden names. */
function isSkipped(rel: string): boolean {
  return rel.split("/").some((part) => part.startsWith(".") || part === "node_modules" || part === "target");
}

/** The status for a connection that was read from the keychain, or for none. */
function readStatus(vaultId = openId()): SyncStatusInfo {
  const { connection, hasToken, state, unconfirmed } = vaultOf(vaultId);
  const hasState = state !== null && !unconfirmed;
  if (!connection) {
    return { vaultId, connected: false, repo: null, branch: null, problem: null, keychain: "ok", hasState, unconfirmed };
  }
  return {
    vaultId,
    connected: hasToken,
    repo: connection.repo,
    branch: connection.branch,
    problem: hasToken ? null : "The token for this repository is no longer in the keychain. Connect again.",
    keychain: "ok",
    hasState,
    unconfirmed,
  };
}

const unread = (
  keychainState: "failed" | "refused" | "waiting",
  problem: string,
  vaultId = openId(),
): SyncStatusInfo => ({
  vaultId,
  connected: false,
  repo: null,
  branch: null,
  problem,
  keychain: keychainState,
  hasState: vaultOf(vaultId).state !== null && !vaultOf(vaultId).unconfirmed,
  unconfirmed: vaultOf(vaultId).unconfirmed,
});

/** The reads that were waiting end now: which vaults they were for. */
function endReads(): string[] {
  const ended = [...reading];
  reading.clear();
  return ended;
}

/**
 * The pretend keychain's switches (tests, and `window.__mockKeychain` for a
 * scripted browser check). Each of `fails` and `waits` also forgets what the
 * app had in memory, as a restart of the real app does.
 */
export const mockKeychain = {
  /** The next `times` reads fail with `reason`; without `times`, every read until `answers()`. */
  fails(reason: string = MOCK_ASLEEP, times = Number.POSITIVE_INFINITY) {
    keychain = { mood: "failed", reason, left: times };
    forgetReads();
  },
  /** As `fails`, but a person said no to the permission prompt: the app must not ask again unasked. */
  refuses(reason: string = MOCK_DENIED, times = Number.POSITIVE_INFINITY) {
    keychain = { mood: "refused", reason, left: times };
    forgetReads();
  },
  /** Reads get no answer until `answers()`: a permission prompt that is left open. */
  waits() {
    keychain = { mood: "waiting" };
    forgetReads();
  },
  /** The keychain can be read again. A read that was waiting ends now, and the page is told. */
  answers() {
    keychain = { mood: "ok" };
    for (const vault of endReads()) {
      if (vaultOf(vault).connection) known.add(vault);
      emitMockEvent(STATUS_EVENT, readStatus(vault));
    }
  },
  /** The prompt of a read that was waiting is denied: the read ends, and the page is told. */
  denies(reason: string = MOCK_DENIED) {
    keychain = { mood: "ok" };
    for (const vault of endReads()) emitMockEvent(STATUS_EVENT, unread("refused", reason, vault));
  },
  /** How many reads of the saved connection were started. */
  get reads(): number {
    return keychainReads;
  },
};
if (typeof window !== "undefined") {
  (window as unknown as { __mockKeychain?: typeof mockKeychain }).__mockKeychain = mockKeychain;
}

export const mockSync = {
  /** The fake repository (tests and scripted browser checks edit it as "another device"). */
  get github(): FakeGitHub {
    return github;
  },

  async status(): Promise<SyncStatusInfo> {
    // Like the Rust host: what was read once is answered from memory
    if (known.has(openId())) return readStatus();
    if (keychain.mood === "waiting") {
      // One read, however often it is asked for while it is under way
      if (!reading.has(openId())) keychainReads++;
      reading.add(openId());
      return unread("waiting", MOCK_WAITING);
    }
    keychainReads++;
    if (keychain.mood === "failed" || keychain.mood === "refused") {
      const { mood, reason } = keychain;
      if (--keychain.left <= 0) keychain = { mood: "ok" };
      return unread(mood, reason);
    }
    if (mine().connection) known.add(openId());
    return readStatus();
  },

  /** For the vault that was open when it was asked for: a switch meanwhile does not change that. */
  async connect(repo: string, token: string, vault = openId()): Promise<ConnectInfo> {
    const name = repo.trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)) {
      throw new Error("Write the repository as owner/name, for example paperhurts/dm-notes.");
    }
    const secret = token.trim();
    if (secret.length < 10 || /\s/.test(secret)) {
      throw new Error("That does not look like a GitHub token. Paste the whole token, with nothing around it.");
    }
    // Two spellings the demo treats specially, to show the refusals
    if (secret.startsWith("rejected")) throw new Error("GitHub did not accept that token.");
    if (name.toLowerCase().startsWith("public/")) {
      throw new Error(
        `${name} is a public repository: notes synced to it could be read by anyone. Make it private on GitHub, or use another repository.`,
      );
    }
    const decision = decide(vault);
    const answered = question;
    question = null;
    await answered;
    if (decisions.get(vault) !== decision) {
      throw new Error("Another Connect or Disconnect for this vault came after this one.");
    }
    // The mark and the token, as one step here
    vaults.set(vault, { connection: { repo: name, branch: github.defaultBranch }, hasToken: true, state: null, unconfirmed: true });
    known.add(vault);
    return {
      repo: name,
      branch: github.defaultBranch,
      decision,
      warning: secret.startsWith("github_pat_")
        ? null
        : `This is not a fine-grained token, so it may reach more than this one repository. A fine-grained token limited to ${name} is safer.`,
    };
  },

  /** The user has agreed to the preview of this repository. */
  async confirm(repo: string, branch: string): Promise<void> {
    const { connection } = mine();
    if (connection?.repo !== repo || connection.branch !== branch) {
      throw new Error("The connection has changed since the preview. Connect again.");
    }
    mine().unconfirmed = false;
  },

  /** The system's dialog of the next connect stays open until `answered` (tests). */
  asks(answered: Promise<void>): void {
    question = answered;
  },

  /** As the backend: works for any vault, open or not. */
  async disconnect(vault = openId(), decision?: number): Promise<DisconnectResult> {
    if (decision !== undefined && decisions.get(vault) !== decision) return { kind: "superseded" };
    decide(vault);
    vaults.delete(vault);
    known.delete(vault);
    return { kind: "gone" };
  },

  /**
   * A disconnect that failed, as the backend leaves it: the token stays, the
   * mark says it should not. Without `marked`, the disk refused the mark too.
   */
  leaveToken(vault = openId(), reason = "The keychain is locked.", marked = true): DisconnectResult {
    decide(vault);
    if (marked) {
      vaultOf(vault).unconfirmed = true;
      vaultOf(vault).state = null;
    }
    return { kind: "left", reason, marked };
  },

  openVaultId: openId,

  /** Whether a token is stored for a vault, asked without the keychain (tests). */
  holdsToken(vault: string): boolean {
    return vaultOf(vault).hasToken;
  },

  /** The backend refuses a command for a vault that is not the open one any more. */
  mustBeOpen(vault: string): void {
    if (vault !== openId()) {
      throw new Error("Another vault was opened in the meantime. Nothing more was done to this one.");
    }
  },

  async api(method: HttpMethod, path: string, body?: unknown, etag?: string | null): Promise<ApiResponse> {
    if (!mine().connection || !mine().hasToken) throw new Error("This vault is not connected to a repository.");
    if (method !== "GET" && mine().unconfirmed) {
      throw new Error("Nothing is sent for this vault: syncing it has not been agreed to.");
    }
    return github.handle(method, path, body, etag);
  },

  async scan(): Promise<LocalScan> {
    const files: LocalScan["files"] = [];
    for (const file of mockBackend.allFiles()) {
      const path = toRelative(mockBackend.vaultPath, file.path);
      if (path === null || isSkipped(path)) continue;
      files.push({ path, size: file.bytes.length, modified: file.modified });
    }
    return { files, leftOut: [] };
  },

  async hash(paths: string[]): Promise<Record<string, string>> {
    const entries: [string, string][] = [];
    for (const path of paths) {
      const sha = shaAt(path);
      if (sha) entries.push([path, sha]);
    }
    return Object.fromEntries(entries);
  },

  async readText(path: string): Promise<string | null> {
    const bytes = mockBackend.getBytes(abs(path));
    return bytes ? decodeUtf8(bytes) : null;
  },

  async writeText(path: string, text: string, modified?: number, expect?: string | null): Promise<boolean> {
    if (shaAt(path) !== (expect ?? null)) return false;
    mockBackend.putBytes(abs(path), utf8(text), modified ?? Date.now());
    return true;
  },

  async remove(path: string, expect: string, keep: boolean): Promise<boolean> {
    if (shaAt(path) !== expect) return false;
    if (keep) {
      const [outcome] = await mockBackend.deletedPut([abs(path)]);
      if (outcome.error !== null) throw new Error(outcome.error);
    } else await mockBackend.deleteFile(abs(path));
    return true;
  },

  async respell(path: string, to: string): Promise<boolean> {
    return mockBackend.renameFile(abs(path), abs(to)).then(
      () => true,
      () => false,
    );
  },

  async uploadBlob(path: string): Promise<UploadResult> {
    const bytes = mockBackend.getBytes(abs(path));
    if (!bytes) return { kind: "missing" };
    const response = await mockSync.api("POST", "git/blobs", {
      content: bytesToBase64(bytes),
      encoding: "base64",
    });
    if (response.status !== 201) return { kind: "refused", response };
    return { kind: "uploaded", sha: gitBlobSha(bytes) };
  },

  async downloadBlob(sha: string, path: string, modified?: number, expect?: string | null): Promise<DownloadResult> {
    if (shaAt(path) !== (expect ?? null)) return { kind: "skipped" };
    const response = await mockSync.api("GET", `git/blobs/${sha}`);
    if (response.status !== 200) return { kind: "refused", response };
    const body = JSON.parse(response.body) as { content: string };
    if (mine().unconfirmed || shaAt(path) !== (expect ?? null)) return { kind: "skipped" };
    mockBackend.putBytes(abs(path), base64ToBytes(body.content), modified ?? Date.now());
    return { kind: "applied" };
  },

  async loadState(): Promise<string | null> {
    return mine().state;
  },

  async saveState(next: string): Promise<void> {
    mine().state = next;
  },
};
