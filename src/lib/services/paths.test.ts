import { describe, it, expect } from "vitest";
import {
  sepOf,
  basename,
  dirname,
  joinPath,
  noteExt,
  noteStem,
  pathKey,
  rootAmong,
  stripUnc,
  toRelative,
  toAbsolute,
} from "./paths";

describe("paths", () => {
  it("detects the separator a path was built with", () => {
    expect(sepOf("C:\\demo-vault\\a.md")).toBe("\\");
    expect(sepOf("/private/var/Documents/a.md")).toBe("/");
  });

  it("splits name and folder on either separator", () => {
    expect(basename("C:\\vault\\inbox\\a.md")).toBe("a.md");
    expect(dirname("C:\\vault\\inbox\\a.md")).toBe("C:\\vault\\inbox");
    expect(basename("/vault/inbox/a.md")).toBe("a.md");
    expect(dirname("/vault/inbox/a.md")).toBe("/vault/inbox");
    expect(basename("a.md")).toBe("a.md");
    expect(dirname("a.md")).toBe("");
  });

  it("joins with the folder's own separator", () => {
    expect(joinPath("C:\\vault", "inbox", "a.md")).toBe("C:\\vault\\inbox\\a.md");
    expect(joinPath("/vault", "inbox", "a.md")).toBe("/vault/inbox/a.md");
  });

  it("a vault that is a whole drive has one path for each file (#224)", () => {
    for (const [drive, note] of [["Z:\\", "Z:\\a.md"], ["/", "/a.md"]]) {
      expect(joinPath(drive, "a.md")).toBe(note);
      expect(joinPath(dirname(note), "a.md")).toBe(note);
      expect(pathKey(dirname(note))).toBe(pathKey(drive));
      expect(toAbsolute(drive, toRelative(drive, note)!)).toBe(note);
    }
  });

  it("takes the long form off a Windows path, also for a network share (#222)", () => {
    expect(stripUnc("\\\\?\\C:\\vault\\a.md")).toBe("C:\\vault\\a.md");
    expect(stripUnc("\\\\?\\UNC\\server\\share\\a.md")).toBe("\\\\server\\share\\a.md");
    expect(stripUnc("/v/a.md")).toBe("/v/a.md");
  });

  it("strips only markdown extensions for the stem", () => {
    expect(noteStem("/v/Shopping list.md")).toBe("Shopping list");
    expect(noteStem("/v/notes.markdown")).toBe("notes");
    expect(noteStem("/v/v1.2 plan.md")).toBe("v1.2 plan");
    expect(noteStem("/v/photo.png")).toBe("photo.png");
    expect(noteExt("a.md")).toBe(".md");
    expect(noteExt("a.markdown")).toBe(".markdown");
    expect(noteExt("a.png")).toBe("");
  });

  it("round-trips vault-relative paths on both separators", () => {
    const win = "C:\\demo-vault";
    const rel = toRelative(win, "C:\\demo-vault\\inbox\\a.md");
    expect(rel).toBe("inbox/a.md");
    expect(toAbsolute(win, rel!)).toBe("C:\\demo-vault\\inbox\\a.md");

    const ios = "/private/var/mobile/Documents";
    expect(toRelative(ios, `${ios}/inbox/a.md`)).toBe("inbox/a.md");
    expect(toAbsolute(ios, "inbox/a.md")).toBe(`${ios}/inbox/a.md`);
  });

  it("relative paths carry over to a moved vault", () => {
    const rel = toRelative("/old/container/Documents", "/old/container/Documents/a.md")!;
    expect(toAbsolute("/new/container/Documents", rel)).toBe("/new/container/Documents/a.md");
  });

  it("refuses paths outside the vault", () => {
    expect(toRelative("/vault", "/vault-other/a.md")).toBeNull();
    expect(toRelative("/vault", "/elsewhere/a.md")).toBeNull();
    expect(toRelative("/vault", "/vault")).toBeNull();
  });
});

it("rootAmong finds the folder a path is in, and never one that only starts the same", () => {
  const roots = new Set(["C:/v/Work", "C:/v/e.md"]);
  expect(rootAmong(roots, "C:\\v\\Work\\Old\\a.md")).toBe("C:/v/Work");
  expect(rootAmong(roots, "\\\\?\\C:\\v\\Work")).toBe("C:/v/Work");
  expect(rootAmong(roots, "C:\\v\\Workshop\\a.md")).toBeNull();
  expect(rootAmong(new Set(["/v"]), "/w/a.md")).toBeNull();
});
