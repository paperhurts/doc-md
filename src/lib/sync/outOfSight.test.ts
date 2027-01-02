/**
 * Notes that a pass does not find, in the moments when a folder is being moved,
 * linked or hidden (#234, #235). Deleted here means deleted everywhere, so
 * whatever may be there still must not be taken for deleted.
 */
import { describe, it, expect } from "vitest";
import { syncPass } from "./engine";
import { FakeGitHub } from "./fakeGitHub";
import { MemoryVault } from "./testHost";
import type { LocalScan, PassResult, SyncConfig } from "./types";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);
const WINDOWS = { windowsPaths: true, caseInsensitive: true };
const LINUX = { windowsPaths: false, caseInsensitive: false };

function ok(result: PassResult): PassResult {
  expect(result.message ?? "", "pass message").toBe("");
  expect(result.status).toBe("ok");
  return result;
}

/** A computer and a phone that hold `files` and have synced them. */
async function inStep(files: Record<string, string>, system: typeof WINDOWS = LINUX, leftOut: LocalScan["leftOut"] = []) {
  const github = new FakeGitHub();
  github.clock = () => NOON;
  const [phone, pc] = [new MemoryVault(github), new MemoryVault(github)];
  const config = (device: string, on: typeof WINDOWS): SyncConfig => ({ repo: "sid/notes", branch: "main", device, ...on });
  const onPhone = async () => ok(await syncPass(phone, config("iPhone", LINUX)));
  const onPc = async () => {
    pc.time += 60_000;
    return ok(await syncPass(pc, config("PC", system)));
  };
  /** From here on the scan leaves these out, and nothing else. */
  const leaves = (now: LocalScan["leftOut"]) => {
    pc.leftOut.clear();
    for (const { path, why } of now) pc.leftOut.set(path, why);
  };
  for (const [path, text] of Object.entries(files)) phone.write(path, text, NOON - HOUR);
  leaves(leftOut);
  await onPhone();
  await onPc();
  return { github, phone, pc, onPhone, onPc, leaves };
}

const WORK = { "a.md": "a\n", "Work/Plan.md": "the plan\n", "Work/Other.md": "other\n" };
const NOTES = ["Work/Other.md", "Work/Plan.md"];
const inWork = (paths: string[]) => paths.filter((path) => path.startsWith("Work/"));

