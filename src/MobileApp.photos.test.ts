// @vitest-environment jsdom
// Photos on the phone (#75), end to end in mock mode: the 📷 button on the
// keyboard toolbar (into the open note) and on the home bar (into a new
// note), with the real stores, editor and mock backend underneath.
//
// jsdom has no image decoder and no canvas, so those two browser pieces are
// stand-ins here: a decoded "12 MP photo" and a canvas that hands back a
// small clean JPEG. The real ones are checked in a browser and on the phone.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync, tick } from "svelte";
import MobileApp from "./MobileApp.svelte";
import { vaultStore } from "./lib/stores/vault.svelte";
import { settingsStore } from "./lib/stores/settings.svelte";
import { dialogStore } from "./lib/stores/dialogs.svelte";
import { mockBackend, resetMock, MOCK_VAULT_PATH } from "./lib/services/mock";
import { splitFrontmatter } from "./lib/services/frontmatter";

const GROCERIES = `${MOCK_VAULT_PATH}\\inbox\\Groceries.md`;
const LINK = /!\[\]\(attachments\/(photo-\d{8}-\d{6}-\d{3}(?: \d+)?\.jpg)\)/;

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

let app: Record<string, unknown>;
let target: HTMLElement;

// ---- the stand-ins for the browser's decoder and canvas ----
/** What the "encoder" hands back. */
let encoded: Uint8Array<ArrayBuffer>;
/** Canvas sizes the pictures were drawn at. */
let drawnAt: [number, number][];
/** When set, encoding waits until `finishEncoding()` is called. */
let holdEncoding: boolean;
let waitingEncodes: (() => void)[];
let decodeFails: boolean;
let pickerOpened: ReturnType<typeof vi.spyOn>;

function finishEncoding() {
  for (const finish of waitingEncodes.splice(0)) finish();
}

/** Let stores, effects and the (async) mock backend settle. */
async function settle(rounds = 10) {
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
const card = (label: string) => q(`.card[aria-label="${label}"]`);
const toolbarPhoto = () => q<HTMLButtonElement>('.kb-btn[aria-label="Add a photo"]');
const homePhoto = () => q<HTMLButtonElement>('.bottom button[aria-label="New note from a photo"]');
const noteInput = () => q<HTMLInputElement>(".m-note .photo-input");
const homeInput = () => q<HTMLInputElement>(".m-layer .photo-input");
const fileCount = () => mockBackend.allFiles().length;

const cameraFile = () => new File([EXIF_JPEG], "IMG_0042.JPG", { type: "image/jpeg" });

/** What the system picker does when a picture is chosen. */
function pick(input: HTMLInputElement | null, file: File = cameraFile()) {
  if (!input) throw new Error("no photo input");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(async () => {
  localStorage.clear();
  resetMock();
  settingsStore.reset();
  vaultStore.vault = null;
  vaultStore.tree = [];
  vaultStore.openFiles = [];
  vaultStore.activeFilePath = null;
  window.history.replaceState(null, "", "/?mobile=1");

  encoded = CLEAN_JPEG;
  drawnAt = [];
  holdEncoding = false;
  waitingEncodes = [];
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
    const finish = () => callback(new Blob([encoded], { type }));
    if (holdEncoding) waitingEncodes.push(finish);
    else finish();
  });
  pickerOpened = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(MobileApp, { target });
  await settle();
});

