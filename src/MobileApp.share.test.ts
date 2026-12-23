// @vitest-environment jsdom
// Shares from other apps on the phone (#76), end to end in mock mode: an
// item lies in the share inbox, as the iOS share extension leaves it, and
// the phone shell turns it into a note when it starts and when it comes
// back to the front. The real stores and the mock backend are underneath.
//
// jsdom has no image decoder and no canvas, so those two browser pieces are
// stand-ins here, as in MobileApp.photos.test.ts. The real ones are checked
// in a browser and on the phone.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import MobileApp from "./MobileApp.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { dialogStore } from "./lib/stores/dialogs.svelte";
import { shareInboxStore } from "./lib/stores/shareInbox.svelte";
import { syncStore } from "./lib/stores/sync.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./lib/services/mock";
import { mockShare } from "./lib/services/mockShare";
import { checkJpeg } from "./lib/services/photos";

const RAW = import.meta.glob("./lib/services/__fixtures__/share-inbox/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function fixture(name: string): string {
  const text = RAW[`./lib/services/__fixtures__/share-inbox/${name}.json`];
  if (text === undefined) throw new Error(`No fixture named ${name}`);
  return text;
}
const idOf = (name: string) => (JSON.parse(fixture(name)) as { id: string }).id;

/** Put a fixture into the inbox, the way the extension's rename does. */
function share(name: string, files: Record<string, Uint8Array> = {}): string {
  const id = idOf(name);
  mockShare.put(id, fixture(name), files);
  return id;
}

const inVault = (...parts: string[]) => [MOCK_VAULT_PATH, ...parts].join("\\");
const bytesToText = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : undefined);
const noteText = (...parts: string[]) => bytesToText(mockBackend.getBytes(inVault(...parts)));

/** SOI, a JFIF-like segment, start of scan, two bytes of "picture", EOI: a JPEG without metadata. */
const CLEAN_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x01, 0x02, 0xff, 0xda, 0x00, 0x02, 0x09, 0x09, 0xff, 0xd9,
]);
/** The same with an EXIF segment in front: what a camera file looks like. */
const EXIF_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
]);

// CodeMirror needs layout APIs jsdom doesn't implement
beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
  }
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

let app: Record<string, unknown> | null;
let target: HTMLElement;
/** Canvas sizes the pictures were drawn at. */
let drawnAt: [number, number][];
let decodeFails: boolean;

/** Let stores, effects and the (async) mock backend settle. */
async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i++) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }
}

const q = <T extends Element = HTMLElement>(selector: string) => target.querySelector<T>(selector);
const click = (el: Element | null | undefined) => {
  if (!el) throw new Error("element not found");
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};
const button = (label: string) =>
  [...target.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === label);
const cardLabels = () => [...target.querySelectorAll(".card")].map((c) => c.getAttribute("aria-label"));

/** Open the app, as a tap on its icon does. */
async function openApp() {
  app = mount(MobileApp, { target });
  await settle();
}

/** The app comes back to the front. */
async function comeToFront() {
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
}

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  shareInboxStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  window.history.replaceState(null, "", "/?mobile=1");

  drawnAt = [];
  decodeFails = false;
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => {
      if (decodeFails) throw new Error("The source image could not be decoded.");
      return { width: 4032, height: 3024, close: () => {} };
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ fillRect() {}, drawImage() {} }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
  ) {
    drawnAt.push([this.width, this.height]);
    callback(new Blob([CLEAN_JPEG], { type }));
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});

  app = null;
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(async () => {
  await settle();
  while (dialogStore.current) dialogStore.submit();
  await vaultStore.flushAll();
  if (app) await unmount(app);
  target.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  // Leave the page "visible", as the next test file expects
  Reflect.deleteProperty(document, "hidden");
  window.history.replaceState(null, "", "/?");
});

