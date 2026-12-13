/**
 * In-app debug log for the phone (Settings → Debug log).
 *
 * A dev build can be inspected from the Mac with Safari's Web Inspector; a
 * TestFlight build cannot. This keeps the last few hundred console lines and
 * uncaught errors in memory, mirrors them to localStorage so they survive
 * the webview being reloaded, and lets the user copy them out.
 *
 * It must never make things worse: every path here swallows its own errors.
 * The log stays on the device. It can contain note file names and paths,
 * never note text.
 */

const STORAGE_KEY = "doc-md-debug-log";
export const MAX_ENTRIES = 300;
const MAX_CHARS = 600;
const FLUSH_MS = 2000;

export type LogLevel = "log" | "warn" | "error";

export interface LogEntry {
  /** ms since the epoch */
  t: number;
  level: LogLevel;
  msg: string;
}

let entries: LogEntry[] = [];
let dirty = false;
let installed = false;
/** Guards against a console call made while recording (it would recurse). */
let recording = false;

/** One console argument as text. Never throws. */
export function formatArg(arg: unknown): string {
  try {
    if (typeof arg === "string") return arg;
    if (arg instanceof Error) {
      const stack = (arg.stack ?? "").split("\n").slice(1, 4).join("\n");
      return `${arg.name}: ${arg.message}${stack ? `\n${stack}` : ""}`;
    }
    if (arg === undefined) return "undefined";
    if (typeof arg === "object" && arg !== null) return JSON.stringify(arg);
    return String(arg);
  } catch {
    return "[unprintable]";
  }
}

/** Add a line to the log. */
export function recordLog(level: LogLevel, args: unknown[]): void {
  if (recording) return;
  recording = true;
  try {
    let msg = args.map(formatArg).join(" ");
    if (msg.length > MAX_CHARS) msg = `${msg.slice(0, MAX_CHARS)}…`;
    entries.push({ t: Date.now(), level, msg });
    if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
    dirty = true;
  } catch {
    // Logging is best-effort
  } finally {
    recording = false;
  }
}

/** Write pending lines to localStorage (also runs on a timer and when the app is hidden). */
export function flushDebugLog(): void {
  if (!dirty) return;
  dirty = false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage full or unavailable: keep the in-memory copy
  }
}

function load(): LogEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e) => e && typeof e.t === "number" && typeof e.msg === "string")
      .slice(-MAX_ENTRIES);
  } catch {
    return [];
  }
}

/** The log so far, oldest first. */
export function getDebugLog(): LogEntry[] {
  return [...entries];
}

export function clearDebugLog(): void {
  entries = [];
  dirty = false;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to clear
  }
}

/** The log as plain text, one line per entry, for copying out. */
export function debugLogText(): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return entries
    .map((e) => {
      const d = new Date(e.t);
      const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
      const level = e.level === "error" ? "E" : e.level === "warn" ? "W" : " ";
      return `${time} ${level} ${e.msg}`;
    })
    .join("\n");
}

/**
 * Start capturing console output and uncaught errors. Call once, as early as
 * possible, so start-up problems are in the log too.
 */
export function installDebugLog(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  entries = load();

  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      recordLog(level, args);
    };
  }

  window.addEventListener("error", (e) => {
    recordLog("error", [`Uncaught: ${e.message} (${e.filename}:${e.lineno})`]);
  });
  window.addEventListener("unhandledrejection", (e) => {
    recordLog("error", ["Unhandled rejection:", e.reason]);
  });

  setInterval(flushDebugLog, FLUSH_MS);
  // Last chance before iOS suspends the app
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushDebugLog();
  });
  window.addEventListener("pagehide", flushDebugLog);

  recordLog("log", [`--- app started (${navigator.userAgent}) ---`]);
}

/** Test hook: forget everything, including that the log was installed. */
export function resetDebugLogForTests(): void {
  entries = [];
  dirty = false;
}
