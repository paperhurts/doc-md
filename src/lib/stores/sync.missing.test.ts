// @vitest-environment jsdom
// Many files are missing here (#188): the question in the app, the answers,
// and what was deleted in doc-md itself. What is counted, and what a pass does
// about it, is in sync/missing.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncStore } from "./sync.svelte";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockKeychain, mockSync } from "../services/mockSync";
import { ownChanges } from "../services/ownChanges";
import { bindSyncVault } from "../services/syncBackend";
import { NetworkError } from "../sync/github";
import { looseKey } from "../sync/plan";

const V = MOCK_VAULT_PATH;
const remote = () => mockSync.github;
const inRepo = () => remote().paths();
const here = () => mockBackend.allFiles().map(({ path }) => path).sort();
const pass = async () => {
  await syncStore.request();
  await syncStore.idle();
};

/** Another program, or a drive that is not there, takes `paths` away. Returns what brings them back. */
function lose(paths = here()) {
  const files = mockBackend.allFiles().filter(({ path }) => paths.includes(path));
  for (const path of paths) void mockBackend.deleteFile(path);
  return async () => {
    for (const { path, bytes } of files) {
      if (path.endsWith(".md")) await mockBackend.writeFile(path, new TextDecoder().decode(bytes));
      else await mockBackend.writeBinaryFile(path, btoa(String.fromCharCode(...bytes)));
    }
  };
}

/** The app is closed and opened again. */
async function restarted() {
  syncStore.resetForTests();
  await vaultStore.init();
  await syncStore.idle();
}

syncStore.start();

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  syncStore.resetForTests();
  vaultStore.vault = null;
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  await vaultStore.init();
  await syncStore.idle();
  await syncStore.connect("sid/notes", "github_pat_TESTONLY_not_a_real_token_1234567890");
  await syncStore.confirmConnect();
  await syncStore.idle();
  expect(syncStore.lastResult?.status).toBe("ok");
  expect(here().length).toBeGreaterThan(9);
});

afterEach(async () => {
  remote().intercept = null;
  vi.restoreAllMocks();
  await syncStore.idle();
});

describe("many files are missing here (#188)", () => {
  it("asks, says so in the status, and does nothing meanwhile", async () => {
    const [files, head, synced] = [inRepo(), remote().head(), syncStore.lastOkAt];
    const count = here().length;
    lose();
    await pass();
    expect(syncStore.question?.missing).toHaveLength(count);
    expect(syncStore.summary).toMatchObject({ label: "Sync needs an answer", tone: "error" });
    await pass();
    expect(remote().head()).toBe(head);
    expect(inRepo()).toEqual(files);
    expect(here()).toEqual([]);
    // It has not synced since
    expect(syncStore.lastOkAt).toBe(synced);
  });

  it("asks again after a restart", async () => {
    lose();
    await pass();
    await restarted();
    expect(syncStore.question).not.toBeNull();
  });

  it("the files are back: the question goes by itself", async () => {
    const [files, head] = [inRepo(), remote().head()];
    const back = lose();
    await pass();
    await back();
    await pass();
    expect(syncStore.question).toBeNull();
    expect(syncStore.summary.tone).toBe("ok");
    expect(inRepo()).toEqual(files);
    expect(remote().head()).toBe(head);
  });

  it("without a network the question stays as it is", async () => {
    lose();
    await pass();
    const { question } = syncStore;
    remote().intercept = () => {
      throw new NetworkError();
    };
    await pass();
    expect(syncStore.lastResult?.status).toBe("offline");
    expect(syncStore.question).toBe(question);
  });

  it("belongs to its vault: Disconnect takes it away", async () => {
    lose();
    await pass();
    await syncStore.disconnect();
    expect(syncStore.question).toBeNull();
    expect(syncStore.summary.label).toBe("Not connected");
  });
});