describe("shared while the app was closed", () => {
  it("a link is a note in the quick-notes folder when the app opens", async () => {
    share("link-with-title");

    await openApp();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect((await mockShare.list()).waiting).toEqual([]);
    // On the home grid, without anything being opened
    expect(cardLabels()).toContain("Example Domain");
    expect(vaultStore.activeFilePath).toBeNull();
    expect(q(".share-notice")).toBeNull();
  });

  it("the note carries the time of the share, not of the start", async () => {
    share("link-with-title");
    await openApp();
    const file = mockBackend.allFiles().find((f) => f.path === inVault("inbox", "2026-12-22 1545.md"));
    expect(file?.modified).toBe(Date.UTC(2026, 11, 22, 15, 45, 1, 123));
  });

  it("text and several shares at once: one note each, oldest first", async () => {
    share("text");
    share("link-with-title");
    share("link-with-own-words");

    await openApp();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect(noteText("inbox", "2026-12-22 1547.md")).toBe(
      "Read this before Friday\n\n[Ten ways to fold a map](https://example.com/maps)\n",
    );
    expect(noteText("inbox", "2026-12-22 1548.md")).toBe(
      "A sentence that was selected on a page.\nAnd its second line.\n",
    );
    expect((await mockShare.list()).waiting).toEqual([]);
  });

  it("asks sync for a pass once the notes are in", async () => {
    const request = vi.spyOn(syncStore, "request");
    share("link-with-title");
    await openApp();
    expect(request).toHaveBeenCalled();
  });

  it("goes to the folder from Settings, spelled as the disk spells it", async () => {
    // The demo vault has `inbox`; Settings says `Inbox`
    settingsStore.update({ quickNoteFolder: "Inbox" });
    share("link-with-title");
    await openApp();
    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect(mockBackend.getBytes(inVault("Inbox", "2026-12-22 1545.md"))).toBeUndefined();
  });
});

describe("shared while the app was in the background", () => {
  it("arrives when the app comes back to the front, and leaves the open note alone", async () => {
    await openApp();
    click(q('.card[aria-label="Groceries"]'));
    await settle();
    const open = vaultStore.activeFilePath;
    expect(open).toBe(inVault("inbox", "Groceries.md"));

    share("link-with-title");
    await comeToFront();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect(vaultStore.activeFilePath).toBe(open);
  });

  it("two calls at once are one run: one note", async () => {
    await openApp();
    share("link-with-title");

    const first = shareInboxStore.drain();
    const second = shareInboxStore.drain();
    // The second call joins the run that is under way; it does not start its own
    expect(second).toBe(first);
    expect(await first).toBe(1);
    await settle();

    const notes = mockBackend.allFiles().filter((f) => f.path.includes("2026-12-22 1545"));
    expect(notes.map((f) => f.path)).toEqual([inVault("inbox", "2026-12-22 1545.md")]);
  });
});

describe("when the run starts", () => {
  // Found in review: a call during a run joined that run and its old view of
  // the inbox, so what came in meanwhile (or was put back by Try again)
  // waited for the next time the app was opened
  it("what arrives while a run is under way is picked up by a run that follows at once", async () => {
    await openApp();
    share("link-with-title");
    const read = mockShare.read.bind(mockShare);
    let arrived = false;
    vi.spyOn(mockShare, "read").mockImplementation(async (id: string) => {
      // The run has listed the inbox and is at its first item: now the second share comes in
      if (!arrived) {
        arrived = true;
        share("text");
        void shareInboxStore.drain();
      }
      return read(id);
    });

    await shareInboxStore.drain();
    await settle();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
    expect(noteText("inbox", "2026-12-22 1548.md")).toBe(
      "A sentence that was selected on a page.\nAnd its second line.\n",
    );
    expect((await mockShare.list()).waiting).toEqual([]);
  });

  // Found in review: coming to the front while the app was still starting
  // ran before the notes were indexed; the new notes were written but the
  // grid did not show them
  it("waits for the vault to be ready, and the notes are on the grid when it is", async () => {
    share("link-with-title");
    // The vault is known, its notes are not read yet
    vaultStore.vault = { path: MOCK_VAULT_PATH, name: "demo-vault" };

    expect(await shareInboxStore.drain()).toBe(0);
    expect((await mockShare.list()).waiting).toHaveLength(1);

    vaultStore.vault = null;
    await openApp();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
    expect(cardLabels()).toContain("Example Domain");
  });

  it("an item whose pictures stopped the app twice is set aside when it starts the third time", async () => {
    const id = share("picture", { "1.jpg": EXIF_JPEG });
    // What two starts that never came back from this item's pictures leave behind
    localStorage.setItem("doc-md-share-attempts", JSON.stringify({ [id]: 2 }));
    const decode = vi.mocked(createImageBitmap);

    await openApp();

    expect(decode).not.toHaveBeenCalled();
    expect(mockShare.asideIds()).toEqual([id]);
    expect(q(".share-notice")?.textContent).toContain("1 shared item could not be turned into a note");
    // Try again is the person's word: it gets fresh tries
    click(button("Show"));
    await settle();
    click(button("Try again"));
    await settle();
    expect(noteText("inbox", "2026-12-22 1549.md")).toBe(`![](attachments/shared-${id}-1.jpg)\n`);
    expect(localStorage.getItem("doc-md-share-attempts")).toBe("{}");
  });
});

