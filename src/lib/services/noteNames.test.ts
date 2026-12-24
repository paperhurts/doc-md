import { describe, it, expect } from "vitest";
import { legalPath, sanitizeTitle, timestampName, isTimestampName, uniqueFileName } from "./noteNames";

describe("sanitizeTitle", () => {
  it("keeps ordinary titles as typed", () => {
    expect(sanitizeTitle("Shopping list")).toBe("Shopping list");
    expect(sanitizeTitle("Café menu — v1.2 (draft)")).toBe("Café menu — v1.2 (draft)");
    expect(sanitizeTitle("買い物 🛒")).toBe("買い物 🛒");
  });

  it("replaces characters Windows forbids with a space", () => {
    expect(sanitizeTitle('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j");
    expect(sanitizeTitle("tab\there\nnewline")).toBe("tab here newline");
  });

  it("replaces characters that would break a wikilink", () => {
    expect(sanitizeTitle("C# notes [draft] ^1")).toBe("C notes draft 1");
  });

  it("trims, collapses spaces, and drops leading dots and trailing dots", () => {
    expect(sanitizeTitle("   lots   of   space   ")).toBe("lots of space");
    expect(sanitizeTitle(".hidden")).toBe("hidden");
    expect(sanitizeTitle("ends with dots...")).toBe("ends with dots");
    expect(sanitizeTitle(" . . ")).toBe("");
  });

  it("returns an empty string when nothing usable is left", () => {
    expect(sanitizeTitle("")).toBe("");
    expect(sanitizeTitle("   ")).toBe("");
    expect(sanitizeTitle("///")).toBe("");
  });

  it("steers clear of Windows device names", () => {
    expect(sanitizeTitle("CON")).toBe("CON_");
    // Windows reserves these names with any extension too ("aux.notes.md" is still the AUX device)
    expect(sanitizeTitle("aux.notes")).toBe("aux_.notes");
    expect(sanitizeTitle("NUL.2024 plan")).toBe("NUL_.2024 plan");
    expect(sanitizeTitle("com1.log")).toBe("com1_.log");
    // Ordinary words that merely start the same way are left alone
    expect(sanitizeTitle("console.log tips")).toBe("console.log tips");
    expect(sanitizeTitle("auxiliary notes")).toBe("auxiliary notes");
    expect(sanitizeTitle("lpt1")).toBe("lpt1_");
    expect(sanitizeTitle("Console")).toBe("Console");
  });

  it("caps the length in bytes without splitting a character", () => {
    const long = sanitizeTitle("x".repeat(500));
    expect(long).toHaveLength(200);
    const emoji = sanitizeTitle("🛒".repeat(100));
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(200);
    expect([...emoji].every((c) => c === "🛒")).toBe(true);
  });
});

describe("legalPath: a name as typed, perhaps with folders in front (#202)", () => {
  it.each([
    ["Meeting: plan.md", ["Meeting plan.md"]],
    ["what?.md", ["what.md"]],
    ["Work/Q1: goals", ["Work", "Q1 goals"]],
    ["Work\\Plan", ["Work", "Plan"]],
    // Allowed in a file name; only a link cannot have them
    ["C# [draft] ^1.md", ["C# [draft] ^1.md"]],
    ["../../secret", ["secret"]],
    ["C:\\Windows\\x", ["C", "Windows", "x"]],
    ["nul.md", ["nul_.md"]],
    // The file list and sync leave these two out: the notes would be gone from both (#217)
    ["target", ["target_"]],
    ["node_modules/x", ["node_modules_", "x"]],
    ["target.md", ["target.md"]],
    ["???", []],
    ["", []],
  ])("%s", (typed, parts) => {
    expect(legalPath(typed)).toEqual(parts);
  });

  it("gives the file an ending, if it is to have one", () => {
    expect(legalPath("target", ".md")).toEqual(["target.md"]);
    expect(legalPath("target/Plan.markdown", ".md")).toEqual(["target_", "Plan.markdown"]);
    expect(legalPath("???", ".md")).toEqual([]);
  });

  it("a name that is too long keeps its ending (#210)", () => {
    const [name] = legalPath(`${"ä".repeat(300)}.md`);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(200);
    expect(name).toMatch(/^ä+\.md$/);
  });
});

describe("untitled note names", () => {
  it("are the local date and time, to the minute", () => {
    expect(timestampName(new Date(2026, 11, 9, 21, 54, 30))).toBe("2026-12-09 2154");
    expect(timestampName(new Date(2027, 0, 3, 7, 5))).toBe("2027-01-03 0705");
  });

  it("are recognised, including their numbered duplicates", () => {
    expect(isTimestampName("2026-12-09 2154")).toBe(true);
    expect(isTimestampName("2026-12-09 2154 2")).toBe(true);
    expect(isTimestampName(timestampName())).toBe(true);
  });

  it("titled notes and daily notes are not untitled", () => {
    expect(isTimestampName("2026-12-09")).toBe(false);
    expect(isTimestampName("2026-12-09 2154 groceries")).toBe(false);
    expect(isTimestampName("Shopping list")).toBe(false);
    expect(isTimestampName("")).toBe(false);
  });
});

describe("uniqueFileName", () => {
  it("uses the name as is when it is free", () => {
    expect(uniqueFileName("Ideas", ".md", ["Welcome.md"])).toBe("Ideas.md");
    expect(uniqueFileName("Ideas", ".md", [])).toBe("Ideas.md");
  });

  it("numbers a name that is taken", () => {
    expect(uniqueFileName("Ideas", ".md", ["Ideas.md"])).toBe("Ideas 2.md");
    expect(uniqueFileName("Ideas", ".md", ["Ideas.md", "Ideas 2.md"])).toBe("Ideas 3.md");
  });

  it("two untitled notes in the same minute do not collide", () => {
    const first = uniqueFileName("2026-12-09 2154", ".md", []);
    const second = uniqueFileName("2026-12-09 2154", ".md", [first]);
    expect(second).toBe("2026-12-09 2154 2.md");
    expect(isTimestampName(second.replace(/\.md$/, ""))).toBe(true);
  });

  it("ignores case, like Windows and macOS do", () => {
    expect(uniqueFileName("ideas", ".md", ["Ideas.md"])).toBe("ideas 2.md");
  });

  it("only collides with the same extension", () => {
    expect(uniqueFileName("photo", ".md", ["photo.png"])).toBe("photo.md");
  });

  it("a note being renamed does not collide with itself", () => {
    expect(uniqueFileName("Ideas", ".md", ["Ideas.md", "Welcome.md"], "Ideas.md")).toBe("Ideas.md");
    // Case-only rename of the same note
    expect(uniqueFileName("IDEAS", ".md", ["Ideas.md"], "Ideas.md")).toBe("IDEAS.md");
    // ...but still avoids the others
    expect(uniqueFileName("Welcome", ".md", ["Ideas.md", "Welcome.md"], "Ideas.md")).toBe(
      "Welcome 2.md",
    );
  });
});
