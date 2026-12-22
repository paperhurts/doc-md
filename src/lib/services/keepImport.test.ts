/**
 * Google Keep → markdown converter (#74), one synthetic Takeout note at a time.
 *
 * The fixtures in `__fixtures__/keep-takeout/Keep/` are invented notes in the
 * layout Takeout writes. Nothing from a real export belongs in this repo.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isEmptyKeepNote, keepStem, keepToMarkdown, parseKeepNote, type KeepNote } from "./keepImport";
import { getField, getTags, isArchived, isPinned, splitFrontmatter } from "./frontmatter";
import { isTimestampName } from "./noteNames";
import { buildCard } from "./noteCards";
import { renderMarkdown } from "../editor/markdown";

const RAW = import.meta.glob("./__fixtures__/keep-takeout/Keep/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function raw(name: string): string {
  const text = RAW[`./__fixtures__/keep-takeout/Keep/${name}.json`];
  if (text === undefined) throw new Error(`no fixture called ${name}`);
  return text;
}

function note(name: string): KeepNote {
  const parsed = parseKeepNote(raw(name));
  if (parsed.kind !== "note") throw new Error(`${name} did not parse as a note: ${parsed.kind}`);
  return parsed.note;
}

/** Markdown for a fixture whose attachments (if any) were copied to `attachments/keep/`. */
function md(name: string): string {
  const n = note(name);
  const paths = new Map(n.attachments.map((a) => [a.filePath, `attachments/keep/${a.filePath}`]));
  return keepToMarkdown(n, paths);
}

