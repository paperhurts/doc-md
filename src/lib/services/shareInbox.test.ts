/**
 * Shares from other iPhone apps (#76): reading an inbox item, the text of its
 * note, and the run that turns the inbox into notes, against an in-memory
 * inbox and vault.
 *
 * The items in `__fixtures__/share-inbox/` are invented. The Swift tests of
 * the extension read the same files, so the two sides of the format cannot
 * drift apart.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/** When set, working out the note name of a share made at this time throws: a stand-in for any bug that one odd item trips. */
const trip = vi.hoisted(() => ({ at: null as number | null }));
vi.mock("./noteNames", async (original) => {
  const actual = await original<typeof import("./noteNames")>();
  return {
    ...actual,
    timestampName: (date: Date) => {
      if (trip.at !== null && date.getTime() === trip.at) throw new RangeError("tripped on purpose");
      return actual.timestampName(date);
    },
  };
});
import { renderMarkdown } from "../editor/markdown";
import { isPinned, splitFrontmatter } from "./frontmatter";
import type { PlaceResult } from "./keepImportRun";
import { plainText } from "./noteCards";
import {
  drainShareInbox,
  MAX_SHARE_PICTURE_BYTES,
  parseShareItem,
  shareNoteStem,
  shareNoteText,
  sharePictureName,
  webAddress,
  type SafePicture,
  type ShareFile,
  type ShareInboxHost,
  type ShareItem,
} from "./shareInbox";

