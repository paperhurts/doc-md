/**
 * Renames that change nothing but capitals (#184, #230), on devices whose disk
 * does not tell capitals apart: two computers (`pc`, `mac`) and a phone, which does.
 */
import { describe, it, expect } from "vitest";
import { syncPass } from "./engine";
import { FakeGitHub } from "./fakeGitHub";
import { MemoryVault } from "./testHost";
import type { PassResult, SyncConfig } from "./types";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);
const TWO_LINES = "one\n\ntwo\n\nthree\n";

const config = (device: string): SyncConfig => ({
  repo: "sid/notes",
  branch: "main",
  device,
  windowsPaths: device === "PC",
  caseInsensitive: device !== "iPhone",
});

function ok(result: PassResult): PassResult {
  expect(result.message ?? "", "pass message").toBe("");
  expect(result.status).toBe("ok");
  return result;
}

/** Three devices that hold `files`, last edited an hour ago, and have synced them. */
async function inStep(files: Record<string, string>) {
  const github = new FakeGitHub();
  github.clock = () => NOON;
  const [pc, mac, phone] = [new MemoryVault(github), new MemoryVault(github), new MemoryVault(github)];
  pc.oneSpelling = mac.oneSpelling = true;
  const sync = {
    pc: () => syncPass(pc, config("PC")),
    mac: () => syncPass(mac, config("Mac")),
    phone: () => syncPass(phone, config("iPhone")),
  };
  /** Every device, twice: what the last one sends reaches the first. */
  const everywhere = async () => {
    for (let round = 0; round < 2; round++) for (const pass of Object.values(sync)) ok(await pass());
  };
  for (const [path, text] of Object.entries(files)) phone.write(path, text, NOON - HOUR);
  ok(await sync.phone());
  await everywhere();
  /** What every device and the repository hold; fails if they differ. */
  const shared = () => {
    const held = [pc, mac, phone].map((vault) => Object.fromEntries(vault.paths().map((path) => [path, vault.text(path)])));
    expect(held[1], "Mac and PC").toEqual(held[0]);
    expect(held[2], "phone and PC").toEqual(held[0]);
    expect(github.paths().filter((path) => path !== ".gitattributes"), "repository").toEqual(Object.keys(held[0]));
    return held[0];
  };
  return { github, pc, mac, phone, sync, everywhere, shared };
}

/** What a rename in doc-md, or anywhere else, does to a vault. */
function rename(vault: MemoryVault, from: string, to: string) {
  for (const path of vault.paths()) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const file = vault.files.get(path)!;
    vault.files.delete(path);
    vault.files.set(to + path.slice(from.length), file);
  }
}

