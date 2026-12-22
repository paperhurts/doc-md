/**
 * Photos from the camera or the photo library (#75): turn whatever the
 * picker hands over into a JPEG that is small enough to sync and says
 * nothing about where or with what it was taken.
 *
 * A phone photo is 12 to 48 megapixels and carries EXIF: the place, the
 * time, the device. The notes go to a GitHub repository, so before saving
 * every picture is drawn onto a canvas at no more than PHOTO_MAX_SIDE pixels
 * and re-encoded. Re-encoding writes no EXIF; `checkJpeg` then reads the
 * bytes that are about to be saved and `preparePhoto` refuses them if that
 * ever stops being true (a browser change, a different encoder).
 *
 * The sizing, the file name, the byte check and the order of the steps are
 * pure and unit-tested. The canvas (`browserPhotoDeps`) exists only in a
 * real browser and is checked there: docs/MOBILE.md → Photos.
 */
import { imageFileName } from "./images";

/** Longest side of a saved photo, in pixels. */
export const PHOTO_MAX_SIDE = 2048;
/** JPEG quality of a saved photo (0 to 1). */
export const PHOTO_JPEG_QUALITY = 0.85;

export interface Size {
  width: number;
  height: number;
}

/**
 * The size a picture is saved at: scaled down so its longer side is at most
 * `max`, with its shape kept. Never enlarged, never thinner than one pixel.
 */
export function fitWithin(width: number, height: number, max: number = PHOTO_MAX_SIDE): Size {
  if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) {
    throw new RangeError(`Not a picture size: ${width} x ${height}`);
  }
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** photo-YYYYMMDD-HHmmss-mmm.jpg, in local time like pasted images and screenshots. */
export function photoFileName(now: Date = new Date()): string {
  return imageFileName(now, "jpg", "photo-");
}

/**
 * What a look at a file's bytes says about it:
 * - "clean": a JPEG whose segments, up to the picture data, hold no metadata
 * - "metadata": a JPEG with EXIF or XMP (APP1) or IPTC (APP13)
 * - "not-jpeg": not a JPEG, or one that cannot be walked to its picture data,
 *   so nothing can be said about it
 *
 * A colour profile (APP2) is not metadata here: it describes colours, not a
 * person, and dropping it would change how the picture looks.
 */
export type JpegCheck = "clean" | "metadata" | "not-jpeg";

const APP1 = 0xe1; // EXIF, XMP
const APP13 = 0xed; // IPTC ("Photoshop 3.0")
const SOS = 0xda; // start of scan: picture data follows

export function checkJpeg(bytes: Uint8Array): JpegCheck {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return "not-jpeg";
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return "not-jpeg";
    // Any number of 0xFF fill bytes may come before a marker
    while (at < bytes.length && bytes[at] === 0xff) at++;
    if (at + 2 >= bytes.length) return "not-jpeg";
    const marker = bytes[at];
    const length = (bytes[at + 1] << 8) | bytes[at + 2];
    if (length < 2 || at + 1 + length > bytes.length) return "not-jpeg";
    if (marker === APP1 || marker === APP13) return "metadata";
    if (marker === SOS) return "clean";
    at += 1 + length;
  }
  return "not-jpeg";
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * What a file is, by its first bytes. A file's own claim (its name, its MIME
 * type) decides nothing here: a camera JPEG labelled as something else must
 * not get around the re-encode.
 */
export function sniffImage(bytes: Uint8Array): "png" | "gif" | "other" {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) return "png";
  const head = String.fromCharCode(...bytes.subarray(0, 6));
  return head === "GIF87a" || head === "GIF89a" ? "gif" : "other";
}

/**
 * The PNG chunks that are kept: the picture itself, and what is needed to
 * draw it as it was meant (colours, transparency, size, animation). A list
 * of what to keep, not of what to drop: EXIF (eXIf), text and XMP (tEXt,
 * zTXt, iTXt), the time (tIME) and whatever chunk a tool invents tomorrow
 * all go, because they are not on it.
 */
const PNG_KEPT = new Set([
  "IHDR", "PLTE", "IDAT", "IEND", // the picture
  "tRNS", "bKGD", // transparency, background
  "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", // colour
  "pHYs", // pixel size
  "acTL", "fcTL", "fdAT", // animation (APNG)
]);

/**
 * A PNG with only the chunks of PNG_KEPT, each copied as it is, so the
 * pixels (and a screenshot's sharpness) are untouched; no decoding, no
 * re-encoding.
 *
 * Throws when the bytes are not a PNG that can be walked from its signature
 * to its end chunk with nothing after it, or when they hold a chunk that is
 * unknown here and marked as one the picture cannot do without: then nothing
 * can be said about them, and the caller must not save them as a picture.
 */