describe("a shared picture", () => {
  it("gets the photo button's treatment: shrunk, re-encoded, no metadata", async () => {
    const id = share("picture", { "1.jpg": EXIF_JPEG });

    await openApp();

    const saved = mockBackend.getBytes(inVault("attachments", `shared-${id}-1.jpg`));
    expect(saved).toEqual(CLEAN_JPEG);
    expect(checkJpeg(saved as Uint8Array)).toBe("clean");
    // 4032 x 3024 from the "decoder", drawn at 2048 on the long side
    expect(drawnAt).toEqual([[2048, 1536]]);
    expect(noteText("inbox", "2026-12-22 1549.md")).toBe(`![](attachments/shared-${id}-1.jpg)\n`);
    // The camera's own bytes are nowhere in the vault
    expect(mockBackend.allFiles().some((f) => f.bytes.length === EXIF_JPEG.length)).toBe(false);
  });

  it("goes by its bytes: a camera JPEG named like a PNG is re-encoded all the same", async () => {
    const id = share("pictures-with-caption", { "1.jpg": EXIF_JPEG, "2.png": EXIF_JPEG, "3.gif": EXIF_JPEG });

    await openApp();

    for (const n of [1, 2, 3]) {
      expect(mockBackend.getBytes(inVault("attachments", `shared-${id}-${n}.jpg`)), `picture ${n}`).toEqual(CLEAN_JPEG);
    }
    expect(noteText("inbox", "2026-12-22 1550.md")).toBe(
      "The whiteboard after the meeting\n\n" +
        `![](attachments/shared-${id}-1.jpg)\n\n![](attachments/shared-${id}-2.jpg)\n\n![](attachments/shared-${id}-3.jpg)\n`,
    );
  });

  it("that cannot be read sets the item aside: no note, nothing in the attachment folder", async () => {
    decodeFails = true;
    const id = share("picture", { "1.jpg": new Uint8Array([1, 2, 3]) });
    const before = mockBackend.allFiles().length;

    await openApp();

    expect(mockBackend.allFiles().length).toBe(before);
    expect(mockShare.asideIds()).toEqual([id]);
    expect(q(".share-notice")?.textContent).toContain("1 shared item could not be turned into a note");
  });
});