describe("a rename of only the capitals (#230, #184)", () => {
  it("a folder, while another one with a hidden name turns up beside it: it is not taken for that one", async () => {
    const { pc, everywhere, shared, github } = await inStep({ "Work/plan.md": "the plan\n", "a.md": "a\n" });
    rename(pc, "Work", "work");
    pc.leftOut.set(".obsidian", "hidden");
    await everywhere();
    expect(shared()).toEqual({ "a.md": "a\n", "work/plan.md": "the plan\n" });
    expect(github.paths()).toEqual([".gitattributes", "a.md", "work/plan.md"]);
  });

  it("a note: everybody has it once, under the new name, with the time it was edited", async () => {
    const { pc, mac, phone, sync, everywhere, shared } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");

    expect(ok(await sync.pc()).excluded).toEqual([]);
    expect(ok(await sync.mac()).excluded).toEqual([]);
    expect(mac.paths()).toEqual(["Plan.md"]);
    await everywhere();

    expect(shared()).toEqual({ "Plan.md": "the plan\n" });
    expect(phone.modified("Plan.md")).toBe(NOON - HOUR);
    expect(mac.modified("Plan.md")).toBe(NOON - HOUR);
  });

  it("the note is renamed on the other computer, never deleted and written anew", async () => {
    const { pc, mac, sync } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    ok(await sync.pc());
    mac.applied = [];

    const result = ok(await sync.mac());

    expect(mac.applied).toEqual([{ kind: "respell", path: "plan.md", to: "Plan.md" }]);
    expect([result.removed, result.written]).toEqual([["plan.md"], ["Plan.md"]]);
  });

  it("then there is nothing left to do", async () => {
    const { github, pc, sync, everywhere } = await inStep({ "plan.md": "the plan\n", "Area/inbox/a.md": "a\n" });
    rename(pc, "plan.md", "Plan.md");
    rename(pc, "Area/inbox", "Area/Inbox");
    await everywhere();

    for (const pass of Object.values(sync)) {
      github.requests = [];
      ok(await pass());
      expect(github.requests).toHaveLength(1);
    }
  });

  it("a note deleted on the phone afterwards is deleted, and one that is kept stays", async () => {
    const { pc, phone, everywhere, shared } = await inStep({ "plan.md": "the plan\n", "ideas.md": "ideas\n" });
    rename(pc, "plan.md", "Plan.md");
    rename(pc, "ideas.md", "Ideas.md");
    await everywhere();
    phone.remove("Plan.md");
    await everywhere();
    expect(shared()).toEqual({ "Ideas.md": "ideas\n" });
  });

  it("a folder, with a note that the phone has made in it meanwhile and one that Windows cannot hold", async () => {
    const { github, pc, phone, sync, everywhere } = await inStep({ "inbox/a.md": "a\n", "inbox/deep/b.md": "b\n" });
    rename(pc, "inbox", "Inbox");
    phone.write("inbox/c.md", "c\n");
    phone.write("inbox/What?.md", "a question\n");
    ok(await sync.phone());
    await everywhere();

    const all = ["Inbox/What?.md", "Inbox/a.md", "Inbox/c.md", "Inbox/deep/b.md"];
    expect(phone.paths()).toEqual(all);
    expect(github.paths()).toEqual([".gitattributes", ...all]);
    expect(pc.paths()).toEqual(all.slice(1));
  });

  it("the phone follows: what is written there next goes to the folder as it is called now", async () => {
    const { pc, phone, everywhere, shared } = await inStep({ "inbox/a.md": "a\n", "b.md": "b\n" });
    rename(pc, "inbox", "Inbox");
    await everywhere();
    expect(phone.applied.slice(-1)).toEqual([{ kind: "respell", path: "inbox", to: "Inbox" }]);
    phone.write("Inbox/c.md", "c\n");
    await everywhere();
    expect(shared()).toEqual({ "Inbox/a.md": "a\n", "Inbox/c.md": "c\n", "b.md": "b\n" });
  });

  it("the phone cannot rename: it gets the note under the new name and gives up the old one", async () => {
    const { pc, phone, everywhere, shared } = await inStep({ "inbox/a.md": "a\n", "b.md": "b\n" });
    rename(pc, "inbox", "Inbox");
    phone.busy.add("inbox");
    await everywhere();
    expect(phone.applied.some((change) => change.kind === "respell")).toBe(false);
    expect(shared()).toEqual({ "Inbox/a.md": "a\n", "b.md": "b\n" });
  });

  it("the phone renames: the computers follow", async () => {
    const { pc, mac, phone, everywhere, shared } = await inStep({ "inbox/a.md": "a\n", "plan.md": "the plan\n" });
    rename(phone, "inbox", "Inbox");
    rename(phone, "plan.md", "Plan.md");
    await everywhere();
    expect(shared()).toEqual({ "Inbox/a.md": "a\n", "Plan.md": "the plan\n" });
    for (const vault of [pc, mac]) expect(vault.applied.slice(-2).map((change) => change.kind)).toEqual(["respell", "respell"]);
  });

  it("a folder on the way down, and the note in it as well", async () => {
    const { pc, mac, everywhere, shared } = await inStep({ "Area/Inbox/plan.md": "a\n", "Area/b.md": "b\n" });
    rename(pc, "Area/Inbox/plan.md", "Area/Inbox/Plan.md");
    rename(pc, "Area", "area");
    mac.write("Area/Inbox/new.md", "not sent yet\n");
    await everywhere();
    expect(shared()).toEqual({
      "area/Inbox/Plan.md": "a\n",
      "area/Inbox/new.md": "not sent yet\n",
      "area/b.md": "b\n",
    });
  });

  it("a folder renamed on one computer and a note in it on the other", async () => {
    const { pc, mac, everywhere, shared } = await inStep({ "inbox/plan.md": "a\n" });
    rename(pc, "inbox", "Inbox");
    rename(mac, "inbox/plan.md", "inbox/Plan.md");
    await everywhere();
    expect(shared()).toEqual({ "Inbox/Plan.md": "a\n" });
  });

  it.each([
    ["here", { here: "ONE\n\ntwo\n\nthree\n" }, "ONE\n\ntwo\n\nthree\n"],
    ["on the other computer", { there: "one\n\ntwo\n\nTHREE\n" }, "one\n\ntwo\n\nTHREE\n"],
    ["on both", { here: "ONE\n\ntwo\n\nthree\n", there: "one\n\ntwo\n\nTHREE\n" }, "ONE\n\ntwo\n\nTHREE\n"],
  ])("a note that was edited %s: nothing is lost, and there is no copy", async (_, edits: { here?: string; there?: string }, result) => {
    for (const first of ["pc", "mac"] as const) {
      const { pc, mac, sync, everywhere, shared } = await inStep({ "plan.md": TWO_LINES });
      rename(pc, "plan.md", "Plan.md");
      if (edits.here) pc.write("Plan.md", edits.here, NOON);
      if (edits.there) mac.write("plan.md", edits.there, NOON);
      ok(await sync[first]());
      await everywhere();
      expect(shared(), `${first} first`).toEqual({ "Plan.md": result });
    }
  });

  it("edited on both in the same line: both texts are kept", async () => {
    const { pc, mac, everywhere, shared } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    pc.write("Plan.md", "the PC's plan\n", NOON);
    mac.write("plan.md", "the Mac's plan\n", NOON);
    await everywhere();
    expect(Object.values(shared()).sort()).toEqual(["the Mac's plan\n", "the PC's plan\n"]);
  });

  it("renamed on both computers, differently: the one that syncs first has its way", async () => {
    const { pc, mac, everywhere, shared } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    rename(mac, "plan.md", "PLAN.md");
    await everywhere();
    expect(shared()).toEqual({ "Plan.md": "the plan\n" });
  });

  it("renamed on both computers in the same way, and edited on one: no copy", async () => {
    const { pc, mac, everywhere, shared } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    rename(mac, "plan.md", "Plan.md");
    mac.write("Plan.md", "the plan, edited\n", NOON);
    await everywhere();
    expect(shared()).toEqual({ "Plan.md": "the plan, edited\n" });
  });

  it("an open program keeps the folder from being renamed: nothing is deleted, and the next pass does it", async () => {
    const { github, pc, mac, sync, everywhere, shared } = await inStep({ "Trips/a.md": "a\n", "Trips/b.md": "b\n", "c.md": "c\n" });
    rename(pc, "Trips", "trips");
    ok(await sync.pc());
    mac.write("Trips/a.md", "a, edited\n", NOON);
    mac.busy.add("Trips");

    const result = ok(await sync.mac());

    expect(mac.paths()).toEqual(["Trips/a.md", "Trips/b.md", "c.md"]);
    expect(github.paths()).toEqual([".gitattributes", "c.md", "trips/a.md", "trips/b.md"]);
    expect(result.excluded).toEqual([{ path: "trips", reason: "renamed on another device, which was not possible here yet" }]);

    mac.busy.clear();
    await everywhere();
    expect(shared()).toEqual({ "c.md": "c\n", "trips/a.md": "a, edited\n", "trips/b.md": "b\n" });
  });

  it("no network right after the rename in the repository: the next pass goes on from there", async () => {
    const { github, pc, everywhere, shared, sync } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    pc.write("Plan.md", "the plan, edited\n", NOON);
    // The state cannot be written once the branch has moved
    const save = pc.saveState.bind(pc);
    const before = github.head();
    pc.saveState = async (state) => {
      if (github.head() !== before) throw new Error("disk full");
      return save(state);
    };
    expect((await sync.pc()).status).toBe("error");
    expect(github.paths()).toEqual([".gitattributes", "Plan.md"]);

    pc.saveState = save;
    await everywhere();
    expect(shared()).toEqual({ "Plan.md": "the plan, edited\n" });
  });
});