export function stripPngMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 8 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)) {
    throw new Error("Not a PNG");
  }
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  let ended = false;
  while (at < bytes.length) {
    if (ended) throw new Error("Bytes after the end of the PNG");
    if (at + 12 > bytes.length) throw new Error("A PNG chunk is cut short");
    const length =
      bytes[at] * 0x1000000 + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    // Length, type and checksum are four bytes each, around the data
    const end = at + 12 + length;
    if (end > bytes.length) throw new Error("A PNG chunk is cut short");
    if (PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end));
    // A capital first letter means "critical": without it the rest is not a picture
    else if (type[0] >= "A" && type[0] <= "Z") throw new Error(`Unknown PNG chunk ${type}`);
    ended = type === "IEND";
    at = end;
  }
  if (!ended) throw new Error("The PNG has no end chunk");

  const out = new Uint8Array(kept.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of kept) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Why a picture could not be prepared. `message` is written for the person. */
export type PhotoFailure = "unreadable" | "encode" | "metadata";

const PHOTO_MESSAGES: Record<PhotoFailure, string> = {
  unreadable: "doc-md could not read that picture. Try another one, or take a new photo.",
  encode: "doc-md could not shrink that picture, so nothing was saved. Try again.",
  metadata:
    "The picture still carried its location or camera details after shrinking, so it was not saved.",
};

export class PhotoError extends Error {
  /** What went wrong underneath, for the log. */
  readonly cause?: unknown;

  constructor(
    readonly reason: PhotoFailure,
    options?: { cause?: unknown },
  ) {
    super(PHOTO_MESSAGES[reason]);
    this.name = "PhotoError";
    this.cause = options?.cause;
  }
}

/** A picture ready to be drawn. `close` gives its memory back; call it once. */
export interface DecodedImage {
  width: number;
  height: number;
  /** Whatever the encoder draws from (an ImageBitmap or an <img> in a browser). */
  source: unknown;
  close(): void;
}

/** The two steps that need a browser, behind a seam so the rest can be tested. */
export interface PhotoDeps {
  /** Read the file as a picture, upright (EXIF rotation applied). Throws if it cannot. */
  decode(file: Blob): Promise<DecodedImage>;
  /** Draw `image` at `size` and encode it as a JPEG. Throws if it cannot. */
  encode(image: DecodedImage, size: Size, quality: number): Promise<Blob>;
}

/**
 * Turn a picked file into the JPEG that gets saved: at most PHOTO_MAX_SIDE
 * pixels on its longer side, without metadata. Rejects with a PhotoError and
 * leaves nothing behind.
 */
export async function preparePhoto(file: Blob, deps: PhotoDeps = browserPhotoDeps): Promise<Blob> {
  let image: DecodedImage;
  try {
    image = await deps.decode(file);
  } catch (cause) {
    throw new PhotoError("unreadable", { cause });
  }

  let encoded: Blob;
  try {
    let size: Size;
    try {
      size = fitWithin(image.width, image.height);
    } catch (cause) {
      throw new PhotoError("unreadable", { cause });
    }
    try {
      encoded = await deps.encode(image, size, PHOTO_JPEG_QUALITY);
    } catch (cause) {
      throw new PhotoError("encode", { cause });
    }
  } finally {
    // A 48 MP photo is about 190 MB once decoded; do not wait for the collector
    image.close();
  }

  const check = checkJpeg(new Uint8Array(await encoded.arrayBuffer()));
  if (check === "not-jpeg") throw new PhotoError("encode");
  if (check === "metadata") throw new PhotoError("metadata");
  return encoded;
}

// ---------------------------------------------------------------- the browser

async function decodeInBrowser(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      // "from-image" turns the pixels the way the EXIF orientation says
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        width: bitmap.width,
        height: bitmap.height,
        source: bitmap,
        close: () => bitmap.close(),
      };
    } catch {
      // Some formats decode as an <img> but not as a bitmap; try that next
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    // Rejects when the file is not a picture this browser can show
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight, source: img, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function encodeInBrowser(image: DecodedImage, size: Size, quality: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser gave no 2D canvas");
    // JPEG has no transparency: without this a see-through PNG turns black
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size.width, size.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image.source as CanvasImageSource, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (!blob) throw new Error("The canvas produced no JPEG");
    return blob;
  } finally {
    // iOS counts canvas memory against the page until the canvas is shrunk
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** The real decode and encode, for a browser or the app's webview. */
export const browserPhotoDeps: PhotoDeps = { decode: decodeInBrowser, encode: encodeInBrowser };
