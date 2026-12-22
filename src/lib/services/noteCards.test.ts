import { describe, it, expect } from "vitest";
import {
  buildCard,
  plainText,
  compareCards,
  isBlankNote,
  CardCache,
  estimateHeight,
  splitColumns,
  MAX_LINES,
  MAX_TASKS,
  type NoteCard,
} from "./noteCards";

const card = (content: string, path = "/v/inbox/Shopping.md", modified = 0) =>
  buildCard(path, content, modified);
const texts = (c: NoteCard) => c.lines.map((l) => l.text);

describe("card title", () => {
  it("is the file name without its extension", () => {
    expect(card("x", "/v/Shopping list.md").title).toBe("Shopping list");
    expect(card("x", "C:\\vault\\inbox\\Plans.markdown").title).toBe("Plans");
    expect(card("x", "/v/Shopping list.md").untitled).toBe(false);
  });

  it("is empty for an untitled note, which shows its first line instead", () => {
    const c = card("Call the dentist\nbefore Friday", "/v/inbox/2026-12-09 2154.md");
    expect(c.untitled).toBe(true);
    expect(c.title).toBe("");
    expect(texts(c)).toEqual(["Call the dentist", "before Friday"]);
  });
});

describe("card preview", () => {
  it("drops frontmatter", () => {
    const c = card("---\npinned: true\ntags: [food]\n---\n\nMilk\nEggs\n");
    expect(texts(c)).toEqual(["Milk", "Eggs"]);
  });

  it("skips a first heading that repeats the title", () => {
    const c = card("# Shopping\n\nMilk\n");
    expect(texts(c)).toEqual(["Milk"]);
  });

  it("keeps a first heading that says something else, and later headings", () => {
    expect(texts(card("# Groceries\n\nMilk\n## Shopping\n"))).toEqual([
      "Groceries",
      "Milk",
      "Shopping",
    ]);
  });

  it("shows checklist items as tasks with their state", () => {
    const c = card("- [ ] Milk\n- [x] Eggs\n* [X] Bread\n1. [ ] Jam\n");
    expect(c.lines).toEqual([
      { kind: "task", text: "Milk", checked: false },
      { kind: "task", text: "Eggs", checked: true },
      { kind: "task", text: "Bread", checked: true },
      { kind: "task", text: "Jam", checked: false },
    ]);
  });

  it("skips empty checklist items", () => {
    expect(texts(card("- [ ] Milk\n- [ ]\n- [ ] \n"))).toEqual(["Milk"]);
  });

  it("strips markdown marks to plain text", () => {
    expect(
      texts(
        card(
          [
            "This is **bold**, *italic*, _also italic_, ~~gone~~ and `code`.",
            "See [[Ideas]] and [[Projects/Plan|the plan]].",
            "A [link](https://example.com) here.",
            "> quoted",
            "- bullet",
            "snake_case_name stays",
          ].join("\n"),
        ),
      ),
    ).toEqual([
      "This is bold, italic, also italic, gone and code.",
      "See Ideas and the plan.",
      "A link here.",
      "quoted",
      "• bullet",
      "snake_case_name stays",
    ]);
  });

  it("skips blank lines, rules, table rules and code fences but keeps the code", () => {
    expect(
      texts(card("one\n\n---\n***\n| a | b |\n|---|:-:|\n```js\nlet x = 1;\n```\ntwo")),
    ).toEqual(["one", "| a | b |", "let x = 1;", "two"]);
  });

  it(`shows at most ${MAX_LINES} lines`, () => {
    const c = card(Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n"));
    expect(c.lines).toHaveLength(MAX_LINES);
    expect(c.lines[MAX_LINES - 1].text).toBe(`line ${MAX_LINES}`);
    expect(c.more).toBe(0);
  });

  it(`shows at most ${MAX_TASKS} checklist items and counts the rest`, () => {
    const c = card(Array.from({ length: 10 }, (_, i) => `- [ ] item ${i + 1}`).join("\n"));
    expect(c.lines).toHaveLength(MAX_TASKS);
    expect(c.more).toBe(4);
  });

  it("text after a long checklist still fits under the line limit", () => {
    const tasks = Array.from({ length: 9 }, (_, i) => `- [ ] item ${i + 1}`);
    const c = card([...tasks, "note at the end"].join("\n"));
    expect(c.lines.filter((l) => l.kind === "task")).toHaveLength(MAX_TASKS);
    expect(texts(c)).toContain("note at the end");
    expect(c.more).toBe(3);
  });

  it("an empty note has no lines", () => {
    expect(card("").lines).toEqual([]);
    expect(card("---\npinned: true\n---\n").lines).toEqual([]);
  });

  it("never emits markup, only text", () => {
    const c = card("<script>alert(1)</script>\n<b>bold</b>");
    // Rendered with text interpolation, so tags must stay literal characters
    expect(texts(c)).toEqual(["<script>alert(1)</script>", "<b>bold</b>"]);
  });
});

describe("card image", () => {
  it("is the first image's src, and image-only lines leave the preview", () => {
    const c = card("![](attachments/a%20b.png)\nCaption\n![x](second.jpg)");
    expect(c.image).toBe("attachments/a%20b.png");
    expect(texts(c)).toEqual(["Caption"]);
  });

  it("handles a title and angle brackets in the image link", () => {
    expect(card('![alt](pic.png "A title")').image).toBe("pic.png");
    expect(card("![alt](<pic.png>)").image).toBe("pic.png");
  });

  it("is null without one", () => {
    expect(card("no pictures").image).toBeNull();
  });
});

describe("card metadata", () => {
  it("reads pinned and archived from frontmatter", () => {
    expect(card("---\npinned: true\n---\nx").pinned).toBe(true);
    expect(card("---\narchived: true\n---\nx").archived).toBe(true);
    const plain = card("x");
    expect(plain.pinned || plain.archived).toBe(false);
  });

  it("collects tags from the body and the frontmatter", () => {
    const c = card("---\ntags: [food, To read]\n---\n\nBuy #groceries today");
    expect(c.tags.sort()).toEqual(["To read", "food", "groceries"]);
  });

  it("carries the modified time", () => {
    expect(card("x", "/v/a.md", 1234).modified).toBe(1234);
  });
});

describe("plainText", () => {
  it("shows an address in angle brackets without the brackets", () => {
    expect(plainText("<https://example.com/a?b=1>")).toBe("https://example.com/a?b=1");
    expect(plainText("see <http://example.com> now")).toBe("see http://example.com now");
    // Only addresses: other things in angle brackets are text
    expect(plainText("a < b and c > d, <not a link>")).toBe("a < b and c > d, <not a link>");
  });

  // Seen in the browser check of #76: a card showed "/x/y" for an address
  // with "/_x_/*y*" in it, and stray backslashes for a title with escapes
  it("shows an address in angle brackets whole, whatever marks it holds", () => {
    expect(plainText("<https://example.org/_x_/*y*/__z__?q=~~w~~&r=%60>")).toBe(
      "https://example.org/_x_/*y*/__z__?q=~~w~~&r=%60",
    );
  });

  it("shows an escaped character as the character, and does not read it as a mark", () => {
    expect(plainText("\\*not bold\\* and \\<b\\> and \\`tick\\` and a\\\\b")).toBe("*not bold* and <b> and `tick` and a\\b");
    expect(plainText("[Sale \\<https://evil.example/login\\> now \\`tick\\`](https://real.example/page)")).toBe(
      "Sale <https://evil.example/login> now `tick`",
    );
    // A backslash before a letter is only a backslash
    expect(plainText("C:\\temp\\notes")).toBe("C:\\temp\\notes");
  });

  it("leaves ordinary punctuation alone", () => {
    expect(plainText("2 * 3 = 6, a_b, 50% off!")).toBe("2 * 3 = 6, a_b, 50% off!");
  });
});

describe("isBlankNote", () => {
  it("is true for empty notes and bare list markers", () => {
    for (const blank of ["", "  \n\n", "- [ ] ", "- [ ]\n- [x] \n", "- \n* \n1. ", "---\npinned: true\n---\n\n- [ ] "]) {
      expect(isBlankNote(blank)).toBe(true);
    }
  });

  it("is false once there is any text or an image", () => {
    for (const kept of ["x", "- [ ] Milk", "- a", "![](a.png)", "---\npinned: true\n---\n\nhi", "---"]) {
      expect(isBlankNote(kept)).toBe(false);
    }
  });
});

describe("ordering", () => {
  it("sorts newest first with a stable tie-break", () => {
    const cards = [card("a", "/v/b.md", 5), card("a", "/v/a.md", 5), card("a", "/v/c.md", 9)];
    expect(cards.sort(compareCards).map((c) => c.path)).toEqual(["/v/c.md", "/v/a.md", "/v/b.md"]);
  });
});

describe("CardCache", () => {
  it("reuses a card until the text or time changes", () => {
    const cache = new CardCache();
    const first = cache.get("/v/a.md", "one", 1);
    expect(cache.get("/v/a.md", "one", 1)).toBe(first);
    expect(cache.get("/v/a.md", "two", 1)).not.toBe(first);
    expect(cache.get("/v/a.md", "two", 2).modified).toBe(2);
  });

  it("forgets notes that left the vault", () => {
    const cache = new CardCache();
    const a = cache.get("/v/a.md", "one", 1);
    cache.get("/v/b.md", "two", 1);
    cache.prune(new Set(["/v/b.md"]));
    expect(cache.get("/v/a.md", "one", 1)).not.toBe(a);
  });
});

describe("masonry columns", () => {
  it("deals items to the shortest column, leftmost first", () => {
    const cols = splitColumns([5, 1, 1, 1, 1, 1], (n) => n);
    expect(cols).toEqual([[5], [1, 1, 1, 1, 1]]);
  });

  it("keeps reading order across the top row", () => {
    const cols = splitColumns(["a", "b", "c", "d"], () => 10);
    expect(cols).toEqual([
      ["a", "c"],
      ["b", "d"],
    ]);
  });

  it("handles an empty list", () => {
    expect(splitColumns([], () => 1)).toEqual([[], []]);
  });

  it("a card with more on it is estimated taller", () => {
    const small = card("one line");
    const big = card("![](a.png)\n" + "line\n".repeat(8) + "#tag");
    expect(estimateHeight(big)).toBeGreaterThan(estimateHeight(small));
  });
});
