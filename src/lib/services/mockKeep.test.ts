// The stand-in for the Keep import backend outside Tauri follows the same
// rules as `src-tauri/src/keep_import.rs`, and its sample is the fixture folder.
import { beforeEach, describe, expect, it } from "vitest";
import { MOCK_VAULT_PATH, mockBackend, resetMock } from "./mock";
import { mockKeep } from "./mockKeep";
import { toAbsolute } from "./paths";

/** Every file in the fixture folder, by name (nothing is loaded). */
const ON_DISK = Object.keys(import.meta.glob("./__fixtures__/keep-takeout/Keep/*")).map((path) =>
  path.slice(path.lastIndexOf("/") + 1),
);

const abs = (rel: string) => toAbsolute(MOCK_VAULT_PATH, rel);

beforeEach(() => {
  resetMock();
});

describe("mockKeep", () => {
  it("serves exactly the files of the synthetic export folder", async () => {
    const source = await mockKeep.pick();
    expect(source?.folder).toBe("Takeout/Keep");
    expect(source?.files.map((f) => f.name).sort()).toEqual([...ON_DISK].sort());
    expect(ON_DISK).toHaveLength(37);
  });

  it("reads notes only, and only while a folder is chosen", async () => {
    await mockKeep.pick();
    expect(await mockKeep.read("Dinner plans.json")).toContain('"title": "Dinner plans"');
    await expect(mockKeep.read("Labels.txt")).rejects.toThrow("Not a note of the export");
    await expect(mockKeep.read("Nowhere.json")).rejects.toThrow("Not a note of the export");

    await mockKeep.close();
    await expect(mockKeep.read("Dinner plans.json")).rejects.toThrow("No export folder is chosen");
  });

  it("creates files with the given time and never replaces one", async () => {
    await mockKeep.pick();

    expect(await mockKeep.write("keep/A.md", "first\n", 1000)).toBe("written");
    expect(await mockKeep.write("keep/A.md", "first\n", 2000)).toBe("same");
    expect(await mockKeep.write("keep/A.md", "second\n", 3000)).toBe("taken");
    expect(await mockBackend.readFile(abs("keep/A.md"))).toBe("first\n");
    expect(mockBackend.allFiles().find((f) => f.path === abs("keep/A.md"))?.modified).toBe(1000);

    expect(await mockKeep.copy("1890a1b2c3e.dd44ee55ff66.png", "attachments/keep/p.png", 500)).toBe("written");
    expect(await mockKeep.copy("1890a1b2c3e.dd44ee55ff66.png", "attachments/keep/p.png", 500)).toBe("same");
    expect(await mockKeep.copy("1890a1b2c3f.0a1b2c3d4e5f.3gp", "attachments/keep/p.png", 500)).toBe("taken");
    await expect(mockKeep.copy("missing.png", "attachments/keep/q.png", null)).rejects.toThrow(
      "Not a file of the export",
    );
  });

  it("does not remember a folder without notes, and never copies a hidden file", async () => {
    mockKeep.setNextPick(new Map<string, string | Uint8Array>([["holiday.jpg", new Uint8Array([1])]]));
    expect(await mockKeep.pick()).toEqual({ folder: "Takeout/Keep", leftOut: 0, files: [] });
    await expect(mockKeep.copy("holiday.jpg", "attachments/keep/h.jpg", null)).rejects.toThrow(
      "No export folder is chosen",
    );

    mockKeep.setNextPick(
      new Map<string, string | Uint8Array>([
        ["Note.json", "{}"],
        [".npmrc", "secret=1"],
      ]),
    );
    await mockKeep.pick();
    await expect(mockKeep.copy(".npmrc", "attachments/keep/x", null)).rejects.toThrow("Not a file of the export");
  });

  it("hands back whatever the test puts in the next dialog, once", async () => {
    mockKeep.setNextPick(null);
    expect(await mockKeep.pick()).toBeNull();
    // The dialog after that is the sample again
    expect((await mockKeep.pick())?.files.length).toBe(37);
  });
});
