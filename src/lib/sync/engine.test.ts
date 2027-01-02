import { describe, it, expect } from "vitest";
import { previewSync, syncPass } from "./engine";
import { FakeGitHub } from "./fakeGitHub";
import { parseCommitMessage } from "./github";
import { gitBlobSha, sameBytes } from "./gitBlob";
import { isConflictCopy } from "./plan";
import { MemoryVault } from "./testHost";
import type { PassResult, SyncConfig } from "./types";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);

const config = (device = "iPhone", extra: Partial<SyncConfig> = {}): SyncConfig => ({
  repo: "sid/notes",
  branch: "main",
  device,
  windowsPaths: false,
  caseInsensitive: false,
  ...extra,
});

/** One notes repo and two devices that share it. */
function devices() {
  const github = new FakeGitHub();
  github.clock = () => NOON;
  return { github, phone: new MemoryVault(github), mac: new MemoryVault(github) };
}

const sync = (vault: MemoryVault, device = "iPhone", extra: Partial<SyncConfig> = {}) =>
  syncPass(vault, config(device, extra));

function ok(result: PassResult): PassResult {
  expect(result.message ?? "", "pass message").toBe("");
  expect(result.status).toBe("ok");
  return result;
}

/** Both devices hold `files`, last edited an hour ago, and have synced them. */
async function inStep(files: Record<string, string>) {
  const d = devices();
  for (const [path, text] of Object.entries(files)) d.phone.write(path, text, NOON - HOUR);
  ok(await sync(d.phone, "iPhone"));
  ok(await sync(d.mac, "Mac"));
  d.github.requests = [];
  d.phone.applied = [];
  d.mac.applied = [];
  return d;
}

const GROCERIES = "# Groceries\n\n- [ ] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n\nNotes go here.\n";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]);

describe("first connect", () => {
  it("empty repo: the vault is pushed, after one set-up commit", async () => {
    const { github, phone } = devices();
    phone.write("inbox/Groceries.md", GROCERIES, NOON - 2 * HOUR);
    phone.write("Welcome.md", "# Welcome\n", NOON - 5 * HOUR);
    phone.write("attachments/tram.png", PNG, NOON - 9 * HOUR);

    const result = ok(await sync(phone));

    expect(result.pushed).toBe(3);
    expect(result.pulled).toBe(0);
    expect(github.paths()).toEqual([
      ".gitattributes",
      "Welcome.md",
      "attachments/tram.png",
      "inbox/Groceries.md",
    ]);
    expect(github.text("inbox/Groceries.md")).toBe(GROCERIES);
    expect(sameBytes(github.files().get("attachments/tram.png")!, PNG)).toBe(true);
    // Git must never convert line endings in a clone of the notes
    expect(github.text(".gitattributes")).toBe("* -text\n");
    // The vault itself is untouched, and the dot-file never lands in it
    expect(phone.paths()).toEqual(["Welcome.md", "attachments/tram.png", "inbox/Groceries.md"]);
    expect(phone.applied).toEqual([]);
    expect(github.log()).toHaveLength(2);
  });

  it("empty vault: everything in the repo is pulled, nothing is pushed", async () => {
    const { github, phone } = devices();
    github.commitFiles({ "a.md": "alpha\n", "inbox/b.md": "beta\n", "attachments/tram.png": PNG });
    const head = github.head();

    const result = ok(await sync(phone));

    expect(result.pulled).toBe(3);
    expect(result.pushed).toBe(0);
    expect(phone.paths()).toEqual(["a.md", "attachments/tram.png", "inbox/b.md"]);
    expect(phone.text("inbox/b.md")).toBe("beta\n");
    expect(sameBytes(phone.files.get("attachments/tram.png")!.bytes, PNG)).toBe(true);
    expect(github.head()).toBe(head);
  });

  it("both have notes: the two are combined, and nothing is overwritten or deleted", async () => {
    const { github, phone } = devices();
    github.commitFiles(
      { "only-repo.md": "from the repo\n", "same.md": "identical\n", "clash.md": "the repo's text\n" },
      "Sync from Mac",
    );
    phone.write("only-phone.md", "from the phone\n");
    phone.write("same.md", "identical\n");
    phone.write("clash.md", "the phone's text\n");

    const result = ok(await sync(phone));

    // The phone's version stays in the note; the repo's is kept beside it
    expect(result.conflicts).toHaveLength(1);
    const copy = result.conflicts[0].copyPath;
    expect(result.conflicts[0].path).toBe("clash.md");
    expect(isConflictCopy(copy)).toBe(true);
    expect(phone.text("clash.md")).toBe("the phone's text\n");
    expect(phone.text(copy)).toBe("the repo's text\n");
    expect(phone.paths()).toEqual([copy, "clash.md", "only-phone.md", "only-repo.md", "same.md"].sort());
    // ...and the repo ends up with exactly the same set
    expect(github.paths().filter((p) => p !== ".gitattributes")).toEqual(phone.paths());
    expect(github.text("clash.md")).toBe("the phone's text\n");
    expect(github.text(copy)).toBe("the repo's text\n");
    expect(github.text("only-repo.md")).toBe("from the repo\n");
  });

  it("empty repo and empty vault: nothing to do, and no set-up commit yet", async () => {
    const { github, phone } = devices();
    ok(await sync(phone));
    expect(github.head()).toBeNull();
    expect(github.count("PUT")).toBe(0);
  });

  it("an empty repo is set up once, even when two devices connect one after the other", async () => {
    const { github, phone, mac } = devices();
    phone.write("a.md", "from the phone\n");
    mac.write("b.md", "from the mac\n");
    ok(await sync(phone, "iPhone"));
    ok(await sync(mac, "Mac"));
    ok(await sync(phone, "iPhone"));
    expect(github.count("PUT", "contents/")).toBe(1);
    expect(phone.paths()).toEqual(["a.md", "b.md"]);
    expect(mac.paths()).toEqual(["a.md", "b.md"]);
  });
});

describe("one side changed", () => {
  it("a local edit is pushed as text inside the tree request, with no blob upload", async () => {
    const { github, phone } = await inStep({ "inbox/Groceries.md": GROCERIES });
    const edited = GROCERIES.replace("- [ ] Eggs", "- [x] Eggs");
    phone.write("inbox/Groceries.md", edited);

    const result = ok(await sync(phone));

    expect(result.pushed).toBe(1);
    expect(github.text("inbox/Groceries.md")).toBe(edited);
    expect(github.count("POST", "git/blobs")).toBe(0);
    expect(github.count("POST", "git/trees")).toBe(1);
    expect(github.count("POST", "git/commits")).toBe(1);
  });

  it("a remote edit is pulled", async () => {
    const { phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    const edited = GROCERIES.replace("Sourdough", "Rye");
    mac.write("inbox/Groceries.md", edited);
    ok(await sync(mac, "Mac"));

    const result = ok(await sync(phone));

    expect(result.pulled).toBe(1);
    expect(result.pushed).toBe(0);
    expect(result.written).toEqual(["inbox/Groceries.md"]);
    expect(phone.text("inbox/Groceries.md")).toBe(edited);
  });

  it("a new note travels both ways", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n" });
    phone.write("inbox/2026-12-11 2256.md", "Call the dentist\n");
    mac.write("Ideas.md", "# Ideas\n");
    ok(await sync(phone, "iPhone"));
    ok(await sync(mac, "Mac"));
    ok(await sync(phone, "iPhone"));
    expect(phone.paths()).toEqual(["Ideas.md", "a.md", "inbox/2026-12-11 2256.md"]);
    expect(mac.paths()).toEqual(phone.paths());
  });

  it("a local delete removes the file from the repo, and then from the other device", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    phone.remove("a.md");

    expect(ok(await sync(phone)).pushed).toBe(1);
    expect(github.paths()).toEqual([".gitattributes", "b.md"]);

    const result = ok(await sync(mac, "Mac"));
    expect(result.removed).toEqual(["a.md"]);
    expect(mac.paths()).toEqual(["b.md"]);
  });

  it("a rename is a delete and an add, and re-uses the blob the repo already has", async () => {
    const { github, phone, mac } = await inStep({ "Untitled.md": "A long note.\n" });
    phone.remove("Untitled.md");
    phone.write("Trip to Lisbon.md", "A long note.\n");
    let sentContent = false;
    github.intercept = (method, path, body) => {
      if (method === "POST" && path === "git/trees") {
        const tree = (body as { tree: Record<string, unknown>[] }).tree;
        sentContent = tree.some((entry) => "content" in entry);
      }
    };

    ok(await sync(phone));
    github.intercept = null;

    expect(github.paths()).toEqual([".gitattributes", "Trip to Lisbon.md"]);
    expect(github.count("POST", "git/blobs")).toBe(0);
    expect(sentContent).toBe(false);
    ok(await sync(mac, "Mac"));
    expect(mac.paths()).toEqual(["Trip to Lisbon.md"]);
  });

  it("binary files go up as blobs and come down byte for byte", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    phone.write("attachments/tram.png", PNG);

    ok(await sync(phone));
    expect(github.count("POST", "git/blobs")).toBe(1);

    ok(await sync(mac, "Mac"));
    expect(sameBytes(mac.files.get("attachments/tram.png")!.bytes, PNG)).toBe(true);
    expect(mac.applied.map((c) => c.kind)).toEqual(["download"]);
  });

  it("a note that is not valid UTF-8 is carried as bytes, not as text", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]); // "café\n" in Latin-1
    phone.write("old.md", latin1);

    ok(await sync(phone));
    expect(github.count("POST", "git/blobs")).toBe(1);
    ok(await sync(mac, "Mac"));

    expect(sameBytes(mac.files.get("old.md")!.bytes, latin1)).toBe(true);
    expect(mac.applied.map((c) => c.kind)).toEqual(["download"]);
  });

  it("awkward text survives exactly: CRLF, a byte-order mark, emoji, no final newline", async () => {
    const texts: Record<string, string> = {
      "crlf.md": "one\r\ntwo\r\n",
      "bom.md": "﻿# With a BOM\n",
      "emoji.md": "Lemons 🍋 and Pastéis de Belém",
      "empty.md": "",
    };
    const { github, mac } = await inStep(texts);
    for (const [path, text] of Object.entries(texts)) {
      expect(github.text(path), path).toBe(text);
      expect(mac.text(path), path).toBe(text);
      expect(gitBlobSha(mac.files.get(path)!.bytes), path).toBe(gitBlobSha(text));
    }
  });
});

