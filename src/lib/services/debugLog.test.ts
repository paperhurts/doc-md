// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  recordLog,
  formatArg,
  getDebugLog,
  clearDebugLog,
  debugLogText,
  flushDebugLog,
  resetDebugLogForTests,
  MAX_ENTRIES,
} from "./debugLog";
import { keyboardInset } from "./viewport";

beforeEach(() => {
  localStorage.clear();
  resetDebugLogForTests();
});

describe("debug log", () => {
  it("records lines with their level", () => {
    recordLog("log", ["[vault] tree loaded:", 8, "entries"]);
    recordLog("error", ["save failed"]);
    expect(getDebugLog().map((e) => [e.level, e.msg])).toEqual([
      ["log", "[vault] tree loaded: 8 entries"],
      ["error", "save failed"],
    ]);
  });

  it("formats errors, objects and oddities without throwing", () => {
    expect(formatArg(new TypeError("nope"))).toContain("TypeError: nope");
    expect(formatArg({ path: "a.md", n: 1 })).toBe('{"path":"a.md","n":1}');
    expect(formatArg(undefined)).toBe("undefined");
    expect(formatArg(null)).toBe("null");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(formatArg(loop)).toBe("[unprintable]");
  });

  it("keeps only the most recent entries", () => {
    for (let i = 0; i < MAX_ENTRIES + 25; i++) recordLog("log", [`line ${i}`]);
    const log = getDebugLog();
    expect(log).toHaveLength(MAX_ENTRIES);
    expect(log[0].msg).toBe("line 25");
    expect(log[log.length - 1].msg).toBe(`line ${MAX_ENTRIES + 24}`);
  });

  it("truncates very long lines", () => {
    recordLog("log", ["x".repeat(5000)]);
    expect(getDebugLog()[0].msg.length).toBeLessThan(700);
    expect(getDebugLog()[0].msg.endsWith("…")).toBe(true);
  });

  it("is mirrored to localStorage on flush, so it survives a reload", () => {
    recordLog("warn", ["about to be reloaded"]);
    expect(localStorage.getItem("doc-md-debug-log")).toBeNull();
    flushDebugLog();
    const stored = JSON.parse(localStorage.getItem("doc-md-debug-log")!);
    expect(stored).toHaveLength(1);
    expect(stored[0].msg).toBe("about to be reloaded");
  });

  it("clears memory and storage", () => {
    recordLog("log", ["x"]);
    flushDebugLog();
    clearDebugLog();
    expect(getDebugLog()).toEqual([]);
    expect(localStorage.getItem("doc-md-debug-log")).toBeNull();
  });

  it("exports as text, one line per entry, errors marked", () => {
    recordLog("log", ["first"]);
    recordLog("error", ["second"]);
    const lines = debugLogText().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\d\d:\d\d:\d\d\.\d{3}   first$/);
    expect(lines[1]).toMatch(/^\d\d:\d\d:\d\d\.\d{3} E second$/);
  });
});

describe("keyboardInset", () => {
  it("is zero with no keyboard", () => {
    expect(keyboardInset(844, 844, 0)).toBe(0);
  });

  it("is the part of the layout viewport the keyboard covers", () => {
    expect(keyboardInset(844, 508, 0)).toBe(336);
  });

  it("accounts for iOS having panned the page", () => {
    // Visible area starts 120px down: only 216px are really covered
    expect(keyboardInset(844, 508, 120)).toBe(216);
  });

  it("never goes negative (pinch zoom, rounding)", () => {
    expect(keyboardInset(844, 850.4, 0)).toBe(0);
  });
});
