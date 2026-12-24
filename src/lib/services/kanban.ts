/**
 * Markdown-backed kanban boards.
 *
 * A board is a normal note with `kanban: true` in its frontmatter:
 * `## headings` are columns, `- [ ]` / `- [x]` items are cards. Everything
 * else (frontmatter, prose, blank lines) is preserved verbatim, so boards
 * stay diffable, editable as text, and shareable through file sync
 * (see docs/COLLABORATION.md and issue #21). Only a note that mixes both
 * kinds of line endings gets one of them throughout.
 */

export interface KanbanCard {
  kind: "card";
  id: string;
  text: string;
  done: boolean;
}

/** A non-card line inside a column section, preserved verbatim. */
export interface KanbanRaw {
  kind: "raw";
  line: string;
}

export type KanbanItem = KanbanCard | KanbanRaw;

export interface KanbanColumn {
  id: string;
  title: string;
  items: KanbanItem[];
}

export interface KanbanBoard {
  /** Lines before the first `## ` heading (frontmatter, title, prose). */
  preamble: string[];
  columns: KanbanColumn[];
  /** How the note's lines end: Windows programs may write "\r\n" (#249). */
  eol: "\n" | "\r\n";
}

const CARD_RE = /^- \[( |x|X)\] (.*)$/;
const COLUMN_RE = /^## (.*)$/;

/** True when the note's frontmatter contains `kanban: true`. */
export function isKanbanContent(content: string): boolean {
  if (!content.startsWith("---")) return false;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return false;
  const frontmatter = content.slice(3, end);
  return /^\s*kanban\s*:\s*true\s*$/m.test(frontmatter);
}

let nextId = 0;
function freshId(prefix: string): string {
  return `${prefix}-${nextId++}`;
}

export function parseKanban(content: string): KanbanBoard {
  const lines = content.split(/\r?\n/);
  const board: KanbanBoard = { preamble: [], columns: [], eol: content.includes("\r\n") ? "\r\n" : "\n" };
  let column: KanbanColumn | null = null;

  for (const line of lines) {
    const colMatch = COLUMN_RE.exec(line);
    if (colMatch) {
      column = { id: freshId("col"), title: colMatch[1].trim(), items: [] };
      board.columns.push(column);
      continue;
    }
    if (!column) {
      board.preamble.push(line);
      continue;
    }
    const cardMatch = CARD_RE.exec(line);
    if (cardMatch) {
      column.items.push({
        kind: "card",
        id: freshId("card"),
        text: cardMatch[2],
        done: cardMatch[1].toLowerCase() === "x",
      });
    } else {
      column.items.push({ kind: "raw", line });
    }
  }
  return board;
}

/**
 * Match each new item with an old one of the same name, every old one once.
 * A name may be there twice, for a moment at least. So first come the items
 * before and after whatever changed: they are the ones they were (#236).
 */
function pairUp<T>(now: T[], before: T[], name: (item: T) => string, pairs: Map<T, T>) {
  const taken = new Set(pairs.values());
  const next = now.filter((item) => !pairs.has(item));
  const left = before.filter((item) => !taken.has(item));
  const pair = (item: T, at: number) => pairs.set(item, left.splice(at, 1)[0]);
  const same = (item: T | undefined, old: T | undefined) => !!item && !!old && name(item) === name(old);
  while (same(next[0], left[0])) pair(next.shift()!, 0);
  while (same(next[next.length - 1], left[left.length - 1])) pair(next.pop()!, left.length - 1);
  for (const item of next) {
    const at = left.findIndex((old) => same(item, old));
    if (at !== -1) pair(item, at);
  }
}

/**
 * Let the cards and columns of a board that was read again keep their ids, so
 * a text box that is open on one of them stays open on it (#216). A card is
 * the same if its text is: one that was reworded elsewhere is another card,
 * and what is being typed must not replace it. A column with a new title is
 * the one that was in its place.
 */
export function keepIds(board: KanbanBoard, last: KanbanBoard | undefined): KanbanBoard {
  if (!last) return board;
  const columns = new Map<KanbanColumn, KanbanColumn>();
  pairUp(board.columns, last.columns, (col) => col.title, columns);
  const known = new Set(columns.values());
  board.columns.forEach((col, i) => {
    const before = last.columns[i];
    if (!columns.has(col) && before && !known.has(before)) columns.set(col, before);
  });
  const cards = new Map<KanbanCard, KanbanCard>();
  const text = (card: KanbanCard) => card.text;
  for (const [col, before] of columns) pairUp(cardsOf(col), cardsOf(before), text, cards);
  // What is left may have gone to another column
  pairUp(board.columns.flatMap(cardsOf), last.columns.flatMap(cardsOf), text, cards);
  for (const [item, before] of [...columns, ...cards]) item.id = before.id;
  return board;
}

export function serializeKanban(board: KanbanBoard): string {
  const out: string[] = [...board.preamble];
  for (const col of board.columns) {
    out.push(`## ${col.title}`);
    for (const item of col.items) {
      out.push(item.kind === "card" ? `- [${item.done ? "x" : " "}] ${item.text}` : item.line);
    }
  }
  return out.join(board.eol);
}