describe("nothing changed", () => {
  it("costs one conditional request and hashes nothing", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    // The pass after a push reads the ref once to learn its ETag...
    ok(await sync(phone));
    github.requests = [];
    phone.hashed = [];

    // ...and from then on an idle pass is a single 304
    const result = ok(await sync(phone));

    expect(github.requests).toEqual([{ method: "GET", path: "git/ref/heads/main" }]);
    expect(phone.hashed.flat()).toEqual([]);
    expect(result.pushed + result.pulled + result.merged).toBe(0);
  });

  it("both devices making the same change transfers nothing", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("a.md", "alpha, edited\n");
    ok(await sync(mac, "Mac"));
    phone.write("a.md", "alpha, edited\n");
    github.requests = [];

    const result = ok(await sync(phone));

    expect(result.pushed + result.pulled + result.merged).toBe(0);
    expect(phone.applied).toEqual([]);
    expect(github.count("POST")).toBe(0);
    // The base caught up: the next pass is idle
    expect(phone.state!.base["a.md"]).toBe(gitBlobSha("alpha, edited\n"));
    expect(phone.state!.settled).toBe(true);
  });
});

describe("both sides changed", () => {
  it("edits to different lines are merged on the second device and reach the first", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    mac.write("inbox/Groceries.md", GROCERIES.replace("Notes go here.", "Bring a bag."));
    ok(await sync(mac, "Mac"));
    phone.write("inbox/Groceries.md", GROCERIES.replace("- [ ] Oat milk", "- [x] Oat milk"));

    const result = ok(await sync(phone));

    const merged = "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n\nBring a bag.\n";
    expect(result.merged).toBe(1);
    expect(result.conflicts).toEqual([]);
    expect(phone.text("inbox/Groceries.md")).toBe(merged);
    expect(github.text("inbox/Groceries.md")).toBe(merged);
    ok(await sync(mac, "Mac"));
    expect(mac.text("inbox/Groceries.md")).toBe(merged);
    expect(phone.paths()).toEqual(["inbox/Groceries.md"]);
  });

  it("edits to the same line keep both versions: nothing is lost", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    const macText = GROCERIES.replace("Eggs", "Duck eggs");
    const phoneText = GROCERIES.replace("Eggs", "Free-range eggs");
    mac.write("inbox/Groceries.md", macText);
    ok(await sync(mac, "Mac"));
    phone.write("inbox/Groceries.md", phoneText);
    phone.time = new Date(2026, 11, 11, 22, 56).getTime();

    const result = ok(await sync(phone));

    const copy = "inbox/Groceries (conflict from Mac 2026-12-11 2256).md";
    expect(result.conflicts).toEqual([{ path: "inbox/Groceries.md", copyPath: copy, device: "Mac" }]);
    // This device's text stays in the note; the Mac's is beside it
    expect(phone.text("inbox/Groceries.md")).toBe(phoneText);
    expect(phone.text(copy)).toBe(macText);
    expect(github.text("inbox/Groceries.md")).toBe(phoneText);
    expect(github.text(copy)).toBe(macText);

    // The Mac receives the phone's version and its own text back as the copy
    ok(await sync(mac, "Mac"));
    expect(mac.text("inbox/Groceries.md")).toBe(phoneText);
    expect(mac.text(copy)).toBe(macText);
  });

  it("binary files changed on both devices keep both", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n" });
    phone.write("attachments/tram.png", PNG);
    ok(await sync(phone));
    ok(await sync(mac, "Mac"));
    const macPng = new Uint8Array([...PNG, 1]);
    const phonePng = new Uint8Array([...PNG, 2]);
    mac.write("attachments/tram.png", macPng);
    ok(await sync(mac, "Mac"));
    phone.write("attachments/tram.png", phonePng);

    const result = ok(await sync(phone));

    expect(result.conflicts).toHaveLength(1);
    const copy = result.conflicts[0].copyPath;
    expect(copy.endsWith(".png")).toBe(true);
    expect(sameBytes(phone.files.get("attachments/tram.png")!.bytes, phonePng)).toBe(true);
    expect(sameBytes(phone.files.get(copy)!.bytes, macPng)).toBe(true);
  });

  it("deleted here, edited there: the edit wins and the note comes back", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("a.md", "alpha, with more\n");
    ok(await sync(mac, "Mac"));
    phone.remove("a.md");

    ok(await sync(phone));

    expect(phone.text("a.md")).toBe("alpha, with more\n");
    ok(await sync(mac, "Mac"));
    expect(mac.text("a.md")).toBe("alpha, with more\n");
  });

  it("edited here, deleted there: the edit wins and the note goes back up", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.remove("a.md");
    ok(await sync(mac, "Mac"));
    expect(github.text("a.md")).toBeNull();
    phone.write("a.md", "alpha, with more\n");

    ok(await sync(phone));

    expect(github.text("a.md")).toBe("alpha, with more\n");
    ok(await sync(mac, "Mac"));
    expect(mac.text("a.md")).toBe("alpha, with more\n");
  });

  it("deleted on both: gone, with nothing to transfer", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    mac.remove("a.md");
    ok(await sync(mac, "Mac"));
    phone.remove("a.md");
    github.requests = [];
    ok(await sync(phone));
    expect(github.count("POST")).toBe(0);
    expect(phone.state!.base["a.md"]).toBeUndefined();
  });
});

describe("another device pushes at the same moment", () => {
  it("starts over when the branch moved, and ends with both changes", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("phone.md", "from the phone\n");
    let raced = false;
    github.intercept = (method) => {
      if (method === "PATCH" && !raced) {
        raced = true;
        github.commitFiles({ "mac.md": "from the mac\n" }, "Sync from Mac");
      }
    };

    const result = ok(await sync(phone));

    expect(raced).toBe(true);
    expect(result.pushed).toBe(1);
    expect(result.pulled).toBe(1);
    expect(github.text("phone.md")).toBe("from the phone\n");
    expect(github.text("mac.md")).toBe("from the mac\n");
    expect(phone.text("mac.md")).toBe("from the mac\n");
    // The branch only ever moved forward: the Mac's commit is in the history
    expect(github.log().some((m) => m.startsWith("Sync from Mac"))).toBe(true);
  });

  it("gives up after three tries without losing anything, and succeeds later", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("phone.md", "from the phone\n");
    let n = 0;
    github.intercept = (method) => {
      if (method === "PATCH") github.commitFiles({ [`mac-${++n}.md`]: "x\n" }, "Sync from Mac");
    };

    const result = await sync(phone);

    expect(result.status).toBe("busy");
    expect(n).toBe(3);
    expect(phone.text("phone.md")).toBe("from the phone\n");
    expect(github.text("phone.md")).toBeNull();

    github.intercept = null;
    ok(await sync(phone));
    expect(github.text("phone.md")).toBe("from the phone\n");
    expect(phone.paths()).toEqual(["a.md", "mac-1.md", "mac-2.md", "mac-3.md", "phone.md"]);
  });
});

