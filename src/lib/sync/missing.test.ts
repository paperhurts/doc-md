/**
 * A large part of the synced files is missing here (#188): another folder is at
 * the vault's path, a drive is not connected, a cloud program emptied it. To
 * the engine that looks as if all of it had been deleted. So it stops and asks.
 */
import { describe, expect, it } from "vitest";
import { describeMissing } from "./describe";
import { syncPass } from "./engine";
import { FakeGitHub } from "./fakeGitHub";
import { NetworkError } from "./github";
import { isConflictCopy, looseKey } from "./plan";
import { MemoryVault } from "./testHost";
import type { MissingQuestion, PassResult, SyncConfig } from "./types";

const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);
const HOUR = 3_600_000;

const config = (device: string, extra: Partial<SyncConfig> = {}): SyncConfig => ({
  repo: "sid/notes",
  branch: "main",
  device,
  windowsPaths: false,
  caseInsensitive: false,
  ...extra,
});

const numbered = (count: number, folder = "") => Array.from({ length: count }, (_, i) => `${folder}Note ${i + 1}.md`);

/** `paths`, each with a text of its own, in step on a computer and a phone. */
async function inStep(paths: string[], extra: Partial<SyncConfig> = {}) {
  const github = new FakeGitHub();
  github.clock = () => NOON;
  const mac = new MemoryVault(github);
  const phone = new MemoryVault(github);
  for (const path of paths) mac.write(path, `# ${path}\n\nOnce.\n`, NOON - HOUR);
  const sync = (more: Partial<SyncConfig> = {}) => syncPass(mac, config("Mac", { ...extra, ...more }));
  const syncPhone = () => syncPass(phone, config("iPhone"));
  ok(await sync());
  ok(await syncPhone());
  expect(phone.paths()).toEqual([...paths].sort());
  mac.applied = [];
  github.requests = [];
  const inRepo = () => github.paths().filter((path) => path !== ".gitattributes");
  return { github, mac, phone, sync, syncPhone, inRepo, notes: [...paths].sort() };
}

function ok(result: PassResult): PassResult {
  expect(result.message ?? "", "pass message").toBe("");
  expect(result.status).toBe("ok");
  expect(result.missing).toBeNull();
  return result;
}

function asked(result: PassResult): MissingQuestion {
  expect(result.status, result.message).toBe("missing");
  return result.missing as MissingQuestion;
}

const textOf = (path: string) => `# ${path}\n\nOnce.\n`;
const OTHER = "Somebody else's.md";
/** The text of many notes: a template. */
const SAME = "# Daily\n\n- [ ] \n";

/** Another folder is at the vault's path. */
function replace(vault: MemoryVault, files: string[] = [OTHER]) {
  vault.files.clear();
  for (const path of files) vault.write(path, `${path}: not for this repository\n`, NOON - HOUR);
}

/** What was deleted in doc-md is put back from Recently deleted (`ownChanges.putBack`): `files` are the ones from before. */
function putBack(vault: MemoryVault, files: MemoryVault["files"]) {
  const back = new Set(vault.own.flatMap((change) => (change.kind === "deleted" ? change.files.map(([name]) => name) : [])));
  for (const [path, file] of files) if (back.has(looseKey(path))) vault.files.set(path, file);
  vault.own = vault.own.filter((change) => change.kind !== "deleted");
}

describe("when it asks (#188)", () => {
  it.each([30, 2])("another folder is in its place (%i notes): nothing is deleted and nothing uploaded", async (count) => {
    const { github, mac, phone, notes, sync, syncPhone, inRepo } = await inStep(numbered(count));
    const head = github.head();
    replace(mac);

    const question = asked(await sync());
    expect([...question.missing].sort()).toEqual(notes);
    expect(question.of).toBe(count);
    expect(question.onlyHere).toEqual([OTHER]);

    ok(await syncPhone());
    expect(inRepo()).toEqual(notes);
    expect(github.head()).toBe(head);
    expect(phone.paths()).toEqual(notes);
    expect(mac.paths()).toEqual([OTHER]);
    expect(mac.applied).toEqual([]);
  });

  it("it was emptied: nothing is deleted", async () => {
    const { mac, phone, notes, sync, syncPhone, inRepo } = await inStep(numbered(30));
    replace(mac, []);

    expect(asked(await sync()).onlyHere).toEqual([]);
    ok(await syncPhone());

    expect(inRepo()).toEqual(notes);
    expect(phone.paths()).toEqual(notes);
  });

  it.each([
    [10, 4, "ok"],
    [10, 5, "missing"],
    [11, 5, "ok"],
    [300, 100, "ok"],
    [300, 101, "missing"],
    [3, 2, "ok"],
    [1, 1, "ok"],
  ] as const)("of %i notes, %i are missing: %s", async (count, gone, status) => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(count));
    for (const path of notes.slice(0, gone)) mac.remove(path);
    expect((await sync()).status).toBe(status);
    expect(inRepo()).toEqual(status === "ok" ? notes.slice(gone) : notes);
    expect(github.count("PATCH")).toBe(status === "ok" ? 1 : 0);
  });

  it("a folder of a few notes is deleted in another program: that syncs as before", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(4, "Old/"), ...numbered(9)]);
    for (const path of numbered(4, "Old/")) mac.remove(path);
    ok(await sync());
    expect(inRepo()).toEqual(numbered(9).sort());
  });

  it("a note of the same name in the other folder does not stand for one of this vault", async () => {
    const { github, mac, sync } = await inStep(["README.md", ...numbered(4)]);
    replace(mac, ["README.md"]);
    expect(asked(await sync())).toMatchObject({ of: 5, onlyHere: [], changed: ["README.md"] });
    expect(github.text("README.md")).toBe(textOf("README.md"));
  });

  it("nor does an empty file, whatever its name", async () => {
    const { github, mac, sync } = await inStep(numbered(2));
    mac.write("Empty.md", "");
    ok(await sync());
    const head = github.head();
    replace(mac, [OTHER]);
    mac.write("Untitled.md", "");
    expect(asked(await sync()).of).toBe(3);
    expect(github.head()).toBe(head);
  });

  it("a hidden folder in the other one (.git) is no sign that the notes are in there", async () => {
    const { github, mac, sync, inRepo, notes } = await inStep([...numbered(6, "Work/"), ...numbered(6, "Home/")]);
    replace(mac, ["main.c.md"]);
    mac.leftOut.set(".git", "hidden");
    expect(asked(await sync()).missing).toHaveLength(12);
    expect(inRepo()).toEqual(notes);
    expect(github.count("PATCH")).toBe(0);
    expect(mac.applied).toEqual([]);
  });

  it("counts only what the repository still has: what was deleted elsewhere is missing nowhere", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(30));
    for (const path of numbered(16)) phone.take(path);
    ok(await syncPhone());
    replace(mac);
    const question = asked(await sync());
    expect(question.missing).toHaveLength(14);
    expect(question.of).toBe(14);
  });

  it("does not count what is there but left out (in iCloud only)", async () => {
    const { mac, sync, inRepo, notes } = await inStep(numbered(30));
    for (const path of numbered(20)) {
      mac.remove(path);
      mac.leftOut.set(path, "cloud");
    }
    ok(await sync());
    expect(inRepo()).toEqual(notes);
  });

  it("and not for the rest either: of those that are not left out, all are missing", async () => {
    const { mac, sync } = await inStep(numbered(30));
    for (const path of numbered(30)) mac.remove(path);
    for (const path of numbered(26)) mac.leftOut.set(path, "cloud");
    expect(asked(await sync())).toMatchObject({ of: 4 });
  });

  it("a folder that was moved or renamed is not missing, whatever its size", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(30, "Work/"));
    for (const path of numbered(30)) {
      mac.remove(`Work/${path}`);
      mac.write(`Jobs/${path}`, textOf(`Work/${path}`));
    }
    ok(await sync());
    expect(inRepo()).toEqual(numbered(30, "Jobs/").sort());
  });

  it("nor is it a sign of another folder when two of its notes were deleted on the way", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(30, "Work/"));
    for (const path of numbered(30)) mac.remove(`Work/${path}`);
    for (const path of numbered(28)) mac.write(`Jobs/${path}`, textOf(`Work/${path}`));
    ok(await sync());
    expect(inRepo()).toEqual(numbered(28, "Jobs/").sort());
  });

  it("nor is one of equal notes, of which one was deleted on the way", async () => {
    const { mac, sync, inRepo } = await inStep(["a.md"]);
    for (const path of numbered(30, "Work/")) mac.write(path, "");
    ok(await sync());
    for (const path of numbered(30, "Work/")) mac.remove(path);
    for (const path of numbered(29, "Jobs/")) mac.write(path, "");
    ok(await sync());
    expect(inRepo()).toEqual([...numbered(29, "Jobs/"), "a.md"].sort());
  });

  it("nor is a folder that another device has renamed in nothing but capitals", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12, "inbox/"), { caseInsensitive: true });
    for (const path of numbered(12)) {
      phone.remove(`inbox/${path}`);
      phone.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    }
    ok(await syncPhone());
    ok(await sync());
    expect(mac.paths()).toEqual(numbered(12, "Inbox/").sort());
    expect(inRepo()).toEqual(numbered(12, "Inbox/").sort());
  });

  it.each(["Daily/", "daily/"])("notes that say the same do not stand for each other (%s)", async (folder) => {
    const { mac, sync, inRepo } = await inStep([], { caseInsensitive: true });
    const notes = [...numbered(6, "Daily/"), ...numbered(6, "Work/")];
    for (const path of notes) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    mac.files.clear();
    for (const path of numbered(6, folder)) mac.write(path, SAME, NOON - HOUR);
    expect(asked(await sync()).missing).toEqual(numbered(6, "Work/"));
    expect(inRepo()).toEqual(notes.sort());
  });

  it("one new note accounts for one of many that said the same", async () => {
    const { mac, sync, inRepo } = await inStep([]);
    for (const path of numbered(12)) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    replace(mac, []);
    mac.write("Today.md", SAME);
    expect(asked(await sync()).missing).toHaveLength(11);
    expect(inRepo()).toEqual(numbered(12).sort());
  });

  it("of equal notes some were moved, and the others stayed: none is missing", async () => {
    const { mac, sync, inRepo } = await inStep([]);
    for (const path of [...numbered(6, "Daily/"), ...numbered(6, "Work/")]) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    for (const path of numbered(6)) {
      mac.remove(`Work/${path}`);
      mac.write(`Old/${path}`, SAME, NOON - HOUR);
    }
    ok(await sync());
    expect(inRepo()).toEqual([...numbered(6, "Daily/"), ...numbered(6, "Old/")].sort());
  });

  it("nor are notes that were numbered anew, each with the text of another one", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    for (const [i, path] of numbered(10).entries()) mac.write(path, textOf(`Note ${i + 3}.md`));
    ok(await sync());
    expect(inRepo()).toEqual(numbered(10).sort());
  });

  it("a folder that got other capitals here is as it was, also when two notes were deleted", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(10, "inbox/"), ...numbered(2)], { caseInsensitive: true });
    replace(mac, []);
    for (const path of numbered(10)) mac.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    ok(await sync());
    expect(inRepo()).toEqual(numbered(10, "Inbox/").sort());
  });

  it("and what is in it is not only here", async () => {
    const { mac, sync } = await inStep([...numbered(4, "inbox/"), ...numbered(8)], { caseInsensitive: true });
    replace(mac, []);
    for (const path of numbered(4)) mac.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    expect(asked(await sync())).toMatchObject({ of: 12, onlyHere: [] });
  });

  it("and what is no longer in it is missing: nothing is renamed on GitHub before that is settled", async () => {
    const { github, mac, sync } = await inStep(numbered(12, "inbox/"), { caseInsensitive: true });
    const head = github.head();
    replace(mac, []);
    for (const path of numbered(2)) mac.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    expect(asked(await sync())).toMatchObject({ of: 12, onlyHere: [], changed: [] });
    expect(github.head()).toBe(head);
  });

  it("nor is it missing while its files cannot be read", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(6, "scans/"), ...numbered(6)], { caseInsensitive: true });
    for (const path of numbered(6)) {
      mac.remove(`scans/${path}`);
      mac.write(`Scans/${path}`, textOf(`scans/${path}`));
      mac.unreadable.add(`Scans/${path}`);
    }
    ok(await sync());
    expect(inRepo()).toHaveLength(12);
  });

  it("it asks before a name is changed on either side", async () => {
    const { github, mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(12, "inbox/")], {
      caseInsensitive: true,
    });
    for (const path of numbered(12)) {
      phone.remove(`inbox/${path}`);
      phone.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    }
    ok(await syncPhone());
    const head = github.head();
    replace(mac, ["readme.md", "inbox/Note 1.md"]);
    asked(await sync());
    expect(github.head()).toBe(head);
    expect(mac.applied).toEqual([]);
  });

  it("what was changed on another device, or came here by another way, is not only here", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    phone.write("Note 12.md", "edited on the phone\n");
    phone.write("New.md", "new on the phone\n");
    ok(await syncPhone());
    mac.write("New.md", "new on the phone\n");
    expect(asked(await sync()).onlyHere).toEqual([]);
  });

  it("does not count what cannot be read", async () => {
    const { mac, sync } = await inStep(numbered(13));
    for (const path of numbered(5)) mac.remove(path);
    for (const path of numbered(12).slice(5)) {
      mac.write(path, textOf(path));
      mac.unreadable.add(path);
    }
    expect(asked(await sync())).toMatchObject({ of: 6 });
  });

  it("half is measured by what the repository still has", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(30));
    for (const path of numbered(20)) phone.take(path);
    ok(await syncPhone());
    for (const path of numbered(25).slice(20)) mac.remove(path);
    expect(asked(await sync())).toMatchObject({ of: 10 });
    expect(inRepo()).toHaveLength(10);
  });

  it.each([
    [9, "missing"],
    [10, "ok"],
  ] as const)("of %i notes two are gone, and none of the others is as it was: %s", async (count, status) => {
    const { mac, notes, sync } = await inStep(numbered(count));
    for (const path of notes) mac.write(path, `${path}, written anew\n`);
    for (const path of notes.slice(0, 2)) mac.remove(path);
    expect((await sync()).status).toBe(status);
  });

  it("says which files the repository has and which it has not, whoever made or deleted them there", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(12)], { caseInsensitive: true });
    phone.take("README.md");
    phone.write("New.md", "new on the phone\n");
    phone.write("Plan.md", "a plan on the phone\n");
    ok(await syncPhone());
    replace(mac, ["README.md", "New.md", "plan.md"]);
    expect(asked(await sync())).toMatchObject({ onlyHere: ["README.md"], changed: ["New.md", "plan.md"] });
  });

  it("what came here by another way, as the phone has it, does not differ", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12));
    phone.write("Note 12.md", "edited on the phone\n");
    phone.write("New.md", "new on the phone\n");
    ok(await syncPhone());
    replace(mac, []);
    mac.write("Note 12.md", "edited on the phone\n");
    mac.write("New.md", "new on the phone\n");
    expect(asked(await sync())).toMatchObject({ onlyHere: [], changed: [] });
  });
});

