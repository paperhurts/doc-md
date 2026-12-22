#!/usr/bin/env node
// Checks around a Google Keep import (#74) that never show what a note says.
//
//   node scripts/keep-check.mjs survey <Takeout/Keep folder>
//       What the export is made of, as counts: file types, which JSON keys
//       occur and how often, attachment types, how many notes are trashed /
//       pinned / untitled, attachments that are missing. Use it to see
//       whether a real export has shapes the importer's fixtures lack.
//
//   node scripts/keep-check.mjs verify <Takeout/Keep folder> <vault folder>
//       After an import: for every note of the export that is not in Keep's
//       trash and not empty, is there an imported note in <vault>/keep/ with the same
//       times, the same text, the same checklist and the same labels, and
//       does its file carry Keep's edit time? Written apart from the
//       importer on purpose (it shares no code with it), so it can catch the
//       importer's mistakes.
//
// Output is numbers, JSON key names (Google's, not yours) and, for notes
// that fail a check, the export file's name. No titles of notes that pass,
// no text, no labels, no addresses.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const [mode, exportDir, vaultDir] = process.argv.slice(2);
if (!["survey", "verify"].includes(mode) || !exportDir || (mode === "verify" && !vaultDir)) {
  console.error("usage: keep-check.mjs survey <Keep folder>\n       keep-check.mjs verify <Keep folder> <vault folder>");
  process.exit(2);
}

/** Keys the importer reads or ignores on purpose. Anything else is new. */
const KNOWN_KEYS = new Set([
  "title", "textContent", "textContentHtml", "listContent", "labels", "annotations", "attachments",
  "isTrashed", "isPinned", "isArchived", "color", "sharees",
  "createdTimestampUsec", "userEditedTimestampUsec",
]);
const KNOWN_ITEM_KEYS = {
  listContent: new Set(["text", "textHtml", "isChecked"]),
  labels: new Set(["name"]),
  annotations: new Set(["title", "url", "description", "source"]),
  attachments: new Set(["filePath", "mimetype"]),
  sharees: new Set(["email", "isOwner", "type"]),
};

const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const table = (map) =>
  [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map(([k, n]) => `    ${String(n).padStart(6)}  ${k}`).join("\n");
const usecToMs = (v) => {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n / 1000) : 0;
};
const stemOf = (name) => name.replace(/\.[A-Za-z0-9]{1,5}$/, "");
const blank = (v) => typeof v !== "string" || v.trim() === "";
/** Nothing in it at all: the import skips these and counts them. Written here on its own, not taken from the importer. */
const isEmpty = (d) =>
  blank(d.title) &&
  blank(d.textContent) &&
  !(Array.isArray(d.listContent) && d.listContent.some((i) => !blank(i?.text))) &&
  !(Array.isArray(d.attachments) && d.attachments.some((a) => !blank(a?.filePath))) &&
  !(Array.isArray(d.annotations) && d.annotations.some((a) => !blank(a?.url)));

