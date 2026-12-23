/**
 * Every file in the repository needs a name Windows can hold, or `git
 * checkout` fails there and nothing can be built from `main` on Windows.
 * #145: a Keep fixture was named `CON.json`, after the awkward note title it
 * tests. macOS and Linux, where these tests usually run, accept such names,
 * so nothing else would have noticed.
 *
 * A fixture that tests an awkward title keeps the title inside the file and
 * has a plain file name.
 */
// The project has no Node types (its code runs in a browser), so tsc cannot
// resolve these two; vitest runs the file under Node, where they exist (#150).
// @ts-expect-error -- no @types/node in this project
import { readdirSync } from "node:fs";
// @ts-expect-error -- no @types/node in this project
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Device names: reserved with any extension, in any case. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
// eslint-disable-next-line no-control-regex
const NOT_ALLOWED = /[<>:"|?*\\\u0000-\u001f]/;

/** Why Windows cannot hold a file or folder of this name; null when it can. */
function windowsNameProblem(name: string): string | null {
  if (RESERVED.test(name)) return "a device name on Windows";
  if (NOT_ALLOWED.test(name)) return "has a character Windows does not allow";
  if (/[. ]$/.test(name)) return "ends in a dot or a space";
  return null;
}

/** Folders that hold the project's own files. Build output and local scratch folders are not looked at. */
const ROOTS = ["src", "src-tauri/src", "src-tauri/ios-share", "docs", "scripts", "tasks"];
const SKIPPED = new Set(["node_modules", "target", "dist"]);

/** Every file and folder under `dir`, as [path, its own name]. */
function* entriesUnder(dir: string): Generator<[string, string]> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    yield [path, entry.name];
    if (entry.isDirectory()) yield* entriesUnder(path);
  }
}

describe("file names in the repository", () => {
  it("knows the names Windows cannot hold", () => {
    for (const name of ["CON.json", "con.json", "nul.txt", "COM1", "LPT9.log", "aux.notes"]) {
      expect(windowsNameProblem(name), name).toBe("a device name on Windows");
    }
    for (const name of ["a:b.json", "what?.md", 'say "hi".md', "a|b", "star*.txt", "less<more"]) {
      expect(windowsNameProblem(name), name).toBe("has a character Windows does not allow");
    }
    for (const name of ["ends with dot.", "ends with space "]) {
      expect(windowsNameProblem(name), name).toBe("ends in a dot or a space");
    }
  });

  it("leaves ordinary names alone, also ones that only look reserved", () => {
    for (const name of [
      "Q3_ plan_ideas_.json",
      "Ideas(1).json",
      "console.json",
      "CONcert.md",
      "com10.txt",
      "aux_.notes",
      "2021-03-04T17_22_10.123-05_00.json",
      "Fête d'été — 夏祭り.md",
    ]) {
      expect(windowsNameProblem(name), name).toBeNull();
    }
  });

  it("has no file or folder that Windows cannot check out", () => {
    const problems: string[] = [];
    for (const root of ROOTS) {
      for (const [path, name] of entriesUnder(root)) {
        const problem = windowsNameProblem(name);
        if (problem) problems.push(`${path}: ${problem}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