describe("a pull never overwrites text the user has not synced", () => {
  it("leaves a note with unsaved text alone, then merges once it is saved", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    mac.write("inbox/Groceries.md", GROCERIES.replace("Notes go here.", "Bring a bag."));
    ok(await sync(mac, "Mac"));
    // The phone has the note open with typing that is not on disk yet
    phone.busy.add("inbox/Groceries.md");

    const first = ok(await sync(phone));

    expect(first.deferred).toEqual(["inbox/Groceries.md"]);
    expect(first.pulled).toBe(0);
    expect(phone.text("inbox/Groceries.md")).toBe(GROCERIES);
    expect(phone.state!.settled).toBe(false);

    // The typing is saved; the next pass has two versions to bring together
    phone.busy.clear();
    phone.write("inbox/Groceries.md", GROCERIES.replace("- [ ] Eggs", "- [x] Eggs"));
    const second = ok(await sync(phone));

    const merged = "# Groceries\n\n- [ ] Oat milk\n- [x] Eggs\n- [ ] Sourdough\n\nBring a bag.\n";
    expect(second.merged).toBe(1);
    expect(phone.text("inbox/Groceries.md")).toBe(merged);
    expect(github.text("inbox/Groceries.md")).toBe(merged);
  });

  it("does not write over a note that was saved while the pass was running", async () => {
    const { phone, mac } = await inStep({ "a.md": "one\ntwo\nthree\n" });
    mac.write("a.md", "one\nTWO from the mac\nthree\n");
    ok(await sync(mac, "Mac"));
    let saved = false;
    phone.beforeApply = (change) => {
      if (change.path === "a.md" && !saved) {
        saved = true;
        phone.write("a.md", "one\ntwo from the phone\nthree\n");
      }
    };

    const first = ok(await sync(phone));
    expect(first.deferred).toEqual(["a.md"]);
    expect(phone.text("a.md")).toBe("one\ntwo from the phone\nthree\n");

    // Next pass: same line edited on both, so both versions are kept
    phone.beforeApply = null;
    const second = ok(await sync(phone));
    expect(second.conflicts).toHaveLength(1);
    expect(phone.text("a.md")).toBe("one\ntwo from the phone\nthree\n");
    expect(phone.text(second.conflicts[0].copyPath)).toBe("one\nTWO from the mac\nthree\n");
  });

  it("does not delete a note that was edited while the pass was running", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.remove("a.md");
    ok(await sync(mac, "Mac"));
    phone.beforeApply = (change) => {
      if (change.kind === "delete") phone.write("a.md", "alpha, just edited\n");
    };

    const first = ok(await sync(phone));
    expect(first.deferred).toEqual(["a.md"]);
    expect(phone.text("a.md")).toBe("alpha, just edited\n");

    phone.beforeApply = null;
    ok(await sync(phone));
    expect(github.text("a.md")).toBe("alpha, just edited\n");
  });

  /** What the phone's pass said about each note it deleted: only moved, or really deleted? */
  async function movedOnThePhone(files: Record<string, string>, change: (mac: MemoryVault, phone: MemoryVault) => void) {
    const { phone, mac } = await inStep(files);
    change(mac, phone);
    ok(await sync(mac, "Mac"));
    ok(await sync(phone));
    return Object.fromEntries(phone.applied.flatMap((c) => (c.kind === "delete" ? [[c.path, c.moved]] : [])));
  }

  it("a note that says the same as another one is still a note of its own (#174)", async () => {
    // Notes that are only a title: the name is all there is
    expect(
      await movedOnThePhone({ "Call the dentist.md": "", "Buy stamps.md": "", "Renew passport.md": "" }, (mac) => {
        mac.remove("Call the dentist.md");
        mac.remove("Renew passport.md");
      }),
    ).toEqual({ "Call the dentist.md": false, "Renew passport.md": false });
    // One of two that say the same; the other one was here all along
    expect(
      await movedOnThePhone({ "Packing list.md": "socks\n", "Rome.md": "socks\n" }, (mac) => mac.remove("Packing list.md")),
    ).toEqual({ "Packing list.md": false });
    // A copy made on this device is not where the other device moved it
    expect(
      await movedOnThePhone({ "a.md": "same\n" }, (mac, phone) => {
        mac.remove("a.md");
        phone.write("my copy.md", "same\n");
      }),
    ).toEqual({ "a.md": false });
    // The other one is changed on the Mac, but its new text has to wait here
    expect(
      await movedOnThePhone({ "a.md": "same\n", "b.md": "same\n" }, (mac, phone) => {
        mac.remove("a.md");
        mac.write("b.md", "new\n");
        phone.busy.add("b.md");
      }),
    ).toEqual({ "a.md": false });
    // Renamed to a file that the app does not show
    expect(
      await movedOnThePhone({ "a.md": "alpha\n" }, (mac) => {
        mac.remove("a.md");
        mac.write("a.txt", "alpha\n");
      }),
    ).toEqual({ "a.md": false });
  });

  it("a folder of equal notes that was renamed is a move; one deleted on the way counts for all (#174)", async () => {
    const before = { "x/a.md": "", "x/b.md": "", "x/c.md": "" };
    const rename = (names: string) => (mac: MemoryVault) => {
      for (const path of Object.keys(before)) mac.remove(path);
      for (const name of names) mac.write(`y/${name}.md`, "");
    };
    expect(await movedOnThePhone(before, rename("abc"))).toEqual({ "x/a.md": true, "x/b.md": true, "x/c.md": true });
    // Which one was deleted cannot be told: better one note too many in the list than one too few
    expect(await movedOnThePhone(before, rename("ab"))).toEqual({ "x/a.md": false, "x/b.md": false, "x/c.md": false });
    // a took the place of b, and b went on to c
    expect(
      await movedOnThePhone({ "a.md": "A\n", "b.md": "B\n" }, (mac) => {
        mac.remove("a.md");
        mac.write("b.md", "A\n");
        mac.write("c.md", "B\n");
      }),
    ).toEqual({ "a.md": true });
  });

  it("a pulled delete says whether the text is still here under another name (#174)", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n", "c.md": "same\n", "d.md": "same\n", "e.md": "epsilon\n" });
    for (const path of ["a.md", "b.md", "c.md", "d.md", "e.md"]) mac.remove(path);
    mac.write("trips/a.md", "alpha\n"); // moved
    mac.write("new.md", "epsilon\n"); // renamed, but this device cannot take the new file now
    ok(await sync(mac, "Mac"));
    phone.busy.add("new.md");
    ok(await sync(phone));
    const deletes = phone.applied.flatMap((c) => (c.kind === "delete" ? [[c.path, c.moved]] : []));
    expect(Object.fromEntries(deletes)).toEqual({
      "a.md": true,
      "b.md": false,
      "c.md": false, // the other note with this text goes as well
      "d.md": false,
      "e.md": false,
    });
  });

  it("a note put back is settled only when both sides agree on it, not when it is left for later (#174)", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    mac.write("a.md", "alpha from the mac\n");
    ok(await sync(mac, "Mac"));
    phone.beforeApply = (change) => {
      if (change.path === "a.md") phone.write("a.md", "alpha, typed just now\n");
    };

    const result = ok(await syncPass(phone, config("iPhone", { putBack: new Set(["a.md", "b.md"]) })));
    expect(result.deferred).toEqual(["a.md"]);
    expect(result.putBackSettled).toEqual(["b.md"]);
  });

  it("a note put back stays when its folder gets other capitals in the same pass (#174)", async () => {
    const { github, phone, mac } = await inStep({ "inbox/a.md": "alpha\n", "inbox/b.md": "beta\n" });
    const note = phone.files.get("inbox/a.md")!;
    phone.remove("inbox/a.md");
    const before = structuredClone(phone.state);
    ok(await sync(phone));
    phone.state = before; // cut off after the push, before it was recorded
    ok(await sync(mac, "Mac"));
    for (const path of mac.paths().filter((path) => path.startsWith("inbox/"))) {
      mac.write(path.replace("inbox/", "Inbox/"), mac.text(path)!);
      mac.remove(path);
    }
    ok(await sync(mac, "Mac"));

    phone.files.set("inbox/a.md", note);
    const result = ok(await syncPass(phone, config("iPhone", { putBack: new Set(["inbox/a.md"]) })));
    expect(phone.paths()).toEqual(["Inbox/a.md", "Inbox/b.md"]);
    expect(github.text("Inbox/a.md")).toBe("alpha\n");
    expect(result.putBackSettled).toEqual(["inbox/a.md"]);
  });

  it("a note that comes back from out of sight does not make another with the same text a moved one (#174)", async () => {
    const { phone, mac } = await inStep({ "Work/plan.md": "", "list.md": "", "c.md": "gamma\n" });
    phone.leftOut.set("Work", "unreadable");
    ok(await sync(phone));
    phone.leftOut.clear();
    phone.remove("Work/plan.md");
    mac.remove("list.md");
    ok(await sync(mac, "Mac"));
    phone.applied = [];
    ok(await sync(phone));
    expect(phone.paths()).toEqual(["Work/plan.md", "c.md"]);
    expect(phone.applied.filter((c) => c.kind === "delete")).toMatchObject([{ path: "list.md", moved: false }]);
  });

  it("a note saved again while its conflict is being handled goes up as it is now", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "one\ntwo\n" });
    mac.write("a.md", "one\nTWO mac\n");
    ok(await sync(mac, "Mac"));
    phone.write("a.md", "one\ntwo phone\n");
    // More typing is saved right after the pass has read the note
    const readText = phone.readText.bind(phone);
    let typed = false;
    phone.readText = async (path) => {
      const text = await readText(path);
      if (path === "a.md" && !typed) {
        typed = true;
        phone.write("a.md", "one\ntwo phone, and more\n");
      }
      return text;
    };

    const result = ok(await sync(phone));

    // Both devices' words survive: the newest local text in the note, the Mac's beside it
    expect(result.conflicts).toHaveLength(1);
    expect(phone.text("a.md")).toBe("one\ntwo phone, and more\n");
    expect(phone.text(result.conflicts[0].copyPath)).toBe("one\nTWO mac\n");
    expect(github.text("a.md")).toBe("one\ntwo phone, and more\n");
    expect(github.text(result.conflicts[0].copyPath)).toBe("one\nTWO mac\n");
  });

  it("a note removed while the pass is running gets no conflict copy", async () => {
    const { phone, mac } = await inStep({ "a.md": "one\ntwo\n" });
    mac.write("a.md", "one\nTWO mac\n");
    ok(await sync(mac, "Mac"));
    phone.write("a.md", "one\ntwo phone\n");
    phone.readText = async (path) => {
      if (path === "a.md") phone.remove("a.md");
      return null;
    };

    const result = ok(await sync(phone));

    expect(result.conflicts).toEqual([]);
    expect(result.deferred).toEqual(["a.md"]);
    expect(phone.paths()).toEqual([]);
  });

  it("notices an edit that keeps the file's size and lands in the same instant as the last scan", async () => {
    const { github, phone } = devices();
    // Written and synced within the same clock tick...
    phone.write("list.md", "- [ ] Eggs\n", phone.time);
    ok(await sync(phone));
    // ...then ticked: same length, same modified time
    phone.write("list.md", "- [x] Eggs\n", phone.time);

    const result = ok(await sync(phone));

    expect(result.pushed).toBe(1);
    expect(github.text("list.md")).toBe("- [x] Eggs\n");
  });
});