export function cardsOf(col: KanbanColumn): KanbanCard[] {
  return col.items.filter((i): i is KanbanCard => i.kind === "card");
}

/** Items index where a card at cards-position `cardIdx` should be inserted. */
function itemsIndexForCardPosition(col: KanbanColumn, cardIdx: number): number {
  let seen = 0;
  for (let i = 0; i < col.items.length; i++) {
    if (col.items[i].kind === "card") {
      if (seen === cardIdx) return i;
      seen++;
    }
  }
  // Past the last card: insert after the last card, or after leading blank
  // raw lines when the column has no cards yet
  for (let i = col.items.length - 1; i >= 0; i--) {
    if (col.items[i].kind === "card") return i + 1;
  }
  let i = 0;
  while (i < col.items.length && (col.items[i] as KanbanRaw).line.trim() === "") i++;
  return i;
}

// All mutations return a new board (columns/items copied on the paths they touch).

/** A card is one line of the note: what comes after a line break would not be on the board (#226). */
function oneLine(text: string): string {
  return text.trim().replace(/\s*[\r\n]\s*/g, " ");
}

function cloneBoard(board: KanbanBoard): KanbanBoard {
  return {
    ...board,
    preamble: [...board.preamble],
    columns: board.columns.map((c) => ({ ...c, items: [...c.items] })),
  };
}

export function addCard(board: KanbanBoard, colIdx: number, text: string): KanbanBoard {
  const next = cloneBoard(board);
  const col = next.columns[colIdx];
  if (!col || !text.trim()) return board;
  const card: KanbanCard = { kind: "card", id: freshId("card"), text: oneLine(text), done: false };
  col.items.splice(itemsIndexForCardPosition(col, Number.MAX_SAFE_INTEGER), 0, card);
  return next;
}

export function updateCard(
  board: KanbanBoard,
  colIdx: number,
  cardId: string,
  patch: Partial<Pick<KanbanCard, "text" | "done">>,
): KanbanBoard {
  const next = cloneBoard(board);
  const col = next.columns[colIdx];
  if (!col) return board;
  const idx = col.items.findIndex((i) => i.kind === "card" && i.id === cardId);
  if (idx === -1) return board;
  const card = { ...(col.items[idx] as KanbanCard), ...patch };
  col.items[idx] = { ...card, text: oneLine(card.text) };
  return next;
}

export function deleteCard(board: KanbanBoard, colIdx: number, cardId: string): KanbanBoard {
  const next = cloneBoard(board);
  const col = next.columns[colIdx];
  if (!col) return board;
  const idx = col.items.findIndex((i) => i.kind === "card" && i.id === cardId);
  if (idx === -1) return board;
  col.items.splice(idx, 1);
  return next;
}

/** Move a card to `toCardIdx` (position among cards) in the target column. */
export function moveCard(
  board: KanbanBoard,
  fromColIdx: number,
  cardId: string,
  toColIdx: number,
  toCardIdx: number,
): KanbanBoard {
  const next = cloneBoard(board);
  const from = next.columns[fromColIdx];
  const to = next.columns[toColIdx];
  if (!from || !to) return board;
  const idx = from.items.findIndex((i) => i.kind === "card" && i.id === cardId);
  if (idx === -1) return board;
  const [card] = from.items.splice(idx, 1);
  to.items.splice(itemsIndexForCardPosition(to, toCardIdx), 0, card);
  return next;
}

export function addColumn(board: KanbanBoard, title: string): KanbanBoard {
  if (!title.trim()) return board;
  const next = cloneBoard(board);
  const prev = next.columns[next.columns.length - 1];
  // Keep a blank line between sections when the previous section doesn't end with one
  if (prev) {
    const last = prev.items[prev.items.length - 1];
    if (!last || last.kind === "card" || last.line.trim() !== "") {
      prev.items.push({ kind: "raw", line: "" });
    }
  }
  next.columns.push({
    id: freshId("col"),
    title: title.trim(),
    items: [{ kind: "raw", line: "" }],
  });
  return next;
}

export function renameColumn(board: KanbanBoard, colIdx: number, title: string): KanbanBoard {
  if (!board.columns[colIdx] || !title.trim()) return board;
  const next = cloneBoard(board);
  next.columns[colIdx] = { ...next.columns[colIdx], title: title.trim() };
  return next;
}

export function deleteColumn(board: KanbanBoard, colIdx: number): KanbanBoard {
  if (!board.columns[colIdx]) return board;
  const next = cloneBoard(board);
  next.columns.splice(colIdx, 1);
  return next;
}

export function moveColumn(board: KanbanBoard, fromIdx: number, toIdx: number): KanbanBoard {
  if (
    fromIdx === toIdx ||
    !board.columns[fromIdx] ||
    toIdx < 0 ||
    toIdx >= board.columns.length
  ) {
    return board;
  }
  const next = cloneBoard(board);
  const [col] = next.columns.splice(fromIdx, 1);
  next.columns.splice(toIdx, 0, col);
  return next;
}

/** Template for a fresh board note ({{title}} is filled by applyTemplate). */
export const KANBAN_TEMPLATE = `---
kanban: true
---

# {{title}}

## To Do

## Doing

## Done
`;