describe("a folder that holds more than notes (#250, #253)", () => {
  it("a file that git calls executable goes along, and the pass gets to the end", async () => {
    const { github, pc, everywhere, shared } = await inStep({ "inbox/a.md": "a\n", "inbox/run.sh": "echo\n", "b.md": "b\n" });
    github.modes.set("inbox/run.sh", "100755");
    rename(pc, "inbox", "Inbox");
    pc.write("b.md", "b, edited\n", NOON);
    await everywhere();
    expect(shared()).toEqual({ "Inbox/a.md": "a\n", "Inbox/run.sh": "echo\n", "b.md": "b, edited\n" });
  });

  it.each([
    ["a link", "photos", "120000"],
    ["a submodule", "lib", "160000"],
    ["a name that sync does not write", "Icon\r", "100644"],
  ])("%s stays where it is in the repository, also the next time", async (_, name, mode) => {
    const { github, pc, everywhere } = await inStep({ "inbox/a.md": "a\n" });
    github.commitFiles({ [`inbox/${name}`]: "somewhere" });
    github.modes.set(`inbox/${name}`, mode);
    await everywhere();
    for (const [from, to] of [["inbox", "Inbox"], ["Inbox", "INBOX"]]) {
      rename(pc, from, to);
      await everywhere();
      expect(github.paths()).toEqual([".gitattributes", `${to}/a.md`, `inbox/${name}`]);
    }
  });

  it("only a link is in it here: it is renamed all the same, and gets the new notes", async () => {
    const { github, pc, mac, sync, everywhere } = await inStep({ "Area/Photos/x.md": "x\n", "b.md": "b\n" });
    pc.remove("Area/Photos/x.md");
    pc.leftOut.set("Area/Photos", "link");
    await everywhere();
    rename(mac, "Area", "area");
    mac.write("area/new.md", "new\n", NOON);
    await everywhere();
    expect(pc.text("area/new.md")).toBe("new\n");
    expect([...pc.leftOut.keys()]).toEqual(["area/Photos"]);
    expect(github.paths()).toEqual([".gitattributes", "area/Photos/x.md", "area/new.md", "b.md"]);
    // A folder is not reported as a note
    rename(mac, "area", "AREA");
    ok(await sync.mac());
    const { removed, written } = ok(await sync.pc());
    expect([removed, written]).toEqual([["area/new.md"], ["AREA/new.md"]]);
    github.requests = [];
    ok(await sync.pc());
    expect(github.requests).toHaveLength(1);
  });

  it.each([["hidden", ".git"], ["link", "Photos"]] as const)("nothing in it was ever synced (%s): it gets the new notes all the same", async (why, name) => {
    const { pc, phone, everywhere, github } = await inStep({ "b.md": "b\n" });
    pc.leftOut.set(`Area/Deep/${name}`, why);
    phone.write("area/deep/new.md", "new\n", NOON);
    await everywhere();
    expect(pc.paths()).toEqual(["area/deep/new.md", "b.md"]);
    expect([...pc.leftOut.keys()]).toEqual([`area/deep/${name}`]);
    expect(github.paths()).toEqual([".gitattributes", "area/deep/new.md", "b.md"]);
  });

  it("the same on the phone: its disk can hold both, and they stay two", async () => {
    const { pc, phone, everywhere } = await inStep({ "b.md": "b\n" });
    phone.leftOut.set("Area/.git", "hidden");
    pc.write("area/new.md", "new\n", NOON);
    await everywhere();
    expect(phone.paths()).toEqual(["area/new.md", "b.md"]);
    expect([...phone.leftOut.keys()]).toEqual(["Area/.git"]);
  });

  it("a note of its own is in it as well: still two folders, and no one's name is changed", async () => {
    const { pc, phone, sync } = await inStep({ "b.md": "b\n" });
    pc.leftOut.set("Area/.git", "hidden");
    pc.write("Area/mine.md", "mine\n", NOON);
    phone.write("area/new.md", "new\n", NOON);
    ok(await sync.phone());
    ok(await sync.pc());
    expect(pc.paths()).toEqual(["Area/mine.md", "b.md"]);
  });

  it("the link itself is renamed elsewhere: it is not touched here", async () => {
    const { pc, mac, everywhere } = await inStep({ "Area/Photos/x.md": "x\n", "Area/b.md": "b\n" });
    pc.remove("Area/Photos/x.md");
    pc.leftOut.set("Area/Photos", "link");
    await everywhere();
    rename(mac, "Area/Photos", "Area/photos");
    await everywhere();
    expect([...pc.leftOut.keys()]).toEqual(["Area/Photos"]);
    expect(mac.paths()).toEqual(["Area/b.md", "Area/photos/x.md"]);
  });
});

