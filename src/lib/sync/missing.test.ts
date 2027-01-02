/**
 * A large part of the synced files is missing here (#188): another folder is at
 * the vault's path, a drive is not connected, a cloud program emptied it. To
 * the engine that looks as if all of it had been deleted. So it stops and asks.
 */
import { describe, expect, it } from "vitest";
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

/** Another folder is at the vault's path. */
function replace(vault: MemoryVault, files: string[] = [OTHER]) {
  vault.files.clear();
  for (const path of files) vault.write(path, `${path}: not for this repository\n`, NOON - HOUR);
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
    for (const path of notes) mac.take(path);
    mac.own.push({ kind: "putBack", paths: notes.map(looseKey) });
    expect(asked(await sync({ putBack: new Set(notes.map(looseKey)) })).missing).toHaveLength(8);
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
    expect(question).toMatchObject({ onlyHere: [], changed: [] });
    expect(question.missing).toHaveLength(12);
    const result = ok(await sync({ answer: { kind: "restore", question } }));
    expect(result.pulled).toBe(12);
    const after = [...numbered(12, "Lost/"), ...numbered(6).slice(2), ...numbered(4, "Jobs/"), "Renamed.md"].sort();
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
});