describe("the answers (#188)", () => {
  it('"Bring them back": they are here again, and nothing has changed on GitHub', async () => {
    const [files, before, head] = [inRepo(), here(), remote().head()];
    lose();
    await pass();
    const done = syncStore.answerMissing("restore", syncStore.question!);
    expect(syncStore.summary).toEqual({ label: "Bringing files back…", tone: "busy" });
    await done;
    expect(syncStore.question).toBeNull();
    expect(syncStore.answering).toBeNull();
    expect(syncStore.answerProblem).toBeNull();
    expect(here()).toEqual(before);
    expect(inRepo()).toEqual(files);
    expect(remote().head()).toBe(head);
    // And in the file list
    expect(vaultStore.noteNames.map(({ path }) => path)).toContain(`${V}\\Ideas.md`);
  });

  it('"Delete them everywhere": they are gone from GitHub', async () => {
    const before = here().length;
    lose(here().slice(0, before - 2));
    await pass();
    const done = syncStore.answerMissing("delete", syncStore.question!);
    expect(syncStore.summary).toEqual({ label: "Deleting files…", tone: "busy" });
    await done;
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toHaveLength(2);
  });

  it("an answer that could not be carried out is used up, and says why", async () => {
    const files = inRepo();
    lose();
    await pass();
    const question = syncStore.question!;
    remote().intercept = () => {
      throw new NetworkError();
    };
    await syncStore.answerMissing("delete", question);
    expect(syncStore.answering).toBeNull();
    expect(syncStore.question).toBe(question);
    expect(syncStore.answerProblem).toContain("Could not reach GitHub");

    // The connection is back: the delete of a while ago is not carried out now
    remote().intercept = null;
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("is about what was on the screen: if everything is gone by now, it asks again", async () => {
    const files = inRepo();
    const all = here();
    lose(all.slice(0, Math.ceil(all.length / 2)));
    await pass();
    const shown = syncStore.question!;
    lose();
    await syncStore.answerMissing("delete", shown);
    expect(syncStore.question?.missing).toHaveLength(all.length);
    expect(syncStore.answerProblem).toContain("Look at the numbers again");
    expect(inRepo()).toEqual(files);
  });

  it("is for the pass after it, not for one that is under way", async () => {
    lose();
    await pass();
    const question = syncStore.question!;
    const running = syncStore.request();
    await syncStore.answerMissing("restore", question);
    await running;
    expect(syncStore.question).toBeNull();
    expect(here().length).toBeGreaterThan(9);
  });

  it("counts once, however often it is pressed, and not when there is no question", async () => {
    const before = inRepo();
    await syncStore.answerMissing("delete", { missing: ["Ideas.md"], of: 1, stay: 0, had: 1, intact: 0, onlyHere: [], changed: [] });
    expect(inRepo()).toEqual(before);
    lose();
    await pass();
    const question = syncStore.question!;
    const first = syncStore.answerMissing("restore", question);
    await syncStore.answerMissing("delete", question);
    await first;
    expect(inRepo()).toEqual(before);
  });

  it("a delete that breaks off: it goes on asking, until the last file is back", async () => {
    const files = inRepo();
    const all = here();
    const back = lose();
    await pass();
    remote().intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    await syncStore.answerMissing("delete", syncStore.question!);
    expect(syncStore.answerProblem).toContain("could not be finished");
    remote().intercept = null;
    await back();
    lose(all.slice(0, 2));
    await pass();
    expect(syncStore.question?.missing).toHaveLength(2);
    expect(inRepo()).toEqual(files);
  });

  it("a delete that GitHub has, though the pictures have to wait: there is nothing left to ask", async () => {
    lose(here().slice(2));
    await mockBackend.writeBinaryFile(`${V}\\new.png`, btoa("a picture"));
    await pass();
    remote().intercept = (method, path) =>
      method === "POST" && path === "git/blobs"
        ? { status: 429, body: "{}", etag: null, retryAfter: 60, rateLimitReset: null, rateLimitRemaining: null }
        : undefined;
    await syncStore.answerMissing("delete", syncStore.question!);
    expect(syncStore.lastResult?.status).toBe("rate-limited");
    expect(inRepo().filter((path) => path !== ".gitattributes")).toHaveLength(2);
    expect(syncStore.question).toBeNull();
    expect(syncStore.answerProblem).toBeNull();
  });

  it("the reason goes with its question", async () => {
    const back = lose();
    await pass();
    remote().intercept = () => {
      throw new NetworkError();
    };
    await syncStore.answerMissing("restore", syncStore.question!);
    expect(syncStore.answerProblem).not.toBeNull();
    remote().intercept = null;
    await back();
    await pass();
    expect(syncStore.question).toBeNull();
    lose();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(syncStore.answerProblem).toBeNull();
  });

  it("the reason is that of the pass which had the answer, not of one that came after it", async () => {
    lose();
    await pass();
    const question = syncStore.question!;
    let once = true;
    remote().intercept = () => {
      if (!once) return;
      once = false;
      void syncStore.request(); // the window got the focus
      throw new NetworkError();
    };
    await syncStore.answerMissing("delete", question);
    expect(syncStore.lastResult?.status).toBe("missing");
    expect(syncStore.answerProblem).toContain("Could not reach GitHub");
  });

  it("does not outlive a Disconnect", async () => {
    const files = inRepo();
    lose();
    await pass();
    const answered = syncStore.answerMissing("delete", syncStore.question!);
    const gone = syncStore.disconnect();
    await Promise.all([answered, gone]);
    expect(inRepo()).toEqual(files);
    expect(syncStore.answering).toBeNull();
    expect(syncStore.answerProblem).toBeNull();
  });

  it("the reason stays as long as its question does, and goes while the next answer is carried out", async () => {
    lose();
    await pass();
    remote().intercept = () => {
      throw new NetworkError();
    };
    await syncStore.answerMissing("delete", syncStore.question!);
    const why = syncStore.answerProblem;
    expect(why).toContain("Could not reach GitHub");
    await pass(); // no network still
    expect(syncStore.answerProblem).toBe(why);
    remote().intercept = null;
    await pass(); // finds the same again
    expect(syncStore.question).not.toBeNull();
    expect(syncStore.answerProblem).toBe(why);

    const answered = syncStore.answerMissing("restore", syncStore.question!);
    expect(syncStore.answerProblem).toBeNull();
    await answered;
    expect(syncStore.question).toBeNull();
  });

  it("an answer that no pass got to does not get the reason of the one before", async () => {
    lose();
    await pass();
    remote().intercept = () => {
      throw new NetworkError();
    };
    await syncStore.answerMissing("delete", syncStore.question!);
    expect(syncStore.answerProblem).toContain("Could not reach GitHub");
    remote().intercept = null;
    vi.spyOn(vaultStore, "flushAll").mockRejectedValueOnce(new Error("the disk is full"));
    await syncStore.answerMissing("delete", syncStore.question!).catch(() => {});
    expect(syncStore.answerProblem).not.toContain("Could not reach GitHub");
  });
});

describe("deleted in doc-md itself (#188)", () => {
  it("any number of notes: no question, and they are gone from GitHub", async () => {
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await pass();
    expect(syncStore.question).toBeNull();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
    // That is dealt with: what is missing from here on is another matter
    expect(ownChanges.get(V)).toEqual([]);
  });

  it("a folder, for good, and with a restart before the next pass", async () => {
    remote().intercept = () => {
      throw new NetworkError();
    };
    await vaultStore.deleteForGood(`${V}\\inbox`);
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await pass();
    await restarted();
    remote().intercept = null;
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
  });

  it("but not what could not be deleted", async () => {
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) =>
      paths.map(() => ({ done: null, error: "in use", gone: false, forGood: false, files: [] })),
    );
    vi.spyOn(mockBackend, "deleteFile").mockRejectedValueOnce(new Error("in use"));
    await vaultStore.deleteNotes(here());
    await vaultStore.deleteForGood(`${V}\\inbox`);
    expect(ownChanges.get(V)).toEqual([]);
  });

  it("nor what was put back, and then went with the folder", async () => {
    const files = inRepo();
    const { ids } = await vaultStore.deleteNotes(here());
    await vaultStore.restoreNotes(ids);
    lose();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("nor a folder that was only moved, and then went with the vault", async () => {
    const files = inRepo();
    await vaultStore.moveEntries([`${V}\\inbox`], `${V}\\daily`);
    lose();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  /** A folder with `count` notes that both sides have, and which stays when they are gone. */
  async function folder(name: string, count: number) {
    await mockBackend.createDirectory(`${V}\\${name}`);
    const notes = Array.from({ length: count }, (_, i) => `${V}\\${name}\\Note ${i + 1}.md`);
    for (const path of notes) await mockBackend.writeFile(path, `# ${path}\n`);
    await pass();
    expect(syncStore.lastResult?.status).toBe("ok");
    await vaultStore.refreshTree();
    return notes;
  }

  it.each([
    ["sync had asked", true],
    ["it had not", false],
  ])("nor what another program had taken out of a folder before that was deleted (%s)", async (_, first) => {
    const notes = await folder("Work", 30);
    const files = inRepo();
    lose(notes);
    if (first) await pass();
    await vaultStore.deleteNotes([`${V}\\Work`]);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(30);
    expect(inRepo()).toEqual(files);
  });

  it("put back, and then deleted once more", async () => {
    const most = here().filter((path) => path !== `${V}\\Ideas.md`);
    const { ids } = await vaultStore.deleteNotes(most);
    await vaultStore.restoreNotes(ids);
    await vaultStore.deleteNotes(most);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
  });

  it("a folder that had just been renamed", async () => {
    await folder("Work", 30);
    await vaultStore.renameNote(`${V}\\Work`, `${V}\\Work old`);
    await vaultStore.deleteNotes([`${V}\\Work old`]);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work"))).toEqual([]);
  });

  it("notes that had been moved into the folder first", async () => {
    const notes = await folder("Work", 30);
    await folder("Bin", 1);
    expect(await vaultStore.moveEntries(notes, `${V}\\Bin`)).toMatchObject({ moved: 29 }); // one name is taken
    await vaultStore.deleteNotes([`${V}\\Bin`]);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => /^(Work|Bin)/.test(path))).toEqual(["Work/Note 1.md"]);
  });

  it("a folder whose delete was not over when a pass began", async () => {
    await folder("One", 30);
    const two = await folder("Two", 30);
    const put = mockBackend.deletedPut.bind(mockBackend);
    const gates = [0, 1].map(() => {
      let open = () => {};
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    });
    let calls = 0;
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      await gates[calls++].opened;
      return put(paths);
    });
    const first = vaultStore.deleteNotes([`${V}\\One`]);
    const running = syncStore.request(); // waits for the first
    const second = vaultStore.deleteNotes([`${V}\\Two`]);
    await vi.waitFor(() => expect(calls).toBe(1));
    gates[0].open();
    await first;
    await running;
    expect(here()).toEqual(expect.arrayContaining(two));
    gates[1].open();
    await second;
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => /^(One|Two)/.test(path))).toEqual([]);
  });

  it("was renamed in doc-md, and written in: that is not missing", async () => {
    for (const path of here()) if (!/(Ideas|Welcome)\.md$/.test(path)) await vaultStore.deleteNotes([path]);
    await pass();
    for (const name of ["Ideas", "Welcome"]) {
      await vaultStore.renameNote(`${V}\\${name}.md`, `${V}\\My ${name}.md`);
      await mockBackend.writeFile(`${V}\\My ${name}.md`, `# ${name}, and more\n`);
    }
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["My Ideas.md", "My Welcome.md"]);
  });

  it("nor what was deleted before the vault was connected", async () => {
    const files = inRepo();
    await syncStore.disconnect();
    await vaultStore.deleteNotes(here());
    let blobs = 0;
    remote().intercept = (method, path) => {
      if (method === "GET" && path.startsWith("git/blobs/") && ++blobs > 9) throw new NetworkError();
    };
    await syncStore.connect("sid/notes", "github_pat_TESTONLY_not_a_real_token_1234567890");
    await syncStore.confirmConnect();
    await syncStore.idle();
    expect(here().length).toBeGreaterThan(5);
    remote().intercept = null;
    lose();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("a vault that does not sync keeps no list of it", async () => {
    await syncStore.disconnect();
    await vaultStore.deleteNotes([`${V}\\Ideas.md`]);
    await restarted();
    expect(ownChanges.get(V)).toEqual([]);
  });

  it("nor what another program had taken out of a folder that was deleted together with a note", async () => {
    const notes = await folder("Work", 30);
    const files = inRepo();
    lose(notes);
    await vaultStore.deleteNotes([`${V}\\Ideas.md`, `${V}\\Work`]);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(30);
    expect(inRepo()).toEqual(files);
  });

  it("nor what was in a folder that could not be read: it is deleted all the same, and sync asks", async () => {
    const notes = await folder("Work", 30);
    lose(notes);
    const files = inRepo();
    vi.spyOn(mockBackend, "listFiles").mockRejectedValueOnce(new Error("in use"));
    expect((await vaultStore.deleteNotes([`${V}\\Work`])).failed).toEqual([]);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(30);
    expect(inRepo()).toEqual(files);
  });

  it("nor notes that could not be moved, and then went with most of the vault", async () => {
    const notes = await folder("Work", 30);
    await folder("Bin", 30);
    expect(await vaultStore.moveEntries(notes, `${V}\\Bin`)).toMatchObject({ moved: 0 }); // each name is taken
    const files = inRepo();
    const gone = here().filter((path) => !path.startsWith(`${V}\\Bin\\`));
    lose(gone);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(gone.length);
    expect(inRepo()).toEqual(files);
  });

  it("notes whose delete was not over when a pass began", async () => {
    const notes = await folder("Work", 30);
    const put = mockBackend.deletedPut.bind(mockBackend);
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    let calls = 0;
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      if (calls++ > 0) await opened;
      return put(paths);
    });
    const first = vaultStore.deleteNotes([`${V}\\Ideas.md`]);
    const running = syncStore.request(); // waits for the first
    const second = vaultStore.deleteNotes(notes);
    await first;
    await running;
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(here()).toEqual(expect.arrayContaining(notes));
    open();
    await second;
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("notes that were deleted while a pass was under way, which had looked before", async () => {
    const notes = await folder("Work", 30);
    await mockBackend.writeFile(`${V}\\New.md`, "new\n");
    let deleting: Promise<unknown> | undefined;
    remote().intercept = (method, path) => {
      if (method === "GET" && path.startsWith("git/trees")) deleting ??= vaultStore.deleteNotes(notes);
    };
    await pass();
    await deleting;
    remote().intercept = null;
    expect(deleting).toBeDefined();
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("notes whose delete a pass could not send: the next one knows it still", async () => {
    remote().intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await pass();
    expect(syncStore.lastResult?.status).toBe("offline");
    remote().intercept = null;
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
  });

  it("notes, while the question is open about others: they are never counted, and do not come back", async () => {
    const notes = await folder("Work", 30);
    const mine = await folder("Mine", 6);
    lose(notes);
    await pass();
    await vaultStore.deleteNotes(mine);
    for (let i = 0; i < 2; i++) {
      await pass();
      expect(syncStore.question?.missing).toHaveLength(30);
    }
    await syncStore.answerMissing("restore", syncStore.question!);
    expect(inRepo().filter((path) => path.startsWith("Mine/"))).toEqual([]);
  });

  it("notes, and at the next start the keychain could not be read", async () => {
    remote().intercept = () => {
      throw new NetworkError();
    };
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await pass();
    mockKeychain.fails();
    await restarted();
    expect(syncStore.active).toBe(false);
    mockKeychain.answers();
    await restarted();
    remote().intercept = null;
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
  });

  it("notes, while the vault is still being read after a start: sync has not asked about it yet", async () => {
    syncStore.resetForTests();
    bindSyncVault("");
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await restarted();
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
  });

  it("is noted down before the files go: the app may end in the middle", async () => {
    const notes = await folder("Work", 30);
    const put = mockBackend.deletedPut.bind(mockBackend);
    let noted: unknown;
    vi.spyOn(mockBackend, "deletedPut").mockImplementation(async (paths) => {
      noted = ownChanges.get(V);
      return put(paths);
    });
    await vaultStore.deleteNotes([`${V}\\Work`]);
    const files = notes.map((path) => [looseKey(path.slice(V.length + 1).replace(/\\/g, "/")), expect.any(String), null]);
    expect(noted).toMatchObject([{ kind: "deleted", files: expect.arrayContaining(files) }]);
  });

  it("a folder with folders in it", async () => {
    await folder("Work", 1);
    await folder("Work\\Deep", 30);
    await vaultStore.deleteNotes([`${V}\\Work`]);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("notes that were chosen one by one, and were gone already: nobody knows what was in them, so it asks", async () => {
    const notes = await folder("Work", 30);
    await folder("Bin", 1);
    lose(notes);
    await vaultStore.deleteNotes([...notes, `${V}\\Bin`]);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(30);
    expect(inRepo().filter((path) => path.startsWith("Bin/"))).toHaveLength(1);
  });

  it("only the link that is in the place of a folder: that says nothing about the notes", async () => {
    // Another program moved the folder to another drive, and left a link. No pass has seen it yet
    const notes = await folder("Work", 30);
    const { children } = (await mockBackend.listFiles(V)).find(({ name }) => name === "Work")!;
    lose(notes);
    const list = mockBackend.listFiles.bind(mockBackend);
    const shown = vi.spyOn(mockBackend, "listFiles").mockImplementation(async (root) =>
      (await list(root)).map((entry) => (entry.name === "Work" ? { ...entry, is_link: true, children } : entry)),
    );
    await vaultStore.refreshTree();
    await vaultStore.deleteNotes([`${V}\\Work`]);
    shown.mockRestore();
    await pass();
    expect(syncStore.question?.missing).toHaveLength(30);
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toHaveLength(30);
  });

  it("put back under another name, and then gone with the vault", async () => {
    await folder("Work", 30);
    remote().intercept = () => {
      throw new NetworkError();
    };
    const { ids } = await vaultStore.deleteNotes([`${V}\\Work`]);
    await mockBackend.writeFile(`${V}\\Work\\New.md`, "the folder is there again\n");
    await vaultStore.restoreNotes(ids);
    expect(here().filter((path) => path.startsWith(`${V}\\Work 2\\`))).toHaveLength(30);
    lose();
    remote().intercept = null;
    await pass();
    expect(syncStore.question?.missing.filter((path) => path.startsWith("Work/"))).toHaveLength(30);
    await syncStore.answerMissing("restore", syncStore.question!);
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toHaveLength(30);
  });

  it("brought back by an edit on another device, and then gone with the vault", async () => {
    const notes = await folder("Work", 30);
    await vaultStore.deleteNotes([`${V}\\Work`]);
    remote().commitFiles({ "Work/Note 1.md": "written on the phone\n" }, "Sync from iPhone");
    remote().intercept = (method) => {
      if (method !== "GET") throw new NetworkError();
    };
    await pass(); // brings it back, and breaks off before the deletes are sent
    expect(here()).toContain(notes[0]);
    lose();
    remote().intercept = null;
    await pass();
    expect(syncStore.question?.missing).toContain("Work/Note 1.md");
    await syncStore.answerMissing("restore", syncStore.question!);
    expect(inRepo()).toContain("Work/Note 1.md");
  });

  it("put back with Undo while a pass waits for GitHub: nothing is missing", async () => {
    await folder("Work", 30);
    const { ids } = await vaultStore.deleteNotes([`${V}\\Work`]);
    const api = mockSync.api.bind(mockSync);
    let undone: Promise<unknown> | null = null;
    vi.spyOn(mockSync, "api").mockImplementation(async (...request) => {
      // The pass has looked at the folder, and asks now what GitHub has
      if (request[1].startsWith("git/trees")) await (undone ??= vaultStore.restoreNotes(ids));
      return api(...request);
    });
    await syncStore.request();
    expect(undone).not.toBeNull();
    expect(here().filter((path) => path.startsWith(`${V}\\Work\\`))).toHaveLength(30);
    expect(syncStore.question).toBeNull();
  });

  it("moved to the name of a deleted one, and all is gone; then the deleted one is put back: both come back", async () => {
    await mockBackend.writeFile(`${V}\\Plan.md`, "the new plan\n");
    await mockBackend.writeFile(`${V}\\inbox\\Plan.md`, "the old plan\n");
    await pass();
    await vaultStore.refreshTree();
    remote().intercept = () => {
      throw new NetworkError();
    };
    const { ids } = await vaultStore.deleteNotes([`${V}\\inbox\\Plan.md`]);
    await vaultStore.moveEntries([`${V}\\Plan.md`], `${V}\\inbox`);
    lose();
    await vaultStore.restoreNotes(ids);
    remote().intercept = null;
    await pass();
    await syncStore.answerMissing("restore", syncStore.question!);
    const texts = inRepo().map((path) => remote().text(path));
    expect(texts).toContain("the old plan\n");
    expect(texts).toContain("the new plan\n");
  });

  it("many at once: the vault is looked through once, not once for each of them", async () => {
    const notes = await folder("Work", 30);
    await mockBackend.createDirectory(`${V}\\Old`);
    const scan = vi.spyOn(mockSync, "scan");
    await vaultStore.moveEntries(notes, `${V}\\Old`);
    expect(scan).toHaveBeenCalledTimes(1);
    await vaultStore.deleteNotes(notes.map((path) => path.replace("Work", "Old")));
    expect(scan).toHaveBeenCalledTimes(2);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => /^(Work|Old)/.test(path))).toEqual([]);
  });

  it("a vault that never synced keeps no list either where the keychain cannot be read", async () => {
    await syncStore.disconnect();
    mockKeychain.fails("There is no keychain on this computer.");
    await restarted();
    expect(syncStore.status).toMatchObject({ keychain: "failed", hasState: false });
    await vaultStore.deleteNotes(here());
    expect(ownChanges.get(V)).toEqual([]);
    mockKeychain.answers();
  });
});

describe("rules that no test guarded before the third check (#188)", () => {
  async function folder(name: string, count: number) {
    await mockBackend.createDirectory(`${V}\\${name}`);
    const notes = Array.from({ length: count }, (_, i) => `${V}\\${name}\\Note ${i + 1}.md`);
    for (const path of notes) await mockBackend.writeFile(path, `# ${path}\n`);
    await pass();
    expect(syncStore.lastResult?.status).toBe("ok");
    await vaultStore.refreshTree();
    return notes;
  }

  it("the yes was for what was on the screen, also if a pass has found more since then", async () => {
    const files = inRepo();
    const all = here();
    lose(all.slice(0, Math.ceil(all.length / 2)));
    await pass();
    const shown = syncStore.question!;
    lose();
    await pass(); // while the user was asked once more
    expect(syncStore.question?.missing).toHaveLength(all.length);
    await syncStore.answerMissing("delete", shown);
    expect(syncStore.question?.missing).toHaveLength(all.length);
    expect(inRepo()).toEqual(files);
  });

  it("an answer that no pass got to is not carried out by a later one", async () => {
    const files = inRepo();
    lose();
    await pass();
    vi.spyOn(vaultStore, "flushAll").mockRejectedValueOnce(new Error("the disk is full"));
    await syncStore.answerMissing("delete", syncStore.question!).catch(() => {});
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("the question had gone by itself when the yes came: the yes is void, also if the files are gone again", async () => {
    const files = inRepo();
    const back = lose();
    await pass();
    const question = syncStore.question!;
    await back();
    await pass();
    expect(syncStore.question).toBeNull();
    lose();
    await syncStore.answerMissing("delete", question);
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("nor what was deleted before a Disconnect, and brought back by the next connection", async () => {
    const files = inRepo();
    remote().intercept = () => {
      throw new NetworkError();
    };
    await vaultStore.deleteNotes(here());
    expect(ownChanges.get(V)).not.toEqual([]);
    await syncStore.disconnect();
    let blobs = 0;
    remote().intercept = (method, path) => {
      if (method === "GET" && path.startsWith("git/blobs/") && ++blobs > 9) throw new NetworkError();
    };
    await syncStore.connect("sid/notes", "github_pat_TESTONLY_not_a_real_token_1234567890");
    await syncStore.confirmConnect();
    await syncStore.idle();
    expect(here().length).toBeGreaterThan(5);
    remote().intercept = null;
    lose();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });

  it("a folder whose delete has to wait, because something that does not sync has its name: no question later", async () => {
    await folder("Work", 30);
    await vaultStore.deleteNotes([`${V}\\Work`]);
    await mockBackend.writeFile(`${V}\\New.md`, "new\n");
    const scan = mockSync.scan.bind(mockSync);
    const shown = vi.spyOn(mockSync, "scan").mockImplementation(async () => {
      const found = await scan();
      return { ...found, leftOut: [...found.leftOut, { path: "Work", why: "link" as const }] };
    });
    await pass();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toHaveLength(30);
    shown.mockRestore();
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("what could not be put back is still deleted", async () => {
    await folder("Work", 30);
    const { ids } = await vaultStore.deleteNotes([`${V}\\Work`]);
    vi.spyOn(mockBackend, "deletedRestore").mockResolvedValueOnce([
      { done: null, error: "its folder cannot be used", gone: false, forGood: false, files: [] },
    ]);
    expect((await vaultStore.restoreNotes(ids)).failed).toEqual(ids);
    await pass();
    expect(syncStore.question).toBeNull();
    expect(inRepo().filter((path) => path.startsWith("Work/"))).toEqual([]);
  });

  it("nor a folder whose new name was refused, and which then went with most of the vault", async () => {
    await folder("Work", 30);
    await folder("Bin", 30);
    const files = inRepo();
    vi.spyOn(mockBackend, "renameFile").mockRejectedValueOnce(new Error("there is a Bin already"));
    expect(await vaultStore.renameNote(`${V}\\Work`, `${V}\\Bin`)).toBe(false);
    const gone = here().filter((path) => !path.startsWith(`${V}\\Bin\\`));
    lose(gone);
    await pass();
    expect(syncStore.question?.missing).toHaveLength(gone.length);
    expect(inRepo()).toEqual(files);
  });

  it("the reason goes with its question: Disconnect takes both away", async () => {
    lose();
    await pass();
    remote().intercept = () => {
      throw new NetworkError();
    };
    await syncStore.answerMissing("delete", syncStore.question!);
    expect(syncStore.answerProblem).not.toBeNull();
    await syncStore.disconnect();
    expect(syncStore.answerProblem).toBeNull();
  });

  it("a vault that does not sync keeps no list, also not of what was deleted just before the Disconnect", async () => {
    remote().intercept = () => {
      throw new NetworkError();
    };
    await vaultStore.deleteNotes([`${V}\\Ideas.md`]);
    expect(ownChanges.get(V)).not.toEqual([]);
    await syncStore.disconnect();
    await restarted();
    expect(ownChanges.get(V)).toEqual([]);
  });

  it("an answer that no pass got to does not go along to the vault that is opened then", async () => {
    const OTHER = "C:\\other-vault";
    await mockBackend.writeFile(`${OTHER}\\Elsewhere.md`, "# Elsewhere\n");
    await vaultStore.openVault(OTHER);
    await syncStore.idle();
    await syncStore.connect("sid/notes", "github_pat_TESTONLY_not_a_real_token_1234567890");
    await syncStore.confirmConnect();
    await syncStore.idle();
    await vaultStore.openVault(V);
    await syncStore.idle();
    await pass();
    const files = inRepo();
    lose(); // both folders
    await pass();
    expect(syncStore.question).not.toBeNull();
    // A pass has just looked at this vault, and the answer waits for the next one
    const scan = mockSync.scan.bind(mockSync);
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    const looking = vi.spyOn(mockSync, "scan").mockImplementationOnce(() => opened.then(scan));
    const running = syncStore.request();
    await vi.waitFor(() => expect(looking).toHaveBeenCalled());
    const answered = syncStore.answerMissing("delete", syncStore.question!);
    const opening = vaultStore.openVault(OTHER);
    await vi.waitFor(() => expect(syncStore.question).toBeNull()); // the vault has changed
    open();
    await Promise.all([running, answered, opening]);
    await syncStore.idle();
    await pass();
    expect(syncStore.question).not.toBeNull();
    expect(inRepo()).toEqual(files);
  });
});