describe("a rename that does not split the folder (#251)", () => {
  it("renamed differently on two computers, and refused once on the second", async () => {
    const { pc, mac, sync, everywhere, shared } = await inStep({ "trips/a.md": "a\n", "b.md": "b\n" });
    rename(mac, "trips", "TRIPS");
    ok(await sync.mac());
    rename(pc, "trips", "Trips");
    pc.busy.add("Trips");
    for (let round = 0; round < 2; round++) ok(await sync.pc());
    pc.busy.clear();
    await everywhere();
    expect(shared()).toEqual({ "TRIPS/a.md": "a\n", "b.md": "b\n" });
  });

  it("the folder renamed here, and a file in it, which is open here, on the other computer", async () => {
    const { pc, mac, sync, everywhere, shared } = await inStep({ "trips/ticket.pdf": "a\n", "trips/b.md": "b\n" });
    rename(mac, "trips/ticket.pdf", "trips/Ticket.pdf");
    ok(await sync.mac());
    rename(pc, "trips", "Trips");
    pc.busy.add("Trips/ticket.pdf");
    for (let round = 0; round < 2; round++) ok(await sync.pc());
    pc.busy.clear();
    await everywhere();
    expect(shared()).toEqual({ "Trips/Ticket.pdf": "a\n", "Trips/b.md": "b\n" });
  });

  it.each([
    ["has just turned up", true],
    ["was there before, but the record of an older doc-md does not say so", false],
  ])("on the phone, while a hidden folder %s", async (_, isNew) => {
    const { phone, everywhere, shared, github } = await inStep({ "work/a.md": "a\n", "work/c.md": "c\n", "b.md": "b\n" });
    if (!isNew) {
      phone.leftOut.set(".git", "hidden");
      await everywhere();
      delete phone.state!.leftOut;
    }
    rename(phone, "work", "Work");
    phone.leftOut.set(".git", "hidden");
    await everywhere();
    expect(shared()).toEqual({ "Work/a.md": "a\n", "Work/c.md": "c\n", "b.md": "b\n" });
    expect(github.paths()).not.toContain("work/a.md");
  });
});

