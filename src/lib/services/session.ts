/**
 * Remembers which notes are open, so a reload or restart puts you back where
 * you were (#84). iOS reloads the webview when a backgrounded app's content
 * process is killed, and a desktop restart starts from scratch; without this
 * every open note closes.
 *
 * Paths are stored vault-relative: on iOS the vault's absolute path changes
 * at every app update. For the same reason the phone uses one fixed key
 * instead of the vault path.
 */
import { isMobile } from "./platform";
import { toAbsolute, toRelative } from "./paths";

const STORAGE_KEY = "doc-md-session";
const MOBILE_KEY = "mobile";

export interface Session {
  /** Absolute paths of the open notes, in tab order. */
  open: string[];
  /** Absolute path of the active note, or null. */
  active: string | null;
}

interface StoredSession {
  open: string[];
  active: string | null;
}

/** What a vault is called in localStorage: its path, or one fixed name on a phone. */
export function vaultKey(vaultPath: string): string {
  return isMobile() ? MOBILE_KEY : vaultPath;
}

function readAll(): Record<string, StoredSession> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {}; // corrupted entry: start fresh
  }
}

/** Record the open notes for a vault. Paths outside the vault are dropped. */
export function saveSession(vaultPath: string, session: Session): void {
  const rel = (p: string) => toRelative(vaultPath, p);
  const all = readAll();
  all[vaultKey(vaultPath)] = {
    open: session.open.map(rel).filter((p): p is string => p !== null),
    active: session.active ? rel(session.active) : null,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage full or unavailable: losing your place is not worth an error
  }
}

/** The notes that were open in this vault, as absolute paths; null when none were recorded. */
export function loadSession(vaultPath: string): Session | null {
  const stored = readAll()[vaultKey(vaultPath)];
  if (!stored || !Array.isArray(stored.open)) return null;
  const abs = (p: string) => toAbsolute(vaultPath, p);
  return {
    open: stored.open.filter((p) => typeof p === "string").map(abs),
    active: typeof stored.active === "string" ? abs(stored.active) : null,
  };
}