afterEach(async () => {
  finishEncoding();
  await settle();
  // A message one test left up must not be the one the next test reads
  while (dialogStore.current) dialogStore.submit();
  await vaultStore.flushAll();
  await unmount(app);
  target.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("a photo into the open note", () => {
  it("the toolbar has the photo button between the label button and undo", async () => {
    click(card("Groceries"));
    await settle();
    const labels = [...target.querySelectorAll(".kb-scroll .kb-btn")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Checklist item",
      "Bullet",
      "Heading",
      "Bold",
      "Italic",
      "Link to a note",
      "Label",
      "Add a photo",
      "Undo",
      "Redo",
    ]);
  });

  it("opens the picker inside the tap, for pictures only", async () => {
    click(card("Groceries"));
    await settle();

    click(toolbarPhoto());

    // Not after an await: iOS only opens a picker from within the tap itself
    expect(pickerOpened).toHaveBeenCalledTimes(1);
    expect(pickerOpened.mock.contexts[0]).toBe(noteInput());
    expect(noteInput()!.accept).toBe("image/*");
    // No `capture`: iOS then offers the camera, the library and Files
    expect(noteInput()!.hasAttribute("capture")).toBe(false);
    expect(noteInput()!.multiple).toBe(false);
  });

  it("saves a shrunk JPEG without metadata and puts it in the note", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    const after = await mockBackend.readFile(GROCERIES);
    const name = LINK.exec(after)?.[1];
    expect(name, after).toBeTruthy();
    // 4032 x 3024 from the "camera", drawn at 2048 on the long side
    expect(drawnAt).toEqual([[2048, 1536]]);
    // What is on disk is the re-encoded picture, not the camera's file
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
    expect(fileCount()).toBe(files + 1);

    // The frontmatter (Groceries is pinned) is untouched, the picture is on
    // its own line, and the rest of the note is all still there
    expect(splitFrontmatter(after).block).toBe(splitFrontmatter(before).block);
    const bodyBefore = splitFrontmatter(before).body;
    const bodyAfter = splitFrontmatter(after).body;
    expect(bodyAfter.split("\n")).toContain(`![](attachments/${name})`);
    expect(bodyAfter.replace(`![](attachments/${name})\n`, "")).toBe(bodyBefore);
    // The editor shows it too
    expect(vaultStore.activeFile?.content).toBe(after);
    expect(dialogStore.current).toBeNull();
  });

  it("a brand-new note: the picture and the note are both on disk afterwards", async () => {
    click(q(".take-note"));
    await settle();
    const draft = vaultStore.activeFile!;
    expect(draft.draft).toBe(true);
    const files = fileCount();

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    expect(draft.draft).toBeFalsy();
    const saved = await mockBackend.readFile(draft.path);
    const name = LINK.exec(saved)?.[1];
    expect(saved).toBe(`![](attachments/${name})\n`);
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
    expect(fileCount()).toBe(files + 2);
  });

  it("cancelling the picker changes nothing", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();

    click(toolbarPhoto());
    // The picker closes without a "change" event
    await settle();

    expect(await mockBackend.readFile(GROCERIES)).toBe(before);
    expect(fileCount()).toBe(files);
    expect(toolbarPhoto()!.disabled).toBe(false);
    expect(dialogStore.current).toBeNull();
  });

  it("says it is working, and a second tap meanwhile does nothing", async () => {
    click(card("Groceries"));
    await settle();
    holdEncoding = true;

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    expect(toolbarPhoto()!.disabled).toBe(true);
    expect(q(".m-note")!.textContent).toContain("Adding photo");
    click(toolbarPhoto());
    expect(pickerOpened).toHaveBeenCalledTimes(1);

    finishEncoding();
    await settle();
    expect(toolbarPhoto()!.disabled).toBe(false);
    expect(q(".m-note")!.textContent).not.toContain("Adding photo");
    expect(await mockBackend.readFile(GROCERIES)).toMatch(LINK);
  });

  it("a file that is not a readable picture: a message, and nothing is saved", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();
    decodeFails = true;

    click(toolbarPhoto());
    pick(noteInput(), new File([new Uint8Array([1, 2, 3])], "IMG_0043.HEIC", { type: "image/heic" }));
    await settle();

    expect(dialogStore.current?.kind).toBe("alert");
    expect(dialogStore.current?.title).toMatch(/could not read that picture/i);
    dialogStore.submit();
    await settle();
    expect(await mockBackend.readFile(GROCERIES)).toBe(before);
    expect(vaultStore.activeFile?.content).toBe(before);
    expect(fileCount()).toBe(files);
    expect(toolbarPhoto()!.disabled).toBe(false);
  });

  it("an encoder that writes EXIF of its own: it is cut out before the picture is saved", async () => {
    click(card("Groceries"));
    await settle();
    // What Apple's encoder may do; the block holds sizes, but nothing of the kind is kept
    encoded = EXIF_JPEG;

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    const after = await mockBackend.readFile(GROCERIES);
    const name = LINK.exec(after)?.[1];
    expect(name, after).toBeTruthy();
    const saved = mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)!;
    // EXIF_JPEG without its EXIF segment
    expect(saved).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]));
    expect(dialogStore.current).toBeNull();
  });

  it("the picture cannot be written: a message, and the note is unchanged", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();
    vi.spyOn(mockBackend, "writeBinaryFile").mockRejectedValueOnce(new Error("No space left on device"));

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    expect(dialogStore.current?.kind).toBe("alert");
    expect(dialogStore.current?.title).toMatch(/could not be saved/i);
    dialogStore.submit();
    await settle();
    expect(await mockBackend.readFile(GROCERIES)).toBe(before);
    expect(vaultStore.activeFile?.content).toBe(before);
    expect(fileCount()).toBe(files);
  });

  it("going back while the picture is being prepared still gets it into the note", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    holdEncoding = true;

    click(toolbarPhoto());
    pick(noteInput());
    await settle();
    click(q('button[aria-label="Back to notes"]'));
    await settle();
    expect(q(".m-note")).toBeNull();

    finishEncoding();
    await settle();

    const after = await mockBackend.readFile(GROCERIES);
    const name = LINK.exec(after)?.[1];
    expect(name, after).toBeTruthy();
    expect(after).toBe(`${before.replace(/\n*$/, "")}\n![](attachments/${name})\n`);
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
    expect(dialogStore.current).toBeNull();
  });

  it("uses the attachment folder as the disk spells it, whatever Settings says", async () => {
    // The demo vault has "attachments"; Settings was typed with capitals
    settingsStore.update({ attachmentFolder: "Attachments" });
    click(card("Groceries"));
    await settle();

    click(toolbarPhoto());
    pick(noteInput());
    await settle();

    const after = await mockBackend.readFile(GROCERIES);
    const name = LINK.exec(after)?.[1];
    expect(name, after).toBeTruthy();
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
  });

  it("two photos in the same millisecond get two names", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 9, 5, 3, 42) });
    try {
      click(card("Groceries"));
      await settle();

      click(toolbarPhoto());
      pick(noteInput());
      await settle();
      click(toolbarPhoto());
      pick(noteInput());
      await settle();

      const after = await mockBackend.readFile(GROCERIES);
      expect(after).toContain("![](attachments/photo-20261222-090503-042.jpg)");
      expect(after).toContain("![](attachments/photo-20261222-090503-042%202.jpg)");
      expect(
        mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\photo-20261222-090503-042 2.jpg`),
      ).toEqual(CLEAN_JPEG);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a picture pasted into a note on the phone", () => {
  const PASTED = /!\[\]\(attachments\/(pasted-\d{8}-\d{6}-\d{3}\.(?:jpg|png))\)/;

  /** What the browser hands the editor when an image is pasted. */
  function paste(file: File) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { items: [{ type: file.type, getAsFile: () => file }] },
    });
    const content = q(".m-note .cm-content");
    if (!content) throw new Error("no editor");
    content.dispatchEvent(event);
  }

  const pngChunk = (type: string, data: number[] = []) => [
    0, 0, 0, data.length, ...[...type].map((c) => c.charCodeAt(0)), ...data, 1, 2, 3, 4,
  ];
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const IHDR = pngChunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const IDAT = pngChunk("IDAT", [9, 8, 7]);
  const IEND = pngChunk("IEND");

  it("a camera JPEG goes the same way as the photo button: shrunk, and without its metadata", async () => {
    click(card("Groceries"));
    await settle();

    paste(cameraFile());
    await settle();
    await vaultStore.flushAll();

    const after = await mockBackend.readFile(GROCERIES);
    const name = PASTED.exec(after)?.[1];
    expect(name, after).toMatch(/\.jpg$/);
    expect(drawnAt).toEqual([[2048, 1536]]);
    // Not the pasted bytes (they carry EXIF), the re-encoded ones
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
  });

  it("a PNG keeps its pixels and loses its EXIF and text chunks", async () => {
    click(card("Groceries"));
    await settle();
    const screenshot = new Uint8Array([
      ...PNG_SIGNATURE,
      ...IHDR,
      ...pngChunk("eXIf", [0x4d, 0x4d, 0, 0x2a]),
      ...pngChunk("iTXt", [0x58, 0x4d, 0x4c]),
      ...IDAT,
      ...IEND,
    ]);

    paste(new File([screenshot], "shot.png", { type: "image/png" }));
    await settle();
    await vaultStore.flushAll();

    const after = await mockBackend.readFile(GROCERIES);
    const name = PASTED.exec(after)?.[1];
    expect(name, after).toMatch(/\.png$/);
    // Not sent through the canvas: a screenshot stays sharp
    expect(drawnAt).toEqual([]);
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(
      new Uint8Array([...PNG_SIGNATURE, ...IHDR, ...IDAT, ...IEND]),
    );
  });

  it("a pasted picture that cannot be made safe is not saved, and says so", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();
    decodeFails = true;

    paste(cameraFile());
    await settle();

    expect(dialogStore.current?.kind).toBe("alert");
    expect(dialogStore.current?.title).toMatch(/could not read that picture/i);
    dialogStore.submit();
    await settle();
    expect(await mockBackend.readFile(GROCERIES)).toBe(before);
    expect(fileCount()).toBe(files);

    // The same for something that says it is a PNG and is not
    paste(new File([new Uint8Array([1, 2, 3])], "odd.png", { type: "image/png" }));
    await settle();
    expect(dialogStore.current?.kind).toBe("alert");
    dialogStore.submit();
    await settle();
    expect(await mockBackend.readFile(GROCERIES)).toBe(before);
    expect(fileCount()).toBe(files);
  });

  it("goes by what the file is, not what it says it is", async () => {
    click(card("Groceries"));
    await settle();

    // A camera JPEG that arrives labelled as a GIF, and one labelled as a PNG
    paste(new File([EXIF_JPEG], "IMG_0044.gif", { type: "image/gif" }));
    await settle();
    paste(new File([EXIF_JPEG], "IMG_0045.png", { type: "image/png" }));
    await settle();
    await vaultStore.flushAll();

    // Both went through the canvas and came out as clean JPEGs
    expect(drawnAt).toEqual([
      [2048, 1536],
      [2048, 1536],
    ]);
    const after = await mockBackend.readFile(GROCERIES);
    const names = [...after.matchAll(/attachments\/(pasted-[\d-]+(?:%20\d+)?\.jpg)/g)].map((m) => decodeURIComponent(m[1]));
    expect(names, after).toHaveLength(2);
    for (const name of names) {
      expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
    }
    expect(after).not.toMatch(/pasted-[\d-]+\.(gif|png)/);
  });

  it("a format it has no rule for is re-encoded, or refused if it cannot be read", async () => {
    click(card("Groceries"));
    await settle();
    const before = await mockBackend.readFile(GROCERIES);
    const files = fileCount();

    // Readable: saved as a clean JPEG
    paste(new File([new Uint8Array([0x42, 0x4d, 1, 2, 3])], "old.bmp", { type: "image/bmp" }));
    await settle();
    await vaultStore.flushAll();
    const after = await mockBackend.readFile(GROCERIES);
    expect(after).toMatch(/attachments\/pasted-[\d-]+\.jpg/);
    expect(fileCount()).toBe(files + 1);

    // Unreadable: nothing saved
    decodeFails = true;
    paste(new File([new Uint8Array([1, 2, 3])], "what.xyz", { type: "image/x-unknown" }));
    await settle();
    expect(dialogStore.current?.kind).toBe("alert");
    dialogStore.submit();
    await settle();
    await vaultStore.flushAll();
    expect(await mockBackend.readFile(GROCERIES)).toBe(after);
    expect(fileCount()).toBe(files + 1);
    expect(before).not.toBe(after);
  });

  it("a GIF is saved as it comes", async () => {
    click(card("Groceries"));
    await settle();
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 3]);

    paste(new File([gif], "anim.gif", { type: "image/gif" }));
    await settle();
    await vaultStore.flushAll();

    const after = await mockBackend.readFile(GROCERIES);
    const name = /attachments\/(pasted-[\d-]+\.gif)/.exec(after)?.[1];
    expect(name, after).toBeTruthy();
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(gif);
    expect(drawnAt).toEqual([]);
  });
});

describe("a photo into a new note, from the home bar", () => {
  it("opens the picker first: no note exists until a picture comes back", async () => {
    const files = fileCount();

    click(homePhoto());

    expect(pickerOpened).toHaveBeenCalledTimes(1);
    expect(pickerOpened.mock.contexts[0]).toBe(homeInput());
    expect(homeInput()!.accept).toBe("image/*");
    await settle();
    // Cancelled: nothing was opened and nothing was written
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(q(".m-note")).toBeNull();
    expect(fileCount()).toBe(files);
  });

  it("makes a note that holds the picture, saved, and opens it", async () => {
    const files = fileCount();

    click(homePhoto());
    pick(homeInput());
    await settle();

    const note = vaultStore.activeFile!;
    expect(note).toBeTruthy();
    expect(note.draft).toBeFalsy();
    expect(note.path.startsWith(`${MOCK_VAULT_PATH}\\inbox\\`)).toBe(true);
    const saved = await mockBackend.readFile(note.path);
    const name = LINK.exec(saved)?.[1];
    expect(saved).toBe(`![](attachments/${name})\n`);
    expect(mockBackend.getBinaryFile(`${MOCK_VAULT_PATH}\\attachments\\${name}`)).toEqual(CLEAN_JPEG);
    expect(drawnAt).toEqual([[2048, 1536]]);
    expect(fileCount()).toBe(files + 2);
    expect(q(".m-note")).not.toBeNull();

    // Back on the grid, a note that is only a picture is not called empty
    click(q('button[aria-label="Back to notes"]'));
    await settle();
    expect(card("Photo")).not.toBeNull();
    expect(card("Empty note")).toBeNull();
  });

  it("says it is working until the note opens", async () => {
    holdEncoding = true;

    click(homePhoto());
    pick(homeInput());
    await settle();

    expect(homePhoto()!.disabled).toBe(true);
    expect(q(".bottom")!.textContent).toContain("Adding photo");
    expect(vaultStore.openFiles).toHaveLength(0);

    finishEncoding();
    await settle();
    expect(q(".m-note")).not.toBeNull();
    expect(homePhoto()!.disabled).toBe(false);
  });

  it("a picture that cannot be read: a message, and no note", async () => {
    const files = fileCount();
    decodeFails = true;

    click(homePhoto());
    pick(homeInput());
    await settle();

    expect(dialogStore.current?.kind).toBe("alert");
    expect(dialogStore.current?.title).toMatch(/could not read that picture/i);
    dialogStore.submit();
    await settle();
    expect(vaultStore.openFiles).toHaveLength(0);
    expect(fileCount()).toBe(files);
    expect(homePhoto()!.disabled).toBe(false);
  });
});