describe("what was deleted in doc-md itself has had its yes (#188)", () => {
  it("any number of notes, one by one or with their folder", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(30, "Work/"), ...numbered(12)]);
    mac.take("Work");
    for (const path of numbered(10)) mac.take(path);
    ok(await sync());
    expect(inRepo()).toEqual(["Note 11.md", "Note 12.md"]);
  });

  it("but a folder that only begins with the same name is another one", async () => {
    const { mac, sync } = await inStep([...numbered(2, "Work/"), ...numbered(10, "Workshop/")]);
    mac.take("Work");
    for (const path of numbered(10, "Workshop/")) mac.remove(path);
    expect(asked(await sync())).toMatchObject({ of: 10 });
  });

  it("the rest is measured without them", async () => {
    const { mac, sync } = await inStep(numbered(30));
    for (const path of numbered(20)) mac.take(path);
    for (const path of numbered(25)) mac.remove(path);
    const question = asked(await sync());
    expect(question.missing).toHaveLength(5);
    expect(question.of).toBe(10);
  });

  it("put back, and then gone with the folder: that is another matter", async () => {
    const { mac, sync, notes } = await inStep(numbered(8));
    const files = new Map(mac.files);
    for (const path of notes) mac.take(path);
    putBack(mac, files);
    for (const path of notes) mac.remove(path);
    expect(asked(await sync({ putBack: new Set(notes.map(looseKey)) })).missing).toHaveLength(8);
  });

  it("deleted in doc-md and then put back by another program: here like any other", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(30, "Work/"), ...numbered(10)]);
    const files = [...mac.files];
    mac.take("Work");
    mac.files = new Map(files);
    for (const path of numbered(5)) mac.remove(path);
    ok(await sync());
    expect(inRepo()).toHaveLength(35);
  });

  it("a note that was moved in doc-md does not stand for an equal one that is gone", async () => {
    const { mac, sync, inRepo } = await inStep([]);
    const notes = [...numbered(6, "Daily/"), ...numbered(6, "Work/")];
    for (const path of notes) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    mac.move("Daily", "Old");
    for (const path of numbered(6, "Work/")) mac.remove(path);
    expect(asked(await sync()).missing).toEqual(numbered(6, "Work/"));
    expect(inRepo()).toEqual(notes.sort());
  });

  it("deleted in doc-md, put back after the rest of the folder was renamed, and then gone: that is another matter", async () => {
    const { mac, sync, notes, inRepo } = await inStep([...numbered(10, "Work/"), "Work/Stays.md"]);
    const files = new Map(mac.files);
    for (const path of numbered(10, "Work/")) mac.take(path);
    mac.move("Work", "Old");
    putBack(mac, files);
    for (const path of numbered(10, "Work/")) mac.remove(path);
    expect(asked(await sync()).missing).toHaveLength(10);
    expect(inRepo()).toEqual(notes);
  });
});