describe("a pass that is cut short", () => {
  const dropTreeWrites = (github: FakeGitHub) => {
    github.intercept = (method, path) => {
      if (method === "POST" && path === "git/trees") throw new Error("network down");
    };
  };

  it("offline from the start: reports it and changes nothing", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("a.md", "alpha, edited\n");
    const before = JSON.stringify(phone.state);
    phone.offline = true;

    const result = await sync(phone);

    expect(result.status).toBe("offline");
    expect(phone.text("a.md")).toBe("alpha, edited\n");
    expect(JSON.stringify(phone.state)).toBe(before);
    expect(github.text("a.md")).toBe("alpha\n");
  });

  it("keeps what it pulled when the push fails, and finishes next time", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("mac.md", "from the mac\n");
    ok(await sync(mac, "Mac"));
    phone.write("phone.md", "from the phone\n");
    dropTreeWrites(github);

    const first = await sync(phone);
    expect(first.status).toBe("offline");
    expect(first.written).toEqual(["mac.md"]);
    expect(phone.text("mac.md")).toBe("from the mac\n");

    github.intercept = null;
    phone.applied = [];
    const second = ok(await sync(phone));
    // Nothing is downloaded twice
    expect(phone.applied).toEqual([]);
    expect(second.pushed).toBe(1);
    expect(github.text("phone.md")).toBe("from the phone\n");
  });

  it("pulls already under way when one fails are finished and remembered", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    for (const name of ["p1.md", "p2.md", "p3.md", "p4.md"]) mac.write(name, `${name}\n`);
    ok(await sync(mac, "Mac"));
    // The connection drops on one of the four downloads
    const lost = gitBlobSha("p2.md\n");
    github.intercept = (method, path) => {
      if (method === "GET" && path === `git/blobs/${lost}`) throw new Error("network down");
    };

    const first = await sync(phone);

    expect(first.status).toBe("offline");
    // The other three were written, reported, and are in the remembered state
    expect(phone.paths()).toEqual(["a.md", "p1.md", "p3.md", "p4.md"]);
    expect(first.written.sort()).toEqual(["p1.md", "p3.md", "p4.md"]);
    expect(Object.keys(phone.state!.base).sort()).toEqual(["a.md", "p1.md", "p3.md", "p4.md"]);

    github.intercept = null;
    phone.applied = [];
    ok(await sync(phone));
    expect(phone.applied.map((c) => c.path)).toEqual(["p2.md"]);
  });

  it("a merge written locally but not yet pushed is pushed as it is, not merged again", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    mac.write("inbox/Groceries.md", GROCERIES.replace("Notes go here.", "Bring a bag."));
    ok(await sync(mac, "Mac"));
    phone.write("inbox/Groceries.md", GROCERIES.replace("- [ ] Oat milk", "- [x] Oat milk"));
    dropTreeWrites(github);

    expect((await sync(phone)).status).toBe("offline");
    const merged = "# Groceries\n\n- [x] Oat milk\n- [ ] Eggs\n- [ ] Sourdough\n\nBring a bag.\n";
    expect(phone.text("inbox/Groceries.md")).toBe(merged);

    github.intercept = null;
    phone.applied = [];
    const second = ok(await sync(phone));
    expect(phone.applied).toEqual([]);
    expect(second.conflicts).toEqual([]);
    expect(github.text("inbox/Groceries.md")).toBe(merged);
    expect(phone.paths()).toEqual(["inbox/Groceries.md"]);
  });

  it("a conflict copy written before the failure is not written a second time", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "one\ntwo\n" });
    mac.write("a.md", "one\nTWO mac\n");
    ok(await sync(mac, "Mac"));
    phone.write("a.md", "one\ntwo phone\n");
    dropTreeWrites(github);

    expect((await sync(phone)).status).toBe("offline");
    expect(phone.paths()).toHaveLength(2);

    github.intercept = null;
    phone.time += 5 * 60_000; // a later minute would give a new copy a new name
    const second = ok(await sync(phone));
    expect(phone.paths()).toHaveLength(2);
    expect(second.conflicts).toHaveLength(1);
    expect(github.text("a.md")).toBe("one\ntwo phone\n");
    expect(github.text(second.conflicts[0].copyPath)).toBe("one\nTWO mac\n");
  });

  it("a network failure while fetching the common ancestor stops the pass instead of forcing a conflict", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    mac.write("inbox/Groceries.md", GROCERIES.replace("Notes go here.", "Bring a bag."));
    ok(await sync(mac, "Mac"));
    phone.write("inbox/Groceries.md", GROCERIES.replace("- [ ] Oat milk", "- [x] Oat milk"));
    const baseSha = gitBlobSha(GROCERIES);
    github.intercept = (method, path) => {
      if (method === "GET" && path === `git/blobs/${baseSha}`) throw new Error("network down");
    };

    const result = await sync(phone);

    expect(result.status).toBe("offline");
    expect(result.conflicts).toEqual([]);
    expect(phone.paths()).toEqual(["inbox/Groceries.md"]);
  });

  it("a rejected token is reported as such", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    github.intercept = () => ({ status: 401, body: '{"message":"Bad credentials"}' });
    const result = await sync(phone);
    expect(result.status).toBe("auth");
    expect(result.message).toMatch(/token/i);
  });

  it("a repository too large to list is an error, not a partial sync", async () => {
    const { github, phone } = devices();
    github.commitFiles({ "a.md": "a\n", "b.md": "b\n", "c.md": "c\n" });
    github.treeLimit = 2;

    const result = await sync(phone);

    expect(result.status).toBe("error");
    expect(phone.paths()).toEqual([]);
  });

  it("a rate limit part-way through uploads commits what went up and resumes later", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("note.md", "a new note\n");
    phone.write("p1.png", new Uint8Array([1, 0xff]));
    phone.write("p2.png", new Uint8Array([2, 0xff]));
    phone.write("p3.png", new Uint8Array([3, 0xff]));
    let blobs = 0;
    github.intercept = (method, path) => {
      if (method === "POST" && path === "git/blobs" && ++blobs === 2) {
        return {
          status: 403,
          body: '{"message":"You have exceeded a secondary rate limit."}',
          retryAfter: 30,
        };
      }
    };

    const first = await sync(phone);

    expect(first.status).toBe("rate-limited");
    expect(first.retryAt).toBe(phone.time + 30_000);
    expect(first.pushed).toBe(2);
    expect(github.paths()).toEqual([".gitattributes", "a.md", "note.md", "p1.png"]);
    expect(first.deferred.sort()).toEqual(["p2.png", "p3.png"]);

    github.intercept = null;
    const second = ok(await sync(phone));
    expect(second.pushed).toBe(2);
    expect(github.paths()).toEqual([".gitattributes", "a.md", "note.md", "p1.png", "p2.png", "p3.png"]);
  });
});