const body = (name: string) => splitFrontmatter(md(name)).body;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseKeepNote", () => {
  it("reads a text note", () => {
    expect(note("Dinner plans")).toEqual({
      title: "Dinner plans",
      text: "Friday: pasta\nSaturday: leftovers\nSunday: try the new ramen place",
      items: [],
      labels: [],
      pinned: false,
      archived: false,
      created: Date.parse("2023-05-14T18:30:00Z"),
      edited: Date.parse("2023-05-20T09:15:30Z"),
      attachments: [],
      links: [],
    });
  });

  it("reads a checklist with its ticks and labels", () => {
    const n = note("Groceries");
    expect(n.items).toEqual([
      { text: "Milk", checked: false },
      { text: "Eggs", checked: true },
      { text: "Bread, the seeded one", checked: false },
      { text: "Olive oil", checked: true },
    ]);
    expect(n.labels).toEqual(["Shopping", "Home"]);
    expect(n.text).toBe("");
  });

  it("reads pinned and archived", () => {
    expect(note("Pinned idea").pinned).toBe(true);
    expect(note("Pinned idea").archived).toBe(false);
    expect(note("Old receipts").archived).toBe(true);
  });

  it("reports a note from Keep's trash instead of converting it", () => {
    expect(parseKeepNote(raw("Deleted thing"))).toEqual({ kind: "trashed" });
  });

  it("refuses a damaged file without repeating any of its text", () => {
    const parsed = parseKeepNote(raw("Broken"));
    expect(parsed).toEqual({ kind: "invalid", reason: "not valid JSON" });
    expect(JSON.stringify(parsed)).not.toContain("Half a note");
  });

  it("refuses JSON that is not a Keep note", () => {
    expect(parseKeepNote(raw("Not a note"))).toEqual({ kind: "invalid", reason: "not a Keep note" });
    expect(parseKeepNote('{"name": "something else"}')).toEqual({ kind: "invalid", reason: "not a Keep note" });
    expect(parseKeepNote("null")).toEqual({ kind: "invalid", reason: "not a Keep note" });
    expect(parseKeepNote('"just a string"')).toEqual({ kind: "invalid", reason: "not a Keep note" });
  });

  it("uses the created time when Keep gave no edit time, and the other way round", () => {
    const created = Date.parse("2018-01-15T12:00:00Z");
    expect(note("No edit time")).toMatchObject({ created, edited: created });
    const onlyEdited = parseKeepNote('{"title": "x", "userEditedTimestampUsec": 1516017600000000}');
    expect(onlyEdited).toMatchObject({ kind: "note", note: { created, edited: created } });
  });

  it("accepts times written as text", () => {
    expect(note("String times")).toMatchObject({
      created: Date.parse("2018-02-15T12:00:00Z"),
      edited: Date.parse("2018-02-16T12:00:00Z"),
    });
  });

  it("gives 0 for a time that is missing or not a time", () => {
    const parsed = parseKeepNote('{"title": "x", "createdTimestampUsec": "soon", "userEditedTimestampUsec": -5}');
    expect(parsed).toMatchObject({ kind: "note", note: { created: 0, edited: 0 } });
  });

  it("gives 0 for a time no calendar can hold, instead of failing on it later", () => {
    for (const huge of ['"99999999999999999999"', "1e22", "9000000000000000000"]) {
      const parsed = parseKeepNote(`{"title": "x", "createdTimestampUsec": ${huge}, "userEditedTimestampUsec": ${huge}}`);
      expect(parsed, huge).toMatchObject({ kind: "note", note: { created: 0, edited: 0 } });
      if (parsed.kind !== "note") throw new Error("expected a note");
      expect(() => keepToMarkdown(parsed.note, new Map())).not.toThrow();
      expect(keepStem(parsed.note)).toBe("x");
    }
    // The last moment that still counts: the end of the year 9999
    const last = parseKeepNote('{"title": "x", "createdTimestampUsec": 253402300799000000}');
    expect(last).toMatchObject({ note: { created: 253402300799000 } });
  });

  it("turns Windows and old Mac line endings into plain ones", () => {
    expect(note("Looks like frontmatter").text).toBe(
      "---\ntitle: not frontmatter\npinned: true\n---\nThe real text starts here",
    );
    expect(parseKeepNote('{"textContent": "a\\rb\\r\\nc"}')).toMatchObject({ note: { text: "a\nb\nc" } });
  });

  it("reads attachments and links, leaving out entries it cannot use", () => {
    expect(note("Trip photo").attachments).toEqual([
      { filePath: "1890a1b2c3d.aa11bb22cc33.jpg", mimetype: "image/jpeg" },
      { filePath: "1890a1b2c3e.dd44ee55ff66.png", mimetype: "image/png" },
      { filePath: "1890a1b2c3f.0a1b2c3d4e5f.3gp", mimetype: "audio/3gpp" },
    ]);
    expect(note("Reading list").links).toEqual([
      { title: "The [long] read", url: "https://example.com/long-read" },
      { title: "", url: "https://example.org/wiki/Tide_(sea)" },
    ]);
    const odd = parseKeepNote(
      JSON.stringify({
        title: "x",
        attachments: [{ mimetype: "image/png" }, "nope", { filePath: "a.png" }],
        annotations: [{ title: "no url" }, null],
        labels: [{ name: "ok" }, { nom: "no" }, 7],
        listContent: [{ text: "kept" }, "nope", { isChecked: true }],
      }),
    );
    expect(odd).toMatchObject({
      kind: "note",
      note: {
        attachments: [{ filePath: "a.png", mimetype: "" }],
        links: [],
        labels: ["ok"],
        items: [
          { text: "kept", checked: false },
          { text: "", checked: true },
        ],
      },
    });
  });

  it("copes with a byte-order mark and with fields of the wrong type", () => {
    const parsed = parseKeepNote('﻿{"title": 42, "textContent": null, "isPinned": "yes", "labels": "x"}');
    expect(parsed).toMatchObject({
      kind: "note",
      note: { title: "", text: "", pinned: false, labels: [], items: [] },
    });
  });
});

describe("keepStem", () => {
  it("uses the title as the file name", () => {
    expect(keepStem(note("Dinner plans"))).toBe("Dinner plans");
  });

  it("keeps emoji and other scripts", () => {
    expect(keepStem(note("Summer party"))).toBe("🎉 Fête d'été — 夏祭り");
  });

  it("makes a title with characters no file name can have into a legal one", () => {
    expect(keepStem(note("Q3_ plan_ideas_"))).toBe("Q3 plan ideas draft v2 notes");
    expect(keepStem(note("Reserved name"))).toBe("CON_");
    expect(keepStem(note("Ends with dots"))).toBe("Ends with dots");
  });

  it("cuts a very long title down to a length every file system takes", () => {
    const stem = keepStem(note("Long title"));
    expect(new TextEncoder().encode(stem).length).toBeLessThanOrEqual(200);
    expect(stem.startsWith("A very long title that keeps going")).toBe(true);
  });

  it("names an untitled note after the minute it was created, in local time", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(new Date(Date.parse("2021-03-04T22:22:10Z")).getTimezoneOffset()).toBe(300);
    const stem = keepStem(note("2021-03-04T17_22_10.123-05_00"));
    expect(stem).toBe("2021-03-04 1722");
    // The name the phone shows as "no title"
    expect(isTimestampName(stem)).toBe(true);
  });

  it("names an untitled note with no times at all", () => {
    const parsed = parseKeepNote('{"textContent": "floating"}');
    if (parsed.kind !== "note") throw new Error("expected a note");
    expect(keepStem(parsed.note)).toBe("Keep note");
  });

  it("treats a title of only spaces or only illegal characters as no title", () => {
    vi.stubEnv("TZ", "UTC");
    const parsed = parseKeepNote('{"title": " /// ", "createdTimestampUsec": 1614896530000000}');
    if (parsed.kind !== "note") throw new Error("expected a note");
    expect(keepStem(parsed.note)).toBe("2021-03-04 2222");
  });
});

