// @vitest-environment jsdom
// Many files are missing here (#188): the question in the app, the answers,
// and what was deleted in doc-md itself. What is counted, and what a pass does
// about it, is in sync/missing.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncStore } from "./sync.svelte";
import { vaultStore } from "./vault.svelte";
import { settingsStore } from "./settings.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "../services/mock";
import { mockSync } from "../services/mockSync";
import { takenAway } from "../services/takenAway";
import { NetworkError } from "../sync/github";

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
    await syncStore.answerMissing("delete", { missing: ["Ideas.md"], of: 1, onlyHere: [] });
    expect(inRepo()).toEqual(before);
    lose();
    await pass();
    const question = syncStore.question!;
    const first = syncStore.answerMissing("restore", question);
    await syncStore.answerMissing("delete", question);
    await first;
    expect(inRepo()).toEqual(before);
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
});

describe("deleted in doc-md itself (#188)", () => {
  it("any number of notes: no question, and they are gone from GitHub", async () => {
    await vaultStore.deleteNotes(here().filter((path) => path !== `${V}\\Ideas.md`));
    await pass();
    expect(syncStore.question).toBeNull();
    expect(syncStore.lastResult?.status).toBe("ok");
    expect(inRepo().filter((path) => path !== ".gitattributes")).toEqual(["Ideas.md"]);
    // That is dealt with: what is missing from here on is another matter
    expect([...takenAway.get(V)]).toEqual([]);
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
    expect([...takenAway.get(V)]).toEqual([]);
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

  it("a vault that does not sync keeps no list of it", async () => {
    await syncStore.disconnect();
    await vaultStore.deleteNotes([`${V}\\Ideas.md`]);
    await restarted();
    expect([...takenAway.get(V)]).toEqual([]);
  });
});
