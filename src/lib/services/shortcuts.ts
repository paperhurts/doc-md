/**
 * The one rule for the app's own letter shortcuts (command palette, daily
 * note, search, graph, view mode, save), which are plain `keydown` listeners.
 *
 * The letter is compared without regard to case, because the case of
 * `KeyboardEvent.key` is not a reliable sign of Shift:
 *
 * - macOS leaves Shift out of the letter while ⌘ is held: ⌘Shift+F arrives as
 *   "f". Only with Control held does it arrive as "F". (#137)
 * - Caps Lock turns the letter around: Ctrl+K arrives as "K", and on Windows
 *   and Linux Ctrl+Shift+F arrives as "f".
 *
 * Shift is therefore read from `shiftKey`, and it has to match exactly: a
 * shortcut without Shift does not answer when Shift is held. Without that,
 * ignoring case would make Ctrl+Shift+K (the editor's "delete line") open the
 * command palette as well.
 *
 * Shortcuts on a symbol (Ctrl+`,`, the zoom keys in zoom.ts) do not go
 * through here: a symbol has no case, and Shift is part of how some keyboard
 * layouts type it.
 */
export type ShortcutKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey">;

/**
 * True when `e` is Ctrl or ⌘ + `letter` (lower case), with Shift held exactly
 * when `shift` says so. Ctrl and ⌘ both count on every platform.
 */
export function isShortcut(e: ShortcutKeyEvent, letter: string, { shift = false } = {}): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey === shift && e.key.toLowerCase() === letter;
}