describe("keepToMarkdown", () => {
  it("writes a text note: times and source in frontmatter, the text as the body", () => {
    expect(md("Dinner plans")).toBe(
      [
        "---",
        "created: 2023-05-14T18:30:00.000Z",
        "updated: 2023-05-20T09:15:30.000Z",
        "source: google-keep",
        "---",
        "",
        "Friday: pasta",
        "Saturday: leftovers",
        "Sunday: try the new ramen place",
        "",
      ].join("\n"),
    );
  });

  it("writes a checklist as task lines and labels as tags", () => {
    expect(md("Groceries")).toBe(
      [
        "---",
        "tags: [Shopping, Home]",
        "created: 2024-01-03T08:00:00.000Z",
        "updated: 2024-02-11T17:45:10.000Z",
        "source: google-keep",
        "---",
        "",
        "- [ ] Milk",
        "- [x] Eggs",
        "- [ ] Bread, the seeded one",
        "- [x] Olive oil",
        "",
      ].join("\n"),
    );
  });

  it("marks pinned and archived notes the way the phone reads them", () => {
    expect(isPinned(md("Pinned idea"))).toBe(true);
    expect(isArchived(md("Pinned idea"))).toBe(false);
    expect(isArchived(md("Old receipts"))).toBe(true);
    expect(isPinned(md("Old receipts"))).toBe(false);
    expect(md("Pinned idea")).toContain("\npinned: true\n");
    expect(md("Old receipts")).toContain("\narchived: true\n");
    // Not written when false
    expect(md("Dinner plans")).not.toMatch(/pinned|archived/);
  });

  it("ignores Keep's colour", () => {
    const out = md("Paint colours");
    expect(out).not.toMatch(/RED|color:|colour:/);
    expect(splitFrontmatter(out).body).toBe("Hall: warm white\nDoor: teal\n");
  });

  it("makes labels safe for an inline list and keeps their words", () => {
    expect(getTags(md("Tricky labels"))).toEqual(["To-do urgent", "work", "home", "To read"]);
  });

  it("puts pictures first, each embedded, and links audio instead of embedding it", () => {
    expect(body("Trip photo")).toBe(
      [
        "![](attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg)",
        "",
        "![](attachments/keep/1890a1b2c3e.dd44ee55ff66.png)",
        "",
        "[Audio recording](attachments/keep/1890a1b2c3f.0a1b2c3d4e5f.3gp)",
        "",
        "Lighthouse at dusk",
        "",
      ].join("\n"),
    );
  });

  it("uses the path each attachment was really copied to, encoded for markdown", () => {
    const n = note("Scanned ticket");
    const out = keepToMarkdown(n, new Map([[n.attachments[0].filePath, "attachments/keep/ticket scan 2.jpg"]]));
    expect(splitFrontmatter(out).body).toBe("![](attachments/keep/ticket%20scan%202.jpg)\n");
  });

  it("leaves out an attachment that could not be copied", () => {
    const n = note("Lost picture");
    const out = keepToMarkdown(n, new Map());
    expect(splitFrontmatter(out).body).toBe("The picture for this note is not in the export\n");
  });

  it("links a file that is neither picture nor sound by its name", () => {
    const parsed = parseKeepNote(
      '{"title": "x", "attachments": [{"filePath": "scan.pdf", "mimetype": "application/pdf"}]}',
    );
    if (parsed.kind !== "note") throw new Error("expected a note");
    const out = keepToMarkdown(parsed.note, new Map([["scan.pdf", "attachments/keep/scan.pdf"]]));
    expect(splitFrontmatter(out).body).toBe("[scan.pdf](attachments/keep/scan.pdf)\n");
  });

  it("goes by the file's extension when Keep gave no type", () => {
    const parsed = parseKeepNote(
      '{"title": "x", "attachments": [{"filePath": "a.JPG"}, {"filePath": "b.amr"}]}',
    );
    if (parsed.kind !== "note") throw new Error("expected a note");
    const out = keepToMarkdown(
      parsed.note,
      new Map([
        ["a.JPG", "attachments/keep/a.JPG"],
        ["b.amr", "attachments/keep/b.amr"],
      ]),
    );
    expect(splitFrontmatter(out).body).toBe(
      "![](attachments/keep/a.JPG)\n\n[Audio recording](attachments/keep/b.amr)\n",
    );
  });

  it("adds the note's link previews as a Links list at the end", () => {
    expect(body("Reading list")).toBe(
      [
        "Two things to read:",
        "https://example.com/long-read",
        "https://example.org/wiki/Tide_(sea)",
        "",
        "## Links",
        "",
        "- [The (long) read](https://example.com/long-read)",
        "- https://example.org/wiki/Tide_(sea)",
        "",
      ].join("\n"),
    );
  });

  it("writes link previews so that every view of the app can read them", () => {
    const parsed = parseKeepNote(
      JSON.stringify({
        title: "x",
        annotations: [
          { title: "[PDF] Tide tables\n2024", url: "https://example.com/a b(1).pdf" },
          { title: "", url: " https://example.com/q?x=<1> " },
        ],
      }),
    );
    if (parsed.kind !== "note") throw new Error("expected a note");
    const out = splitFrontmatter(keepToMarkdown(parsed.note, new Map())).body;
    expect(out).toBe(
      [
        "## Links",
        "",
        // No square brackets inside the label, and nothing in the address that could end the link early
        "- [(PDF) Tide tables 2024](https://example.com/a%20b%281%29.pdf)",
        "- https://example.com/q?x=%3C1%3E",
        "",
      ].join("\n"),
    );
    // The phone's card shows the label, not markdown
    const card = buildCard("/vault/keep/x.md", keepToMarkdown(parsed.note, new Map()), 0);
    expect(card.lines.map((l) => l.text)).toEqual([
      "Links",
      "• (PDF) Tide tables 2024",
      "• https://example.com/q?x=%3C1%3E",
    ]);
  });

  it("keeps the exact title in frontmatter when the file name had to differ", () => {
    const out = md("Q3_ plan_ideas_");
    expect(getField(out, "title")).toBe('"Q3: plan/ideas? <draft> \\"v2\\" | notes*"');
    expect(JSON.parse(getField(out, "title") as string)).toBe('Q3: plan/ideas? <draft> "v2" | notes*');
    // A title that is already a legal file name is not repeated
    expect(getField(md("Dinner plans"), "title")).toBeUndefined();
    expect(getField(md("Summer party"), "title")).toBeUndefined();
    // An untitled note has no title to keep
    expect(getField(md("2021-03-04T17_22_10.123-05_00"), "title")).toBeUndefined();
  });

  it("keeps a title that leaves nothing usable for a file name", () => {
    const parsed = parseKeepNote('{"title": "???", "textContent": "what was that"}');
    if (parsed.kind !== "note") throw new Error("expected a note");
    expect(getField(keepToMarkdown(parsed.note, new Map()), "title")).toBe('"???"');
  });

  it("never lets the note's own text pass for frontmatter", () => {
    const out = md("Looks like frontmatter");
    // The real frontmatter is ours, and it does not say pinned
    expect(isPinned(out)).toBe(false);
    expect(getField(out, "source")).toBe("google-keep");
    expect(getField(out, "title")).toBeUndefined();
    expect(splitFrontmatter(out).body).toBe(
      "---\ntitle: not frontmatter\npinned: true\n---\nThe real text starts here\n",
    );
  });

  it("writes text first and the list after it when a note has both", () => {
    expect(body("Mixed")).toBe("Before the list\n\n- [ ] One thing\n");
  });

  it("keeps every list item on one line: empty items, line breaks, extra spaces", () => {
    expect(body("Packing")).toBe(
      ["- [x] Passport", "- [ ]", "- [ ] Charger and the long cable", "- [ ] Sun cream", ""].join("\n"),
    );
  });

  it("writes an empty note as frontmatter only", () => {
    const out = md("2020-11-02T08_00_00.000-05_00");
    expect(splitFrontmatter(out).body).toBe("");
    expect(getField(out, "source")).toBe("google-keep");
  });

  it("never writes who a note was shared with", () => {
    const out = md("Shared list");
    expect(out).not.toMatch(/example\.com|sharee|@/);
  });

  it("uses the plain text, not Keep's HTML", () => {
    expect(body("Formatted")).toBe("Bold word here\n");
  });

  it("leaves out times Keep did not give", () => {
    const parsed = parseKeepNote('{"textContent": "floating"}');
    if (parsed.kind !== "note") throw new Error("expected a note");
    expect(keepToMarkdown(parsed.note, new Map())).toBe("---\nsource: google-keep\n---\n\nfloating\n");
  });

  it("drops blank lines at the end of the text and keeps the rest as typed", () => {
    const parsed = parseKeepNote('{"textContent": "  indented\\n\\n# not a heading by intent\\n\\n\\n"}');
    if (parsed.kind !== "note") throw new Error("expected a note");
    expect(splitFrontmatter(keepToMarkdown(parsed.note, new Map())).body).toBe(
      "  indented\n\n# not a heading by intent\n",
    );
  });
});

