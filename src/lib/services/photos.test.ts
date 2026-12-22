// Photos from the camera or the photo library (#75): the sizing math, the
// file name, the metadata check on the saved bytes, and the order of the
// prepare step. The canvas itself only exists in a real browser; here the
// decode and encode steps are stand-ins.
import { describe, it, expect, vi } from "vitest";
import {
  PHOTO_MAX_SIDE,
  PHOTO_JPEG_QUALITY,
  fitWithin,
  photoFileName,
  checkJpeg,
  stripPngMetadata,
  sniffImage,
  preparePhoto,
  PhotoError,
  type DecodedImage,
  type PhotoDeps,
} from "./photos";

// ---- hand-built JPEG bytes -------------------------------------------------
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** One JPEG segment: marker, two length bytes (they count themselves), payload. */
function segment(marker: number, payload: number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const JFIF = segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const EXIF = segment(0xe1, [...ascii("Exif"), 0, 0, 0x4d, 0x4d, 0, 0x2a]);
const XMP = segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>"));
const IPTC = segment(0xed, ascii("Photoshop 3.0\0"));
const ICC = segment(0xe2, ascii("ICC_PROFILE\0"));
const QUANT = segment(0xdb, [0, 1, 2, 3]);
/** Start of scan: everything after it is picture data, not segments. */
const SOS = segment(0xda, [1, 1, 0, 0, 63, 0]);
const jpeg = (...parts: number[][]) => new Uint8Array([...SOI, ...parts.flat(), ...EOI]);

const CLEAN = jpeg(JFIF, QUANT, SOS, [1, 2, 3]);

describe("fitWithin", () => {
  it("shrinks a 12 MP landscape photo to 2048 on the long side", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
  });

  it("shrinks a portrait photo by its height", () => {
    expect(fitWithin(3024, 4032)).toEqual({ width: 1536, height: 2048 });
  });

  it("shrinks a 48 MP photo to the same size", () => {
    expect(fitWithin(8064, 6048)).toEqual({ width: 2048, height: 1536 });
  });

  it("never enlarges", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(2048, 2048)).toEqual({ width: 2048, height: 2048 });
    expect(fitWithin(1, 1)).toEqual({ width: 1, height: 1 });
  });

  it("takes another limit", () => {
    expect(fitWithin(1000, 500, 100)).toEqual({ width: 100, height: 50 });
  });

  it("rounds to whole pixels and never goes below one", () => {
    expect(fitWithin(5000, 10)).toEqual({ width: 2048, height: 4 });
    expect(fitWithin(10000, 1)).toEqual({ width: 2048, height: 1 });
    expect(fitWithin(1, 10000)).toEqual({ width: 1, height: 2048 });
  });

  it("refuses a size that is not a size", () => {
    expect(() => fitWithin(0, 100)).toThrow(RangeError);
    expect(() => fitWithin(100, -1)).toThrow(RangeError);
    expect(() => fitWithin(NaN, 100)).toThrow(RangeError);
    expect(() => fitWithin(100, Infinity)).toThrow(RangeError);
  });

  it("defaults to the documented limit", () => {
    expect(PHOTO_MAX_SIDE).toBe(2048);
    expect(PHOTO_JPEG_QUALITY).toBe(0.85);
  });
});

describe("photoFileName", () => {
  it("is photo-<date>-<time>-<ms>.jpg in local time", () => {
    expect(photoFileName(new Date(2026, 11, 22, 9, 5, 3, 42))).toBe("photo-20261222-090503-042.jpg");
  });

  it("is a name every device can hold", () => {
    // Letters, digits, dash and one dot: nothing Windows or GitHub objects to
    expect(photoFileName(new Date(2026, 0, 1, 0, 0, 0, 0))).toMatch(/^photo-\d{8}-\d{6}-\d{3}\.jpg$/);
  });
});