describe("which files take part", () => {
  it("never pulls dot-files, node_modules or target, and never deletes them from the repo", async () => {
    const { github, phone } = devices();
    github.commitFiles({
      "a.md": "alpha\n",
      ".obsidian/app.json": "{}",
      "node_modules/pkg/readme.md": "x",
      "project/target/out.md": "x",
    });

    ok(await sync(phone));
    expect(phone.paths()).toEqual(["a.md"]);

    phone.write("a.md", "alpha, edited\n");
    ok(await sync(phone));
    expect(github.paths()).toEqual([
      ".gitattributes",
      ".obsidian/app.json",
      "a.md",
      "node_modules/pkg/readme.md",
      "project/target/out.md",
    ]);
  });

  it("adds .gitattributes to a repo that lacks it, on the first push", async () => {
    const { github, phone } = devices();
    github.commitFiles({ "README.md": "# Notes\n" });
    ok(await sync(phone));
    expect(github.text(".gitattributes")).toBeNull();

    phone.write("a.md", "alpha\n");
    ok(await sync(phone));

    expect(github.text(".gitattributes")).toBe("* -text\n");
    expect(phone.paths()).toEqual(["README.md", "a.md"]);
  });

  it("leaves files over 50 MB alone on both sides, without even reading them", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("video.mov", new Uint8Array([1, 2, 3]));
    phone.reportedSize.set("video.mov", 60 * 1024 * 1024);
    phone.hashed = [];

    const result = ok(await sync(phone));

    expect(result.excluded).toEqual([{ path: "video.mov", reason: "larger than 50 MB" }]);
    expect(github.paths()).toEqual([".gitattributes", "a.md"]);
    expect(phone.hashed.flat()).not.toContain("video.mov");
    expect(phone.files.has("video.mov")).toBe(true);
  });

  it("a file that grew past 50 MB is not deleted from the repo", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    phone.write("clip.mov", new Uint8Array([1, 2, 3]));
    ok(await sync(phone));
    expect(github.paths()).toContain("clip.mov");

    phone.write("clip.mov", new Uint8Array([1, 2, 3, 4]));
    phone.reportedSize.set("clip.mov", 60 * 1024 * 1024);
    ok(await sync(phone));

    expect(github.paths()).toContain("clip.mov");
    expect(phone.files.has("clip.mov")).toBe(true);
  });

  it("a file that cannot be read is left alone on both sides, never taken for deleted", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "locked.md": "important\n" });
    // Another program holds the file: it is listed, but reading it fails
    phone.write("locked.md", "important, and edited\n");
    phone.unreadable.add("locked.md");
    phone.write("a.md", "alpha, edited\n");

    const result = ok(await sync(phone));

    expect(result.excluded).toEqual([{ path: "locked.md", reason: "could not be read" }]);
    // Not deleted from the repo, and the other device keeps its copy
    expect(github.text("locked.md")).toBe("important\n");
    expect(github.text("a.md")).toBe("alpha, edited\n");
    ok(await sync(mac, "Mac"));
    expect(mac.text("locked.md")).toBe("important\n");

    // Readable again: its edit goes up like any other
    phone.unreadable.clear();
    ok(await sync(phone));
    expect(github.text("locked.md")).toBe("important, and edited\n");
  });

  it.each([
    ["link", "a link; what it leads to is not synced"],
    ["unreadable", "could not be read"],
    ["cloud", "in iCloud only at the moment"],
  ] as const)("a folder that is now left out (%s) is left alone on both sides, never taken for deleted (#200)", async (why, reason) => {
    const { github, phone, mac } = await inStep({
      "a.md": "alpha\n",
      "Projects/Plan.md": "the plan\n",
      "Projects/old/Todo.md": "to do\n",
      "Projects.md": "a note with nearly the same name\n",
    });
    // Moved to another disk, with a link in its place
    mac.leftOut.set("Projects", why);

    // Nothing else has changed: the short way through a pass
    const quiet = ok(await sync(mac, "Mac"));
    expect(quiet.excluded).toEqual([{ path: "Projects", reason }]);
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");

    // The long way, with changes on both sides, also in that folder
    phone.write("Projects/Plan.md", "the plan, edited on the phone\n");
    phone.write("Projects/New.md", "new\n");
    phone.remove("Projects/old/Todo.md");
    ok(await sync(phone));
    mac.write("a.md", "alpha, edited\n");
    const result = ok(await sync(mac, "Mac"));
    expect(result.excluded).toEqual([{ path: "Projects", reason }]);
    expect(result.removed).toEqual([]);
    expect(mac.applied).toEqual([]);
    expect(github.paths()).toEqual([".gitattributes", "Projects.md", "Projects/New.md", "Projects/Plan.md", "a.md"]);
    expect(github.text("a.md")).toBe("alpha, edited\n");
    ok(await sync(phone));
    expect(phone.text("Projects/Plan.md")).toBe("the plan, edited on the phone\n");

    // The folder is back: what happened meanwhile arrives
    mac.leftOut.clear();
    ok(await sync(mac, "Mac"));
    expect(mac.text("Projects/Plan.md")).toBe("the plan, edited on the phone\n");
    expect(mac.text("Projects/New.md")).toBe("new\n");
    expect(mac.files.has("Projects/old/Todo.md")).toBe(false);
    expect(github.text("Projects/Plan.md")).toBe("the plan, edited on the phone\n");
  });

  it("what changed for a note while it could not be read arrives once it can, and costs nothing until then", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "locked.md": "important\n" });
    mac.leftOut.set("locked.md", "unreadable");
    phone.write("locked.md", "changed on the phone\n", NOON + HOUR);
    ok(await sync(phone));
    ok(await sync(mac, "Mac"));

    github.requests = [];
    ok(await sync(mac, "Mac"));
    expect(github.requests).toHaveLength(1);

    // Nothing new in the repository, and still there is something to fetch
    mac.leftOut.clear();
    ok(await sync(mac, "Mac"));
    expect(mac.text("locked.md")).toBe("changed on the phone\n");
    expect(mac.files.get("locked.md")!.modified).toBe(NOON + HOUR);
    github.requests = [];
    ok(await sync(mac, "Mac"));
    expect(github.requests).toHaveLength(1);
  });

  it("a single note that is now a link stays in the repository (#200)", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    phone.leftOut.set("b.md", "link");
    phone.write("a.md", "alpha, edited\n");
    ok(await sync(phone));
    expect(github.text("b.md")).toBe("beta\n");
  });

  it("a folder that is left out is one, however the repository spells it, where capitals do not count", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "Projects/Plan.md": "the plan\n" });
    phone.remove("Projects/Plan.md");
    phone.leftOut.set("projects", "link");
    phone.write("a.md", "alpha, edited\n");
    ok(await sync(phone, "iPhone", { caseInsensitive: true }));
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");
  });

  it("a link does not stop a real folder that is spelled differently, where capitals count (#200)", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "Projects/Plan.md": "the plan\n", "Projects/Old.md": "old\n" });
    phone.leftOut.set("projects", "link");
    phone.write("Projects/Plan.md", "the plan, edited\n");
    phone.remove("Projects/Old.md");
    ok(await sync(phone));
    expect(github.text("Projects/Plan.md")).toBe("the plan, edited\n");
    expect(github.paths()).not.toContain("Projects/Old.md");
  });

  it.each([
    ["renamed", (mac: MemoryVault) => mac.leftOut.set("Work", "link")],
    ["taken away", () => {}],
    ["a folder again, with nothing of it in there", (mac: MemoryVault) => mac.write("Projects/Other.md", "other\n")],
  ])("a link that is then %s: its notes come back from the repository, and are deleted nowhere (#200)", async (_, change) => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "Projects/Plan.md": "the plan\n" });
    mac.remove("Projects/Plan.md");
    mac.leftOut.set("Projects", "link");
    ok(await sync(mac, "Mac"));
    // Also when passes in between had nothing to do
    ok(await sync(mac, "Mac"));

    mac.leftOut.clear();
    change(mac);
    ok(await sync(mac, "Mac"));
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");
    expect(mac.text("Projects/Plan.md")).toBe("the plan\n");
    ok(await sync(phone));
    expect(phone.text("Projects/Plan.md")).toBe("the plan\n");

    // From then on they are notes like any other
    mac.remove("Projects/Plan.md");
    ok(await sync(mac, "Mac"));
    expect(github.paths()).not.toContain("Projects/Plan.md");
  });

  it("the same when the pass before had something else to do", async () => {
    const { github, mac } = await inStep({ "a.md": "alpha\n", "Projects/Plan.md": "the plan\n" });
    mac.remove("Projects/Plan.md");
    mac.leftOut.set("Projects", "link");
    mac.write("a.md", "alpha, edited\n");
    ok(await sync(mac, "Mac"));
    mac.leftOut.clear();
    ok(await sync(mac, "Mac"));
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");
    expect(mac.text("Projects/Plan.md")).toBe("the plan\n");
  });

  it("the same when the connection fails at that moment", async () => {
    const { github, mac } = await inStep({ "a.md": "alpha\n", "Projects/Plan.md": "the plan\n" });
    mac.remove("Projects/Plan.md");
    mac.leftOut.set("Projects", "link");
    ok(await sync(mac, "Mac"));
    mac.leftOut.clear();
    mac.offline = true;
    expect((await sync(mac, "Mac")).status).toBe("offline");
    mac.offline = false;
    ok(await sync(mac, "Mac"));
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");
    expect(mac.text("Projects/Plan.md")).toBe("the plan\n");
  });

  it("a link spelled in small letters, then the folder comes back bit by bit, where capitals do not count (#200)", async () => {
    const { github, mac: pc } = await inStep({ "Projects/Plan.md": "the plan\n", "Projects/Ideas.md": "ideas\n" });
    const pass = () => sync(pc, "PC", { caseInsensitive: true });
    pc.remove("Projects/Plan.md");
    pc.remove("Projects/Ideas.md");
    pc.leftOut.set("projects", "link");
    ok(await pass());
    pc.leftOut.clear();
    pc.write("Projects/Ideas.md", "ideas\n");
    ok(await pass());
    expect(github.text("Projects/Plan.md")).toBe("the plan\n");
    expect(pc.text("Projects/Plan.md")).toBe("the plan\n");
  });

  it.each([
    ["deleted", [], ["a.md"]],
    ["renamed", ["Jobs/One.md"], ["Jobs/One.md", "a.md"]],
  ])("a folder that is %s while a pass looks at the vault: this pass leaves it, the next one passes it on (#200)", async (_, now, expected) => {
    const { github, mac } = await inStep({ "a.md": "alpha\n", "Work/One.md": "one\n" });
    mac.remove("Work/One.md");
    for (const path of now) mac.write(path, "one\n");
    mac.leftOut.set("Work", "gone");
    ok(await sync(mac, "Mac"));
    expect(github.text("Work/One.md")).toBe("one\n");
    mac.leftOut.clear();
    ok(await sync(mac, "Mac"));
    expect(mac.paths()).toEqual(expected);
    expect(github.paths()).toEqual([".gitattributes", ...expected]);
  });

  it.each([
    ["a link", "Projects", "Projects", "Projects/Plan.md"],
    ["a folder with a link in it", "Work/Projects", "Work", "Work/Projects/Plan.md"],
  ])("%s that is renamed while a pass looks at the vault: its notes are not deleted by the next one either", async (_, link, gone, note) => {
    const { github, mac } = await inStep({ "a.md": "alpha\n", [note]: "the plan\n" });
    mac.remove(note);
    mac.leftOut.set(link, "link");
    ok(await sync(mac, "Mac"));
    mac.leftOut.clear();
    mac.leftOut.set(gone, "gone");
    ok(await sync(mac, "Mac"));
    mac.leftOut.clear();
    ok(await sync(mac, "Mac"));
    expect(github.text(note)).toBe("the plan\n");
  });

  it.each([
    ["target", "hidden", "goals/Q1.md"],
    ["Jobs/goals", "link", "goals/Q1.md"],
  ] as const)("a folder that becomes %s (%s) while a pass looks at the vault is not deleted by the next one", async (now, why, note) => {
    const { github, mac } = await inStep({ "a.md": "alpha\n", [note]: "one\n" });
    mac.remove(note);
    // Both names were listed; the old one was gone when the scan got to it
    mac.leftOut.set("goals", "gone");
    mac.leftOut.set(now, why);
    ok(await sync(mac, "Mac"));
    mac.leftOut.delete("goals");
    ok(await sync(mac, "Mac"));
    expect(github.text(note)).toBe("one\n");
    // And known from then on
    mac.remove(note);
    ok(await sync(mac, "Mac"));
    expect(github.paths()).not.toContain(note);
  });

  it.each([
    ["a note that iCloud moves off the disk", "Work/Plan.md", "Jobs/Plan.md", "cloud"],
    ["a folder that becomes a link", "Work/Projects/Plan.md", "Jobs/projects", "link"],
  ] as const)("%s while the folder above it is renamed is not taken for deleted (#209)", async (_, before, after, why) => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", [before]: "the plan\n", "Old/Plan.md": "old\n" });
    mac.remove(before);
    mac.leftOut.set(after, why);
    ok(await sync(mac, "Mac"));
    ok(await sync(phone));
    expect(github.text(before)).toBe("the plan\n");
    expect(phone.text(before)).toBe("the plan\n");

    // It is known from then on, and no reason to keep another note of that name
    mac.remove("Old/Plan.md");
    ok(await sync(mac, "Mac"));
    expect(github.paths()).not.toContain("Old/Plan.md");
  });

  it("a note that is only in iCloud, in its old place, keeps no other one of that name from being deleted", async () => {
    const { github, mac } = await inStep({ "Work/Plan.md": "the plan\n", "Old/Plan.md": "old\n" });
    mac.leftOut.set("Work/Plan.md", "cloud");
    mac.remove("Old/Plan.md");
    ok(await sync(mac, "Mac"));
    expect(github.paths()).toEqual([".gitattributes", "Work/Plan.md"]);
  });

  it.each([
    ["at the top", "", "target"],
    ["further down", "Work/", "Work/.goals"],
  ])("a folder that gets a name that is hidden, %s, is not taken for deleted (#217)", async (_, at, hidden) => {
    const { github, phone, mac } = await inStep({
      [`${at}goals/Q1.md`]: "one\n",
      [`${at}goals/2026/Q2.md`]: "two\n",
      [`${at}other/Q1.md`]: "another folder\n",
      [`${at}other/Q4.md`]: "stays\n",
      [`${at}b.md`]: "beta\n",
    });
    // Another program renames `goals`. A note and one of the other folder's are deleted as well
    for (const path of ["goals/Q1.md", "goals/2026/Q2.md", "b.md"]) mac.remove(at + path);
    mac.write(`${at}other/Q3.md`, "three\n");
    mac.remove(`${at}other/Q1.md`);
    mac.leftOut.set(hidden, "hidden");
    const result = ok(await sync(mac, "Mac"));
    expect(result.excluded).toEqual([{ path: hidden, reason: "hidden in doc-md because of its name" }]);
    ok(await sync(phone));
    const kept = [`${at}goals/2026/Q2.md`, `${at}goals/Q1.md`, `${at}other/Q3.md`, `${at}other/Q4.md`];
    expect(github.paths()).toEqual([".gitattributes", ...kept]);
    expect(phone.paths()).toEqual(kept);
    expect(mac.paths()).toEqual(kept);

    // From then on it is a hidden folder like any other: nothing to report, nothing to keep
    expect(ok(await sync(mac, "Mac")).excluded).toEqual([]);
    for (const path of ["goals/Q1.md", "goals/2026/Q2.md"]) mac.remove(at + path);
    ok(await sync(mac, "Mac"));
    expect(github.paths()).toEqual([".gitattributes", `${at}other/Q3.md`, `${at}other/Q4.md`]);
  });

  it("the preview of a first connect counts nothing in a folder that is left out", async () => {
    const { github, phone, mac } = devices();
    phone.write("Projects/Plan.md", "the plan\n");
    phone.write("a.md", "alpha\n");
    ok(await sync(phone));
    mac.leftOut.set("Projects", "link");
    const preview = await previewSync(mac, config("Mac"));
    expect(preview.download).toBe(1);
    expect(github.paths()).toContain("Projects/Plan.md");
  });

  it("an unreadable file is not overwritten by a pull either", async () => {
    const { phone, mac } = await inStep({ "locked.md": "important\n" });
    mac.write("locked.md", "changed on the mac\n");
    ok(await sync(mac, "Mac"));
    phone.unreadable.add("locked.md");

    const result = ok(await sync(phone));

    // Its SHA was cached, so the pass tries the pull; the write is refused
    // because the file cannot be checked, and the path waits for next time
    expect(result.deferred).toEqual(["locked.md"]);
    expect(phone.text("locked.md")).toBe("important\n");
    expect(phone.applied).toEqual([]);

    phone.unreadable.clear();
    ok(await sync(phone));
    expect(phone.text("locked.md")).toBe("changed on the mac\n");
  });

  it("on Windows, skips names Windows cannot hold and leaves them in the repo", async () => {
    const { github, phone, mac } = devices();
    phone.write("What?.md", "a question\n");
    phone.write("ok.md", "fine\n");
    ok(await sync(phone));

    const windows = mac;
    const result = ok(await sync(windows, "Windows", { windowsPaths: true, caseInsensitive: true }));
    expect(windows.paths()).toEqual(["ok.md"]);
    expect(result.excluded.map((e) => e.path)).toEqual(["What?.md"]);
    // Nothing to do, and still not here (#270)
    const quick = ok(await sync(windows, "Windows", { windowsPaths: true, caseInsensitive: true }));
    expect(quick.excluded).toEqual(result.excluded);

    windows.write("ok.md", "fine, edited\n");
    ok(await sync(windows, "Windows", { windowsPaths: true, caseInsensitive: true }));
    expect(github.text("What?.md")).toBe("a question\n");
  });

  it("where capitals do not tell files apart, pulls one of two clashing names and says so", async () => {
    const { github, phone, mac } = devices();
    phone.write("Note.md", "capital\n");
    phone.write("note.md", "lower\n");
    ok(await sync(phone));

    const result = ok(await sync(mac, "Mac", { caseInsensitive: true }));
    expect(mac.paths()).toEqual(["Note.md"]);
    expect(result.excluded).toEqual([
      { path: "note.md", reason: "another file has the same name in different capitals" },
    ]);

    // Still both in the repo after the Mac pushes something else
    mac.write("other.md", "x\n");
    ok(await sync(mac, "Mac", { caseInsensitive: true }));
    expect(github.text("note.md")).toBe("lower\n");
    expect(github.text("Note.md")).toBe("capital\n");
  });

  it("sends a large first push in a few tree requests, not one request per note", async () => {
    const { github, phone } = devices();
    for (let i = 0; i < 450; i++) phone.write(`keep/note-${i}.md`, `Note number ${i}\n`);

    const result = ok(await sync(phone));

    expect(result.pushed).toBe(450);
    expect(github.count("POST", "git/blobs")).toBe(0);
    expect(github.count("POST", "git/trees")).toBe(3);
    expect(github.count("POST", "git/commits")).toBe(1);
    expect(github.paths()).toHaveLength(451);
  });

  it("falls back to a blob when GitHub does not store a note's text byte for byte", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    const crlf = "one\r\ntwo\r\n";
    phone.write("crlf.md", crlf);
    // A server that "helpfully" converts line endings of inline content
    github.intercept = (method, path, body) => {
      if (method === "POST" && path === "git/trees") {
        for (const entry of (body as { tree: { content?: string }[] }).tree) {
          if (entry.content) entry.content = entry.content.replace(/\r\n/g, "\n");
        }
      }
    };

    ok(await sync(phone));

    expect(github.text("crlf.md")).toBe(crlf);
    expect(github.count("POST", "git/blobs")).toBe(1);
    expect(phone.state!.base["crlf.md"]).toBe(gitBlobSha(crlf));
  });
});