describe("an imported checklist in the app", () => {
  it("renders in the preview as checkboxes and nothing else", () => {
    // The whole note as it is on disk, frontmatter included
    const html = renderMarkdown(md("Groceries"));
    const boxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(4);
    expect(boxes.filter((b) => /\bchecked\b/.test(b))).toHaveLength(2);
    // No marker left beside a box (#126), no frontmatter shown as a heading (#127)
    expect(html).not.toMatch(/\[[ xX]\]/);
    expect(html).not.toMatch(/<h\d|<hr|tags:|google-keep/);
  });

  it("shows as ticked and unticked lines on the phone's card, with its labels", () => {
    const card = buildCard("/vault/keep/Groceries.md", md("Groceries"), 0);
    expect(card.title).toBe("Groceries");
    expect(card.lines).toEqual([
      { kind: "task", text: "Milk", checked: false },
      { kind: "task", text: "Eggs", checked: true },
      { kind: "task", text: "Bread, the seeded one", checked: false },
      { kind: "task", text: "Olive oil", checked: true },
    ]);
    expect(card.tags).toEqual(["Shopping", "Home"]);
  });

  it("shows an untitled note as untitled, and a picture note with its picture", () => {
    vi.stubEnv("TZ", "UTC");
    const untitled = note("2021-03-04T17_22_10.123-05_00");
    const card = buildCard(`/vault/keep/${keepStem(untitled)}.md`, keepToMarkdown(untitled, new Map()), 0);
    expect(card.untitled).toBe(true);
    expect(card.lines).toEqual([{ kind: "text", text: "Call the plumber about the kitchen tap" }]);

    const photo = buildCard("/vault/keep/Trip photo.md", md("Trip photo"), 0);
    expect(photo.image).toBe("attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg");
    expect(photo.pinned).toBe(false);
  });
});