describe("the first pass on the record of an older doc-md (#262)", () => {
  it.each([
    ["475f380", undefined],
    // Its quick pass over the record of 475f380 adds what the scan left out, here nothing, and leaves the rest
    ["475f380, then fb81e8b", []],
  ])("brings back a note that %s left out for its capitals, although nothing has moved since", async (_, leftOut) => {
    const { github, pc, sync, phone, shared } = await inStep({ "plan.md": "a plan\n", "b.md": "b\n" });
    rename(phone, "plan.md", "Plan.md");
    ok(await sync.phone());
    // What 0.3.1-main.475f380 made of that: the old name deleted, the new one left out, and all of it "settled"
    ok(await sync.pc());
    pc.files.delete("Plan.md");
    pc.files.delete("plan.md");
    delete pc.state!.base["Plan.md"];
    delete pc.state!.hashes["Plan.md"];
    delete pc.state!.cannotHold;
    delete pc.state!.leftOut;
    if (leftOut) pc.state!.leftOut = leftOut;
    expect(pc.state!.settled).toBe(true);

    ok(await sync.pc());
    expect(pc.text("Plan.md")).toBe("a plan\n");
    expect(pc.modified("Plan.md"), "the time it was edited").toBe(NOON - HOUR);

    // Once is enough: from then on nothing is read again
    github.requests = [];
    ok(await sync.pc());
    expect(github.requests).toHaveLength(1);
    ok(await sync.mac());
    expect(shared()).toEqual({ "Plan.md": "a plan\n", "b.md": "b\n" });
  });

  it("does not delete anything, nor bring back what was deleted here meanwhile", async () => {
    const { pc, sync, everywhere, shared } = await inStep({ "a.md": "a\n", "b.md": "b\n" });
    delete pc.state!.leftOut;
    delete pc.state!.cannotHold;
    pc.files.delete("a.md");
    ok(await sync.pc());
    await everywhere();
    expect(shared()).toEqual({ "b.md": "b\n" });
  });
});

