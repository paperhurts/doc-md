/**
 * Photos from the camera or the photo library (#75): turn whatever the
 * picker hands over into a JPEG that is small enough to sync and says
 * nothing about where or with what it was taken.
 *
 * A phone photo is 12 to 48 megapixels and carries EXIF: the place, the
 * time, the device. The notes go to a GitHub repository, so before saving
 * every picture is drawn onto a canvas at no more than PHOTO_MAX_SIDE pixels
 * and re-encoded. Re-encoding drops what the camera wrote. An encoder may
 * still add a block of its own (Apple's writes the sizes as EXIF), so
 * `stripJpegMetadata` cuts every segment that is not needed to draw the
 * picture out of the result, and `checkJpeg` reads the bytes that are about
 * to be saved. Nothing is taken on trust.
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
 * - "clean": a JPEG, walked from its first byte to its last, that holds only
 *   what is needed to draw it
 * - "metadata": a JPEG that holds something else: EXIF or XMP (APP1), IPTC
 *   (APP13), a comment, any other application segment, or bytes after the
 *   end of the picture (where a phone keeps the video of a "live" photo)
 * - "not-jpeg": not a JPEG, or one that cannot be walked to its end, so
 *   nothing can be said about it
 *
 * Three application segments are part of drawing a picture and are kept:
 * JFIF (APP0), a colour profile (APP2) and Adobe's colour-transform note
 * (APP14). They describe colours, not a person. It is a list of what is
 * kept: every other application segment counts as metadata, known or not.
 */
export type JpegCheck = "clean" | "metadata" | "not-jpeg";

const SOI = 0xd8; // start of image
const EOI = 0xd9; // end of image
const SOS = 0xda; // start of scan: picture data follows
const COM = 0xfe; // comment
const JPEG_KEPT_APP = new Set([0xe0, 0xe2, 0xee]);

function isJpegMetadata(marker: number): boolean {
  return marker === COM || (marker >= 0xe0 && marker <= 0xef && !JPEG_KEPT_APP.has(marker));
}

interface JpegSegment {
  marker: number;
  /** Index of the segment's 0xFF. */
  start: number;
  /** One past its last byte; for a scan, one past its picture data. */
  end: number;
}

/**
 * The segments of a JPEG between its start and end markers, and where the
 * end marker stops. Null when the bytes cannot be walked that far, or hold
 * no picture data.
 */
function walkJpeg(bytes: Uint8Array): { segments: JpegSegment[]; end: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) return null;
  const segments: JpegSegment[] = [];
  let scans = 0;
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const start = at;
    // Any number of 0xFF fill bytes may come before a marker
    while (at < bytes.length && bytes[at] === 0xff) at++;
    if (at >= bytes.length) return null;
    const marker = bytes[at];
    if (marker === EOI) return scans > 0 ? { segments, end: at + 1 } : null;
    if (at + 2 >= bytes.length) return null;
    const length = (bytes[at + 1] << 8) | bytes[at + 2];
    if (length < 2 || at + 1 + length > bytes.length) return null;
    at += 1 + length;
    if (marker === SOS) {
      scans++;
      // Picture data runs to the next marker. In it a 0xFF is always followed
      // by 0x00 (an escaped 0xFF) or a restart mark (0xD0 to 0xD7).
      while (at < bytes.length) {
        if (bytes[at] !== 0xff) at++;
        else if (at + 1 < bytes.length && (bytes[at + 1] === 0x00 || (bytes[at + 1] & 0xf8) === 0xd0)) at += 2;
        else break;
      }
    }
    segments.push({ marker, start, end: at });
  }
  return null;
}

export function checkJpeg(bytes: Uint8Array): JpegCheck {
  const walked = walkJpeg(bytes);
  if (!walked) return "not-jpeg";
  const extra = walked.end < bytes.length || walked.segments.some((s) => isJpegMetadata(s.marker));
  return extra ? "metadata" : "clean";
}

/**
 * A JPEG with only what is needed to draw it: every metadata segment (see
 * `checkJpeg`) and anything after the end of the picture is cut out, the
 * rest is copied as it is. The picture itself is not decoded or re-encoded.
 *
 * Only for a picture that is already upright: cutting EXIF from a camera's
 * own file would also cut the note that says which way up it goes. Throws
 * when the bytes cannot be walked as a JPEG.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const walked = walkJpeg(bytes);
  if (!walked) throw new Error("Not a JPEG that can be read to its end");
  const kept = walked.segments.filter((s) => !isJpegMetadata(s.marker));
  const out = new Uint8Array(4 + kept.reduce((total, s) => total + (s.end - s.start), 0));
  out.set([0xff, SOI]);
  let offset = 2;
  for (const s of kept) {
    out.set(bytes.subarray(s.start, s.end), offset);
    offset += s.end - s.start;
  }
  out.set([0xff, EOI], offset);
  return out;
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
export type PhotoFailure = "unreadable" | "encode";

const PHOTO_MESSAGES: Record<PhotoFailure, string> = {
  unreadable: "doc-md could not read that picture. Try another one, or take a new photo.",
  encode: "doc-md could not shrink that picture, so nothing was saved. Try again.",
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

  // The encoder's own additions go; then the bytes that will be saved are
  // read once more, so that what this function hands back is known, not hoped
  let clean: Uint8Array<ArrayBuffer>;
  try {
    clean = stripJpegMetadata(new Uint8Array(await encoded.arrayBuffer()));
  } catch (cause) {
    throw new PhotoError("encode", { cause });
  }
  if (checkJpeg(clean) !== "clean") throw new PhotoError("encode");
  return new Blob([clean], { type: "image/jpeg" });
}

/** A picture that may be kept, and the file extension its bytes call for. */
export interface SafePicture {
  blob: Blob;
  ext: "jpg" | "png" | "gif";
}

/**
 * Make a picture that did not come from the photo button safe to keep: one
 * that was pasted, or shared from another app (#76). Such a picture must not
 * be a way around what the photo button does, so what happens goes by the
 * file's bytes, never by its name or the type it claims:
 * - a PNG keeps its pixels and loses every chunk that is not needed to draw
 *   it (a screenshot stays sharp);
 * - a GIF is kept as it comes: cameras and photo libraries do not make
 *   GIFs, and re-encoding one would stop its animation;
 * - everything else goes through the same shrink-and-re-encode as a photo.
 *   That is the default on purpose: a format with no rule here is treated as
 *   a camera's.
 * Rejects with a PhotoError when a picture cannot be made safe.
 */
export async function makePictureSafe(file: Blob, deps: PhotoDeps = browserPhotoDeps): Promise<SafePicture> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  switch (sniffImage(bytes)) {
    case "png": {
      let stripped: Uint8Array<ArrayBuffer>;
      try {
        stripped = stripPngMetadata(bytes);
      } catch (cause) {
        throw new PhotoError("unreadable", { cause });
      }
      return { blob: new Blob([stripped], { type: "image/png" }), ext: "png" };
    }
    case "gif":
      return { blob: new Blob([bytes], { type: "image/gif" }), ext: "gif" };
    default:
      return { blob: await preparePhoto(file, deps), ext: "jpg" };
  }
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