describe("edit times travel with the sync", () => {
  it("records when each pushed file was last edited, in the commit message", async () => {
    const { github, phone } = devices();
    phone.write("a.md", "alpha\n", NOON - 3 * HOUR);
    phone.write("inbox/b.md", "beta\n", NOON - 7 * HOUR);

    ok(await sync(phone, "Sid's iPhone"));

    const message = github.log()[0];
    expect(message.split("\n")[0]).toBe("Sync from Sid's iPhone");
    const parsed = parseCommitMessage(message);
    expect(parsed.device).toBe("Sid's iPhone");
    expect(Object.fromEntries(parsed.stamps)).toEqual({
      "a.md": { time: NOON - 3 * HOUR, sha: gitBlobSha("alpha\n").slice(0, 10) },
      "inbox/b.md": { time: NOON - 7 * HOUR, sha: gitBlobSha("beta\n").slice(0, 10) },
    });
  });

  it("gives a pulled note the time it was edited on the other device, not the time of the pull", async () => {
    const { phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("a.md", "alpha, edited\n", NOON - 4 * HOUR);
    mac.write("new.md", "brand new\n", NOON - 6 * HOUR);
    ok(await sync(mac, "Mac"));
    phone.time = NOON + 2 * HOUR;

    ok(await sync(phone));

    expect(phone.modified("a.md")).toBe(NOON - 4 * HOUR);
    expect(phone.modified("new.md")).toBe(NOON - 6 * HOUR);
  });

  it("keeps the order of a whole vault on first connect, across many commits", async () => {
    const { phone, mac } = devices();
    mac.write("old.md", "written long ago\n", NOON - 300 * HOUR);
    ok(await sync(mac, "Mac"));
    mac.write("recent.md", "written recently\n", NOON - 2 * HOUR);
    ok(await sync(mac, "Mac"));
    mac.write("middle.md", "in between\n", NOON - 50 * HOUR);
    ok(await sync(mac, "Mac"));

    ok(await sync(phone));

    expect(phone.modified("old.md")).toBe(NOON - 300 * HOUR);
    expect(phone.modified("recent.md")).toBe(NOON - 2 * HOUR);
    expect(phone.modified("middle.md")).toBe(NOON - 50 * HOUR);
  });

  it("falls back to the commit's date for a file edited on github.com", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    github.clock = () => NOON + 30 * 60_000;
    github.commitFiles({ "a.md": "edited in the browser\n" });
    phone.time = NOON + 5 * HOUR;

    ok(await sync(phone));

    expect(phone.text("a.md")).toBe("edited in the browser\n");
    expect(phone.modified("a.md")).toBe(NOON + 30 * 60_000);
  });

  it("never attaches an old edit time to a newer version from github.com, even on first connect", async () => {
    const { github, phone, mac } = devices();
    mac.write("a.md", "written on the mac\n", NOON - 100 * HOUR);
    ok(await sync(mac, "Mac"));
    github.clock = () => NOON + 45 * 60_000;
    github.commitFiles({ "a.md": "rewritten in the browser\n" });

    ok(await sync(phone));

    expect(phone.modified("a.md")).toBe(NOON + 45 * 60_000);
  });

  it("a note put back to an earlier version on github.com counts as edited then, not back when", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("a.md", "alpha, edited\n", NOON + HOUR);
    ok(await sync(mac, "Mac"));
    ok(await sync(phone));
    // Reverted in the browser: the content is the original again
    github.clock = () => NOON + 9 * HOUR;
    github.commitFiles({ "a.md": "alpha\n" });

    ok(await sync(phone));

    expect(phone.text("a.md")).toBe("alpha\n");
    expect(phone.modified("a.md")).toBe(NOON + 9 * HOUR);
  });

  it("a merged note takes the later of the two edit times", async () => {
    const { github, phone, mac } = await inStep({ "inbox/Groceries.md": GROCERIES });
    mac.write("inbox/Groceries.md", GROCERIES.replace("Notes go here.", "Bring a bag."), NOON + 3 * HOUR);
    ok(await sync(mac, "Mac"));
    phone.write("inbox/Groceries.md", GROCERIES.replace("- [ ] Oat milk", "- [x] Oat milk"), NOON + HOUR);
    phone.time = NOON + 8 * HOUR;

    ok(await sync(phone));

    expect(phone.modified("inbox/Groceries.md")).toBe(NOON + 3 * HOUR);
    expect(parseCommitMessage(github.log()[0]).stamps.get("inbox/Groceries.md")?.time).toBe(NOON + 3 * HOUR);
  });

  it("reads only as much history as it needs", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.write("a.md", "alpha, edited\n");
    ok(await sync(mac, "Mac"));
    github.requests = [];
    ok(await sync(phone));
    expect(github.count("GET", "commits")).toBe(1);
  });
});