describe("two notes whose names differ only in capitals", () => {
  it("are left alone in the repository, whichever of them this computer holds", async () => {
    const { github, pc, phone, sync } = await inStep({ "note.md": "lower\n" });
    phone.write("Note.md", "capital\n");
    ok(await sync.phone());
    const result = ok(await sync.pc());
    expect(pc.paths()).toEqual(["note.md"]);
    expect(result.excluded).toEqual([
      { path: "Note.md", reason: "another file has the same name in different capitals" },
    ]);
    expect([github.text("note.md"), github.text("Note.md")]).toEqual(["lower\n", "capital\n"]);
  });

  it("are listed as long as there are two, also by the passes that have nothing to do (#270)", async () => {
    const { github, pc, phone, sync } = await inStep({ "note.md": "lower\n" });
    phone.write("Note.md", "capital\n");
    ok(await sync.phone());
    const { excluded } = ok(await sync.pc());
    github.requests = [];
    expect(ok(await sync.pc()).excluded).toEqual(excluded);
    expect(github.requests).toHaveLength(1);

    phone.remove("Note.md");
    ok(await sync.phone());
    for (let round = 0; round < 2; round++) expect(ok(await sync.pc()).excluded).toEqual([]);
    expect(pc.paths()).toEqual(["note.md"]);
  });

  it("that an older doc-md made out of one: deleting either on the phone leaves the other everywhere", async () => {
    for (const [gone, kept] of [["plan.md", "Plan.md"], ["Plan.md", "plan.md"]]) {
      const { github, pc, phone, sync, everywhere, shared } = await inStep({ "plan.md": "the plan\n" });
      // The older one sent `Plan.md` as new and kept `plan.md` in its record
      rename(pc, "plan.md", "Plan.md");
      github.commitFiles({ "Plan.md": "the plan\n" });
      pc.state!.base["Plan.md"] = pc.state!.base["plan.md"];
      pc.state!.lastCommitSha = github.head();
      ok(await sync.phone());
      expect(phone.paths()).toEqual(["Plan.md", "plan.md"]);

      phone.remove(gone);
      ok(await sync.phone());
      await everywhere();
      expect(shared(), `without ${gone}`).toEqual({ [kept]: "the plan\n" });
    }
  });

  it("one of them deleted on the computer that holds it: the other one is not", async () => {
    const { github, pc, phone, sync, everywhere } = await inStep({ "plan.md": "the plan\n" });
    rename(pc, "plan.md", "Plan.md");
    phone.write("Plan.md", "another plan\n");
    ok(await sync.phone());
    await everywhere();
    pc.remove("Plan.md");
    await everywhere();
    expect(github.text("plan.md")).toBe("the plan\n");
  });
});