describe("while the question is open (#188)", () => {
  it("nothing is sent or fetched, whatever happens on the other devices", async () => {
    const { github, mac, phone, sync, syncPhone } = await inStep(numbered(12));
    replace(mac);
    asked(await sync());
    phone.write("Note 1.md", "edited on the phone\n");
    phone.write("New.md", "new on the phone\n");
    ok(await syncPhone());
    const head = github.head();
    github.requests = [];

    asked(await sync());
    expect(github.requests.filter(({ method }) => method !== "GET")).toEqual([]);
    expect(github.head()).toBe(head);
    expect(mac.paths()).toEqual([OTHER]);
  });

  it("the other folder is not read again at every pass", async () => {
    const { mac, sync } = await inStep(numbered(12));
    replace(mac);
    asked(await sync());
    mac.hashed = [];
    asked(await sync());
    expect(mac.hashed.flat()).toEqual([]);
  });

  it("the right folder is back: sync carries on by itself", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac);
    asked(await sync());
    mac.files = files;
    ok(await sync());
    expect(inRepo()).toEqual(notes);

    // And the question is forgotten: a note deleted after that is one deleted note
    mac.remove("Note 1.md");
    ok(await sync());
    expect(inRepo()).not.toContain("Note 1.md");
  });

  it("the right folder comes back bit by bit: what is not there yet is not deleted, however little it is", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(30));
    const files = [...mac.files];
    replace(mac, []);
    asked(await sync());
    for (const back of [5, 20, 29]) {
      mac.files = new Map(files.slice(0, back));
      expect(asked(await sync()).missing).toHaveLength(30 - back);
      expect(inRepo()).toEqual(notes);
    }
    mac.files = new Map(files);
    ok(await sync());
    expect(inRepo()).toEqual(notes);
  });

  it("the same when the pass in between could not reach GitHub, or sees a hidden folder for the first time", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(30));
    const files = [...mac.files];
    replace(mac, []);
    asked(await sync());
    mac.files = new Map(files.slice(0, 29));
    mac.leftOut.set(".obsidian", "hidden");
    mac.offline = true;
    expect(await sync()).toMatchObject({ status: "offline" });
    mac.offline = false;
    asked(await sync());
    expect(inRepo()).toEqual(notes);
  });

  it("a pass that did not get as far does not say that there is nothing to ask", async () => {
    const { mac, sync } = await inStep(numbered(12));
    replace(mac);
    mac.offline = true;
    const result = await sync();
    expect(result.status).toBe("offline");
    expect(result.missing).toBeUndefined();
  });

  it("says what is left out here, as ever", async () => {
    const { mac, sync } = await inStep(numbered(12));
    replace(mac, []);
    mac.leftOut.set("Note 12.md", "cloud");
    const result = await sync();
    asked(result);
    expect(result.excluded).toEqual([{ path: "Note 12.md", reason: "in iCloud only at the moment" }]);
  });

  it("the right folder is back, and there is news from another device: that is fetched", async () => {
    const { mac, phone, notes, sync, syncPhone, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac);
    asked(await sync());
    phone.write("New.md", "new on the phone\n");
    ok(await syncPhone());
    asked(await sync());
    mac.files = files;
    ok(await sync());
    expect(mac.paths()).toEqual(["New.md", ...notes]);

    // And the question is forgotten
    mac.remove("Note 1.md");
    ok(await sync());
    expect(inRepo()).not.toContain("Note 1.md");
  });

  it("what is still here is not read again at every pass", async () => {
    const { mac, sync } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    asked(await sync());
    mac.hashed = [];
    asked(await sync());
    expect(mac.hashed.flat()).toEqual([]);
  });

  it.each([undefined, "restore", "delete"] as const)(
    "the right folder is back, and the connection breaks after that: the question is gone (%s)",
    async (kind) => {
      const { github, mac, sync } = await inStep(numbered(12));
      const files = new Map(mac.files);
      replace(mac, []);
      const question = asked(await sync());
      mac.files = files;
      mac.write("New.md", "new\n");
      github.intercept = (method) => {
        if (method !== "GET") throw new NetworkError();
      };
      const result = await sync(kind && { answer: { kind, question } });
      expect(result.status).toBe("offline");
      expect(result.missing).toBeNull();
    },
  );

  it("says what this device cannot hold", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12), { windowsPaths: true });
    phone.write("What?.md", "a name that Windows refuses\n");
    ok(await syncPhone());
    replace(mac, []);
    const result = await sync();
    asked(result);
    expect(result.excluded.map(({ path }) => path)).toEqual(["What?.md"]);
  });
});

describe('the answer "Bring them back" (#188)', () => {
  it("fetches all of them, sends what is only here, and deletes nothing", async () => {
    const { mac, phone, notes, sync, syncPhone, inRepo } = await inStep(numbered(12));
    replace(mac);
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    const all = [...notes, OTHER].sort();
    expect(mac.paths()).toEqual(all);
    expect(inRepo()).toEqual(all);
    for (const path of notes) expect(mac.text(path)).toBe(textOf(path));
    ok(await syncPhone());
    expect(phone.paths()).toEqual(all);

    // From then on they are notes like any other
    ok(await sync());
    mac.remove("Note 1.md");
    ok(await sync());
    expect(inRepo()).not.toContain("Note 1.md");
  });

  it("a note of the same name in the other folder replaces nothing: both are kept", async () => {
    const { github, mac, sync } = await inStep(["README.md", ...numbered(11)]);
    replace(mac, ["README.md"]);
    const question = asked(await sync());
    const result = ok(await sync({ answer: { kind: "restore", question } }));
    expect(result.conflicts).toHaveLength(1);
    const { copyPath } = result.conflicts[0];
    expect(isConflictCopy(copyPath)).toBe(true);
    for (const text of [github.text(copyPath), mac.text(copyPath)]) expect(text).toBe(textOf("README.md"));
  });

  it("nor does an empty file in there stand for an empty note of this vault", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    mac.write("Empty.md", "");
    ok(await sync());
    replace(mac, []);
    mac.write("Untitled.md", "");
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo()).toEqual(["Empty.md", ...notes, "Untitled.md"]);
    expect(mac.paths()).toEqual(["Empty.md", ...notes, "Untitled.md"]);
  });

  it("brings the newest version, and what is new elsewhere", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    phone.write("Note 1.md", "edited on the phone\n");
    phone.write("New.md", "new on the phone\n");
    ok(await syncPhone());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.text("Note 1.md")).toBe("edited on the phone\n");
    expect(mac.text("New.md")).toBe("new on the phone\n");
  });

  it.each([
    ["more", 30],
    ["fewer", 12],
  ])("%s are missing by then: none of them is deleted", async (_, missing) => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(30));
    const files = [...mac.files];
    mac.files = new Map(files.slice(20));
    const question = asked(await sync());
    mac.files = new Map(files.slice(missing));
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo()).toEqual(notes);
    expect(mac.paths()).toEqual(notes);
  });

  it("the right folder is back by then: an ordinary pass, and no copy of what was edited here", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac);
    const question = asked(await sync());
    mac.files = files;
    mac.write("Note 1.md", "edited here\n");
    expect(ok(await sync({ answer: { kind: "restore", question } })).conflicts).toEqual([]);
    expect(github.text("Note 1.md")).toBe("edited here\n");
    expect(inRepo()).toEqual(notes);
  });

  it("works for notes of which nobody knows whether they are in a hidden folder", async () => {
    const { mac, notes, sync, inRepo } = await inStep([...numbered(6, "Work/"), ...numbered(6, "Home/")]);
    replace(mac, []);
    mac.leftOut.set(".git", "hidden");
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.paths()).toEqual(notes);
    expect(inRepo()).toEqual(notes);
  });

  it("the connection breaks on the way: it is answered all the same, and the next pass brings the rest", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(30));
    replace(mac, []);
    const question = asked(await sync());
    let left = 10;
    github.intercept = (_, path) => {
      if (path.includes("blobs/") && left-- <= 0) throw new NetworkError();
    };
    const result = await sync({ answer: { kind: "restore", question } });
    expect(result.status).toBe("offline");
    expect(result.missing).toBeNull();
    github.intercept = null;
    ok(await sync());
    expect(mac.paths()).toEqual(notes);
    expect(inRepo()).toEqual(notes);
  });

  it("the notes that are still here sync as ever: no copies, and no deleted one comes back", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    const question = asked(await sync());
    phone.write("Note 11.md", "edited on the phone\n");
    phone.remove("Note 12.md");
    ok(await syncPhone());
    expect(ok(await sync({ answer: { kind: "restore", question } })).conflicts).toEqual([]);
    expect(mac.text("Note 11.md")).toBe("edited on the phone\n");
    expect(mac.paths()).toEqual(numbered(11).sort());
    expect(inRepo()).toEqual(numbered(11).sort());
  });

  it("a note deleted elsewhere was not moved to one that is brought back with the same text", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12));
    mac.write("One.md", SAME, NOON - HOUR);
    mac.write("Two.md", SAME, NOON - HOUR);
    ok(await sync());
    ok(await syncPhone());
    for (const path of [...numbered(11), "One.md"]) mac.remove(path);
    const question = asked(await sync());
    phone.remove("Two.md");
    ok(await syncPhone());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.applied.filter(({ kind }) => kind === "delete")).toMatchObject([{ path: "Two.md", moved: false }]);
  });

  it("all but one are back by then: Bring them back brings that one too", async () => {
    const { mac, phone, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    asked(await sync());
    mac.files = new Map(phone.files);
    mac.remove("Note 1.md");
    const question = asked(await sync());
    expect(question.missing).toEqual(["Note 1.md"]);
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.paths()).toEqual(notes);
    expect(inRepo()).toEqual(notes);
  });

  it("Bring them back: what another program has renamed stays renamed, and is not called new", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(12, "Lost/"), ...numbered(6, "Work/")]);
    for (const path of numbered(12, "Lost/")) mac.remove(path);
    for (const path of numbered(6)) {
      mac.remove(`Work/${path}`);
      mac.write(`Jobs/${path}`, textOf(`Work/${path}`), NOON - HOUR);
    }
    const question = asked(await sync());
    expect(question).toMatchObject({ of: 18, onlyHere: [], changed: [] });
    expect(question.missing).toHaveLength(12);
    ok(await sync({ answer: { kind: "restore", question } }));
    const after = [...numbered(6, "Jobs/"), ...numbered(12, "Lost/")].sort();
    expect(mac.paths()).toEqual(after);
    expect(inRepo()).toEqual(after);
  });

  it("the right folder is back by then, with one note renamed and one edited: no copies", async () => {
    const { github, mac, phone, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    mac.files = new Map(phone.files);
    mac.remove("Note 2.md");
    mac.write("Two.md", textOf("Note 2.md"), NOON - HOUR);
    mac.write("Note 1.md", "edited here\n");
    expect(ok(await sync({ answer: { kind: "restore", question } })).conflicts).toEqual([]);
    expect(github.text("Note 1.md")).toBe("edited here\n");
    expect(inRepo()).not.toContain("Note 2.md");
  });

  it.each([
    ["the missing notes", false],
    ["another folder, nothing missing that GitHub has", true],
  ])('"Bring them back" breaks off before anything was done: the question stands (%s)', async (_, renamed) => {
    const { github, mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(12, "Work/")], { caseInsensitive: true });
    if (renamed) phone.move("Work", "Jobs");
    ok(await syncPhone());
    replace(mac, ["readme.md", OTHER]); // its new spelling is sent to GitHub first
    const question = asked(await sync());
    expect(question.missing).toHaveLength(renamed ? 0 : 12);
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    const result = await sync({ answer: { kind: "restore", question } });
    expect(result.status).toBe("offline");
    expect(result.missing).toBeUndefined();
    expect(mac.applied).toEqual([]);
  });
});

