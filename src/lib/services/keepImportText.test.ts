import { describe, expect, it } from "vitest";
import { count, describeScan, describeStop, formatReport, reportRows } from "./keepImportText";
import type { KeepReport, KeepScan } from "./keepImportRun";

const scan = (over: Partial<KeepScan> = {}): KeepScan => ({
  read: 30,
  notes: new Array(27).fill({ file: "x.json", note: {} }),
  trashed: 1,
  empty: 0,
  failures: [
    { file: "Broken.json", problem: "not valid JSON" },
    { file: "Not a note.json", problem: "not a Keep note" },
  ],
  attachments: 5,
  missingAttachments: 1,
  leftOut: 0,
  locate: () => undefined,
  ...over,
});

const report = (over: Partial<KeepReport> = {}): KeepReport => ({
  read: 30,
  imported: 27,
  alreadyThere: 0,
  trashed: 1,
  empty: 0,
  images: 3,
  otherFiles: 1,
  failures: [{ file: "Broken.json", problem: "not valid JSON" }],
  warnings: [{ file: "Lost picture.json", problem: "attachment missing from the export: a.png" }],
  leftOut: 0,
  stopped: null,
  remaining: 0,
  ...over,
});

describe("count", () => {
  it("picks singular or plural and groups thousands", () => {
    expect(count(1, "note")).toBe("1 note");
    expect(count(0, "note")).toBe("0 notes");
    expect(count(1530, "note")).toBe("1,530 notes");
    expect(count(1, "file is", "files are")).toBe("1 file is");
  });
});

describe("describeScan", () => {
  it("says what an import would do before anything is written", () => {
    expect(describeScan(scan(), "keep", "attachments/keep")).toEqual([
      "27 notes to import into keep/.",
      "4 attachments to copy into attachments/keep/. 1 more is named by a note but not in the export.",
      "1 note in Keep's trash will be skipped.",
      "2 files are not readable as a note and will be listed.",
    ]);
  });

  it("mentions entries of the folder that were not looked at", () => {
    expect(describeScan(scan({ leftOut: 2 }), "keep", "attachments/keep")).toContain(
      "2 entries of the folder are links or have names that cannot be read, and were left out.",
    );
    expect(reportRows(report({ leftOut: 2 }))).toContainEqual({ label: "Left out (links, unreadable names)", value: 2 });
  });

  it("says how many notes have nothing in them and will be skipped", () => {
    expect(describeScan(scan({ empty: 17 }), "keep", "attachments/keep")).toContain(
      "17 empty notes (no title, no text) will be skipped.",
    );
    expect(describeScan(scan({ empty: 1 }), "keep", "attachments/keep")).toContain(
      "1 empty note (no title, no text) will be skipped.",
    );
    expect(describeScan(scan(), "keep", "attachments/keep").join(" ")).not.toContain("empty");
  });

  it("reports the empty notes it skipped, and only when there were some", () => {
    expect(reportRows(report({ empty: 17 }))).toContainEqual({ label: "Skipped (empty)", value: 17 });
    expect(reportRows(report()).map((row) => row.label)).not.toContain("Skipped (empty)");
    expect(formatReport(report({ empty: 17 }))).toContain("Skipped (empty): 17");
  });

  it("leaves out what does not apply", () => {
    const plain = scan({ trashed: 0, failures: [], attachments: 0, missingAttachments: 0 });
    expect(describeScan(plain, "keep", "attachments/keep")).toEqual(["27 notes to import into keep/."]);
  });
});

describe("the report", () => {
  it("lists its numbers, with the rows that only matter sometimes left out at zero", () => {
    expect(reportRows(report())).toEqual([
      { label: "Notes imported", value: 27 },
      { label: "Pictures", value: 3 },
      { label: "Other attachments", value: 1 },
      { label: "Skipped (in Keep's trash)", value: 1 },
      { label: "Not imported", value: 1 },
    ]);
    const second = reportRows(report({ imported: 0, alreadyThere: 27, images: 0, otherFiles: 0 }));
    expect(second).toContainEqual({ label: "Already in the vault", value: 27 });
    expect(second.map((r) => r.label)).not.toContain("Other attachments");
  });

  it("says why a run ended early and that running it again is safe", () => {
    expect(describeStop(report())).toBeNull();
    expect(describeStop(report({ stopped: "stopped", remaining: 24 }))).toBe(
      "Stopped. 24 notes were not reached. Run the import again to bring in the rest: notes that are already there are skipped.",
    );
    expect(
      describeStop(report({ stopped: "5 notes in a row could not be written", remaining: 1 })),
    ).toBe(
      "Stopped: 5 notes in a row could not be written. 1 note was not reached. Run the import again to bring in the rest: notes that are already there are skipped.",
    );
  });

  it("copies as plain text: counts, then the files with a problem", () => {
    expect(formatReport(report())).toBe(
      [
        "Google Keep import",
        "Files read: 30",
        "Notes imported: 27",
        "Pictures: 3",
        "Other attachments: 1",
        "Skipped (in Keep's trash): 1",
        "Not imported: 1",
        "",
        "Not imported:",
        "- Broken.json: not valid JSON",
        "",
        "Imported with something missing:",
        "- Lost picture.json: attachment missing from the export: a.png",
        "",
      ].join("\n"),
    );
    const clean = formatReport(report({ failures: [], warnings: [] }));
    expect(clean.endsWith("Not imported: 0\n")).toBe(true);
  });
});