describe("an item that cannot become a note", () => {
  it("is kept, reported once on the home screen, and listed in Settings", async () => {
    const id = share("malformed-version");
    share("link-with-title");

    await openApp();

    // The good one arrived; the other is set aside, not deleted
    expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
    expect(mockShare.asideIds()).toEqual([id]);
    expect(q(".share-notice")?.textContent).toContain(
      "1 shared item could not be turned into a note. It is kept on this phone.",
    );

    click(button("Show"));
    await settle();

    expect(q(".share-notice")).toBeNull();
    expect(q('[data-testid="shared-items"]')?.textContent).toContain(
      "1 shared item could not be turned into a note",
    );
  });

  it("is not reported again the next time the app comes to the front", async () => {
    share("malformed-version");
    await openApp();
    click(q('.share-notice button[aria-label="Dismiss"]'));
    await settle();

    await comeToFront();

    expect(q(".share-notice")).toBeNull();
    expect(shareInboxStore.setAside).toHaveLength(1);
  });

  it("Delete asks first, and No keeps it", async () => {
    const id = share("malformed-version");
    await openApp();
    click(button("Show"));
    await settle();

    click(button("Delete…"));
    await settle();
    expect(dialogStore.current?.title).toBe(
      "Delete 1 shared item? It was never turned into a note, and this cannot be undone.",
    );
    dialogStore.cancel();
    await settle();
    expect(mockShare.asideIds()).toEqual([id]);

    click(button("Delete…"));
    await settle();
    dialogStore.submit();
    await settle();

    expect(mockShare.asideIds()).toEqual([]);
    expect(q('[data-testid="shared-items"]')).toBeNull();
  });

  // Found in review: the question said "1 shared item" and the answer deleted
  // whatever was set aside by then
  it("Delete removes what was asked about, not what was set aside in the meantime", async () => {
    share("malformed-version");
    await openApp();
    click(button("Show"));
    await settle();
    click(button("Delete…"));
    await settle();
    expect(dialogStore.current?.title).toContain("Delete 1 shared item?");

    // While the question is up, another share that cannot become a note comes in
    const later = "20261222T170000000Z-0000000a";
    mockShare.put(later, fixture("malformed-not-json"));
    await comeToFront();
    expect(mockShare.asideIds()).toHaveLength(2);

    dialogStore.submit();
    await settle();

    expect(mockShare.asideIds()).toEqual([later]);
    expect(q('[data-testid="shared-items"]')?.textContent).toContain("1 shared item could not be turned into a note");
  });

  it("Try again puts it back through the run: what works now arrives, what does not is set aside again", async () => {
    // A picture this webview could not read the first time (an update later, it can)
    decodeFails = true;
    const picture = share("picture", { "1.jpg": EXIF_JPEG });
    const hopeless = share("malformed-version");
    await openApp();
    expect(mockShare.asideIds()).toEqual([picture, hopeless].sort());
    click(button("Show"));
    await settle();
    expect(q('[data-testid="shared-items"]')?.textContent).toContain("2 shared items could not be turned into notes");

    decodeFails = false;
    click(button("Try again"));
    await settle();

    expect(noteText("inbox", "2026-12-22 1549.md")).toBe(`![](attachments/shared-${picture}-1.jpg)\n`);
    expect(mockShare.asideIds()).toEqual([hopeless]);
    expect((await mockShare.list()).waiting).toEqual([]);
    expect(q('[data-testid="shared-items"]')?.textContent).toContain("1 shared item could not be turned into a note");
  });
});

describe("when the notes folder cannot be written just now", () => {
  it("the item waits, Settings says so, and the next time it arrives once", async () => {
    const id = share("link-with-title");
    mockShare.failOnce("writeNote");

    await openApp();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBeUndefined();
    expect((await mockShare.list()).waiting).toEqual([id]);
    expect(mockShare.asideIds()).toEqual([]);
    expect(q(".share-notice")).toBeNull();
    expect(shareInboxStore.waiting).toBe(1);

    await comeToFront();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect((await mockShare.list()).waiting).toEqual([]);
    expect(shareInboxStore.waiting).toBe(0);
  });

  it("a note whose item could not be removed is not written twice", async () => {
    share("link-with-title");
    mockShare.failOnce("done");
    await openApp();
    expect((await mockShare.list()).waiting).toHaveLength(1);

    await comeToFront();

    expect((await mockShare.list()).waiting).toEqual([]);
    const notes = mockBackend.allFiles().filter((f) => f.path.includes("2026-12-22 1545"));
    expect(notes).toHaveLength(1);
  });
});

describe("a device without a share inbox", () => {
  it("starts as ever and says nothing", async () => {
    mockShare.setAvailable(false);
    const before = mockBackend.allFiles().length;

    await openApp();

    expect(mockBackend.allFiles().length).toBe(before);
    expect(q(".share-notice")).toBeNull();
    expect(cardLabels()).toContain("Groceries");
  });

  it("a failing inbox does not keep the app from starting", async () => {
    mockShare.failOnce("list");
    await openApp();
    expect(cardLabels()).toContain("Groceries");
  });
});