describe('the answer "Delete them everywhere" (#188)', () => {
  it("deletes those that were shown, and sends what is only here", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    mac.write("New.md", "new\n");
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "delete", question } }));
    const left = ["New.md", "Note 10.md", "Note 11.md", "Note 12.md", "Note 9.md"];
    expect(inRepo()).toEqual(left);
    ok(await syncPhone());
    expect(phone.paths()).toEqual(left);
    ok(await sync());
  });

  it("does not get as far as GitHub: the question stands, and is asked again", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    const result = await sync({ answer: { kind: "delete", question } });
    expect(result.status).toBe("offline");
    expect(result.missing).toBeUndefined();
    github.intercept = null;
    expect(asked(await sync()).missing).toHaveLength(12);
    expect(inRepo()).toEqual(notes);
  });

  it("a few more that are gone by then go along, as they would without a question", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(40));
    for (const path of numbered(20)) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(23)) mac.remove(path);
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toHaveLength(17);
  });

  it("the whole folder is gone by then: it asks again, with the new numbers, and has deleted nothing", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(40));
    for (const path of numbered(20)) mac.remove(path);
    const question = asked(await sync());
    replace(mac, []);
    expect(asked(await sync({ answer: { kind: "delete", question } })).missing).toHaveLength(40);
    expect(inRepo()).toEqual(notes);
  });

  it("the right folder is back by then: nothing is deleted", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac, []);
    const question = asked(await sync());
    mac.files = files;
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(notes);
  });

  it("a note that was edited on another device meanwhile comes back: an edit beats a delete", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    phone.write("Note 1.md", "edited on the phone\n");
    ok(await syncPhone());
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(["Note 1.md"]);
    expect(mac.text("Note 1.md")).toBe("edited on the phone\n");
  });

  it("works for notes of which nobody knows whether they are in a hidden folder", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(6, "Work/"), ...numbered(6, "Home/")]);
    replace(mac, []);
    mac.leftOut.set(".git", "hidden");
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual([]);
    expect(mac.paths()).toEqual([]);
  });

  it("is good for the same notes when their folder gets other capitals in the same pass", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12, "inbox/"), { caseInsensitive: true });
    for (const path of numbered(8, "inbox/")) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(12)) {
      phone.remove(`inbox/${path}`);
      phone.write(`Inbox/${path}`, textOf(`inbox/${path}`), NOON - HOUR);
    }
    ok(await syncPhone());
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(numbered(12, "Inbox/").slice(8).sort());
  });

  it("others are missing by then: it asks again, and has deleted none of them", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(40));
    const files = [...mac.files];
    mac.files = new Map(files.slice(20));
    const question = asked(await sync());
    mac.files = new Map(files.slice(0, 20));
    asked(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(notes);
  });

  it.each([
    [40, 24, 32],
    [12, 8, 12],
  ])("of %i, %i were shown and %i are gone by then: the rest is measured by itself", async (count, shown, gone) => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(count));
    for (const path of numbered(shown)) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(gone)) mac.remove(path);
    expect(asked(await sync({ answer: { kind: "delete", question } })).missing).toHaveLength(gone);
    expect(inRepo()).toEqual(notes);
  });

  it("a delete that did not reach GitHub still stands as a question, also when other notes were brought back first", async () => {
    const { github, mac, sync } = await inStep([...numbered(10, "Gone/"), ...numbered(3, "Work/"), ...numbered(7)]);
    for (const path of numbered(10, "Gone/")) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(3, "Work/")) mac.remove(path);
    mac.leftOut.set(".Work", "hidden");
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    const result = await sync({ answer: { kind: "delete", question } });
    expect(result.status).toBe("offline");
    expect(result.written.sort()).toEqual(numbered(3, "Work/"));
    expect(result.missing).toBeUndefined();
  });

  it("notes that went out of sight while the question was on the screen are not deleted with the others", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(10, "Gone/"), ...numbered(3, "Work/"), ...numbered(7)]);
    for (const path of numbered(10, "Gone/")) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(3, "Work/")) mac.remove(path);
    mac.leftOut.set(".Work", "hidden");
    asked(await sync());
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual([...numbered(7), ...numbered(3, "Work/")]);
  });

  it("a delete that breaks off after other notes were fetched: it goes on asking until the last file is back", async () => {
    const { github, mac, sync, inRepo } = await inStep([...numbered(10, "Gone/"), ...numbered(3, "Work/"), ...numbered(7)]);
    const files = new Map(mac.files);
    for (const path of numbered(10, "Gone/")) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(3, "Work/")) mac.remove(path);
    mac.leftOut.set(".Work", "hidden");
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    expect((await sync({ answer: { kind: "delete", question } })).status).toBe("offline");
    github.intercept = null;
    for (const path of numbered(8, "Gone/")) mac.files.set(path, files.get(path)!);
    expect(asked(await sync()).missing).toEqual(["Gone/Note 9.md", "Gone/Note 10.md"]);
    expect(inRepo()).toHaveLength(20);
  });

  it("another device was faster, and then the connection breaks: the delete still stands as a question", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac, []);
    const question = asked(await sync());
    let wasFaster = false;
    github.intercept = (method) => {
      if (method === "GET") return;
      if (wasFaster) throw new NetworkError();
      if (method !== "PATCH") return;
      wasFaster = true;
      const body = JSON.stringify({ message: "Update is not a fast forward" });
      return { status: 422, body, etag: null, retryAfter: null, rateLimitReset: null, rateLimitRemaining: null };
    };
    const result = await sync({ answer: { kind: "delete", question } });
    expect(result.status).toBe("offline");
    expect(result.missing).toBeUndefined();
    github.intercept = null;
    mac.files = files;
    mac.remove("Note 1.md");
    expect(asked(await sync()).missing).toEqual(["Note 1.md"]);
    expect(inRepo()).toEqual(notes);
  });
});

describe("files that the question did not show (#188)", () => {
  it.each(["restore", "delete"] as const)("another folder has come meanwhile: it asks again and sends none of it (%s)", async (kind) => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    replace(mac, numbered(40, "Private/"));
    expect(asked(await sync({ answer: { kind, question } })).onlyHere).toHaveLength(40);
    expect(inRepo()).toEqual(notes);
  });

  it("a note written while the question was open is no reason to ask again", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    mac.write("Jotted down.md", "meanwhile\n");
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo()).toEqual(["Jotted down.md", ...notes]);
  });

  it.each(["restore", "delete"] as const)("the other folder has many files, and they were shown: the answer is enough (%s)", async (kind) => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    const others = numbered(40, "Other/");
    replace(mac, others);
    const question = asked(await sync());
    expect(question.onlyHere).toHaveLength(40);
    ok(await sync({ answer: { kind, question } }));
    expect(inRepo()).toEqual([...(kind === "restore" ? notes : []), ...others].sort());
  });

  it("a third folder, with as many files as the one that was shown: it asks again", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, numbered(40, "Other/"));
    const question = asked(await sync());
    replace(mac, numbered(40, "Private/"));
    expect(asked(await sync({ answer: { kind: "restore", question } })).onlyHere).toEqual(numbered(40, "Private/"));
    expect(inRepo()).toEqual(notes);
  });

  it.each([
    [4, "ok"],
    [5, "missing"],
  ] as const)("%i files that were not shown: %s", async (count, status) => {
    const { mac, sync } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    replace(mac, numbered(count, "Private/"));
    expect((await sync({ answer: { kind: "restore", question } })).status).toBe(status);
  });

  it("files that were shown are the same ones when their folder gets other capitals", async () => {
    const { mac, sync } = await inStep(numbered(12), { caseInsensitive: true });
    replace(mac, numbered(6, "Other/"));
    const question = asked(await sync());
    replace(mac, numbered(6, "other/"));
    ok(await sync({ answer: { kind: "restore", question } }));
  });

  it("another folder has come meanwhile, with files by the names of ours: it asks again", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    replace(mac, numbered(6));
    expect(asked(await sync({ answer: { kind: "delete", question } })).changed).toHaveLength(6);
    expect(inRepo()).toEqual(notes);
    expect(github.text("Note 1.md")).toBe(textOf("Note 1.md"));
  });
});