describe("a repository that is not what it was", () => {
  // The base says "both sides had this". If the repository no longer holds
  // the history that base came from, it says nothing, and must never turn
  // "not in the repository" into "delete it here".

  it("a branch that answers 'not found' is an error, and nothing is deleted here", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    // The repository was deleted or renamed, or the token lost its access
    github.intercept = () => ({ status: 404, body: '{"message":"Not Found"}' });

    const result = await sync(phone);

    expect(result.status).toBe("auth");
    expect(result.message).toMatch(/no longer/);
    expect(phone.paths()).toEqual(["a.md", "b.md"]);
    expect(phone.applied).toEqual([]);
  });

  it("a repository that was emptied is an error, and nothing is deleted here", async () => {
    const { phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    // Deleted and created again under the same name: no commits at all
    (phone as unknown as { github: FakeGitHub }).github = new FakeGitHub();

    const result = await sync(phone);

    expect(result.status).toBe("auth");
    expect(phone.paths()).toEqual(["a.md", "b.md"]);
    expect(phone.applied).toEqual([]);
  });

  it("a rewritten history is treated as a first connect: files come back, none are deleted", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    // Force-pushed, or recreated with other content
    github.rewriteHistory({ "x.md": "from the new history\n", "b.md": "another beta\n" });

    const result = ok(await sync(phone));

    expect(result.removed).toEqual([]);
    expect(phone.text("a.md")).toBe("alpha\n");
    expect(phone.text("x.md")).toBe("from the new history\n");
    // Same name, different content, no common ancestor: both kept
    expect(phone.text("b.md")).toBe("beta\n");
    expect(result.conflicts).toHaveLength(1);
    expect(phone.text(result.conflicts[0].copyPath)).toBe("another beta\n");
    // ...and the repository has everything again
    expect(github.text("a.md")).toBe("alpha\n");
    expect(github.text("x.md")).toBe("from the new history\n");
  });

  it("a branch moved back to an older commit deletes nothing here", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    const old = github.head() as string;
    mac.write("later.md", "written after\n");
    ok(await sync(mac, "Mac"));
    ok(await sync(phone));
    expect(phone.text("later.md")).toBe("written after\n");
    // Someone resets the branch to the earlier commit
    github.handle("PATCH", "git/refs/heads/main", { sha: old, force: true });

    const result = ok(await sync(phone));

    expect(result.removed).toEqual([]);
    expect(phone.text("later.md")).toBe("written after\n");
    expect(github.text("later.md")).toBe("written after\n");
  });

  it("an ordinary new commit is checked with one extra request and syncs as usual", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n" });
    mac.remove("a.md");
    mac.write("b.md", "beta\n");
    ok(await sync(mac, "Mac"));
    github.requests = [];

    const result = ok(await sync(phone));

    // A real delete on another device still arrives
    expect(result.removed).toEqual(["a.md"]);
    expect(phone.paths()).toEqual(["b.md"]);
    expect(github.count("GET", "compare/")).toBe(1);
  });

  it("a listing without a tree is an error, not an empty repository", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    github.commitFiles({ "b.md": "beta\n" });
    github.intercept = (method, path) => {
      if (method === "GET" && path.startsWith("git/trees/")) return { status: 200, body: '{"sha":"x"}' };
    };

    const result = await sync(phone);

    expect(result.status).toBe("error");
    expect(phone.paths()).toEqual(["a.md"]);
  });
});