function readExport(dir) {
  const names = readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isFile());
  const notes = [];
  let unreadable = 0;
  for (const name of names.filter((n) => /\.json$/i.test(n))) {
    try {
      const data = JSON.parse(readFileSync(join(dir, name), "utf8").replace(/^﻿/, ""));
      if (data && typeof data === "object" && !Array.isArray(data)) notes.push({ name, data });
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { names, notes, unreadable };
}

// ------------------------------------------------------------------ survey

function survey() {
  const { names, notes, unreadable } = readExport(exportDir);
  const nameSet = new Set(names);
  const stems = new Map();
  for (const n of names) if (!/\.(json|html?)$/i.test(n)) bump(stems, stemOf(n).toLowerCase());

  const byExt = new Map();
  for (const n of names) bump(byExt, extname(n).toLowerCase() || "(none)");

  const keys = new Map();
  const newKeys = new Map();
  const itemKeys = new Map();
  const mimetypes = new Map();
  const years = new Map();
  const flags = new Map();
  const titles = new Map();
  const labels = new Set();
  let attachments = 0, exact = 0, otherExt = 0, missing = 0, largest = 0;

  for (const { data } of notes) {
    for (const [key, value] of Object.entries(data)) {
      bump(keys, `${key} (${typeOf(value)})`);
      if (!KNOWN_KEYS.has(key)) bump(newKeys, key);
      if (Array.isArray(value)) {
        for (const item of value) {
          if (!item || typeof item !== "object") { bump(itemKeys, `${key}[] is ${typeOf(item)}`); continue; }
          for (const k of Object.keys(item)) {
            bump(itemKeys, `${key}[].${k} (${typeOf(item[k])})`);
            if (KNOWN_ITEM_KEYS[key] && !KNOWN_ITEM_KEYS[key].has(k)) bump(newKeys, `${key}[].${k}`);
          }
        }
      }
    }
    if (data.isTrashed === true) { bump(flags, "in Keep's trash (skipped by the import)"); continue; }
    if (isEmpty(data)) { bump(flags, "empty: no title, text, checklist, attachment or link (skipped by the import)"); continue; }
    bump(flags, "to import");
    if (data.isPinned === true) bump(flags, "pinned");
    if (data.isArchived === true) bump(flags, "archived");
    if (typeof data.color === "string" && data.color !== "DEFAULT") bump(flags, "with a colour (ignored)");
    const title = typeof data.title === "string" ? data.title.trim() : "";
    if (!title) bump(flags, "untitled");
    else bump(titles, title.toLowerCase());
    if ([...title].length > 100) bump(flags, "title longer than 100 characters");
    if (/[\\/:*?"<>|[\]#^]/.test(title)) bump(flags, "title with characters a file name cannot have");
    const hasText = typeof data.textContent === "string" && data.textContent.trim() !== "";
    const items = Array.isArray(data.listContent) ? data.listContent : [];
    if (items.length) bump(flags, "checklists");
    if (hasText && items.length) bump(flags, "with both text and a checklist");
    if (!hasText && !items.length && !(data.attachments ?? []).length) bump(flags, "with no text, list or attachment (a title or a link only)");
    if (items.some((i) => typeof i?.text === "string" && /[\r\n]/.test(i.text))) bump(flags, "with a line break inside a list item");
    const html = [data.textContentHtml, ...items.map((i) => i?.textHtml)].filter((h) => typeof h === "string").join(" ");
    if (/font-weight:\s*(700|bold)|font-style:\s*italic|text-decoration:\s*underline|<h[1-6]|<b>|<i>|<u>/i.test(html)) {
      bump(flags, "with rich formatting (bold, italics, headings; imported as plain text)");
    }
    if (Array.isArray(data.sharees) && data.sharees.length) bump(flags, "shared with someone (not recorded)");
    if (Array.isArray(data.annotations) && data.annotations.length) bump(flags, "with link previews");
    for (const l of Array.isArray(data.labels) ? data.labels : []) if (typeof l?.name === "string") labels.add(l.name);
    const created = usecToMs(data.createdTimestampUsec), edited = usecToMs(data.userEditedTimestampUsec);
    if (!created) bump(flags, "without a created time");
    if (!edited) bump(flags, "without an edit time");
    if (edited || created) bump(years, new Date(edited || created).getUTCFullYear());
    for (const a of Array.isArray(data.attachments) ? data.attachments : []) {
      attachments++;
      bump(mimetypes, typeof a?.mimetype === "string" ? a.mimetype : "(none)");
      const file = typeof a?.filePath === "string" ? a.filePath : "";
      if (nameSet.has(file)) { exact++; largest = Math.max(largest, statSync(join(exportDir, file)).size); }
      else if (stems.get(stemOf(file).toLowerCase()) === 1) otherExt++;
      else missing++;
    }
  }

  const shared = [...titles.values()].filter((n) => n > 1);
  console.log(`Files in the folder: ${names.length}\n${table(byExt)}`);
  console.log(`\nNote files read: ${notes.length}   not readable as a note: ${unreadable}`);
  console.log(`\nNotes:\n${table(flags)}`);
  console.log(`    ${String(shared.reduce((a, b) => a + b, 0)).padStart(6)}  sharing a title with another note (${shared.length} titles)`);
  console.log(`    ${String(labels.size).padStart(6)}  different labels`);
  console.log(`\nNotes by year last edited:\n${[...years].sort((a, b) => a[0] - b[0]).map(([y, n]) => `    ${String(n).padStart(6)}  ${y}`).join("\n")}`);
  console.log(`\nAttachments named by notes to import: ${attachments}`);
  console.log(`    ${String(exact).padStart(6)}  in the folder under that name`);
  console.log(`    ${String(otherExt).padStart(6)}  in the folder with another extension (the importer finds these)`);
  console.log(`    ${String(missing).padStart(6)}  not in the folder`);
  console.log(`    largest: ${(largest / 1024 / 1024).toFixed(1)} MB`);
  if (mimetypes.size) console.log(`  by type:\n${table(mimetypes)}`);
  console.log(`\nJSON keys (type), by how many notes have them:\n${table(keys)}`);
  if (itemKeys.size) console.log(`\nKeys inside lists, by how many items have them:\n${table(itemKeys)}`);
  console.log(newKeys.size ? `\nKEYS THE IMPORTER DOES NOT KNOW:\n${table(newKeys)}` : "\nNo keys the importer does not know.");
}

// ------------------------------------------------------------------ verify

/** Frontmatter fields and body of an imported note, read with as little cleverness as possible. */
function readImported(path) {
  const text = readFileSync(path, "utf8");
  const end = text.indexOf("\n---\n", 4);
  if (!text.startsWith("---\n") || end === -1) return null;
  const fields = {};
  for (const line of text.slice(4, end).split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { fields, body: text.slice(end + 5), mtime: Math.floor(statSync(path).mtimeMs) };
}

function verify() {
  const { notes, unreadable } = readExport(exportDir);
  const keepDir = join(vaultDir, "keep");
  const imported = readdirSync(keepDir)
    .filter((n) => n.endsWith(".md"))
    .map((n) => readImported(join(keepDir, n)))
    .filter((n) => n && n.fields.source === "google-keep");

  const byTimes = new Map();
  for (const note of imported) {
    const key = `${note.fields.created ?? ""}|${note.fields.updated ?? ""}`;
    byTimes.set(key, [...(byTimes.get(key) ?? []), note]);
  }

  const problems = new Map();
  const fail = (what, name) => problems.set(what, [...(problems.get(what) ?? []), name]);
  let expected = 0, found = 0, trashed = 0, empty = 0;
  const used = new Set();

  for (const { name, data } of notes) {
    if (data.isTrashed === true) { trashed++; continue; }
    if (isEmpty(data)) { empty++; continue; }
    expected++;
    const created = usecToMs(data.createdTimestampUsec) || usecToMs(data.userEditedTimestampUsec);
    const edited = usecToMs(data.userEditedTimestampUsec) || usecToMs(data.createdTimestampUsec);
    const iso = (ms) => (ms ? new Date(ms).toISOString() : "");
    const candidates = (byTimes.get(`${iso(created)}|${iso(edited)}`) ?? []).filter((n) => !used.has(n));

    const text = (typeof data.textContent === "string" ? data.textContent : "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
    const items = (Array.isArray(data.listContent) ? data.listContent : []).filter((i) => i && typeof i === "object");
    const lines = items.map((i) => `- [${i.isChecked === true ? "x" : " "}] ${String(i.text ?? "").replace(/\s+/g, " ").trim()}`.trimEnd());
    const labelCount = new Set((Array.isArray(data.labels) ? data.labels : []).map((l) => l?.name).filter((l) => typeof l === "string" && l)).size;

    const match = candidates.find((n) => {
      const bodyLines = n.body.split("\n");
      return n.body.includes(text) && lines.every((line) => bodyLines.includes(line));
    });
    if (!match) { fail(candidates.length ? "imported, but the text or checklist differs" : "no imported note with its times", name); continue; }
    used.add(match);
    found++;

    if (edited && Math.abs(match.mtime - edited) > 2000) fail("file time is not Keep's edit time", name);
    if ((match.fields.pinned === "true") !== (data.isPinned === true)) fail("pinned differs", name);
    if ((match.fields.archived === "true") !== (data.isArchived === true)) fail("archived differs", name);
    const tags = match.fields.tags ? match.fields.tags.replace(/^\[|\]$/g, "").split(",").filter((t) => t.trim()).length : 0;
    if (tags > labelCount || (labelCount > 0 && tags === 0)) fail("labels differ", name);
    const pictures = (match.body.match(/!\[\]\(/g) ?? []).length;
    const wanted = (Array.isArray(data.attachments) ? data.attachments : []).filter((a) => /^image\//.test(a?.mimetype ?? "")).length;
    if (pictures > wanted) fail("more pictures than Keep had", name);
    if (pictures < wanted) fail("fewer pictures than Keep had (missing from the export?)", name);
  }

  console.log(`Export: ${notes.length} note files (${unreadable} more not readable), ${trashed} in Keep's trash, ${empty} empty (skipped by the import).`);
  console.log(`Vault:  ${imported.length} imported notes in keep/.`);
  console.log(`Notes that should be in the vault: ${expected}   found with the same times, text and checklist: ${found}`);
  if (imported.length !== used.size) console.log(`Imported notes matched to no export note: ${imported.length - used.size} (notes edited since the import, or from another export)`);
  if (problems.size === 0) {
    console.log("\nEvery note checks out.");
  } else {
    for (const [what, list] of problems) console.log(`\n${what}: ${list.length}\n${list.map((n) => `    ${n}`).join("\n")}`);
    process.exitCode = 1;
  }
}

if (mode === "survey") survey();
else verify();