describe("the app ends while notes are being brought back (#292)", () => {
  /** After `count` more notes, nothing reaches GitHub, the disk or the record any more. Returns what starts the app again. */
  function endsAfter(vault: MemoryVault, count: number): () => void {
    const { saveState } = vault;
    let ended = false;
    vault.saveState = async (state) => {
      if (ended) throw new Error("the app has ended");
      await saveState.call(vault, state);
    };
    vault.beforeApply = () => {
      if (count-- > 0) return;
      ended = true;
      throw new Error("the app has ended");
    };
    return () => {
      vault.beforeApply = null;
      vault.saveState = saveState;
    };
  }

  const gone = {
    "their folder was renamed to a hidden one": async (mac: MemoryVault) => void mac.leftOut.set(".Work", "hidden"),
    "a link to them was taken away": async (mac: MemoryVault, sync: () => Promise<PassResult>) => {
      mac.leftOut.set("Work", "link");
      ok(await sync());
      mac.leftOut.clear();
    },
  };

  it.each(Object.entries(gone))("%s: the others are not deleted", async (_, go) => {
    const { mac, notes, sync, inRepo } = await inStep([...numbered(20, "Work/"), ...numbered(30, "Home/")]);
    for (const path of numbered(20, "Work/")) mac.remove(path);
    await go(mac, sync);
    const start = endsAfter(mac, 8);
    expect((await sync()).status).toBe("error");
    expect(mac.paths().length).toBeGreaterThan(30);
    expect(mac.paths().length).toBeLessThan(50);
    start();
    ok(await sync());
    expect(inRepo()).toEqual(notes);
    expect(mac.paths()).toEqual(notes);
  });

  it("they were asked about: the answer still counts after the restart", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(30));
    replace(mac, []);
    const question = asked(await sync());
    const start = endsAfter(mac, 20);
    await sync({ answer: { kind: "restore", question } });
    start();
    ok(await sync());
    expect(inRepo()).toEqual(notes);
    expect(mac.paths()).toEqual(notes);
  });

  it("the app ends before the first one is back", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    const start = endsAfter(mac, 0);
    await sync({ answer: { kind: "restore", question } });
    expect(mac.paths()).toEqual([]);
    start();
    ok(await sync());
    expect(mac.paths()).toEqual(notes);
    expect(inRepo()).toEqual(notes);
  });

  it("after that start, one deleted note is one deleted note", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    const question = asked(await sync());
    const start = endsAfter(mac, 3);
    await sync({ answer: { kind: "restore", question } });
    start();
    mac.remove("Note 12.md");
    ok(await sync());
    expect(inRepo()).toEqual(numbered(11).sort());
  });
});

/**
 * What the independent review of the first version found: each of these is a
 * place where two rules meet that were right by themselves.
 */