describe("the remembered state", () => {
  it("is ignored when it belongs to another repo", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n" });
    // Same vault, now connected to a different (empty) repo
    const other = new FakeGitHub();
    const moved = new MemoryVault(other);
    moved.files = phone.files;
    moved.state = phone.state;

    ok(await syncPass(moved, { ...config(), repo: "sid/other-notes" }));

    // Everything is pushed as new; nothing is deleted on the strength of the old base
    expect(other.text("a.md")).toBe("alpha\n");
    expect(moved.state!.repo).toBe("sid/other-notes");
    expect(github.text("a.md")).toBe("alpha\n");
  });

  it("when lost, a file deleted on the other device comes back instead of being deleted here", async () => {
    const { github, phone, mac } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    mac.remove("a.md");
    ok(await sync(mac, "Mac"));
    phone.state = null;

    ok(await sync(phone));

    expect(phone.text("a.md")).toBe("alpha\n");
    expect(github.text("a.md")).toBe("alpha\n");
  });

  it("when lost and both sides are identical, nothing is transferred", async () => {
    const { github, phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    phone.state = null;
    github.requests = [];

    const result = ok(await sync(phone));

    expect(result.pushed + result.pulled).toBe(0);
    expect(github.count("POST")).toBe(0);
    expect(Object.keys(phone.state!.base).sort()).toEqual(["a.md", "b.md"]);
  });

  it("does not hash files again that have not changed since the last scan", async () => {
    const { phone } = await inStep({ "a.md": "alpha\n", "b.md": "beta\n" });
    phone.write("c.md", "gamma\n");
    phone.hashed = [];
    ok(await sync(phone));
    expect(phone.hashed.flat()).toEqual(["c.md"]);
  });
});

describe("previewSync (the first-connect screen)", () => {
  it("counts what connecting would do, and changes nothing", async () => {
    const { github, phone } = devices();
    github.commitFiles({ "only-repo.md": "r\n", "same.md": "s\n", "clash.md": "repo\n", ".hidden": "x" });
    phone.write("only-phone.md", "p\n");
    phone.write("same.md", "s\n");
    phone.write("clash.md", "phone\n");
    phone.write("attachments/tram.png", PNG);
    const head = github.head();
    github.requests = [];

    const preview = await previewSync(phone, config());

    expect(preview).toEqual({
      localFiles: 4,
      localNotes: 3,
      localBytes: 2 + 2 + 6 + PNG.length,
      remoteFiles: 3,
      upload: 2,
      download: 1,
      same: 1,
      both: 1,
      emptyRepo: false,
    });
    expect(github.head()).toBe(head);
    expect(github.requests.every((r) => r.method === "GET")).toBe(true);
    expect(phone.applied).toEqual([]);
    expect(phone.paths()).toHaveLength(4);
  });

  it("says when the repo is empty", async () => {
    const { phone } = devices();
    phone.write("a.md", "alpha\n");
    const preview = await previewSync(phone, config());
    expect(preview.emptyRepo).toBe(true);
    expect(preview.upload).toBe(1);
    expect(preview.remoteFiles).toBe(0);
  });

  it("hands its hashes to the first real pass", async () => {
    const { phone } = devices();
    phone.write("a.md", "alpha\n", NOON - HOUR);
    phone.write("b.md", "beta\n", NOON - HOUR);
    await previewSync(phone, config());
    phone.hashed = [];
    ok(await sync(phone));
    expect(phone.hashed.flat()).toEqual([]);
  });

  it("never replaces the state of a vault that is already syncing", async () => {
    const { phone } = await inStep({ "a.md": "alpha\n" });
    const before = JSON.stringify(phone.state);
    await previewSync(phone, config());
    expect(JSON.stringify(phone.state)).toBe(before);
  });
});