describe("checkJpeg", () => {
  it("passes a JPEG with only picture segments", () => {
    expect(checkJpeg(CLEAN)).toBe("clean");
  });

  it("passes a colour profile: it says nothing about the person", () => {
    expect(checkJpeg(jpeg(JFIF, ICC, QUANT, SOS))).toBe("clean");
  });

  it("finds EXIF (where the location is)", () => {
    expect(checkJpeg(jpeg(JFIF, EXIF, QUANT, SOS))).toBe("metadata");
    expect(checkJpeg(jpeg(EXIF, SOS))).toBe("metadata");
  });

  it("finds XMP and IPTC, which can carry the same things", () => {
    expect(checkJpeg(jpeg(JFIF, XMP, SOS))).toBe("metadata");
    expect(checkJpeg(jpeg(JFIF, IPTC, SOS))).toBe("metadata");
  });

  it("finds metadata after other segments", () => {
    expect(checkJpeg(jpeg(JFIF, ICC, QUANT, EXIF, SOS))).toBe("metadata");
  });

  it("does not read picture data as segments", () => {
    // The bytes of an EXIF segment after start-of-scan are pixels that happen to look like one
    expect(checkJpeg(jpeg(JFIF, SOS, EXIF))).toBe("clean");
  });

  it("skips fill bytes before a marker", () => {
    expect(checkJpeg(new Uint8Array([...SOI, 0xff, 0xff, ...JFIF, 0xff, ...SOS, ...EOI]))).toBe("clean");
    expect(checkJpeg(new Uint8Array([...SOI, 0xff, 0xff, ...EXIF, ...SOS, ...EOI]))).toBe("metadata");
  });

  it("says so when the bytes are not a JPEG", () => {
    expect(checkJpeg(new Uint8Array([]))).toBe("not-jpeg");
    expect(checkJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("not-jpeg");
    expect(checkJpeg(new Uint8Array(SOI))).toBe("not-jpeg");
  });

  it("does not vouch for a file it cannot walk to the picture data", () => {
    // A segment that claims to be longer than the file
    expect(checkJpeg(new Uint8Array([...SOI, 0xff, 0xe0, 0x40, 0x00, 1, 2, 3]))).toBe("not-jpeg");
    // A length below two cannot be a length
    expect(checkJpeg(new Uint8Array([...SOI, 0xff, 0xe0, 0x00, 0x01, ...SOS]))).toBe("not-jpeg");
    // No start of scan at all
    expect(checkJpeg(new Uint8Array([...SOI, ...JFIF, ...QUANT]))).toBe("not-jpeg");
    // Something that is not a marker where a marker must be
    expect(checkJpeg(new Uint8Array([...SOI, 0x00, 0x11, ...SOS]))).toBe("not-jpeg");
  });
});

describe("stripPngMetadata", () => {
  const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  /** One PNG chunk: length, type, data, and four bytes where the checksum goes. */
  function chunk(type: string, data: number[] = []): number[] {
    const n = data.length;
    return [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff, ...ascii(type), ...data, 0xaa, 0xbb, 0xcc, 0xdd];
  }
  const png = (...chunks: number[][]) => new Uint8Array([...SIGNATURE, ...chunks.flat()]);
  const IHDR = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const IDAT = chunk("IDAT", [1, 2, 3, 4, 5]);
  const IEND = chunk("IEND");

  it("drops EXIF, text and time chunks and keeps the picture byte for byte", () => {
    const withMetadata = png(
      IHDR,
      chunk("eXIf", [0x4d, 0x4d, 0, 0x2a]),
      chunk("iTXt", ascii("XML:com.adobe.xmp\0<x:xmpmeta/>")),
      chunk("tEXt", ascii("Comment\0taken at home")),
      chunk("zTXt", [1, 2, 3]),
      chunk("tIME", [7, 234, 12, 22, 9, 5, 3]),
      IDAT,
      IEND,
    );
    expect(stripPngMetadata(withMetadata)).toEqual(png(IHDR, IDAT, IEND));
  });

  it("keeps what a picture needs to be drawn: colours, size, transparency, animation", () => {
    const drawn = png(
      IHDR,
      chunk("sRGB", [0]),
      chunk("gAMA", [0, 0, 0xb1, 0x8f]),
      chunk("cHRM", [1]),
      chunk("iCCP", [1, 2]),
      chunk("cICP", [9, 16, 0, 1]),
      chunk("sBIT", [8, 8, 8]),
      chunk("pHYs", [0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]),
      chunk("PLTE", [1, 2, 3]),
      chunk("tRNS", [0]),
      chunk("bKGD", [0]),
      chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]),
      chunk("fcTL", [0]),
      IDAT,
      IDAT,
      chunk("fdAT", [1]),
      IEND,
    );
    expect(stripPngMetadata(drawn)).toEqual(drawn);
  });

  it("drops every other chunk, known to it or not", () => {
    // Kept chunks are a list; everything else goes. Tools invent chunks
    // (Photoshop, Fireworks, ImageMagick), and a list of bad ones is never complete.
    const extra = png(
      IHDR,
      chunk("prVW", [1, 2, 3]),
      chunk("vpAg", [1]),
      chunk("caNv", [1]),
      chunk("orNT", [6]),
      chunk("meTa", ascii("lat=51.4778")),
      chunk("hIST", [1, 2]),
      chunk("sPLT", [1]),
      IDAT,
      IEND,
    );
    expect(stripPngMetadata(extra)).toEqual(png(IHDR, IDAT, IEND));
  });

  it("refuses a chunk it does not know and the picture cannot do without", () => {
    // A capital first letter marks a chunk as critical: dropping it would break the picture
    expect(() => stripPngMetadata(png(IHDR, chunk("ABCD", [1]), IDAT, IEND))).toThrow(/ABCD/);
  });

  it("drops metadata that comes after the picture data too", () => {
    expect(stripPngMetadata(png(IHDR, IDAT, chunk("eXIf", [1, 2]), IEND))).toEqual(png(IHDR, IDAT, IEND));
  });

  it("refuses what it cannot walk from start to end", () => {
    expect(() => stripPngMetadata(new Uint8Array([]))).toThrow();
    expect(() => stripPngMetadata(CLEAN)).toThrow(); // a JPEG
    // No IEND
    expect(() => stripPngMetadata(png(IHDR, IDAT))).toThrow();
    // A chunk that claims to be longer than the file
    expect(() => stripPngMetadata(new Uint8Array([...SIGNATURE, ...IHDR, 0, 0, 0xff, 0xff, ...ascii("IDAT"), 1, 2]))).toThrow();
    // Bytes after the end chunk: something is hiding there
    expect(() => stripPngMetadata(new Uint8Array([...png(IHDR, IDAT, IEND), 1, 2, 3]))).toThrow();
  });
});