describe("where two rules meet (#188)", () => {
  /** The phone's text for a file that somebody else's folder has under the same name. */
  const README = "README.md";

  it("a delete that breaks off while it is sent: it goes on asking until the last file is back", async () => {
    const { github, mac, phone, notes, sync, inRepo } = await inStep(numbered(30));
    replace(mac, []);
    const question = asked(await sync());
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    expect((await sync({ answer: { kind: "delete", question } })).status).toBe("offline");
    github.intercept = null;
    mac.files = new Map(phone.files);
    mac.remove("Note 29.md");
    mac.remove("Note 30.md");
    expect(asked(await sync()).missing).toHaveLength(2);
    expect(inRepo()).toEqual(notes);
  });

  it("files that cannot be deleted now are not asked about: another folder has that name in other capitals", async () => {
    const { mac, phone, sync, syncPhone } = await inStep([...numbered(10, "inbox/"), ...numbered(5)], {
      caseInsensitive: true,
    });
    mac.oneSpelling = true;
    phone.write("Inbox/New.md", "From another device\n", NOON);
    ok(await syncPhone());
    for (const path of numbered(10, "inbox/")) mac.remove(path);
    ok(await sync());
    ok(await sync());
  });

  // Which of two spellings a device leaves out depends on what it has. So what is
  // counted has to be what would be deleted, or a whole folder goes without a question
  it.each([
    ["inbox/", "Inbox/"],
    ["Inbox/", "inbox/"],
  ])("unless they can: a new file is in the emptied %s, and GitHub has a %s as well", async (folder, other) => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep([...numbered(10, folder), ...numbered(5)], {
      caseInsensitive: true,
    });
    mac.oneSpelling = true;
    phone.write(`${other}New.md`, "From another device\n", NOON);
    ok(await syncPhone());
    const before = inRepo();
    for (const path of numbered(10, folder)) mac.remove(path);
    mac.write(`${folder}Fresh.md`, "Only here\n", NOON);
    expect(asked(await sync()).missing).toHaveLength(10);
    expect(inRepo()).toEqual(before);
  });

  it("another program has written every note anew, and two are gone: no question in a large vault", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(40));
    for (const path of numbered(40)) mac.write(path, `${textOf(path)}Tidied.\n`, NOON);
    mac.remove("Note 1.md");
    mac.remove("Note 2.md");
    expect(ok(await sync()).conflicts).toEqual([]);
    expect(inRepo()).toHaveLength(38);
  });

  it("files that differ here are not called files that only this folder has", async () => {
    const { mac, sync } = await inStep([README, ...numbered(12)]);
    replace(mac, [README, OTHER]);
    expect(asked(await sync())).toMatchObject({ onlyHere: [OTHER], changed: [README] });
  });

  it("Bring them back: what was deleted or renamed in doc-md meanwhile stays as it is", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(12, "Lost/"), ...numbered(6), ...numbered(4, "Work/")]);
    for (const path of numbered(12, "Lost/")) mac.remove(path);
    asked(await sync());
    mac.take("Note 1.md");
    mac.move("Note 2.md", "Renamed.md");
    mac.move("Work", "Jobs");
    mac.write("Jobs/Note 1.md", "Written in, after that\n", NOON);
    const question = asked(await sync());
    // Whether the one that was written in is still the same file, nobody can tell: it gets its old version, too
    expect(question).toMatchObject({ onlyHere: ["Jobs/Note 1.md"], changed: [] });
    expect(question.missing).toHaveLength(13);
    const result = ok(await sync({ answer: { kind: "restore", question } }));
    expect(result.pulled).toBe(13);
    const after = [...numbered(12, "Lost/"), ...numbered(6).slice(2), ...numbered(4, "Jobs/"), "Work/Note 1.md", "Renamed.md"].sort();
    expect(mac.paths()).toEqual(after);
    expect(inRepo()).toEqual(after);
  });

  it("an empty note that seems to be renamed is brought back: its name is all there is to it", async () => {
    const { mac, sync, github } = await inStep(numbered(12));
    mac.write("Buy milk.md", "", NOON - HOUR);
    ok(await sync());
    replace(mac, []);
    mac.write("Untitled.md", "", NOON - HOUR);
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.paths()).toContain("Buy milk.md");
    expect(github.paths()).toContain("Buy milk.md");
  });

  describe("the phone renames the missing notes while another folder is in the place of the vault", () => {
    async function renamedElsewhere() {
      const vault = await inStep([README, ...numbered(12, "Work/")]);
      const { mac, phone, syncPhone } = vault;
      replace(mac, [README, "Private/Diary.md"]);
      const renameOnPhone = async () => {
        phone.move("Work", "Jobs");
        ok(await syncPhone());
      };
      const untouched = async () => {
        ok(await syncPhone());
        expect(phone.text(README)).toBe(textOf(README));
        expect(phone.paths()).toEqual([README, ...numbered(12, "Jobs/")].sort());
      };
      return { ...vault, renameOnPhone, untouched };
    }

    it("the question stays, though nothing is missing that GitHub has", async () => {
      const { sync, renameOnPhone, untouched } = await renamedElsewhere();
      asked(await sync());
      await renameOnPhone();
      expect(asked(await sync())).toMatchObject({ missing: [], onlyHere: ["Private/Diary.md"], changed: [README] });
      await untouched();
    });

    it("it comes up, if that was before the first look", async () => {
      const { sync, renameOnPhone, untouched } = await renamedElsewhere();
      await renameOnPhone();
      expect(asked(await sync()).missing).toEqual([]);
      await untouched();
    });

    it("the answer then brings what there is now, and replaces nothing", async () => {
      const { mac, phone, sync, syncPhone, renameOnPhone } = await renamedElsewhere();
      await renameOnPhone();
      const question = asked(await sync());
      ok(await sync({ answer: { kind: "restore", question } }));
      ok(await syncPhone());
      for (const vault of [mac, phone]) {
        const texts = vault.paths().map((path) => vault.text(path));
        expect(texts).toContain(textOf(README));
        expect(texts).toContain(`${README}: not for this repository\n`);
        expect(vault.paths()).toEqual(expect.arrayContaining(numbered(12, "Jobs/")));
      }
    });

    it("nothing to send from here: then there is nothing to ask either", async () => {
      const { mac, sync, renameOnPhone } = await renamedElsewhere();
      replace(mac, []);
      asked(await sync());
      await renameOnPhone();
      mac.write(README, textOf(README), NOON - HOUR);
      ok(await sync());
      expect(mac.paths()).toEqual([README, ...numbered(12, "Jobs/")].sort());
    });
  });

  it("the other device has deleted all notes, and the app ended in the middle of that here: no question", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    for (const path of phone.paths()) phone.take(path);
    ok(await syncPhone());
    for (const path of numbered(12)) mac.remove(path); // carried out, and not recorded
    ok(await sync());
    expect(inRepo()).toEqual([]);
  });

  const unseen: Record<string, (mac: MemoryVault) => void> = {
    "only in iCloud": (mac) => mac.leftOut.set(README, "cloud"),
    "in use by another program": (mac) => mac.unreadable.add(README),
  };
  it.each(Object.entries(unseen))("a file of the other folder is %s at that moment: it replaces nothing later", async (_, hide) => {
    const { mac, phone, sync, syncPhone } = await inStep([README, ...numbered(11)]);
    replace(mac, [README]);
    hide(mac);
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    ok(await sync());
    mac.leftOut.clear();
    mac.unreadable.clear();
    expect(ok(await sync()).conflicts).toHaveLength(1);
    ok(await syncPhone());
    expect(phone.paths().map((path) => phone.text(path))).toContain(textOf(README));
  });

  it("notes that were moved here and deleted elsewhere are sent: so the question shows them", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep([...numbered(12, "Lost/"), ...numbered(7, "Work/")]);
    mac.move("Work", "Jobs");
    for (const path of numbered(12, "Lost/")) mac.remove(path);
    phone.take("Work");
    ok(await syncPhone());
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo().filter((path) => path.startsWith("Jobs/"))).toEqual(numbered(7, "Jobs/"));
    expect(question.onlyHere).toEqual(numbered(7, "Jobs/"));
  });

  it("notes are brought back while a folder waits for its new capitals: it still gets them later", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(["inbox/Plan.md", ...numbered(12)], { caseInsensitive: true });
    mac.oneSpelling = true;
    for (const path of numbered(12)) mac.remove(path);
    mac.write("inbox/Plan.md", "edited here\n", NOON);
    phone.move("inbox", "Inbox");
    ok(await syncPhone());
    const { applyLocal } = mac;
    mac.applyLocal = async (change) => (change.kind === "respell" ? "skipped" : applyLocal.call(mac, change));
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    mac.applyLocal = applyLocal;
    ok(await sync());
    expect(ok(await sync()).excluded).toEqual([]);
    expect(inRepo().filter((path) => /^inbox/i.test(path))).toEqual(["Inbox/Plan.md"]);
  });

  it.each(["take", "move"] as const)("Bring them back: a folder deleted or moved in doc-md stays so, also if a hidden folder is new (%s)", async (how) => {
    const { mac, sync, inRepo } = await inStep([...numbered(12, "Lost/"), ...numbered(4, "Work/"), ...numbered(6)]);
    for (const path of numbered(12, "Lost/")) mac.remove(path);
    mac.leftOut.set(".obsidian", "hidden");
    if (how === "take") mac.take("Work");
    else mac.move("Work", "Jobs");
    const question = asked(await sync());
    expect(question.missing).toHaveLength(12);
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("an empty file that either answer sends is shown", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    mac.write("Buy milk.md", "", NOON - HOUR);
    ok(await sync());
    replace(mac, []);
    mac.write("Untitled.md", "", NOON - HOUR);
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo()).toContain("Untitled.md");
    expect(question.onlyHere).toEqual(["Untitled.md"]);
  });

  it("asked, and then another folder is there; the phone has renamed the one file that it lacks", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(["README.md", "TODO.md", "Plan.md"]);
    replace(mac, []);
    asked(await sync());
    phone.move("Plan.md", "Idea.md");
    ok(await syncPhone());
    replace(mac, ["README.md", "TODO.md"]);
    expect(asked(await sync())).toMatchObject({ missing: [], changed: ["README.md", "TODO.md"] });
    ok(await syncPhone());
    expect(phone.text("README.md")).toBe(textOf("README.md"));
  });

  it.each([
    ["only files of its own", ["Private/Diary.md"], 12],
    ["only files by the names of ours", ["README.md"], 12],
    ["both, and the vault is a small one", ["README.md", "Private/Diary.md"], 3],
  ])("the phone has renamed the missing notes, and the other folder has %s: it asks", async (_, files, count) => {
    const { github, mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(count, "Work/")]);
    replace(mac, files);
    phone.move("Work", "Jobs");
    ok(await syncPhone());
    const head = github.head();
    asked(await sync());
    expect(github.head()).toBe(head);
  });

  it("what was deleted in doc-md before does not make another folder look like this one", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(9, "Work/"), ...numbered(20, "Old/")]);
    mac.take("Old");
    replace(mac, ["README.md", OTHER]);
    phone.move("Work", "Jobs");
    ok(await syncPhone());
    expect(asked(await sync())).toMatchObject({ missing: [], onlyHere: [OTHER], changed: ["README.md"] });
    ok(await syncPhone());
    expect(phone.text("README.md")).toBe(textOf("README.md"));
  });

  it("the other folder has many files by the names of ours, and they were shown: the answer is enough", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, numbered(6));
    const question = asked(await sync());
    expect(question.changed).toHaveLength(6);
    expect(ok(await sync({ answer: { kind: "restore", question } })).conflicts).toHaveLength(6);
    expect(inRepo()).toEqual(expect.arrayContaining(notes));
  });

  it("the right folder is back, with one note as it was and the others written anew: there is nothing to ask", async () => {
    const { mac, sync, inRepo, notes } = await inStep(numbered(4));
    const files = new Map(mac.files);
    replace(mac, []);
    asked(await sync());
    mac.files = files;
    for (const path of notes.slice(1)) mac.write(path, `${textOf(path)}Tidied.\n`);
    ok(await sync());
    expect(inRepo()).toEqual(notes);
  });

  it("all of them were edited elsewhere: they are back, the question is gone, and one deleted note is one", async () => {
    const { mac, phone, notes, sync, syncPhone, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    for (const path of notes) phone.write(path, `${path}, edited on the phone\n`);
    ok(await syncPhone());
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(mac.paths()).toEqual(notes);
    mac.remove("Note 1.md");
    ok(await sync());
    expect(inRepo()).not.toContain("Note 1.md");
  });

  it("five were deleted here and elsewhere, the other seven written anew: most are still there", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    for (const path of numbered(5)) phone.take(path);
    ok(await syncPhone());
    for (const path of numbered(5)) mac.remove(path); // carried out, and not recorded
    for (const path of numbered(12).slice(5)) mac.write(path, `${textOf(path)}Tidied.\n`);
    ok(await sync());
    expect(inRepo()).toEqual(numbered(12).slice(5).sort());
  });

  it("the first half was deleted, and the other notes got their names", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    for (const [i, path] of numbered(6).entries()) mac.write(path, textOf(`Note ${i + 7}.md`));
    ok(await sync());
    expect(inRepo()).toEqual(numbered(6).sort());
  });

  it("of equal notes, those that are in the repository are the ones that were renamed", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(["a.md"]);
    for (const path of [...numbered(6, "Daily/"), ...numbered(6, "Work/")]) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    ok(await syncPhone());
    phone.take("Daily");
    ok(await syncPhone());
    for (const path of numbered(6, "Daily/")) mac.remove(path); // carried out, and not recorded
    for (const path of numbered(6)) {
      mac.remove(`Work/${path}`);
      mac.write(`Jobs/${path}`, SAME, NOON - HOUR);
    }
    ok(await sync());
    expect(inRepo()).toEqual([...numbered(6, "Jobs/"), "a.md"]);
  });

  it("notes that were moved in doc-md are here as they were, also in a small vault", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(5, "Work/"));
    mac.move("Work", "Jobs");
    for (const path of numbered(2, "Jobs/")) mac.remove(path);
    ok(await sync());
    expect(inRepo()).toEqual(numbered(5, "Jobs/").slice(2));
  });

  it("a few more that are gone by then go along, also if only a few are left", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    const question = asked(await sync());
    for (const path of numbered(10)) mac.remove(path);
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(["Note 11.md", "Note 12.md"]);
  });

  /** On the phone, `folder` gets a capital letter. */
  async function capital(phone: MemoryVault, folder: string) {
    for (const path of phone.paths().filter((name) => name.startsWith(`${folder}/`))) {
      phone.write(path[0].toUpperCase() + path.slice(1), phone.text(path)!, NOON - HOUR);
      phone.remove(path);
    }
  }

  it("files that cannot be deleted now are not asked about, also in a folder that the phone has renamed", async () => {
    const { mac, phone, sync, syncPhone } = await inStep([...numbered(10, "work/inbox/"), "work/Plan.md", ...numbered(4)], {
      caseInsensitive: true,
    });
    mac.oneSpelling = true;
    await capital(phone, "work");
    phone.write("Work/Inbox/New.md", "From another device\n", NOON);
    ok(await syncPhone());
    for (const path of numbered(10, "work/inbox/")) mac.remove(path);
    ok(await sync());
  });

  it("what is in iCloud only does not count, also if the phone has deleted it and renamed the folder", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(7, "inbox/")], { caseInsensitive: true });
    for (const path of numbered(6, "inbox/")) phone.take(path);
    await capital(phone, "inbox");
    ok(await syncPhone());
    for (const path of numbered(6, "inbox/")) {
      mac.remove(path);
      mac.leftOut.set(path, "cloud");
    }
    for (const path of ["README.md", "inbox/Note 7.md"]) mac.write(path, `${path}, written anew\n`);
    ok(await sync());
  });

  it("a folder that got other capitals here and cannot be read is there, also if the phone has deleted it", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(["README.md", ...numbered(6, "scans/")], { caseInsensitive: true });
    phone.take("scans");
    ok(await syncPhone());
    for (const path of numbered(6)) {
      mac.remove(`scans/${path}`);
      mac.write(`Scans/${path}`, textOf(`scans/${path}`));
      mac.unreadable.add(`Scans/${path}`);
    }
    mac.write("README.md", "written anew\n");
    ok(await sync());
  });

  it("it asks before a name is changed, also if which of two spellings stays depends on the new name", async () => {
    const { github, mac, phone, sync, syncPhone } = await inStep(
      [...numbered(10, "work/inbox/"), "work/Plan.md", ...numbered(4)],
      { caseInsensitive: true },
    );
    mac.oneSpelling = true;
    for (const path of phone.paths().filter((name) => name.startsWith("work/"))) {
      phone.write(`W${path.slice(1)}`, phone.text(path)!, NOON - HOUR);
      phone.remove(path);
    }
    phone.write("Work/Inbox/New.md", "From another device\n", NOON);
    ok(await syncPhone());
    const head = github.head();
    for (const path of numbered(10, "work/inbox/")) mac.remove(path);
    mac.write("work/inbox/Fresh.md", "Only here\n", NOON);
    expect(asked(await sync()).missing).toHaveLength(10);
    expect(mac.applied).toEqual([]);
    expect(github.head()).toBe(head);
  });
});

