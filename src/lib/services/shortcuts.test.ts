import { describe, it, expect } from "vitest";
import { isShortcut } from "./shortcuts";

type KeyLike = Parameters<typeof isShortcut>[0];

function key(k: string, mods: Partial<Omit<KeyLike, "key">> = {}): KeyLike {
  return { key: k, ctrlKey: false, metaKey: false, shiftKey: false, ...mods };
}

const CTRL = { ctrlKey: true };
const CMD = { metaKey: true };
const SHIFT = { shiftKey: true };

describe("isShortcut: a shortcut without Shift (Ctrl+K)", () => {
  it("answers to Ctrl and to ⌘", () => {
    expect(isShortcut(key("k", CTRL), "k")).toBe(true);
    expect(isShortcut(key("k", CMD), "k")).toBe(true);
  });

  it("answers when Caps Lock makes the letter arrive in upper case", () => {
    expect(isShortcut(key("K", CTRL), "k")).toBe(true);
    expect(isShortcut(key("K", CMD), "k")).toBe(true);
  });

  it("does not answer when Shift is held, whatever case the letter arrives in", () => {
    expect(isShortcut(key("K", { ...CTRL, ...SHIFT }), "k")).toBe(false); // Ctrl+Shift+K
    expect(isShortcut(key("k", { ...CMD, ...SHIFT }), "k")).toBe(false); // ⌘Shift+K as macOS sends it
    expect(isShortcut(key("k", { ...CTRL, ...SHIFT }), "k")).toBe(false); // Ctrl+Shift+K with Caps Lock
  });

  it("does not answer without Ctrl or ⌘", () => {
    expect(isShortcut(key("k"), "k")).toBe(false);
    expect(isShortcut(key("K"), "k")).toBe(false);
  });

  it("does not answer to another key", () => {
    expect(isShortcut(key("j", CTRL), "k")).toBe(false);
    expect(isShortcut(key("Kanji", CTRL), "k")).toBe(false); // a named key, not a letter
  });
});

describe("isShortcut: a shortcut with Shift (Ctrl+Shift+F)", () => {
  const shifted = { shift: true };

  it("answers to Ctrl+Shift+F as Windows, Linux and Control on a Mac send it (F)", () => {
    expect(isShortcut(key("F", { ...CTRL, ...SHIFT }), "f", shifted)).toBe(true);
  });

  it("answers to ⌘Shift+F as macOS sends it (f: Shift is not applied under ⌘)", () => {
    expect(isShortcut(key("f", { ...CMD, ...SHIFT }), "f", shifted)).toBe(true);
  });

  it("answers with Caps Lock on, when Ctrl+Shift+F arrives as f", () => {
    expect(isShortcut(key("f", { ...CTRL, ...SHIFT }), "f", shifted)).toBe(true);
  });

  it("does not answer without Shift, whatever case the letter arrives in", () => {
    expect(isShortcut(key("f", CTRL), "f", shifted)).toBe(false); // Ctrl+F: the editor's find bar
    expect(isShortcut(key("f", CMD), "f", shifted)).toBe(false);
    expect(isShortcut(key("F", CTRL), "f", shifted)).toBe(false); // Ctrl+F with Caps Lock
  });

  it("does not answer without Ctrl or ⌘", () => {
    expect(isShortcut(key("F", SHIFT), "f", shifted)).toBe(false);
  });
});