const RAW = import.meta.glob("./__fixtures__/share-inbox/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The JSON of one fixture. */
function fixture(name: string): string {
  const text = RAW[`./__fixtures__/share-inbox/${name}.json`];
  if (text === undefined) throw new Error(`No fixture named ${name}`);
  return text;
}

/** The id a fixture's folder would have: the one in the file. */
const idOf = (name: string): string => (JSON.parse(fixture(name)) as { id: string }).id;

/** A fixture as a parsed item; fails the test when it is not one. */
function item(name: string): ShareItem {
  const parsed = parseShareItem(idOf(name), fixture(name));
  if (typeof parsed === "string") throw new Error(`${name} did not parse: ${parsed}`);
  return parsed;
}

/** The note of a fixture, with its pictures saved as the run would name them. */
function noteOf(name: string, exts: string[] = []): string {
  const parsed = item(name);
  return shareNoteText(
    parsed,
    exts.map((ext, i) => `![](attachments/${sharePictureName(parsed, i + 1, ext)})`),
  );
}

/** The rendered note as a DOM fragment, to ask what a reader would get. */
function dom(markdown: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(markdown);
  return root;
}

const hrefs = (markdown: string) => [...dom(markdown).querySelectorAll("a")].map((a) => a.getAttribute("href"));

describe("reading an item", () => {
  it("reads every field of a well-formed item", () => {
    expect(item("everything")).toEqual({
      id: "20261222T155101000Z-60718293",
      created: Date.UTC(2026, 11, 22, 15, 51, 1, 0),
      text: "Look at the second picture",
      sourceText: "A page about lighthouses",
      texts: ["An extra line the other app attached"],
      urls: ["https://example.net/lighthouses"],
      pictures: ["1.jpg", "2.jpg"],
    });
  });

  it("knows every key the fixtures use, so a new one cannot go unread unnoticed", () => {
    const known = ["version", "id", "created", "text", "sourceText", "texts", "urls", "pictures"].sort();
    for (const [path, json] of Object.entries(RAW)) {
      if (path.includes("malformed-not-json")) continue;
      expect(Object.keys(JSON.parse(json) as object).sort(), path).toEqual(known);
    }
  });

  it("takes the id from the folder, not from the file", () => {
    const parsed = parseShareItem("20261222T160000000Z-ffffffff", fixture("text"));
    expect((parsed as ShareItem).id).toBe("20261222T160000000Z-ffffffff");
  });

  it("treats a missing or mistyped field as empty", () => {
    const parsed = parseShareItem(
      "20261222T160000000Z-ffffffff",
      JSON.stringify({ version: 1, created: Date.UTC(2026, 11, 22), text: "Only this", urls: "nope", texts: [3, null], extra: true }),
    );
    expect(parsed).toMatchObject({ text: "Only this", sourceText: "", texts: [], urls: [], pictures: [] });
  });

  it("falls back to the time in the id when the file has none", () => {
    const parsed = parseShareItem("20261222T154501123Z-0a1b2c3d", JSON.stringify({ version: 1, text: "x" }));
    expect((parsed as ShareItem).created).toBe(Date.UTC(2026, 11, 22, 15, 45, 1, 123));
  });

  it.each([
    ["malformed-not-json", "unreadable"],
    ["malformed-no-time", "unreadable"],
    ["malformed-version", "version"],
    ["malformed-empty", "empty"],
  ])("%s cannot become a note: %s", (name, problem) => {
    expect(parseShareItem(idOf(name === "malformed-not-json" ? "text" : name), fixture(name))).toBe(problem);
  });

  it.each([["null"], ["[]"], ['"text"'], ["3"], ['{"version":"1","text":"x"}'], ['{"text":"no version"}']])(
    "%s is unreadable",
    (json) => {
      expect(parseShareItem("20261222T154501123Z-0a1b2c3d", json)).toBe("unreadable");
    },
  );

  it.each([["../x.jpg"], ["a/b.jpg"], ["a\\b.jpg"], [".hidden.jpg"], ["item.json"], [""]])(
    "refuses a picture named %j",
    (name) => {
      const json = JSON.stringify({ version: 1, created: Date.UTC(2026, 11, 22), pictures: [name] });
      expect(parseShareItem("20261222T154501123Z-0a1b2c3d", json)).toBe("missing-picture");
    },
  );

  it("refuses the same picture named twice", () => {
    const json = JSON.stringify({ version: 1, created: Date.UTC(2026, 11, 22), pictures: ["1.jpg", "1.jpg"] });
    expect(parseShareItem("20261222T154501123Z-0a1b2c3d", json)).toBe("missing-picture");
  });
});

describe("a web address", () => {
  it.each([
    ["https://example.com/", "https://example.com/"],
    ["  http://example.com/a  ", "http://example.com/a"],
    ["https://example.org/a path/with (brackets)?q=1&r=<2>", "https://example.org/a%20path/with%20%28brackets%29?q=1&r=%3C2%3E"],
    ["HTTPS://EXAMPLE.COM/Path", "https://example.com/Path"],
    // Found in review: these were refused, or left able to end the markdown around them
    ["https://example.com/?a[0]=1&b[]=2", "https://example.com/?a%5B0%5D=1&b%5B%5D=2"],
    ["https://example.com/?q=`x`", "https://example.com/?q=%60x%60"],
    ["https://example.com/?p=a\\b", "https://example.com/?p=a%5Cb"],
  ])("%s is written as %s", (raw, written) => {
    expect(webAddress(raw)).toBe(written);
  });

  it.each([["javascript:alert(1)"], ["file:///etc/passwd"], ["data:text/html,<b>x</b>"], ["mailto:a@example.com"], ["not an address"], [""], ["docmd://new"]])(
    "%s is not one",
    (raw) => {
      expect(webAddress(raw)).toBeNull();
    },
  );
});

describe("the text of a note", () => {
  it("a page: its title is the link", () => {
    expect(noteOf("link-with-title")).toBe("[Example Domain](https://example.com/)\n");
  });

  it("an address with nothing else stands by itself, and cannot break out of the line", () => {
    const note = noteOf("link-bare");
    expect(note).toBe("<https://example.org/a%20path/with%20%28brackets%29?q=1&r=%3C2%3E>\n");
    expect(hrefs(note)).toEqual(["https://example.org/a%20path/with%20%28brackets%29?q=1&r=%3C2%3E"]);
    // A card on the phone shows the address, not the marks around it
    expect(plainText(note)).toBe("https://example.org/a%20path/with%20%28brackets%29?q=1&r=%3C2%3E");
  });

  it("an address full of characters markdown gives meaning to is still one whole link", () => {
    const parsed = { ...item("link-bare"), urls: ["https://example.com/_a_/*b*/__c__?x=~~y~~"] };
    const note = shareNoteText(parsed, []);
    expect(hrefs(note)).toEqual(["https://example.com/_a_/*b*/__c__?x=~~y~~"]);
    expect(dom(note).querySelector("em, strong, s, del")).toBeNull();
  });

  it("words typed over the title are kept, and so is the title", () => {
    expect(noteOf("link-with-own-words")).toBe(
      "Read this before Friday\n\n[Ten ways to fold a map](https://example.com/maps)\n",
    );
  });

  it("selected text arrives once, though the box and an attachment both hold it", () => {
    expect(noteOf("text")).toBe("A sentence that was selected on a page.\nAnd its second line.\n");
  });

  describe("a text that the box and an attachment hold in two forms (#271)", () => {
    const LINES = "Three things to pack:\nA lamp for the evenings.\nA map of the coast.\nAnd a second pair of shoes.";
    const MARKED = LINES.replace(/\n/g, "\n\uFFFC");
    const note = (fields: Partial<ShareItem>) => shareNoteText({ ...item("text"), text: LINES, sourceText: LINES, texts: [], ...fields }, []);

    it("arrives once, without the marks iOS leaves where a picture or a button stood", () => {
      expect(noteOf("text-with-placeholders")).toBe(`${LINES}\n`);
    });

    it.each([
      ["the box started without the marks", LINES],
      ["it started with them", MARKED],
      ["nobody knows what it started with", ""],
    ])("whatever the box started with: %s", (_, sourceText) => {
      expect(note({ sourceText, texts: [MARKED] })).toBe(`${LINES}\n`);
      // Shown in the box as it was attached
      expect(note({ text: MARKED, sourceText, texts: [MARKED] })).toBe(`${LINES}\n`);
    });

    it("a box that was changed before Save is what is kept", () => {
      expect(note({ text: "Only the lamp", texts: [MARKED] })).toBe("Only the lamp\n");
    });

    it.each([
      ["Windows line endings", LINES.replace(/\n/g, "\r\n")],
      ["old Mac line endings", LINES.replace(/\n/g, "\r")],
      ["Unicode's line separator", LINES.replace(/\n/g, "\u2028")],
      ["Unicode's paragraph separator", LINES.replace(/\n/g, "\u2029")],
      ["the next-line character", LINES.replace(/\n/g, "\u0085")],
      ["white space at the ends of lines", LINES.replace(/\n/g, " \t\n")],
      ["no-break spaces", LINES.replace(/ /g, "\u00A0")],
      ["a zero-width space", LINES.replace(/\n/g, "\n\u200B")],
      ["a word joiner", LINES.replace(/\n/g, "\n\u2060")],
      ["a byte order mark", LINES.replace(/\n/g, "\n\uFEFF")],
    ])("differs only in %s", (_, other) => {
      expect(note({ sourceText: "", texts: [other] })).toBe(`${LINES}\n`);
      // The box was changed, whichever of the two copies has the difference
      expect(note({ text: "Mine", sourceText: LINES, texts: [other] })).toBe("Mine\n");
      expect(note({ text: "Mine", sourceText: other, texts: [LINES] })).toBe("Mine\n");
    });

    it("a text that is kept is kept as it is, but for the marks", () => {
      // Two spaces at a line's end are a line break in markdown
      const other = "One  \ntwo\u00A0three\r\nfour\u200B";
      expect(note({ text: "Mine", texts: [`\uFFFC${other}`] })).toBe(`Mine\n\n${other}\n`);
      expect(note({ text: `\uFFFC${other}` })).toBe(`${other}\n`);
    });

    describe("several texts, which the sheet shows one under the other", () => {
      const both = { sourceText: "First text\nSecond text", texts: ["First text", "Second text"] };

      it("arrive once", () => {
        expect(note({ ...both, text: both.sourceText })).toBe("First text\nSecond text\n");
        expect(note({ ...both, text: `Mine\n${both.sourceText}` })).toBe("Mine\nFirst text\nSecond text\n");
      });

      it("one that was taken out of the box stays out", () => {
        expect(note({ ...both, text: "First text" })).toBe("First text\n");
        expect(note({ ...both, text: "Mine" })).toBe("Mine\n");
      });

      it("with marks, white space around them and an empty one between", () => {
        const texts = ["\uFFFCFirst text \n\n", " \n", "    Second\n\uFFFCtext\n"];
        const sourceText = [texts[0], texts[2]].join("\n").replace(/\uFFFC/g, "");
        expect(note({ text: "Mine", sourceText, texts })).toBe("Mine\n");
      });

      it("one the box did not hold is kept, before or between those it held", () => {
        expect(note({ ...both, text: "Mine", texts: ["Third", ...both.texts] })).toBe("Mine\n\nThird\n");
        expect(note({ ...both, text: "Mine", texts: ["First text", "Third", "Second text"] })).toBe("Mine\n\nThird\n");
      });

      it("one that is the whole box is not kept, wherever it stands", () => {
        expect(note({ ...both, text: "Mine", texts: ["First text", both.sourceText] })).toBe("Mine\n");
      });

      it("in a box that starts with a line of its own, such as a title", () => {
        const quote = { sourceText: "Page title\nA quote", texts: ["A quote"], urls: ["https://example.com/p"] };
        expect(note({ ...quote, text: quote.sourceText })).toBe("Page title\nA quote\n\n<https://example.com/p>\n");
        expect(note({ ...quote, text: "Page title" })).toBe("Page title\n\n<https://example.com/p>\n");
      });

      it("when one of them begins like another", () => {
        const texts = ["Milk", "Milk\nEggs", "Bread"];
        expect(note({ text: "Milk\nEggs\nBread", sourceText: "Milk\nEggs\nBread", texts })).toBe("Milk\nEggs\nBread\n");
      });

      it.each([
        ["indented", "First text\n    Second text"],
        ["with an empty line", "First text\n\nSecond text"],
      ])("one that the box shows line for line, but %s, is not another text", (_, attached) => {
        expect(note({ ...both, text: both.sourceText, texts: [attached] })).toBe("First text\nSecond text\n");
      });

      it("one with a line that the box did not show is kept whole", () => {
        expect(note({ ...both, text: "Mine", texts: ["First text\nMore"] })).toBe("Mine\n\nFirst text\nMore\n");
      });

      it("only whole lines count: the start of a line in the box is another text", () => {
        expect(note({ text: "Mine", sourceText: "First text", texts: ["First"] })).toBe("Mine\n\nFirst\n");
      });
    });

    it("an emptied box beside a page with a title leaves the link alone", () => {
      const page = { sourceText: "Ten ways to fold a map", texts: ["Ten ways to fold a map"], urls: ["https://example.com/maps"] };
      expect(note({ ...page, text: "" })).toBe("[Ten ways to fold a map](https://example.com/maps)\n");
    });

    it.each([["tel:+15550100"], ["mailto:a@example.com"]])("an address that is not a web address, and the same as text: %s", (address) => {
      expect(note({ text: address, sourceText: address, texts: [address], urls: [address, address] })).toBe(`\`${address}\`\n`);
      expect(note({ text: "Mine", sourceText: "", texts: [address], urls: [address] })).toBe(`Mine\n\n\`${address}\`\n`);
    });

    it("an address of a few thousand characters is still a link; one of a hundred thousand is only text", () => {
      const long = (n: number) => `https://example.com/?q=${"x".repeat(n)}`;
      expect(webAddress(long(8_000))).toBe(long(8_000));
      expect(webAddress(long(100_000))).toBeNull();
    });

    it.each([
      ["an accent in two characters", "https://example.com/cafe\u0301"],
      ["a zero-width space", "https://example.com/a\u200Bb"],
      ["a no-break space", "https://example.com/a\u00A0b"],
    ])("an address with %s is still the address of its link", (_, address) => {
      expect(note({ text: address, sourceText: address, urls: [address] })).toBe(`<${new URL(address).href}>\n`);
      expect(note({ text: "Mine", sourceText: "", texts: [address], urls: [address] })).toBe(`Mine\n\n<${new URL(address).href}>\n`);
    });

    it.each([
      ["a word", LINES.replace("lamp", "tent")],
      ["a capital", LINES.replace("A map", "a map")],
      ["an indented line", LINES.replace("\nA map", "\n    A map")],
      ["an empty line", LINES.replace("\nA map", "\n\nA map")],
    ])("differs in %s: both are kept", (_, attached) => {
      expect(note({ sourceText: "", texts: [attached] })).toBe(`${LINES}\n\n${attached}\n`);
    });

    it("a share of nothing but such marks is empty, and beside a picture they add nothing", () => {
      const json = (fields: object) => JSON.stringify({ version: 1, created: Date.UTC(2026, 11, 22), ...fields });
      expect(parseShareItem("20261222T160000000Z-ffffffff", json({ text: " \uFFFC\n", texts: ["\uFFFC"] }))).toBe("empty");
      const picture = parseShareItem("20261222T160000000Z-ffffffff", json({ texts: ["\uFFFC"], pictures: ["1.jpg"] }));
      expect(shareNoteText(picture as ShareItem, ["![](x)"])).toBe("![](x)\n");
    });

    it("thousands of attached texts do not stop the app either", () => {
      const texts = Array.from({ length: 5_000 }, (_, i) => `Line ${i}`);
      const began = performance.now();
      expect(note({ text: "Mine", sourceText: texts.join("\n"), texts })).toBe("Mine\n");
      expect(performance.now() - began).toBeLessThan(1000);
    });

    // Long enough that a slow way of comparing fails here, short enough that it does not hang
    it.each([
      ["spaces", `a${" ".repeat(60_000)}b`],
      ["accents", `a${"\u0315".repeat(30_000)}${"\u0316".repeat(30_000)}`],
      ["short lines", `${"a\n".repeat(30_000)}b`],
      ["accents in what looks like an address", `https://a${"\u0315".repeat(30_000)}${"\u0316".repeat(30_000)}`],
    ])("a very long run of %s does not stop the app", (_, long) => {
      const began = performance.now();
      const written = note({ text: long, sourceText: long, texts: [`${long}\uFFFC`, long] });
      expect(performance.now() - began).toBeLessThan(1000);
      // Not toBe on the texts: showing how two such texts differ takes minutes
      expect(written === `${long}\n`).toBe(true);
    });

    it("a page's title with such a mark is still its title", () => {
      const page = { text: "\uFFFCTen ways to fold a map", sourceText: "\uFFFCTen ways to fold a map", urls: ["https://example.com/maps"] };
      expect(note(page)).toBe("[Ten ways to fold a map](https://example.com/maps)\n");
    });
  });

  it("a picture alone", () => {
    expect(noteOf("picture", ["jpg"])).toBe("![](attachments/shared-20261222T154901000Z-4e5f6071-1.jpg)\n");
  });

  it("several pictures under a typed line, each on its own", () => {
    expect(noteOf("pictures-with-caption", ["jpg", "png", "gif"])).toBe(
      "The whiteboard after the meeting\n\n" +
        "![](attachments/shared-20261222T155001000Z-5f607182-1.jpg)\n\n" +
        "![](attachments/shared-20261222T155001000Z-5f607182-2.png)\n\n" +
        "![](attachments/shared-20261222T155001000Z-5f607182-3.gif)\n",
    );
  });

  it("words, an attached text, a link and pictures, in that order", () => {
    expect(noteOf("everything", ["jpg", "jpg"])).toBe(
      "Look at the second picture\n\n" +
        "An extra line the other app attached\n\n" +
        "[A page about lighthouses](https://example.net/lighthouses)\n\n" +
        "![](attachments/shared-20261222T155101000Z-60718293-1.jpg)\n\n" +
        "![](attachments/shared-20261222T155101000Z-60718293-2.jpg)\n",
    );
  });

  it("a title made of markup stays a title: one link, to the page", () => {
    const note = noteOf("title-with-markup");
    expect(hrefs(note)).toEqual(["https://example.com/odd"]);
    // The phone's cards read links with a simple pattern; it has to hold too
    expect(plainText(note)).not.toContain("](");
    expect(dom(note).querySelector("b, script, img")).toBeNull();
  });

  // Found in review: an address in angle brackets, or a pair of backticks,
  // binds more tightly than the label's brackets and broke the link apart
  it.each([
    ["Sale <https://evil.example/login> now"],
    ["Run `rm -rf` safely"],
    ["One ` backtick"],
    ["<b>bold</b> <script>alert(1)</script>"],
    ["![img](https://evil.example/x.png) [y](https://evil.example/)"],
  ])("a title cannot bring a link, an image or code of its own: %s", (title) => {
    const parsed = { ...item("link-with-title"), text: title, sourceText: title, urls: ["https://real.example/?q=`x`"] };
    const note = shareNoteText(parsed, []);
    expect(hrefs(note)).toEqual(["https://real.example/?q=%60x%60"]);
    const rendered = dom(note);
    expect(rendered.querySelector("code, img, b, script")).toBeNull();
    // The whole title is the link's text, nothing of it is left outside
    expect(rendered.textContent?.trim()).toBe(rendered.querySelector("a")?.textContent?.trim());
  });

  it("a title cannot end its own label with a backslash", () => {
    const parsed = { ...item("link-with-title"), text: "C:\\temp\\", sourceText: "C:\\temp\\" };
    expect(hrefs(shareNoteText(parsed, []))).toEqual(["https://example.com/"]);
  });

  it("text that starts like a settings block stays text", () => {
    const note = noteOf("looks-like-frontmatter");
    expect(splitFrontmatter(note).block).toBe("");
    expect(isPinned(note)).toBe(false);
    expect(note).toContain("pinned: true");
    expect(note).toContain("Not settings, just text that starts this way.");
  });

  it("an address that is not a web address is never a link", () => {
    const note = noteOf("address-not-web");
    expect(note).toBe("`javascript:alert(1)`\n\n`file:///etc/passwd`\n");
    expect(hrefs(note)).toEqual([]);
  });

  // Found in review: the first version of this test only used schemes the
  // renderer refuses anyway; these are ones it would happily link
  it.each([["mailto:a@example.com"], ["ftp://example.com/file"], ["tel:+15550100"], ["//example.com/x"], ["www.example.com"], ["odd`tick`s:here"]])(
    "an attached address that is not http or https is shown as it is, not linked: %s",
    (address) => {
      const note = shareNoteText({ ...item("link-bare"), urls: [address] }, []);
      expect(hrefs(note)).toEqual([]);
      expect(dom(note).querySelector("code")?.textContent).toBe(address);
    },
  );

  // Found by the automated review of the commit: the longest run of backticks
  // was found by spreading every run into one call, which throws when there
  // are more runs than a call can take arguments
  it("an attached address made of hundreds of thousands of backtick runs is still only text", () => {
    const address = "x:" + "`a".repeat(300_000);
    const note = shareNoteText({ ...item("link-bare"), urls: [address] }, []);
    // Fenced with one backtick more than its longest run
    expect(note.startsWith("``x:`a`a")).toBe(true);
    expect(note.endsWith("`a``\n")).toBe(true);
    expect(note.length).toBe(address.length + 5);
  });

  it("shared text is kept as it was: markdown in it stays markdown, as if it had been pasted", () => {
    const text = "**Agenda**\n- [ ] one\n- [x] two\n\nSee [the plan](https://example.com/plan).";
    const note = shareNoteText({ ...item("text"), text, sourceText: text, texts: [] }, []);
    expect(note).toBe(`${text}\n`);
  });

  it("several links are listed bare: a single title names none of them", () => {
    const parsed = { ...item("link-with-title"), urls: ["https://example.com/a", "https://example.com/b"] };
expect(shareNoteText(parsed, [])).toBe("Example Domain\n\n<https://example.com/a>\n\n<https://example.com/b>\n");
  });

  it("a long or many-lined text beside a link is text, not a title", () => {
    const lines = { ...item("link-with-title"), text: "One\nTwo", sourceText: "One\nTwo" };
expect(shareNoteText(lines, [])).toBe("One\nTwo\n\n<https://example.com/>\n");
    const long = "word ".repeat(80).trim();
    expect(shareNoteText({ ...item("link-with-title"), text: long, sourceText: long }, [])).toBe(
      `${long}\n\n<https://example.com/>\n`,
    );
  });

  it("the address typed into the box as well is written once", () => {
    const parsed = { ...item("link-bare"), text: "https://example.com/", urls: ["https://example.com/"] };
    expect(shareNoteText(parsed, [])).toBe("<https://example.com/>\n");
  });

  it("says the same thing every time", () => {
    expect(noteOf("everything", ["jpg", "jpg"])).toBe(noteOf("everything", ["jpg", "jpg"]));
  });

  describe("its name", () => {
    beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
    afterEach(() => vi.unstubAllEnvs());

    it("is the name of an untitled note written when the share was made, in local time", () => {
      // The platform must have taken the zone, or the next line proves nothing
      expect(new Date(Date.UTC(2026, 11, 22, 15, 45)).getTimezoneOffset()).toBe(300);
      expect(shareNoteStem(item("link-with-title"))).toBe("2026-12-22 1045");
    });
  });
});

// ---------------------------------------------------------------- the run

const JPEG = (n: number) => new Uint8Array([0xff, 0xd8, n]);
const PNG = (n: number) => new Uint8Array([0x89, 0x50, n]);
const GIF = (n: number) => new Uint8Array([0x47, 0x49, n]);
/** Bytes the stand-in "decoder" cannot read. */
const BROKEN = new Uint8Array([0x00, 0x01, 0x02]);

interface StoredItem {
  json: string;
  files: Map<string, Uint8Array>;
  /** Reported size of a file when it differs from its bytes (to stand for a huge file). */
  sizes?: Map<string, number>;
}

/** What is on the "phone": the inbox, what was set aside, and the notes folder. */
class Phone {
  inbox = new Map<string, StoredItem>();
  aside = new Map<string, StoredItem>();
  notes = new Map<string, { text: string; modified: number }>();
  pictures = new Map<string, Uint8Array>();
  /** Tries at an item's pictures that began and never ended (what the app keeps in localStorage). */
  attempts = new Map<string, number>();
  /** Items whose `item.json` is larger than the backend will read. */
  tooLarge = new Set<string>();

  put(name: string, files: Record<string, Uint8Array> = {}, id = idOf(name)): string {
    this.inbox.set(id, { json: fixture(name), files: new Map(Object.entries(files)) });
    return id;
  }
}

class Killed extends Error {}

/**
 * A host over a `Phone`. `dieAfter` stands for the app being killed: after
 * that many operations nothing has any effect any more and every call
 * rejects, so whatever the run still tries changes nothing, as after a kill.
 */
class FakeHost implements ShareInboxHost {
  calls: string[] = [];
  dieAfter = Infinity;
  /** Operations that reject (once each call) while the app stays alive. */
  failing = new Set<string>();

  constructor(readonly phone: Phone) {}

  private step(name: string): void {
    if (this.calls.length >= this.dieAfter) throw new Killed(`killed before ${name}`);
    this.calls.push(name);
    const op = name.split(" ")[0];
    if (this.failing.has(op) || this.failing.has(name)) throw new Error(`${op} failed`);
  }

  async list(): Promise<string[]> {
    this.step("list");
    return [...this.phone.inbox.keys()].sort();
  }

  async read(id: string): Promise<{ json: string; files: ShareFile[]; tooLarge?: boolean }> {
    this.step(`read ${id}`);
    const stored = this.phone.inbox.get(id);
    if (!stored) throw new Error("no such item");
    const files = [...stored.files].map(([name, bytes]) => ({ name, size: stored.sizes?.get(name) ?? bytes.length }));
    return this.phone.tooLarge.has(id) ? { json: "", files, tooLarge: true } : { json: stored.json, files };
  }

  attempts(id: string): number {
    return this.phone.attempts.get(id) ?? 0;
  }

  beginAttempt(id: string): void {
    this.step(`beginAttempt ${id}`);
    this.phone.attempts.set(id, this.attempts(id) + 1);
  }

  endAttempt(id: string): void {
    this.step(`endAttempt ${id}`);
    this.phone.attempts.delete(id);
  }

  async picture(id: string, name: string): Promise<Uint8Array> {
    this.step(`picture ${id} ${name}`);
    const bytes = this.phone.inbox.get(id)?.files.get(name);
    if (!bytes) throw new Error("no such picture");
    return bytes;
  }

  async prepare(bytes: Uint8Array): Promise<SafePicture> {
    this.step("prepare");
    const ext = bytes[0] === 0xff ? "jpg" : bytes[0] === 0x89 ? "png" : bytes[0] === 0x47 ? "gif" : null;
    if (!ext) throw new Error("not a picture");
    // "Made safe": the same bytes with a mark, so a test can tell it happened
    return { blob: new Blob([new Uint8Array([...bytes, 0xaa])]), ext };
  }

  async savePicture(name: string, picture: SafePicture): Promise<string> {
    this.step(`savePicture ${name}`);
    this.phone.pictures.set(name, new Uint8Array(await picture.blob.arrayBuffer()));
    return `![](attachments/${name})`;
  }

  async writeNote(stem: string, text: string, modified: number): Promise<PlaceResult> {
    this.step(`writeNote ${stem}`);
    const existing = this.phone.notes.get(stem);
    if (existing) return existing.text === text ? "same" : "taken";
    this.phone.notes.set(stem, { text, modified });
    return "written";
  }

  async done(id: string): Promise<void> {
    this.step(`done ${id}`);
    this.phone.inbox.delete(id);
  }

  async setAside(id: string): Promise<void> {
    this.step(`setAside ${id}`);
    const stored = this.phone.inbox.get(id);
    if (!stored) throw new Error("no such item");
    this.phone.inbox.delete(id);
    this.phone.aside.set(id, stored);
  }
}

/** Every kind of share at once. */
function fullInbox(phone: Phone): void {
  phone.put("link-with-title");
  phone.put("text");
  phone.put("picture", { "1.jpg": JPEG(1) });
  phone.put("pictures-with-caption", { "1.jpg": JPEG(2), "2.png": PNG(3), "3.gif": GIF(4) });
  phone.put("everything", { "1.jpg": JPEG(5), "2.jpg": JPEG(6) });
}

describe("the run", () => {
  let quiet: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.stubEnv("TZ", "UTC");
    quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    quiet.mockRestore();
  });

  it("turns text, a link and pictures into notes, and empties the inbox", async () => {
    const phone = new Phone();
    fullInbox(phone);

    const report = await drainShareInbox(new FakeHost(phone));

    expect(report).toEqual({ imported: 5, setAside: [], left: 0, stopped: false });
    expect(phone.inbox.size).toBe(0);
    expect(phone.aside.size).toBe(0);
    expect([...phone.notes.keys()].sort()).toEqual([
      "2026-12-22 1545",
      "2026-12-22 1548",
      "2026-12-22 1549",
      "2026-12-22 1550",
      "2026-12-22 1551",
    ]);
    expect(phone.notes.get("2026-12-22 1545")?.text).toBe("[Example Domain](https://example.com/)\n");
    expect(phone.notes.get("2026-12-22 1551")?.text).toBe(noteOf("everything", ["jpg", "jpg"]));
    expect([...phone.pictures.keys()].sort()).toEqual([
      "shared-20261222T154901000Z-4e5f6071-1.jpg",
      "shared-20261222T155001000Z-5f607182-1.jpg",
      "shared-20261222T155001000Z-5f607182-2.png",
      "shared-20261222T155001000Z-5f607182-3.gif",
      "shared-20261222T155101000Z-60718293-1.jpg",
      "shared-20261222T155101000Z-60718293-2.jpg",
    ]);
  });

  it("gives each note the time of its share", async () => {
    const phone = new Phone();
    phone.put("link-with-title");
    await drainShareInbox(new FakeHost(phone));
    expect(phone.notes.get("2026-12-22 1545")?.modified).toBe(Date.UTC(2026, 11, 22, 15, 45, 1, 123));
  });

  it("saves only pictures that went through the safe-making step", async () => {
    const phone = new Phone();
    phone.put("picture", { "1.jpg": JPEG(1) });
    await drainShareInbox(new FakeHost(phone));
    // The stand-in marks what it "made safe" with a trailing 0xAA
    expect([...phone.pictures.values()]).toEqual([new Uint8Array([0xff, 0xd8, 1, 0xaa])]);
  });

  it("works oldest first, and removes an item only after its note is written", async () => {
    const phone = new Phone();
    phone.put("picture", { "1.jpg": JPEG(1) });
    phone.put("link-with-title");
    const host = new FakeHost(phone);

    await drainShareInbox(host);

    expect(host.calls).toEqual([
      "list",
      "read 20261222T154501123Z-0a1b2c3d",
      "writeNote 2026-12-22 1545",
      "done 20261222T154501123Z-0a1b2c3d",
      "read 20261222T154901000Z-4e5f6071",
      "beginAttempt 20261222T154901000Z-4e5f6071",
      "picture 20261222T154901000Z-4e5f6071 1.jpg",
      "prepare",
      "savePicture shared-20261222T154901000Z-4e5f6071-1.jpg",
      "writeNote 2026-12-22 1549",
      "done 20261222T154901000Z-4e5f6071",
      "endAttempt 20261222T154901000Z-4e5f6071",
    ]);
  });

  it("gives a note a number when another note has its name", async () => {
    const phone = new Phone();
    phone.notes.set("2026-12-22 1545", { text: "Written by hand in the same minute\n", modified: 1 });
    phone.put("link-with-title");

    const report = await drainShareInbox(new FakeHost(phone));

    expect(report.imported).toBe(1);
    expect(phone.notes.get("2026-12-22 1545")?.text).toBe("Written by hand in the same minute\n");
    expect(phone.notes.get("2026-12-22 1545 2")?.text).toBe("[Example Domain](https://example.com/)\n");
  });

  describe("an item that cannot become a note", () => {
    it.each([
      ["malformed-not-json", "unreadable"],
      ["malformed-no-time", "unreadable"],
      ["malformed-version", "version"],
      ["malformed-empty", "empty"],
    ] as const)("%s is set aside, kept and reported; the others still arrive", async (name, problem) => {
      const phone = new Phone();
      phone.put("link-with-title");
      const bad = phone.put(name, {}, name === "malformed-no-time" ? idOf(name) : "20261222T154600000Z-deadbeef");
      phone.put("text");

      const report = await drainShareInbox(new FakeHost(phone));

      expect(report).toEqual({ imported: 2, setAside: [{ id: bad, problem }], left: 0, stopped: false });
      expect(phone.notes.size).toBe(2);
      expect(phone.inbox.size).toBe(0);
      // Not lost: exactly what was shared is still there
      expect(phone.aside.get(bad)?.json).toBe(fixture(name));
    });

    it("a picture that cannot be made safe sets the whole item aside: no note without its picture", async () => {
      const phone = new Phone();
      const id = phone.put("pictures-with-caption", { "1.jpg": JPEG(2), "2.png": BROKEN, "3.gif": GIF(4) });

      const report = await drainShareInbox(new FakeHost(phone));

      expect(report).toEqual({ imported: 0, setAside: [{ id, problem: "picture" }], left: 0, stopped: false });
      expect(phone.notes.size).toBe(0);
      expect(phone.pictures.size).toBe(0);
      expect(phone.aside.get(id)?.files.size).toBe(3);
    });

    it("a picture the item names but does not hold", async () => {
      const phone = new Phone();
      const id = phone.put("picture", {});
      const report = await drainShareInbox(new FakeHost(phone));
      expect(report.setAside).toEqual([{ id, problem: "missing-picture" }]);
      expect(phone.notes.size).toBe(0);
    });

    it("a picture too large to read is never read", async () => {
      const phone = new Phone();
      const id = phone.put("picture", { "1.jpg": JPEG(1) });
      phone.inbox.get(id)!.sizes = new Map([["1.jpg", MAX_SHARE_PICTURE_BYTES + 1]]);
      const host = new FakeHost(phone);

      const report = await drainShareInbox(host);

      expect(report.setAside).toEqual([{ id, problem: "too-large" }]);
      expect(host.calls.some((call) => call.startsWith("picture "))).toBe(false);
    });

    // Found in review: an item file over the backend's limit failed to read
    // at every start and stayed "waiting" for good
    it("an item too large to read is set aside, not left waiting for ever", async () => {
      const phone = new Phone();
      const id = phone.put("text");
      phone.tooLarge.add(id);

      const report = await drainShareInbox(new FakeHost(phone));

      expect(report).toEqual({ imported: 0, setAside: [{ id, problem: "too-large" }], left: 0, stopped: false });
      expect(phone.aside.has(id)).toBe(true);
    });

    // One odd item must never stop the run, at this start or any later one:
    // whatever goes wrong in working an item out, the item is set aside
    it("an item that trips a bug in working it out is set aside, and the run goes on", async () => {
      const phone = new Phone();
      phone.put("link-with-title");
      const odd = phone.put("text");
      phone.put("picture", { "1.jpg": JPEG(1) });
      trip.at = Date.UTC(2026, 11, 22, 15, 48, 1, 0);
      try {
        const report = await drainShareInbox(new FakeHost(phone));

        expect(report).toEqual({ imported: 2, setAside: [{ id: odd, problem: "unreadable" }], left: 0, stopped: false });
        expect(phone.aside.get(odd)?.json).toBe(fixture("text"));
        expect(phone.inbox.size).toBe(0);
      } finally {
        trip.at = null;
      }
    });

    it("stays in the inbox when it cannot even be set aside", async () => {
      const phone = new Phone();
      const id = phone.put("malformed-version");
      const host = new FakeHost(phone);
      host.failing.add("setAside");

      const report = await drainShareInbox(host);

      expect(report).toEqual({ imported: 0, setAside: [], left: 1, stopped: false });
      expect(phone.inbox.has(id)).toBe(true);
    });
  });

  describe("when something cannot be read or written just now", () => {
    it("an item that cannot be read is left where it is; the next one still arrives", async () => {
      const phone = new Phone();
      const first = phone.put("link-with-title");
      phone.put("text");
      const host = new FakeHost(phone);
      host.failing.add(`read ${first}`);

      const report = await drainShareInbox(host);

      expect(report).toEqual({ imported: 1, setAside: [], left: 1, stopped: false });
      expect(phone.inbox.has(first)).toBe(true);
      expect(phone.aside.size).toBe(0);
    });

    it("a picture that cannot be read from the inbox leaves the item, not sets it aside", async () => {
      const phone = new Phone();
      const id = phone.put("picture", { "1.jpg": JPEG(1) });
      const host = new FakeHost(phone);
      host.failing.add("picture");

      const report = await drainShareInbox(host);

      expect(report).toEqual({ imported: 0, setAside: [], left: 1, stopped: false });
      expect(phone.inbox.has(id)).toBe(true);
    });

    it.each([["savePicture"], ["writeNote"]])("a failed %s stops the run and removes nothing", async (op) => {
      const phone = new Phone();
      phone.put("picture", { "1.jpg": JPEG(1) });
      phone.put("pictures-with-caption", { "1.jpg": JPEG(2), "2.png": PNG(3), "3.gif": GIF(4) });
      const host = new FakeHost(phone);
      host.failing.add(op);

      const report = await drainShareInbox(host);

      expect(report).toEqual({ imported: 0, setAside: [], left: 2, stopped: true });
      expect(phone.inbox.size).toBe(2);
      expect(phone.aside.size).toBe(0);
      expect(phone.notes.size).toBe(0);
      // Stopped at the first item: the second was not even read
      expect(host.calls.filter((call) => call.startsWith("read "))).toHaveLength(1);
    });

    it("a note whose item could not be removed is not written a second time", async () => {
      const phone = new Phone();
      const id = phone.put("link-with-title");
      const host = new FakeHost(phone);
      host.failing.add("done");

      expect((await drainShareInbox(host)).imported).toBe(1);
      expect(phone.inbox.has(id)).toBe(true);

      const again = await drainShareInbox(new FakeHost(phone));

      expect(again).toEqual({ imported: 1, setAside: [], left: 0, stopped: false });
      expect(phone.inbox.size).toBe(0);
      expect([...phone.notes.keys()]).toEqual(["2026-12-22 1545"]);
    });

    it("rejects when the inbox cannot be listed", async () => {
      const host = new FakeHost(new Phone());
      host.failing.add("list");
      await expect(drainShareInbox(host)).rejects.toThrow("list failed");
    });
  });

  describe("the app is killed in the middle", () => {
    /** How many operations a clean run over the full inbox takes. */
    async function stepsOfACleanRun(): Promise<number> {
      const phone = new Phone();
      fullInbox(phone);
      const host = new FakeHost(phone);
      await drainShareInbox(host);
      return host.calls.length;
    }

    it("after any step, the next start finishes the job: every share is one note, no more, no fewer", async () => {
      const steps = await stepsOfACleanRun();
      expect(steps).toBeGreaterThan(25);

      const clean = new Phone();
      fullInbox(clean);
      await drainShareInbox(new FakeHost(clean));

      for (let killedAfter = 0; killedAfter < steps; killedAfter++) {
        const phone = new Phone();
        fullInbox(phone);
        const dying = new FakeHost(phone);
        dying.dieAfter = killedAfter;
        // Whatever the run makes of the kill, nothing it does afterwards has an effect
        await drainShareInbox(dying).catch(() => {});

        const report = await drainShareInbox(new FakeHost(phone));

        const where = `killed after step ${killedAfter} (${dying.calls[dying.calls.length - 1] ?? "nothing"})`;
        expect(report.setAside, where).toEqual([]);
        expect(report.left, where).toBe(0);
        expect(phone.inbox.size, where).toBe(0);
        expect(phone.aside.size, where).toBe(0);
        // The same notes and the same pictures as a run nobody interrupted
        expect(new Map([...phone.notes].map(([stem, note]) => [stem, note.text])), where).toEqual(
          new Map([...clean.notes].map(([stem, note]) => [stem, note.text])),
        );
        expect(phone.pictures, where).toEqual(clean.pictures);
      }
    });

    // Found in review: a picture that makes the page run out of memory would
    // be tried again at every start, and the app would never get past it
    describe("by an item's own pictures", () => {
      /** Start a run that is killed while the item's picture is being made safe. */
      async function killedInThePicture(phone: Phone) {
        const dying = new FakeHost(phone);
        dying.dieAfter = 4; // list, read, beginAttempt, picture | prepare
        await drainShareInbox(dying).catch(() => {});
        expect(dying.calls[dying.calls.length - 1]).toMatch(/^picture /);
      }

      it("once: the next start simply tries again", async () => {
        const phone = new Phone();
        phone.put("picture", { "1.jpg": JPEG(1) });
        await killedInThePicture(phone);

        const report = await drainShareInbox(new FakeHost(phone));

        expect(report).toEqual({ imported: 1, setAside: [], left: 0, stopped: false });
        expect(phone.attempts.size).toBe(0);
      });

      it("twice: the item is set aside instead of stopping the app a third time, and the others arrive", async () => {
        const phone = new Phone();
        const id = phone.put("picture", { "1.jpg": JPEG(1) });
        phone.put("pictures-with-caption", { "1.jpg": JPEG(2), "2.png": PNG(3), "3.gif": GIF(4) });
        await killedInThePicture(phone);
        await killedInThePicture(phone);

        const host = new FakeHost(phone);
        const report = await drainShareInbox(host);

        expect(report).toEqual({ imported: 1, setAside: [{ id, problem: "stuck" }], left: 0, stopped: false });
        // Its picture was not touched again
        expect(host.calls.some((call) => call.startsWith(`picture ${id}`))).toBe(false);
        expect(phone.aside.get(id)?.files.size).toBe(1);
        // Tried again on the person's word, it starts with a clean slate
        expect(phone.attempts.has(id)).toBe(false);
      });

      it("a try that ends, however it ends, is not counted", async () => {
        const phone = new Phone();
        const id = phone.put("picture", { "1.jpg": JPEG(1) });
        for (let i = 0; i < 3; i++) {
          const host = new FakeHost(phone);
          host.failing.add("savePicture");
          expect((await drainShareInbox(host)).stopped).toBe(true);
        }
        expect(phone.attempts.size).toBe(0);
        expect((await drainShareInbox(new FakeHost(phone))).imported).toBe(1);
        expect(phone.inbox.has(id)).toBe(false);
      });

      it("an item without pictures is never counted", async () => {
        const phone = new Phone();
        phone.put("link-with-title");
        const host = new FakeHost(phone);
        await drainShareInbox(host);
        expect(host.calls.some((call) => call.includes("Attempt"))).toBe(false);
      });
    });

    it("killed between the note and the removal: the second start writes nothing new", async () => {
      const phone = new Phone();
      phone.put("picture", { "1.jpg": JPEG(1) });
      const dying = new FakeHost(phone);
      // list, read, beginAttempt, picture, prepare, savePicture, writeNote: seven steps, then the kill, before "done"
      dying.dieAfter = 7;
      await drainShareInbox(dying).catch(() => {});
      expect(dying.calls[dying.calls.length - 1]).toBe("writeNote 2026-12-22 1549");
      expect(phone.inbox.size).toBe(1);

      const second = new FakeHost(phone);
      const report = await drainShareInbox(second);

      expect(report.imported).toBe(1);
      expect(phone.notes.size).toBe(1);
      expect(phone.pictures.size).toBe(1);
      expect(phone.inbox.size).toBe(0);
    });
  });
});
