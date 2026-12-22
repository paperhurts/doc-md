/**
 * The Keep import run (#74): reading an export folder, copying attachments,
 * writing notes, and the report. Runs against an in-memory export (the
 * synthetic fixtures) and an in-memory vault.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  runImport,
  scanExport,
  type KeepImportHost,
  type KeepReport,
  type PlaceResult,
  type SourceFile,
} from "./keepImportRun";
import { splitFrontmatter } from "./frontmatter";
import { buildCard, compareCards } from "./noteCards";
import { syncPass } from "../sync/engine";
import { FakeGitHub } from "../sync/fakeGitHub";
import { sameBytes, utf8 } from "../sync/gitBlob";
import { MemoryVault } from "../sync/testHost";
import type { SyncConfig } from "../sync/types";

const RAW = import.meta.glob("./__fixtures__/keep-takeout/Keep/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const bytes = (...values: number[]) => new Uint8Array(values);

/** The synthetic export as a folder: every note's JSON plus the files Takeout puts beside them. */
function exportFolder(): Map<string, string | Uint8Array> {
  const folder = new Map<string, string | Uint8Array>();
  for (const [path, text] of Object.entries(RAW)) folder.set(path.split("/").pop() as string, text);
  folder.set("Dinner plans.html", "<html></html>");
  folder.set("Labels.txt", "Home\nShopping\n");
  folder.set("1890a1b2c3d.aa11bb22cc33.jpg", bytes(0xff, 0xd8, 1));
  folder.set("1890a1b2c3e.dd44ee55ff66.png", bytes(0x89, 0x50, 2));
  folder.set("1890a1b2c3f.0a1b2c3d4e5f.3gp", bytes(0, 0, 0, 20, 3));
  // On disk as .jpg although the note's JSON says .jpeg
  folder.set("1890b2c3d4e.112233445566.jpg", bytes(0xff, 0xd8, 4));
  return folder;
}

/** An export folder and a vault, both in memory, behaving like the Rust host. */
class TestHost implements KeepImportHost {
  vault = new MemoryVault(new FakeGitHub());
  /** Export file names whose copy fails. */
  failCopy = new Set<string>();
  /** Decides which note writes fail. */
  failWrite: (path: string) => boolean = () => false;
  reads: string[] = [];

  constructor(public source = exportFolder()) {}

  /** Entries of the folder the backend would not list (links, unreadable names). */
  leftOut = 0;

  async list(): Promise<{ files: SourceFile[]; leftOut: number }> {
    const files = [...this.source].map(([name, content]) => ({
      name,
      size: typeof content === "string" ? utf8(content).length : content.length,
    }));
    return { files, leftOut: this.leftOut };
  }

  async readNote(name: string): Promise<string> {
    this.reads.push(name);
    const content = this.source.get(name);
    if (typeof content !== "string") throw new Error(`Read error: ${name}`);
    return content;
  }

  private place(path: string, content: Uint8Array, modified: number | null): PlaceResult {
    const existing = this.vault.files.get(path);
    if (existing) return sameBytes(existing.bytes, content) ? "same" : "taken";
    this.vault.write(path, content, modified ?? this.vault.time);
    return "written";
  }

  async copyAttachment(name: string, dest: string, modified: number | null): Promise<PlaceResult> {
    const content = this.source.get(name);
    if (content === undefined || this.failCopy.has(name)) throw new Error("Copy error: disk is full");
    return this.place(dest, typeof content === "string" ? utf8(content) : content, modified);
  }

  async writeNote(path: string, text: string, modified: number | null): Promise<PlaceResult> {
    if (this.failWrite(path)) throw new Error("Write error: disk is full");
    return this.place(path, utf8(text), modified);
  }

  body(path: string): string {
    const text = this.vault.text(path);
    if (text === null) throw new Error(`${path} is not in the vault`);
    return splitFrontmatter(text).body;
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(
      this.vault.paths().map((path) => [path, `${this.vault.modified(path)}:${this.vault.files.get(path)?.bytes.join(",")}`]),
    );
  }
}

async function importAll(host: TestHost, options: Parameters<typeof runImport>[2] = {}): Promise<KeepReport> {
  return runImport(host, await scanExport(host), options);
}

const accountedFor = (r: KeepReport) =>
  r.imported + r.alreadyThere + r.trashed + r.empty + r.failures.length + r.remaining;