describe("whose file it was that had the name (#188)", () => {
  it.each(["deleted", "renamed"])("a missing note is written anew while the question is open, and %s again in doc-md: the old one is still brought back", async (what) => {
    const { github, mac, notes, sync } = await inStep(numbered(12));
    replace(mac, []);
    asked(await sync());
    mac.write("Note 1.md", "Written again\n", NOON);
    if (what === "deleted") mac.take("Note 1.md");
    else mac.move("Note 1.md", "Another.md");
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(github.text("Note 1.md")).toBe(textOf("Note 1.md"));
    expect(mac.paths()).toEqual(expect.arrayContaining(notes));
  });

  it("a folder of the same name in another vault is deleted in doc-md: that says nothing about the one of this vault", async () => {
    const { mac, notes, sync, inRepo } = await inStep([...numbered(12, "Daily/"), "Plan.md"]);
    replace(mac, [...numbered(12, "Daily/"), OTHER]);
    mac.take("Daily");
    asked(await sync());
    expect(inRepo()).toEqual(notes);
  });

  it("an edit elsewhere has beaten a delete in doc-md, and the connection broke after that: the delete counts no more", async () => {
    const { github, mac, phone, sync, syncPhone } = await inStep([...numbered(12), "Plan.md"]);
    mac.take("Plan.md");
    mac.write("New.md", "new\n", NOON);
    phone.write("Plan.md", "edited on the phone\n", NOON);
    ok(await syncPhone());
    github.intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    expect((await sync()).status).toBe("offline");
    github.intercept = null;
    expect(mac.text("Plan.md")).toBe("edited on the phone\n");
    replace(mac, []);
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(github.text("Plan.md")).toBe("edited on the phone\n");
  });

  it("renamed by another program, and then deleted in doc-md: it asks, rather than guess", async () => {
    const { mac, sync } = await inStep([...numbered(12, "Work/"), ...numbered(3)]);
    for (const path of numbered(12)) {
      mac.remove(`Work/${path}`);
      mac.write(`Old/${path}`, textOf(`Work/${path}`), NOON - HOUR);
    }
    mac.take("Old");
    expect(asked(await sync()).missing).toHaveLength(12);
  });

  it("deleted in doc-md, and not sent at once for a clash of capitals: no question later", async () => {
    const { github, mac, sync } = await inStep([...numbered(10, "Home/"), "Plan.md"], { caseInsensitive: true });
    mac.oneSpelling = true;
    mac.take("Home");
    github.commitFiles({ "HOME/New.md": "From another device\n" });
    const pass = async () => {
      const before = mac.own.length;
      const result = await sync();
      if (result.status === "ok" && result.ownChangesLeft.length === 0) mac.own = mac.own.slice(before); // as the app does
      return result;
    };
    ok(await pass());
    mac.move("HOME", "Jobs");
    ok(await pass());
    ok(await pass());
  });

  it("of equal notes the one that is missing is brought back, and not one that was moved", async () => {
    const { mac, sync } = await inStep(numbered(12, "Lost/"));
    for (const path of numbered(6, "Daily/")) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    replace(mac, []);
    for (const path of numbered(6).slice(1)) mac.write(`Archive/${path}`, SAME, NOON - HOUR);
    const question = asked(await sync());
    expect(question.missing.filter((path) => path.startsWith("Daily/"))).toEqual(["Daily/Note 1.md"]);
  });

  it("two folders differ only in capitals, where that makes a difference: one does not stand for the other", async () => {
    const { mac, notes, sync, inRepo } = await inStep([...numbered(10, "Work/"), ...numbered(10, "work/")]);
    for (const path of numbered(10, "work/")) mac.remove(path);
    expect(asked(await sync()).missing).toHaveLength(10);
    expect(inRepo()).toEqual(notes);
  });
});

describe("the question stays open until it is answered (#188)", () => {
  it.each([undefined, "restore"] as const)("a third folder has files of the same names: they replace nothing (%s)", async (kind) => {
    const { github, mac, notes, sync } = await inStep(numbered(12));
    replace(mac, []);
    const question = asked(await sync());
    replace(mac, [...notes, ...numbered(20, "Private/")]);
    await sync(kind && { answer: { kind, question } });
    const texts = github.paths().map((path) => github.text(path));
    for (const path of notes) expect(texts).toContain(textOf(path));
  });

  it("and nothing of it is sent without an answer", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    asked(await sync());
    replace(mac, [...notes, ...numbered(20, "Private/")]);
    await sync();
    expect(inRepo()).toEqual(notes);
  });

  it("one note is in both folders, and the phone renames the others while the question is open: it stays open", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(["Welcome.md", ...numbered(12, "Work/")]);
    replace(mac, ["Private/Diary.md"]);
    mac.write("Welcome.md", textOf("Welcome.md"), NOON - HOUR);
    asked(await sync());
    phone.move("Work", "Jobs");
    ok(await syncPhone());
    await sync();
    expect(inRepo()).not.toContain("Private/Diary.md");
  });

  it("the history of the repository is rewritten while the question is open: it still waits", async () => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    replace(mac);
    asked(await sync());
    (github as unknown as { refs: Map<string, string> }).refs.delete("main");
    github.commitFiles(Object.fromEntries(notes.map((path) => [path, textOf(path)])), "History cleaned up");
    await sync();
    expect(inRepo()).toEqual(notes);
    expect(mac.paths()).toEqual([OTHER]);
  });

  // Harmless, and too rare to keep a record of every delete for
  it("the app ends right after it has carried out the delete of all notes, and then one is written: it asks", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(12));
    for (const path of phone.paths()) phone.take(path);
    ok(await syncPhone());
    const { saveState } = mac;
    mac.saveState = async (state) => {
      if (mac.paths().length === 0) throw new Error("the app has ended");
      await saveState.call(mac, state);
    };
    expect((await sync()).status).toBe("error");
    mac.saveState = saveState;
    expect(mac.paths()).toEqual([]);
    mac.write("New.md", "new\n", NOON);
    const question = asked(await sync());
    expect(question).toMatchObject({ missing: [], onlyHere: ["New.md"] });
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(mac.paths()).toEqual(["New.md"]);
  });
});

