// @vitest-environment node
// Every file in the repository has to exist on Windows too (#145).
//
// A fixture called `CON.json` was committed on a Mac, where the name is
// ordinary. On Windows `CON` is a device, with any extension, and Git refuses
// to write the file: no pull, no checkout, no new branch from `main`. macOS
// and the Linux CI runner see nothing wrong, so this test is what notices.
//
// Plain JavaScript, beside the other repository script: it asks Git through
// Node, and the app's TypeScript set-up has no Node types.
import { execFileSync } from "node:child_process";
import { describe, it, expect } from "vitest";

/** Why Windows cannot hold a file or folder of this name, or null when it can. */
function windowsProblem(name) {
  if (/[<>:"|?*\\\u0000-\u001f]/.test(name)) return "has a character Windows forbids";
  if (/[. ]$/.test(name)) return "ends in a dot or a space";
  // Reserved with any extension: the match stops at the first dot
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name)) return "is a device name";
  return null;
}

/** Every path Git tracks, `/`-separated, or null where Git cannot be asked (a source archive). */
function trackedPaths() {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

describe("windowsProblem", () => {
  it("knows the device names, with any extension and in any case", () => {
    for (const name of ["CON", "CON.json", "con.JSON", "nul.txt", "Aux.notes.md", "COM1", "lpt9.md"]) {
      expect(windowsProblem(name), name).toBe("is a device name");
    }
  });

  it("knows the characters and endings Windows refuses", () => {
    expect(windowsProblem("a:b.json")).toBe("has a character Windows forbids");
    expect(windowsProblem("what?.json")).toBe("has a character Windows forbids");
    expect(windowsProblem("ends with dot.")).toBe("ends in a dot or a space");
    expect(windowsProblem("ends with space ")).toBe("ends in a dot or a space");
  });

  it("lets ordinary names through, also ones that only start like a device", () => {
    for (const name of [
      "Reserved name.json",
      "CONTENTS.json",
      "console.ts",
      "Q3_ plan_ideas_.json",
      "2020-11-02T08_00_00.000-05_00.json",
      "🎉 Fête d'été — 夏祭り.md",
      ".gitignore",
    ]) {
      expect(windowsProblem(name), name).toBeNull();
    }
  });
});

describe("the repository", () => {
  const paths = trackedPaths();

  it.skipIf(paths === null)("has no file or folder that Windows cannot hold", () => {
    expect(paths.length).toBeGreaterThan(100);
    const refused = paths.flatMap((path) =>
      path
        .split("/")
        .map((part) => windowsProblem(part))
        .filter((problem) => problem !== null)
        .map((problem) => `${path}: ${problem}`),
    );
    expect(refused).toEqual([]);
  });
});