beforeEach(() => {
  // Untitled notes are named in local time
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("scanExport", () => {
  it("reads every .json and counts what it found, without writing anything", async () => {
    const host = new TestHost();
    const scan = await scanExport(host);

    expect(scan.read).toBe(31);
    expect(scan.notes).toHaveLength(27);
    expect(scan.trashed).toBe(1);
    expect(scan.empty).toBe(1);
    expect(scan.failures).toEqual([
      { file: "Broken.json", problem: "not valid JSON" },
      { file: "Not a note.json", problem: "not a Keep note" },
    ]);
    expect(scan.attachments).toBe(5);
    expect(scan.missingAttachments).toBe(1);
    expect(host.vault.paths()).toEqual([]);
  });

  it("leaves Takeout's other files alone", async () => {
    const host = new TestHost();
    await scanExport(host);
    expect(host.reads.some((name) => !name.endsWith(".json"))).toBe(false);
    expect(host.reads).toHaveLength(31);
  });

  it("puts the notes oldest first", async () => {
    const scan = await scanExport(new TestHost());
    const created = scan.notes.map((n) => n.note.created);
    expect(created).toEqual([...created].sort((a, b) => a - b));
    expect(scan.notes[0].file).toBe("No edit time.json");
  });

  it("reports a file that cannot be read, by name only", async () => {
    const host = new TestHost(new Map([["Locked.json", bytes(1, 2, 3)]]));
    const scan = await scanExport(host);
    expect(scan.failures).toEqual([{ file: "Locked.json", problem: "could not be read" }]);
    expect(scan.notes).toEqual([]);
  });

  it("takes .JSON for .json", async () => {
    const host = new TestHost(new Map([["Shouty.JSON", '{"title": "Shouty", "textContent": "x"}']]));
    expect((await scanExport(host)).notes).toHaveLength(1);
  });

  it("ignores the ._ twins macOS writes beside files on some disks", async () => {
    const host = new TestHost(
      new Map<string, string | Uint8Array>([
        ["Note.json", '{"title": "Note", "textContent": "x"}'],
        ["._Note.json", bytes(0, 5, 22, 7)],
      ]),
    );
    const scan = await scanExport(host);
    expect(scan).toMatchObject({ read: 1, failures: [] });
    expect(host.reads).toEqual(["Note.json"]);
  });

  it("passes on how many entries of the folder the backend left out", async () => {
    const host = new TestHost();
    host.leftOut = 3;
    const scan = await scanExport(host);
    expect(scan.leftOut).toBe(3);
    expect((await runImport(host, scan)).leftOut).toBe(3);
  });

  it("says how far it is", async () => {
    const seen: [number, number][] = [];
    await scanExport(new TestHost(), (done, total) => seen.push([done, total]));
    expect(seen[0]).toEqual([1, 31]);
    expect(seen[seen.length - 1]).toEqual([31, 31]);
  });
});

describe("runImport", () => {
  it("imports the whole export and reports it", async () => {
    const host = new TestHost();
    const report = await importAll(host);

    expect(report).toEqual({
      read: 31,
      imported: 27,
      alreadyThere: 0,
      trashed: 1,
      empty: 1,
      images: 3,
      otherFiles: 1,
      failures: [
        { file: "Broken.json", problem: "not valid JSON" },
        { file: "Not a note.json", problem: "not a Keep note" },
      ],
      warnings: [
        { file: "Lost picture.json", problem: "attachment missing from the export: 1890c3d4e5f.778899aabbcc.png" },
      ],
      leftOut: 0,
      stopped: null,
      remaining: 0,
    });
    expect(accountedFor(report)).toBe(report.read);
  });

  it("skips a note with nothing in it, and imports one that has only a title", async () => {
    const host = new TestHost();
    const report = await importAll(host);
    const paths = host.vault.paths();

    // The fixture "2020-11-02T08_00_00…": no title, no text, no list, no attachment, no link
    expect(report.empty).toBe(1);
    expect(paths.some((p) => p.startsWith("keep/2020-11-02"))).toBe(false);
    expect(report.failures.map((f) => f.file)).not.toContain("2020-11-02T08_00_00.000-05_00.json");
    // A title is something: that note arrives, with an empty body
    expect(paths).toContain("keep/Remember the milk.md");
    expect(host.body("keep/Remember the milk.md")).toBe("");
  });

  it("counts an empty note in Keep's trash as trashed, not as empty", async () => {
    const host = new TestHost(new Map([["Gone.json", '{"title": "", "textContent": "", "isTrashed": true}']]));
    const scan = await scanExport(host);
    expect(scan).toMatchObject({ read: 1, trashed: 1, empty: 0, notes: [] });
  });

  it("writes notes to keep/ and attachments to attachments/keep/, and nothing anywhere else", async () => {
    const host = new TestHost();
    await importAll(host);
    const paths = host.vault.paths();

    expect(paths.filter((p) => p.startsWith("keep/"))).toHaveLength(27);
    expect(paths.filter((p) => p.startsWith("attachments/keep/"))).toEqual([
      "attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg",
      "attachments/keep/1890a1b2c3e.dd44ee55ff66.png",
      "attachments/keep/1890a1b2c3f.0a1b2c3d4e5f.3gp",
      "attachments/keep/1890b2c3d4e.112233445566.jpg",
    ]);
    expect(paths).toHaveLength(31);
    expect(paths).toContain("keep/Dinner plans.md");
    expect(paths).toContain("keep/🎉 Fête d'été — 夏祭り.md");
    expect(paths).toContain("keep/Q3 plan ideas draft v2 notes.md");
    expect(paths).toContain("keep/CON_.md");
    expect(paths).toContain("keep/Ends with dots.md");
    // The note from Keep's trash is nowhere
    expect(paths.some((p) => p.includes("Deleted"))).toBe(false);
    expect(host.body("keep/Dinner plans.md")).toBe(
      "Friday: pasta\nSaturday: leftovers\nSunday: try the new ramen place\n",
    );
  });

  it("gives every file the time the note was last edited in Keep", async () => {
    const host = new TestHost();
    await importAll(host);

    expect(host.vault.modified("keep/Dinner plans.md")).toBe(Date.parse("2023-05-20T09:15:30Z"));
    expect(host.vault.modified("keep/Groceries.md")).toBe(Date.parse("2024-02-11T17:45:10Z"));
    // No edit time in Keep: the created time
    expect(host.vault.modified("keep/No edit time.md")).toBe(Date.parse("2018-01-15T12:00:00Z"));
    // Attachments carry their note's time
    expect(host.vault.modified("attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg")).toBe(
      Date.parse("2023-08-19T19:05:00Z"),
    );
    // Nothing was stamped with the time of the import
    expect(host.vault.paths().every((p) => host.vault.modified(p) !== host.vault.time)).toBe(true);
  });

  it("numbers notes that share a title, the older one first", async () => {
    const host = new TestHost();
    await importAll(host);
    expect(host.body("keep/Ideas.md")).toBe("Window box herbs\n");
    expect(host.body("keep/Ideas 2.md")).toBe("A shelf above the door\n");
  });

  it("numbers untitled notes made in the same minute", async () => {
    const host = new TestHost();
    await importAll(host);
    expect(host.body("keep/2021-03-04 2222.md")).toBe("Call the plumber about the kitchen tap\n");
    expect(host.body("keep/2021-03-04 2222 2.md")).toBe("Tap washers are 12 mm\n");
  });

  it("embeds a picture whose file has another extension than the note says", async () => {
    const host = new TestHost();
    await importAll(host);
    expect(host.body("keep/Scanned ticket.md")).toBe("![](attachments/keep/1890b2c3d4e.112233445566.jpg)\n");
  });

  it("imports a note whose picture is missing, and says so", async () => {
    const host = new TestHost();
    const report = await importAll(host);
    expect(host.body("keep/Lost picture.md")).toBe("The picture for this note is not in the export\n");
    expect(report.warnings).toHaveLength(1);
  });

  it("never overwrites a note that is already there", async () => {
    const host = new TestHost();
    host.vault.write("keep/Groceries.md", "my own groceries note\n", 1000);

    const report = await importAll(host);

    expect(host.vault.text("keep/Groceries.md")).toBe("my own groceries note\n");
    expect(host.vault.modified("keep/Groceries.md")).toBe(1000);
    expect(host.body("keep/Groceries 2.md")).toContain("- [ ] Milk");
    expect(report.imported).toBe(27);
    expect(report.alreadyThere).toBe(0);
  });

  it("never overwrites an attachment that is already there, and points the note at its own copy", async () => {
    const host = new TestHost();
    host.vault.write("attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg", bytes(9, 9, 9), 1000);

    const report = await importAll(host);

    expect(host.vault.files.get("attachments/keep/1890a1b2c3d.aa11bb22cc33.jpg")?.bytes).toEqual(bytes(9, 9, 9));
    expect(host.vault.files.get("attachments/keep/1890a1b2c3d.aa11bb22cc33 2.jpg")?.bytes).toEqual(
      bytes(0xff, 0xd8, 1),
    );
    expect(host.body("keep/Trip photo.md")).toContain("![](attachments/keep/1890a1b2c3d.aa11bb22cc33%202.jpg)");
    expect(report.images).toBe(3);
  });

  it("a second run imports nothing and changes nothing", async () => {
    const host = new TestHost();
    await importAll(host);
    const before = host.snapshot();

    const again = await importAll(host);

    expect(again).toMatchObject({ imported: 0, alreadyThere: 27, images: 0, otherFiles: 0, trashed: 1, empty: 1 });
    expect(accountedFor(again)).toBe(again.read);
    expect(host.snapshot()).toEqual(before);
  });

  it("leaves a note edited since the import alone and brings Keep's version in beside it, once", async () => {
    const host = new TestHost();
    await importAll(host);
    host.vault.write("keep/Dinner plans.md", "edited on the phone\n", 5000);

    const second = await importAll(host);
    expect(host.vault.text("keep/Dinner plans.md")).toBe("edited on the phone\n");
    expect(host.body("keep/Dinner plans 2.md")).toContain("Friday: pasta");
    expect(second).toMatchObject({ imported: 1, alreadyThere: 26 });

    const third = await importAll(host);
    expect(third).toMatchObject({ imported: 0, alreadyThere: 27 });
    expect(host.vault.paths()).not.toContain("keep/Dinner plans 3.md");
  });

  it("does not import a note whose attachment could not be copied, and carries on", async () => {
    const host = new TestHost();
    host.failCopy.add("1890a1b2c3e.dd44ee55ff66.png");

    const report = await importAll(host);

    expect(host.vault.paths()).not.toContain("keep/Trip photo.md");
    expect(report.failures).toContainEqual({
      file: "Trip photo.json",
      problem: "an attachment could not be copied (Copy error: disk is full)",
    });
    expect(report.imported).toBe(26);
    expect(accountedFor(report)).toBe(report.read);

    // Once the cause is gone, a second run brings in just that note
    host.failCopy.clear();
    const again = await importAll(host);
    expect(again).toMatchObject({ imported: 1, alreadyThere: 26 });
    expect(host.vault.paths()).toContain("keep/Trip photo.md");
  });

  it("reports a note that cannot be converted and carries on with the rest", async () => {
    const host = new TestHost();
    const scan = await scanExport(host);
    // A time no Date can hold, as if a reader bug had let it through
    const broken = scan.notes.find((n) => n.file === "Dinner plans.json");
    if (!broken) throw new Error("fixture missing");
    broken.note.edited = 9e15;

    const report = await runImport(host, scan);

    expect(report.failures).toContainEqual({ file: "Dinner plans.json", problem: "could not be converted" });
    expect(report.imported).toBe(26);
    expect(report.stopped).toBeNull();
    expect(accountedFor(report)).toBe(report.read);
  });

  it("keeps both of two notes that are the same in every way, and a second run adds no third", async () => {
    const twin = '{"title": "Twin", "textContent": "same text", "createdTimestampUsec": 1700000000000000}';
    const host = new TestHost(
      new Map<string, string | Uint8Array>([
        ["Twin.json", twin],
        ["Twin(1).json", twin],
      ]),
    );

    const first = await importAll(host);
    expect(first).toMatchObject({ imported: 2, alreadyThere: 0 });
    expect(host.vault.paths()).toEqual(["keep/Twin 2.md", "keep/Twin.md"]);

    const second = await importAll(host);
    expect(second).toMatchObject({ imported: 0, alreadyThere: 2 });
    expect(host.vault.paths()).toEqual(["keep/Twin 2.md", "keep/Twin.md"]);
  });

  it("reports a note that could not be written", async () => {
    const host = new TestHost();
    host.failWrite = (path) => path === "keep/Mixed.md";
    const report = await importAll(host);
    expect(report.failures).toContainEqual({
      file: "Mixed.json",
      problem: "could not be written (Write error: disk is full)",
    });
    expect(report.imported).toBe(26);
    expect(report.stopped).toBeNull();
  });

  it("stops when writes keep failing, instead of failing a thousand times", async () => {
    const host = new TestHost();
    host.failWrite = () => true;

    const report = await importAll(host);

    expect(report.stopped).toBe("5 notes in a row could not be written");
    expect(report.imported).toBe(0);
    // The two unreadable files, and the five that were tried
    expect(report.failures).toHaveLength(7);
    expect(report.remaining).toBe(22);
    expect(accountedFor(report)).toBe(report.read);
  });

  it("stops when asked, and a later run finishes the job", async () => {
    const host = new TestHost();
    let done = 0;
    const first = await importAll(host, {
      onProgress: (n) => (done = n),
      shouldStop: () => done >= 3,
    });
    expect(first).toMatchObject({ imported: 3, stopped: "stopped", remaining: 24 });
    expect(accountedFor(first)).toBe(first.read);

    const second = await importAll(host);
    expect(second).toMatchObject({ imported: 24, alreadyThere: 3, stopped: null, remaining: 0 });
  });

  it("says how far it is", async () => {
    const seen: [number, number][] = [];
    await importAll(new TestHost(), { onProgress: (done, total) => seen.push([done, total]) });
    expect(seen).toHaveLength(27);
    expect(seen[0]).toEqual([1, 27]);
    expect(seen[26]).toEqual([27, 27]);
  });

  it("uses the folders it is given", async () => {
    const host = new TestHost();
    await importAll(host, { noteDir: "imported/keep", attachmentDir: "files/keep" });
    expect(host.vault.paths()).toContain("imported/keep/Dinner plans.md");
    expect(host.body("imported/keep/Trip photo.md")).toContain("![](files/keep/1890a1b2c3d.aa11bb22cc33.jpg)");
  });

  it("gives an attachment a name that is legal everywhere", async () => {
    const source = new Map<string, string | Uint8Array>([
      ["Odd.json", '{"title": "Odd", "attachments": [{"filePath": "my photo #1 [final].JPG", "mimetype": "image/jpeg"}]}'],
      ["my photo #1 [final].JPG", bytes(1)],
    ]);
    const host = new TestHost(source);
    await importAll(host);
    expect(host.vault.paths()).toContain("attachments/keep/my photo 1 final.JPG");
    expect(host.body("keep/Odd.md")).toBe("![](attachments/keep/my%20photo%201%20final.JPG)\n");
  });

  it("puts no note text in the report", async () => {
    const host = new TestHost();
    host.failWrite = (path) => path.includes("Dinner");
    const report = JSON.stringify(await importAll(host));
    for (const secret of ["pasta", "Half a note", "ramen", "plumber", "Lighthouse"]) {
      expect(report).not.toContain(secret);
    }
  });
});

describe("after the import, through sync", () => {
  const config = (device: string): SyncConfig => ({
    repo: "sid/notes",
    branch: "main",
    device,
    windowsPaths: false,
    caseInsensitive: false,
  });

  it("the phone gets every note with Keep's edit time, so its grid is in Keep's order", async () => {
    const host = new TestHost();
    const mac = host.vault;
    const scan = await scanExport(host);
    await runImport(host, scan);

    // The Mac pushes; the phone, connected to the same repository, pulls
    expect((await syncPass(mac, config("Mac"))).status).toBe("ok");
    const phone = new MemoryVault(mac.github);
    phone.time = mac.time + 3_600_000;
    expect((await syncPass(phone, config("iPhone"))).status).toBe("ok");

    expect(phone.paths()).toEqual(mac.paths());
    for (const path of phone.paths()) {
      expect(phone.modified(path), path).toBe(mac.modified(path));
      expect(phone.modified(path), path).not.toBe(phone.time);
    }

    // The home grid sorts by the file's time: newest edit in Keep comes first
    const cards = phone
      .paths()
      .filter((p) => p.startsWith("keep/"))
      .map((p) => buildCard(`/vault/${p}`, phone.text(p) as string, phone.modified(p)));
    const shown = cards.sort(compareCards).map((c) => c.modified);
    const keepOrder = scan.notes.map((n) => n.note.edited).sort((a, b) => b - a);
    expect(shown).toEqual(keepOrder);
    expect(cards[0].path).toBe("/vault/keep/Mixed.md");
  });
});