describe("sniffImage", () => {
  it("goes by the bytes, whatever the file says it is", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe("png");
    expect(sniffImage(new Uint8Array(ascii("GIF89a....")))).toBe("gif");
    expect(sniffImage(new Uint8Array(ascii("GIF87a....")))).toBe("gif");
    expect(sniffImage(CLEAN)).toBe("other");
    expect(sniffImage(new Uint8Array(ascii("<svg xmlns=")))).toBe("other");
    expect(sniffImage(new Uint8Array([]))).toBe("other");
    // Nearly a signature is not a signature
    expect(sniffImage(new Uint8Array(ascii("GIF88a....")))).toBe("other");
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("other");
  });
});

describe("preparePhoto", () => {
  const source = new Blob([new Uint8Array([1, 2, 3])], { type: "image/heic" });

  function decoded(width: number, height: number) {
    return { width, height, source: {}, close: vi.fn<() => void>() } satisfies DecodedImage;
  }
  function deps(image: DecodedImage, output: Uint8Array<ArrayBuffer> = CLEAN) {
    return {
      decode: vi.fn(async () => image),
      encode: vi.fn(async () => new Blob([output], { type: "image/jpeg" })),
    } satisfies PhotoDeps;
  }

  it("decodes, sizes, encodes and hands back the JPEG", async () => {
    const image = decoded(4032, 3024);
    const d = deps(image);

    const result = await preparePhoto(source, d);

    expect(d.decode).toHaveBeenCalledWith(source);
    expect(d.encode).toHaveBeenCalledWith(image, { width: 2048, height: 1536 }, 0.85);
    expect(result.type).toBe("image/jpeg");
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(CLEAN);
  });

  it("keeps a small picture at its size", async () => {
    const image = decoded(640, 480);
    const d = deps(image);
    await preparePhoto(source, d);
    expect(d.encode).toHaveBeenCalledWith(image, { width: 640, height: 480 }, 0.85);
  });

  it("releases the decoded picture, also when encoding fails", async () => {
    const ok = decoded(100, 100);
    await preparePhoto(source, deps(ok));
    expect(ok.close).toHaveBeenCalledTimes(1);

    const failing = decoded(100, 100);
    const d: PhotoDeps = {
      decode: async () => failing,
      encode: async () => {
        throw new Error("out of memory");
      },
    };
    await expect(preparePhoto(source, d)).rejects.toMatchObject({ reason: "encode" });
    expect(failing.close).toHaveBeenCalledTimes(1);
  });

  it("reports a file it cannot read, and encodes nothing", async () => {
    const encode = vi.fn();
    const d: PhotoDeps = {
      decode: async () => {
        throw new Error("The source image could not be decoded.");
      },
      encode,
    };
    const error = await preparePhoto(source, d).catch((e) => e);
    expect(error).toBeInstanceOf(PhotoError);
    expect(error.reason).toBe("unreadable");
    expect(encode).not.toHaveBeenCalled();
  });

  it("treats a picture without a size as unreadable", async () => {
    const image = decoded(0, 0);
    const d = deps(image);
    await expect(preparePhoto(source, d)).rejects.toMatchObject({ reason: "unreadable" });
    expect(d.encode).not.toHaveBeenCalled();
    expect(image.close).toHaveBeenCalledTimes(1);
  });

  it("refuses a result that still carries metadata", async () => {
    const d = deps(decoded(100, 100), jpeg(JFIF, EXIF, SOS));
    await expect(preparePhoto(source, d)).rejects.toMatchObject({ reason: "metadata" });
  });

  it("refuses a result that is not a JPEG", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const d = deps(decoded(100, 100), png);
    await expect(preparePhoto(source, d)).rejects.toMatchObject({ reason: "encode" });
  });

  it("has a message a person can read for every reason", () => {
    for (const reason of ["unreadable", "encode", "metadata"] as const) {
      const error = new PhotoError(reason);
      expect(error.message.length).toBeGreaterThan(20);
      expect(error.message).not.toMatch(/undefined|\[object/);
    }
  });
});