describe("isEmptyKeepNote", () => {
  const parsed = (fields: Record<string, unknown>): KeepNote => {
    const result = parseKeepNote(JSON.stringify({ title: "", textContent: "", ...fields }));
    if (result.kind !== "note") throw new Error("not a note");
    return result.note;
  };

  it("is true for a note with no title, text, checklist, attachment or link", () => {
    expect(isEmptyKeepNote(parsed({}))).toBe(true);
    expect(isEmptyKeepNote(parsed({ title: "  ", textContent: " \n\t" }))).toBe(true);
    expect(isEmptyKeepNote(parsed({ listContent: [] }))).toBe(true);
  });

  it("is true for a checklist whose items are all blank", () => {
    expect(isEmptyKeepNote(parsed({ listContent: [{ text: "", isChecked: false }, { text: "  ", isChecked: true }] }))).toBe(true);
  });

  it("is not changed by labels, a pin, the archive or a colour: those say nothing by themselves", () => {
    expect(
      isEmptyKeepNote(parsed({ labels: [{ name: "Work" }], isPinned: true, isArchived: true, color: "RED" })),
    ).toBe(true);
  });

  it("is false as soon as there is anything to read or look at", () => {
    expect(isEmptyKeepNote(parsed({ title: "Remember the milk" }))).toBe(false);
    expect(isEmptyKeepNote(parsed({ textContent: "x" }))).toBe(false);
    expect(isEmptyKeepNote(parsed({ listContent: [{ text: "", isChecked: false }, { text: "Milk", isChecked: false }] }))).toBe(false);
    expect(isEmptyKeepNote(parsed({ attachments: [{ filePath: "a.jpg", mimetype: "image/jpeg" }] }))).toBe(false);
    expect(isEmptyKeepNote(parsed({ annotations: [{ url: "https://example.com", title: "" }] }))).toBe(false);
  });

  it("holds for the fixtures: only the untitled, empty one", () => {
    const empty = Object.entries(RAW)
      .filter(([, json]) => {
        const result = parseKeepNote(json);
        return result.kind === "note" && isEmptyKeepNote(result.note);
      })
      .map(([path]) => path.slice(path.lastIndexOf("/") + 1));
    expect(empty).toEqual(["2020-11-02T08_00_00.000-05_00.json"]);
  });
});