// Moved by doc-md, but is it that file which is there now? The text says so, or nothing does
describe("what was renamed in doc-md, and has another text by now (#188)", () => {
  it.each(["restore", "delete"] as const)("another folder has a file of the new name: it is not the renamed note (%s)", async (kind) => {
    const { github, mac, sync } = await inStep(numbered(12));
    mac.move("Note 1.md", "README.md");
    replace(mac, ["README.md", OTHER]);
    const question = asked(await sync());
    expect(question.missing.sort()).toEqual(numbered(12).sort());
    expect(question.onlyHere.sort()).toEqual(["README.md", OTHER]);
    ok(await sync({ answer: { kind, question } }));
    const texts = github.paths().map((path) => github.text(path));
    for (const note of numbered(12)) expect(texts.includes(textOf(note)), note).toBe(kind === "restore");
  });

  it("once asked, a third folder with files of all the names does not pass for the renamed note either", async () => {
    const { github, mac, sync } = await inStep(numbered(12));
    mac.move("Note 1.md", "README.md");
    replace(mac, []);
    asked(await sync());
    const names = ["README.md", ...numbered(12).slice(1)];
    replace(mac, names);
    const question = asked(await sync());
    expect(question.missing).toEqual(["Note 1.md"]);
    expect([...question.onlyHere, ...question.changed].sort()).toEqual(names.sort());
    ok(await sync({ answer: { kind: "restore", question } }));
    const texts = github.paths().map((path) => github.text(path));
    for (const note of numbered(12)) expect(texts, note).toContain(textOf(note));
  });

  it("once asked, the right folder is back, and the renamed note was written in: nothing to ask any more", async () => {
    const { github, mac, sync, inRepo } = await inStep(numbered(12));
    mac.move("Note 1.md", "Plan.md");
    mac.write("Plan.md", "written in after the rename\n");
    const files = new Map(mac.files);
    replace(mac, []);
    asked(await sync());
    mac.files = files;
    ok(await sync());
    expect(inRepo()).toEqual([...numbered(12).slice(1), "Plan.md"].sort());
    expect(github.text("Plan.md")).toBe("written in after the rename\n");
  });

  it("moved in doc-md to the name of another missing note: it is shown as different, for that is what it replaces", async () => {
    const { mac, sync } = await inStep(numbered(12));
    replace(mac, numbered(1));
    mac.write("Note 2.md", textOf("Note 2.md"), NOON);
    mac.remove("Note 1.md");
    mac.move("Note 2.md", "Note 1.md");
    expect(asked(await sync()).changed).toEqual(["Note 1.md"]);
  });

  it("deleted in doc-md, and its folder cannot be read at the next pass: that is still known after it", async () => {
    const { mac, sync, inRepo } = await inStep([...numbered(7, "Work/"), ...numbered(3)]);
    for (const path of numbered(6, "Work/")) mac.take(path);
    mac.leftOut.set("Work", "unreadable");
    expect(ok(await sync()).ownChangesLeft.sort()).toEqual(numbered(6, "Work/"));
    mac.leftOut.clear();
    ok(await sync());
    expect(inRepo()).toEqual([...numbered(3), "Work/Note 7.md"]);
  });

  it("nothing else is missing: it was only written in", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12, "Work/"));
    mac.move("Work", "Jobs");
    for (const path of numbered(12, "Jobs/")) mac.write(path, "Written in\n", NOON);
    ok(await sync());
    expect(inRepo()).toEqual(numbered(12, "Jobs/").sort());
  });
});

describe("the words are true (#188)", () => {
  it("a file has the name of one note and the text of another, missing one: it is shown as different", async () => {
    const { github, mac, phone, sync, syncPhone } = await inStep(numbered(11));
    mac.write("Note 12.md", SAME);
    ok(await sync());
    ok(await syncPhone());
    replace(mac, []);
    mac.write("Note 1.md", SAME);
    const question = asked(await sync());
    expect(question.changed).toEqual(["Note 1.md"]);
    // "Delete" sends it over the note of that name
    ok(await sync({ answer: { kind: "delete", question } }));
    ok(await syncPhone());
    expect([github.text("Note 1.md"), phone.text("Note 1.md")]).toEqual([SAME, SAME]);
  });

  it("three of the missing notes were edited on the phone: Delete them everywhere does not delete those, and says so", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    replace(mac, []);
    for (const path of numbered(3)) phone.write(path, "edited on the phone\n");
    ok(await syncPhone());
    const question = asked(await sync());
    expect(question.stay).toBe(3);
    expect(describeMissing(question, "computer").remove?.confirm?.ok).toBe("Delete 9 files");
    ok(await sync({ answer: { kind: "delete", question } }));
    expect(inRepo()).toEqual(numbered(3));
    expect(mac.paths()).toEqual(numbered(3));
  });

  it("the phone deletes what is missing here as well: it does not say that none of the others is here", async () => {
    const { mac, phone, sync, syncPhone } = await inStep(numbered(20));
    for (const path of numbered(12)) mac.remove(path);
    asked(await sync());
    for (const path of numbered(12)) phone.take(path);
    ok(await syncPhone());
    mac.write("New.md", "new\n", NOON);
    const question = asked(await sync());
    expect(question).toMatchObject({ missing: [], had: 20, intact: 8 });
    expect(describeMissing(question, "computer").body).toContain("Only 8 of the 20 synced files are here as they were");
  });

  it("the phone has renamed what is missing, and one note was deleted in doc-md: the answer deletes that one on GitHub", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(["Plan.md", ...numbered(12, "Work/")]);
    mac.take("Plan.md");
    replace(mac);
    phone.move("Work", "Jobs");
    ok(await syncPhone());
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo()).not.toContain("Plan.md");
    expect(describeMissing(question, "computer").restore.note).toContain("Only what you deleted in doc-md yourself is deleted there.");
  });
});

describe("rules that no test guarded before the third check (#188)", () => {
  it.each(["Work", "work"])("two folders differ only in capitals, where that makes a difference, and %s is gone", async (gone) => {
    const names = ["Work", "work"].flatMap((folder) => Array.from({ length: 10 }, (_, i) => `${folder}/note ${i}.md`));
    const { mac, notes, sync, inRepo } = await inStep(names);
    for (const path of names) if (path.startsWith(gone)) mac.remove(path);
    expect(asked(await sync()).missing).toHaveLength(10);
    expect(inRepo()).toEqual(notes);
  });

  it("equal notes that another program has moved, half of them under new names as well: none is missing", async () => {
    const { mac, sync, inRepo } = await inStep([]);
    for (const path of numbered(12, "Daily/")) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    replace(mac, []);
    const now = [...numbered(6, "Old/"), ...numbered(6, "Old/Copy of ")];
    for (const path of now) mac.write(path, SAME, NOON - HOUR);
    ok(await sync());
    expect(inRepo()).toEqual(now.sort());
  });

  it("notes that another program has moved here, and that were deleted elsewhere, are sent: so the question shows them", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep([...numbered(12, "Lost/"), ...numbered(7, "Work/")]);
    for (const path of numbered(7)) {
      mac.remove(`Work/${path}`);
      mac.write(`Jobs/${path}`, textOf(`Work/${path}`), NOON - HOUR);
    }
    for (const path of numbered(12, "Lost/")) mac.remove(path);
    phone.take("Work");
    ok(await syncPhone());
    const question = asked(await sync());
    ok(await sync({ answer: { kind: "restore", question } }));
    expect(inRepo().filter((path) => path.startsWith("Jobs/"))).toEqual(numbered(7, "Jobs/"));
    expect(question.onlyHere).toEqual(numbered(7, "Jobs/"));
  });

  it("the right folder is back, and then all of it is deleted in doc-md: nothing is left to ask about", async () => {
    const { mac, notes, sync, inRepo } = await inStep(numbered(12));
    const files = new Map(mac.files);
    replace(mac, []);
    asked(await sync());
    mac.files = files;
    for (const path of notes) mac.take(path);
    mac.write("New.md", "new\n");
    ok(await sync());
    expect(inRepo()).toEqual(["New.md"]);
  });

  it("most notes were deleted here and elsewhere, the others are as they were, and one is new: nothing to ask", async () => {
    const { mac, phone, sync, syncPhone, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) phone.take(path);
    ok(await syncPhone());
    for (const path of numbered(8)) mac.remove(path); // carried out, and not recorded
    mac.write("New.md", "new\n");
    ok(await sync());
    expect(inRepo()).toEqual(["New.md", ...numbered(12).slice(8)].sort());
  });

  it.each(["restore", "delete"] as const)("the history was rewritten, without two of the notes, while the question was open: the answer holds (%s)", async (kind) => {
    const { github, mac, notes, sync, inRepo } = await inStep(numbered(12));
    for (const path of numbered(8)) mac.remove(path);
    const question = asked(await sync());
    const left = notes.filter((path) => path !== "Note 1.md" && path !== "Note 12.md");
    (github as unknown as { refs: Map<string, string> }).refs.delete("main");
    github.commitFiles(Object.fromEntries(left.map((path) => [path, textOf(path)])), "History cleaned up");
    if (kind === "restore") mac.write("Note 1.md", textOf("Note 1.md"), NOON - HOUR); // back by itself
    ok(await sync({ answer: { kind, question } }));
    const after = kind === "restore" ? notes : numbered(12).slice(8).sort();
    expect(mac.paths()).toEqual(after);
    expect(inRepo()).toEqual(after);
  });

  it("notes that are deleted in doc-md while a pass looks through the folder: no question", async () => {
    const { mac, sync, inRepo } = await inStep(numbered(12));
    const { scan } = mac;
    mac.scan = async () => {
      mac.scan = scan;
      for (const path of numbered(10)) mac.take(path);
      return scan.call(mac);
    };
    ok(await sync());
    expect(inRepo()).toEqual(["Note 11.md", "Note 12.md"]);
  });

  it("put back with Undo while a pass reads the files: nothing is missing", async () => {
    const { mac, sync } = await inStep(numbered(12));
    const files = new Map(mac.files);
    for (const path of numbered(10)) mac.take(path);
    mac.write("New.md", "new\n");
    const { hash } = mac;
    mac.hash = async (paths) => {
      putBack(mac, files);
      return hash.call(mac, paths);
    };
    ok(await sync());
  });

  it("a third folder has a file by each of our names, and that was shown: Bring them back replaces none of ours", async () => {
    const { github, mac, notes, sync } = await inStep(numbered(12));
    replace(mac, []);
    asked(await sync());
    replace(mac, notes);
    const question = asked(await sync());
    expect(question).toMatchObject({ missing: [], onlyHere: [] });
    expect(question.changed).toHaveLength(12);
    expect(ok(await sync({ answer: { kind: "restore", question } })).conflicts).toHaveLength(12);
    const texts = github.paths().map((path) => github.text(path));
    for (const path of notes) expect(texts).toContain(textOf(path));
  });
});