describe("a folder that is moved and linked while a pass is looking (#234)", () => {
  const away = (pc: MemoryVault) => NOTES.forEach((path) => pc.remove(path));

  it("into a link that differs in capitals, while something else goes; then the link gets another name", async () => {
    const { github, phone, pc, onPc, onPhone, leaves } = await inStep(WORK, WINDOWS);
    away(pc);
    leaves([{ path: "work", why: "link" }, { path: "~tmp1", why: "gone" }]);
    await onPc();
    leaves([{ path: "jobs", why: "link" }]);
    await onPc();
    await onPhone();
    expect(inWork(github.paths())).toEqual(NOTES);
    expect(inWork(phone.paths())).toEqual(NOTES);
  });

  it("gone when the scan gets to it, and linked elsewhere; then that link gets another name", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    away(pc);
    leaves([{ path: "Work", why: "gone" }, { path: "Old/Work", why: "link" }]);
    await onPc();
    leaves([{ path: "Old/Jobs", why: "link" }]);
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it("listed where it was, and as a link where it went: moved in the middle of the scan", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    leaves([{ path: "Old/Work", why: "link" }]);
    await onPc();
    away(pc);
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
    // Back, and so asked for twice at most: deleted now means deleted
    away(pc);
    await onPc();
    expect(inWork(github.paths())).toEqual([]);
  });

  it.each([
    ["a link elsewhere", "Old/Work", "link"],
    ["a hidden folder", "target", "hidden"],
  ] as const)("listed, and %s before an edited note in it is read", async (_, path, why) => {
    const { github, phone, pc, onPc, onPhone, leaves } = await inStep(WORK);
    pc.write("Work/Plan.md", "the plan, edited\n", NOON);
    const hash = pc.hash.bind(pc);
    pc.hash = (paths) => {
      away(pc);
      leaves([{ path, why }]);
      return hash(paths);
    };
    const result = await onPc();
    expect(result.excluded).toContainEqual({ path: "Work/Plan.md", reason: "was being changed just then" });
    pc.hash = hash;
    for (let round = 0; round < 3; round++) {
      await onPc();
      await onPhone();
    }
    expect(inWork(github.paths())).toEqual(NOTES);
    expect(inWork(phone.paths())).toEqual(NOTES);
  });

  it("listed, already seen as a hidden folder, and gone before its edited notes are read", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    for (const path of NOTES) pc.write(path, "edited\n", NOON);
    leaves([{ path: "target", why: "hidden" }]);
    const hash = pc.hash.bind(pc);
    pc.hash = (paths) => {
      away(pc);
      return hash(paths);
    };
    await onPc();
    pc.hash = hash;
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it("hidden beside it, and its old name is listed and gone in two scans in a row", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    away(pc);
    leaves([{ path: "Work", why: "gone" }, { path: "target", why: "hidden" }]);
    for (let round = 0; round < 2; round++) await onPc();
    leaves([{ path: "target", why: "hidden" }]);
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it("gone when the scan gets to it, and hidden beside it; then the folder is back, bit by bit", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    away(pc);
    leaves([{ path: "Work", why: "gone" }, { path: ".work", why: "hidden" }]);
    await onPc();
    leaves([]);
    pc.write("Work/Plan.md", "the plan\n", NOON - HOUR);
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it("into a link in the place of one that went in the middle of the last scan", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    leaves([{ path: "Old/Work", why: "link" }]);
    for (let round = 0; round < 2; round++) await onPc();
    leaves([{ path: "Old/Work", why: "gone" }]);
    await onPc();
    away(pc);
    leaves([{ path: "Old/Work", why: "link" }]);
    await onPc();
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it("a note that is deleted at that moment is deleted everywhere, one pass later", async () => {
    const { github, pc, onPc } = await inStep(WORK);
    pc.write("Work/Plan.md", "the plan, edited\n", NOON);
    const hash = pc.hash.bind(pc);
    pc.hash = (paths) => {
      pc.remove("Work/Plan.md");
      return hash(paths);
    };
    await onPc();
    pc.hash = hash;
    await onPc();
    expect(inWork(github.paths())).toEqual(["Work/Other.md"]);
  });

  it("a name that is listed and never found does not keep deleted folders alive", async () => {
    const { github, pc, onPc, leaves } = await inStep(WORK);
    leaves([{ path: "Caf\u00e9.md", why: "gone" }, { path: ".obsidian", why: "hidden" }]);
    await onPc();
    await onPc();
    away(pc);
    await onPc();
    expect(inWork(github.paths())).toEqual([]);
    expect(inWork(pc.paths())).toEqual([]);
  });
});

describe("a folder that is hidden or linked while more than that happens (#252)", () => {
  const GOALS = { "a.md": "a\n", "work/b.md": "b\n", "work/goals/x.md": "x\n", "work/goals/y.md": "y\n" };
  const goals = ["work/goals/x.md", "work/goals/y.md"];
  const goalsAway = (pc: MemoryVault) => goals.forEach((path) => pc.remove(path));
  const texts = (vault: MemoryVault) => vault.paths().map((path) => vault.text(path));
  const lastRounds = async ({ onPc, onPhone }: { onPc: () => Promise<unknown>; onPhone: () => Promise<unknown> }) => {
    for (let round = 0; round < 2; round++) {
      await onPc();
      await onPhone();
    }
  };

  it.each([
    ["the folder above it gets new capitals", "Work", WINDOWS, true],
    ["the folder above it gets new capitals, and holds nothing else", "Work", WINDOWS, false],
    ["the folder above it gets another name", "Jobs", WINDOWS, true],
    ["the same where capitals count", "Work", LINUX, true],
  ] as const)("%s: its notes are not deleted", async (_, above, system, more) => {
    const { "work/b.md": b, ...without } = GOALS;
    const devices = await inStep(more ? GOALS : without, system);
    const { pc, phone, onPc, leaves } = devices;
    goalsAway(pc);
    if (more) {
      pc.remove("work/b.md");
      pc.write(`${above}/b.md`, b, NOON - HOUR);
    }
    leaves([{ path: `${above}/target`, why: "hidden" }]);
    const result = await onPc();
    expect(result.excluded).toContainEqual({ path: `${above}/target`, reason: "hidden in doc-md because of its name" });
    await lastRounds(devices);
    expect(texts(phone)).toEqual(expect.arrayContaining(["x\n", "y\n"]));
  });

  it("the same, and notes that were deleted elsewhere in the vault: those are deleted", async () => {
    // Enough that stays here, or sync would ask first (#188)
    const stay = Object.fromEntries(["3", "4", "5", "6", "two"].map((name) => [`Keep/${name}.md`, `${name}\n`]));
    const devices = await inStep({ ...GOALS, "old/o.md": "o\n", "Keep/one.md": "1\n", ...stay }, WINDOWS);
    const { github, pc, leaves } = devices;
    goalsAway(pc);
    pc.remove("work/b.md");
    pc.write("Jobs/b.md", "b\n", NOON - HOUR);
    for (const path of ["a.md", "old/o.md", "Keep/one.md"]) pc.remove(path);
    leaves([{ path: "Jobs/target", why: "hidden" }]);
    await lastRounds(devices);
    expect(github.paths()).toEqual([".gitattributes", "Jobs/b.md", ...Object.keys(stay), ...goals]);
  });

  it.each([WINDOWS, LINUX])("a note deleted from a folder in capitals, beside a folder that has just been hidden: deleted", async (system) => {
    const devices = await inStep({ "Work/Plan.md": "p\n", "Work/Other.md": "o\n", "x/y.md": "y\n" }, system);
    // Until then, the pass that wrote these notes is the only one that has seen them here
    await devices.onPc();
    devices.pc.remove("Work/Plan.md");
    devices.leaves([{ path: "target", why: "hidden" }]);
    await lastRounds(devices);
    expect(devices.github.paths()).toEqual([".gitattributes", "Work/Other.md", "x/y.md"]);
  });

  it("where capitals count, a folder becomes a hidden one beside another that differs in its capitals", async () => {
    const devices = await inStep(WORK, LINUX, [{ path: "node_modules", why: "hidden" }]);
    const { github, pc, onPc, leaves } = devices;
    await onPc();
    NOTES.forEach((path) => pc.remove(path));
    leaves([{ path: "node_modules", why: "hidden" }, { path: "Node_Modules", why: "hidden" }]);
    await lastRounds(devices);
    expect(inWork(github.paths())).toEqual(NOTES);
  });

  it.each([
    ["right after the scan", "GET", "git/trees"],
    ["when it sends something", "POST", ""],
  ])("a link that a pass has seen, which broke off %s: it gets another name, and nothing is deleted", async (_, method, path) => {
    const devices = await inStep(GOALS, WINDOWS);
    const { github, pc, phone, leaves } = devices;
    goalsAway(pc);
    leaves([{ path: "work/goals", why: "link" }]);
    pc.write("a.md", "a, edited\n", NOON);
    github.intercept = (by, to) => {
      if (by === method && to.startsWith(path)) throw new Error("down");
    };
    expect((await syncPass(pc, { repo: "sid/notes", branch: "main", device: "PC", ...WINDOWS })).status).toBe("offline");
    github.intercept = null;
    leaves([{ path: "work/old goals", why: "link" }]);
    await lastRounds(devices);
    expect(phone.paths()).toEqual(expect.arrayContaining(goals));
  });

  it("the same, broken off right after a rename of capitals went to the repository", async () => {
    const devices = await inStep(GOALS, WINDOWS);
    const { github, pc, phone, leaves } = devices;
    goalsAway(pc);
    leaves([{ path: "work/goals", why: "link" }]);
    pc.remove("a.md");
    pc.write("A.md", "a\n", NOON - HOUR);
    let sent = false;
    github.intercept = (by) => {
      if (sent) throw new Error("down");
      sent = by === "PATCH";
    };
    expect((await syncPass(pc, { repo: "sid/notes", branch: "main", device: "PC", ...WINDOWS })).status).toBe("offline");
    github.intercept = null;
    leaves([{ path: "work/old goals", why: "link" }]);
    await lastRounds(devices);
    expect(phone.paths()).toEqual(["A.md", ...["work/b.md", ...goals]]);
  });

  it("hidden in the middle of a pass that brings a new note for it", async () => {
    const devices = await inStep(GOALS, WINDOWS);
    const { pc, phone, onPc, onPhone, leaves } = devices;
    await onPc();
    phone.write("work/goals/new.md", "new\n", NOON);
    await onPhone();
    pc.beforeApply = () => {
      pc.beforeApply = null;
      goalsAway(pc);
      leaves([{ path: "work/target", why: "hidden" }]);
    };
    await lastRounds(devices);
    expect(phone.paths()).toEqual(expect.arrayContaining(goals));
  });

  it.each([WINDOWS, LINUX])("a folder that is deleted beside a hidden one stays so, also if the one above gets new capitals", async (system) => {
    const hidden = (above: string) => [{ path: `${above}/.obsidian`, why: "hidden" }] as const;
    const devices = await inStep(GOALS, system, [...hidden("work")]);
    const { github, pc, onPc, leaves } = devices;
    await onPc();
    goalsAway(pc);
    pc.remove("work/b.md");
    pc.write("Work/b.md", "b\n", NOON - HOUR);
    leaves([...hidden("Work")]);
    await lastRounds(devices);
    expect(github.paths()).toEqual([".gitattributes", "Work/b.md", "a.md"]);
  });

  it("the same when the new capitals come from another device", async () => {
    const devices = await inStep(GOALS, WINDOWS, [{ path: "work/.git", why: "hidden" }]);
    const { github, phone, pc, onPc, onPhone } = devices;
    await onPc();
    for (const path of ["work/b.md", ...goals]) {
      phone.write(path.replace("work", "Work"), phone.text(path)!, NOON - HOUR);
      phone.remove(path);
    }
    await onPhone();
    goalsAway(pc);
    await lastRounds(devices);
    expect([...pc.leftOut.keys()]).toEqual(["Work/.git"]);
    expect(github.paths()).toEqual([".gitattributes", "Work/b.md", "a.md"]);
  });
});

describe("a hidden folder that differs from a visible one only in capitals (#235)", () => {
  const TARGET = { "a.md": "a\n", "Target/Plan.md": "the plan\n", "Target/Other.md": "other\n" };

  it("where capitals count, the visible one can be deleted, whatever is beside it", async () => {
    const { github, phone, pc, onPc, onPhone } = await inStep(TARGET, LINUX, [{ path: "target", why: "hidden" }]);
    await onPc();
    pc.remove("Target/Plan.md");
    pc.remove("Target/Other.md");
    await onPc();
    await onPhone();
    for (const { paths } of [github, phone, pc].map((side) => ({ paths: side.paths() }))) {
      expect(paths.filter((path) => path.startsWith("Target/"))).toEqual([]);
    }
  });

  it("where they do not, one that is renamed to it is left out, said to be, and costs one request", async () => {
    const { github, phone, pc, onPc, onPhone, leaves } = await inStep(TARGET, WINDOWS);
    pc.remove("Target/Plan.md");
    pc.remove("Target/Other.md");
    leaves([{ path: "target", why: "hidden" }]);
    // Nothing can be written there under the other name (`inside` in src-tauri/src/sync/files.rs)
    const apply = pc.applyLocal.bind(pc);
    pc.applyLocal = async (change) => (change.path.startsWith("Target/") ? "skipped" : apply(change));
    await onPc();
    phone.write("Target/New.md", "new\n");
    await onPhone();
    await onPc();
    for (let round = 0; round < 2; round++) {
      github.requests = [];
      const result = await onPc();
      expect(github.requests).toHaveLength(1);
      expect(result.deferred).toEqual([]);
      expect(result.excluded).toEqual([{ path: "target", reason: "hidden in doc-md because of its name" }]);
    }
    expect(github.paths()).toEqual([".gitattributes", "Target/New.md", "Target/Other.md", "Target/Plan.md", "a.md"]);
  });
});