// #170: nothing on the home screen said that a shared note was on its way.
// At a start the app reads every note before it turns shares into notes, so
// for that long (and for as long as pictures take) a share looked lost.
describe("while shares are being taken in (#170)", () => {
  const line = () => q(".share-incoming")?.textContent?.trim();
  const opening = () =>
    [...target.querySelectorAll(".empty")].some((p) => p.textContent?.includes("Opening your notes"));
  const logged = () => vi.mocked(console.log).mock.calls.map((args) => args.join(" "));

  /** Lets the held note reads go on. */
  let finishReading: (() => void) | null = null;
  /** Lets the held run go on. */
  let finishItem: (() => void) | null = null;

  /** The phone reads every note at a start, many per call (#168): here those calls wait. */
  function holdTheNotes() {
    const reading = new Promise<void>((resolve) => (finishReading = resolve));
    const read = mockBackend.readFiles.bind(mockBackend);
    vi.spyOn(mockBackend, "readFiles").mockImplementation(async (paths: string[]) => {
      await reading;
      return read(paths);
    });
  }

  /** A run that has listed the inbox waits at its first item: pictures take this long, a slow phone too. */
  function holdTheRun() {
    const waiting = new Promise<void>((resolve) => (finishItem = resolve));
    const read = mockShare.read.bind(mockShare);
    vi.spyOn(mockShare, "read").mockImplementation(async (id: string) => {
      await waiting;
      return read(id);
    });
  }

  /** Whatever a test holds back, to be let go when it ends: a run left waiting would be joined by every later test. */
  const letGo: (() => void)[] = [];
  /** A promise that settles when the test says so, or when the test ends. */
  function held(): { waiting: Promise<void>; release: () => void } {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    letGo.push(release);
    return { waiting, release };
  }

  afterEach(() => {
    finishReading?.();
    finishItem?.();
    finishReading = finishItem = null;
    for (const release of letGo.splice(0)) release();
  });

  it("says so from the start, while the notes are still being read, and stops when the note is on the grid", async () => {
    share("link-with-title");
    holdTheNotes();

    await openApp();

    // Nothing can be taken in yet, but the app has seen that something is there
    expect(opening()).toBe(true);
    expect(line()).toBe("Adding 1 shared item…");
    expect(q(".share-incoming")?.getAttribute("role")).toBe("status");
    expect(noteText("inbox", "2026-12-22 1545.md")).toBeUndefined();

    finishReading?.();
    await settle();

    expect(q(".share-incoming")).toBeNull();
    expect(cardLabels()).toContain("Example Domain");
  });

  it("says so when the app comes back to the front, until the run has ended", async () => {
    await openApp();
    expect(q(".share-incoming")).toBeNull();
    share("link-with-title");
    holdTheRun();

    await comeToFront();

    expect(line()).toBe("Adding 1 shared item…");
    expect(cardLabels()).not.toContain("Example Domain");

    finishItem?.();
    await settle();

    expect(q(".share-incoming")).toBeNull();
    expect(cardLabels()).toContain("Example Domain");
  });

  // The folder is re-read before the run begins, and the app has already
  // looked at the inbox by then
  it("says so while the folder is still being re-read", async () => {
    await openApp();
    share("link-with-title");
    const { waiting: rereading, release: finishReread } = held();
    const refresh = vaultStore.refreshFromDisk.bind(vaultStore);
    vi.spyOn(vaultStore, "refreshFromDisk").mockImplementationOnce(async () => {
      await rereading;
      return refresh();
    });

    await comeToFront();

    expect(line()).toBe("Adding 1 shared item…");
    expect(noteText("inbox", "2026-12-22 1545.md")).toBeUndefined();

    finishReread();
    await settle();

    expect(q(".share-incoming")).toBeNull();
    expect(cardLabels()).toContain("Example Domain");
  });

  it("counts what is on its way", async () => {
    share("link-with-title");
    share("text");
    holdTheNotes();
    await openApp();
    expect(line()).toBe("Adding 2 shared items…");
  });

  it("says nothing when nothing was shared", async () => {
    holdTheNotes();
    await openApp();
    expect(opening()).toBe(true);
    expect(q(".share-incoming")).toBeNull();

    finishReading?.();
    await settle();
    await comeToFront();
    expect(q(".share-incoming")).toBeNull();
    expect(shareInboxStore.incoming).toBe(0);
  });

  it("says nothing on a device without a share inbox", async () => {
    share("link-with-title");
    mockShare.setAvailable(false);
    holdTheNotes();
    await openApp();
    expect(q(".share-incoming")).toBeNull();
  });

  it("an inbox that cannot be looked at says nothing, and the share still arrives", async () => {
    share("link-with-title");
    // The look at the start fails; the run that follows lists the inbox itself
    mockShare.failOnce("list");
    holdTheNotes();

    await openApp();
    expect(q(".share-incoming")).toBeNull();

    finishReading?.();
    await settle();
    expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
    expect(q(".share-incoming")).toBeNull();
  });

  it("is not drawn over an open note", async () => {
    await openApp();
    click(q('.card[aria-label="Groceries"]'));
    await settle();
    share("link-with-title");
    holdTheRun();

    await comeToFront();

    // The run is under way, but the home grid, where the note will appear, is covered
    expect(shareInboxStore.incoming).toBe(1);
    expect(q(".share-incoming")).toBeNull();
  });

  describe("goes away whatever the run comes to", () => {
    it("a note that could not be written: the item waits, the line does not", async () => {
      share("link-with-title");
      mockShare.failOnce("writeNote");
      holdTheNotes();
      await openApp();
      expect(line()).toBe("Adding 1 shared item…");

      finishReading?.();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.waiting).toBe(1);
    });

    it("an item that was set aside: the notice takes over", async () => {
      share("malformed-version");
      holdTheNotes();
      await openApp();
      expect(line()).toBe("Adding 1 shared item…");

      finishReading?.();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(q(".share-notice")?.textContent).toContain("1 shared item could not be turned into a note");
    });

    it("an inbox that cannot be listed when the run begins", async () => {
      await openApp();
      share("link-with-title");
      const list = mockShare.list.bind(mockShare);
      const { waiting, release: fail } = held();
      let calls = 0;
      vi.spyOn(mockShare, "list").mockImplementation(async () => {
        // The look sees the item; the run's own listing then fails
        if (++calls === 1) return list();
        await waiting;
        throw new Error("list failed");
      });

      await comeToFront();
      expect(line()).toBe("Adding 1 shared item…");

      fail();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
    });
  });

  it("a run says so itself when the look before it could not see the inbox", async () => {
    await openApp();
    share("link-with-title");
    // The look on coming to the front fails; the run lists the inbox itself
    mockShare.failOnce("list");
    holdTheRun();

    await comeToFront();

    expect(line()).toBe("Adding 1 shared item…");
    finishItem?.();
    await settle();
    expect(q(".share-incoming")).toBeNull();
    expect(cardLabels()).toContain("Example Domain");
  });

  it("a look that finds the inbox already emptied leaves the line to the run", async () => {
    await openApp();
    share("link-with-title");
    // The item is out of the inbox and its note is written; the grid has not caught up yet
    const { waiting, release: catchUp } = held();
    const added = vaultStore.filesAdded.bind(vaultStore);
    vi.spyOn(vaultStore, "filesAdded").mockImplementationOnce(async () => {
      await waiting;
      return added();
    });
    await comeToFront();
    expect((await mockShare.list()).waiting).toEqual([]);
    expect(line()).toBe("Adding 1 shared item…");
    // The times in the log are taken once the grid has the note, not before
    expect(logged().some((l) => l.startsWith("[share] 1 added"))).toBe(false);

    // The app is shown once more in that moment
    await shareInboxStore.look();
    await settle();
    expect(line()).toBe("Adding 1 shared item…");

    // The grid takes its time
    await new Promise((resolve) => setTimeout(resolve, 60));
    catchUp();
    await settle();
    expect(q(".share-incoming")).toBeNull();
    expect(cardLabels()).toContain("Example Domain");
    // ...and that time is in both numbers: they are what a person waited
    const times = /^\[share\] 1 added, 0 set aside, 0 left in (\d+) ms; on the grid (\d+) ms after/.exec(
      logged().find((l) => l.startsWith("[share] 1 added")) ?? "",
    );
    expect(Number(times?.[1])).toBeGreaterThanOrEqual(50);
    expect(Number(times?.[2])).toBeGreaterThanOrEqual(50);
  });

  // The look and the run both list the inbox. A look answered after the run
  // has ended would say again what the run has already turned into a note,
  // and nothing would take that back
  describe("a look that is answered late", () => {
    /** The stand-in's listing; the calls numbered in `late` (from 1) are answered only when the test says so. */
    function holdLooks(late: number[]): () => void {
      const list = mockShare.list.bind(mockShare);
      const { waiting, release } = held();
      let calls = 0;
      vi.spyOn(mockShare, "list").mockImplementation(async () => {
        // What was there when it was asked; the answer is what is late
        const listing = await list();
        if (late.includes(++calls)) await waiting;
        return listing;
      });
      return release;
    }

    it("the one made at the start, answered after the run: the line stays away", async () => {
      share("link-with-title");
      const answerTheLook = holdLooks([1]);

      await openApp();
      // The run did not wait for it
      expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
      expect(q(".share-incoming")).toBeNull();

      answerTheLook();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
    });

    it("one made while a run was at work, answered after it", async () => {
      await openApp();
      share("link-with-title");
      holdTheRun();
      // Listing 1 is the run's own; listing 2 is the look made while it is at work
      const answerTheLook = holdLooks([2]);

      const run = shareInboxStore.drain();
      await settle();
      void shareInboxStore.look();
      finishItem?.();
      expect(await run).toBe(1);
      await settle();
      expect(q(".share-incoming")).toBeNull();

      // It saw the item that has become a note since
      answerTheLook();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
    });

    it("two of them, answered after the run that came between", async () => {
      await openApp();
      share("link-with-title");
      const answerBoth = holdLooks([1, 2]);

      void shareInboxStore.look();
      void shareInboxStore.look();
      expect(await shareInboxStore.drain()).toBe(1);
      answerBoth();
      await settle();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
    });
  });

  // Found in review: each run took the line down when it ended, also when
  // another run was already due for what had come in meanwhile
  it("a share that arrives during a slow run keeps the line up until its own note is there", async () => {
    await openApp();
    share("link-with-title");
    holdTheRun();
    await comeToFront();
    expect(line()).toBe("Adding 1 shared item…");

    // The app is put away, something else is shared, and the app is in front again
    share("text");
    await comeToFront();
    expect(line()).toBe("Adding 2 shared items…");

    // How many of the two notes are written at the moment the line first goes away
    const written = () =>
      ["2026-12-22 1545.md", "2026-12-22 1548.md"].filter((name) => noteText("inbox", name) !== undefined).length;
    let writtenWhenTheLineWent: number | null = null;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement && node.classList.contains("share-incoming")) {
            writtenWhenTheLineWent ??= written();
          }
        }
      }
    });
    observer.observe(target, { childList: true, subtree: true });

    finishItem?.();
    await settle();
    observer.disconnect();

    expect(written()).toBe(2);
    expect(writtenWhenTheLineWent).toBe(2);
    expect(q(".share-incoming")).toBeNull();
    // Each run's wait is its own: counted from the look that preceded it
    expect(logged().filter((l) => /on the grid \d+ ms after the app came to the front$/.test(l))).toHaveLength(2);
  });

  // Found in review: without a vault no run ever follows the look made at
  // the start, and nothing took back what it had said
  describe("when the notes folder cannot be opened", () => {
    it("there is none: no line, and the item waits", async () => {
      share("link-with-title");
      vi.spyOn(mockBackend, "getCurrentVault").mockResolvedValue(null);

      await openApp();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
      expect((await mockShare.list()).waiting).toHaveLength(1);
    });

    it("asking for it fails: no line, and the item waits", async () => {
      share("link-with-title");
      vi.spyOn(mockBackend, "getCurrentVault").mockRejectedValue(new Error("no vault"));

      await openApp();

      expect(q(".share-incoming")).toBeNull();
      expect(shareInboxStore.incoming).toBe(0);
      expect((await mockShare.list()).waiting).toHaveLength(1);
    });
  });

  it("coming to the front while the app is still starting leaves the line up", async () => {
    share("link-with-title");
    holdTheNotes();
    await openApp();
    expect(line()).toBe("Adding 1 shared item…");

    // iOS can show the app again before the notes are read: that run can do nothing yet
    await comeToFront();
    expect(line()).toBe("Adding 1 shared item…");
    // ...and neither can one that no look came with
    expect(await shareInboxStore.drain()).toBe(0);
    await settle();
    expect(line()).toBe("Adding 1 shared item…");

    finishReading?.();
    await settle();
    expect(q(".share-incoming")).toBeNull();
    expect(noteText("inbox", "2026-12-22 1545.md")).toBeDefined();
    // The wait began at the start, not at the second look
    expect(logged()).toContainEqual(expect.stringMatching(/on the grid \d+ ms after the app started$/));
  });

  // Found while reading for #170: the three steps were one chain, and a
  // failure in the first ended it
  it("a re-read of the folder that fails does not keep the shares or the sync back", async () => {
    await openApp();
    const request = vi.spyOn(syncStore, "request");
    vi.spyOn(vaultStore, "refreshFromDisk").mockRejectedValueOnce(new Error("the folder could not be listed"));
    share("link-with-title");

    await comeToFront();

    expect(noteText("inbox", "2026-12-22 1545.md")).toBe("[Example Domain](https://example.com/)\n");
    expect(request).toHaveBeenCalled();
  });

  describe("the debug log has the times to measure the wait by", () => {
    it("after a start: how long the run took, and how long after the start the note was on the grid", async () => {
      share("link-with-title");
      await openApp();
      expect(logged()).toContainEqual(
        expect.stringMatching(/^\[share\] 1 added, 0 set aside, 0 left in \d+ ms; on the grid \d+ ms after the app started$/),
      );
    });

    it("after coming to the front: the moment it came to the front, and the same two times", async () => {
      await openApp();
      share("link-with-title");
      await comeToFront();
      const lines = logged();
      expect(lines).toContain("[app] came to the front");
      expect(lines).toContainEqual(
        expect.stringMatching(
          /^\[share\] 1 added, 0 set aside, 0 left in \d+ ms; on the grid \d+ ms after the app came to the front$/,
        ),
      );
      // In that order: the wait is read as the time between the two lines
      expect(lines.indexOf("[app] came to the front")).toBeLessThan(
        lines.findIndex((l) => l.includes("after the app came to the front")),
      );
    });

    // Found in review: iOS can freeze the page between the look and the run.
    // Counted from that look, the run would log a wait of however long the
    // app then lay in the background
    it("does not count a wait that ended with the app being put away", async () => {
      await openApp();
      share("link-with-title");
      const { waiting: rereading, release: finishReread } = held();
      const refresh = vaultStore.refreshFromDisk.bind(vaultStore);
      vi.spyOn(vaultStore, "refreshFromDisk").mockImplementationOnce(async () => {
        await rereading;
        return refresh();
      });
      await comeToFront();

      // Put away before the run began
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      finishReread();
      await settle();

      expect(logged()).toContainEqual(expect.stringMatching(/^\[share\] 1 added, 0 set aside, 0 left in \d+ ms$/));
    });

    it("says nothing about the grid when the grid could not catch up", async () => {
      await openApp();
      share("link-with-title");
      vi.spyOn(vaultStore, "filesAdded").mockRejectedValueOnce(new Error("the folder could not be listed"));

      await comeToFront();

      expect(logged()).toContainEqual(expect.stringMatching(/^\[share\] 1 added, 0 set aside, 0 left in \d+ ms$/));
    });

    it("a run that added nothing says how long it took, and nothing about the grid", async () => {
      share("malformed-version");
      await openApp();
      expect(logged()).toContainEqual(expect.stringMatching(/^\[share\] 0 added, 1 set aside, 0 left in \d+ ms$/));
    });
  });
});
