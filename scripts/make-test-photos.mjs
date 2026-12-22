#!/usr/bin/env node
// Makes the pictures used to check the photo button (#75) in a real browser,
// the iOS simulator and on a phone. They are drawn here, not taken: no real
// photo, and no real place, goes into the repo or a test.
//
//   node scripts/make-test-photos.mjs [output folder]     (default: .verify/m5-photos)
//
// What it writes, and what each one is for:
//
//   rotated-gps.jpg   4000 x 3000 as stored, with EXIF saying "turn me a
//                     quarter clockwise" and a GPS position (the Royal
//                     Observatory, Greenwich: a public landmark).
//                     Shown upright it is 3000 x 4000 with a RED band along
//                     the top and a BLUE band down the right. After the app
//                     has saved it: 1536 x 2048, red on top, blue on the
//                     right, and no EXIF at all.
//   48mp.jpg          8064 x 6048, the largest an iPhone takes. Checks that
//                     the page survives decoding it. Saved: 2048 x 1536.
//                     (It carries the small EXIF block sips writes: sizes,
//                     no place. That must be gone after saving too.)
//   transparent.png   1000 x 600 with a see-through background and a GREEN
//                     square in the middle. Saved: a JPEG of the same size
//                     with a WHITE background (not black).
//   small.jpg         640 x 480. Saved at the same size: never enlarged.
//
// macOS only: it uses `sips` (part of the system) to write JPEGs. Node has
// no JPEG encoder, and this script should need nothing installed.

import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";

const out = resolve(process.argv[2] ?? ".verify/m5-photos");
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------- PNG

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** An RGBA PNG; `pixel(x, y)` returns [r, g, b, a]. */
function png(width, height, pixel) {
  const row = 1 + width * 4;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw.set([r, g, b, a], y * row + 1 + x * 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Write `pngBytes` as a JPEG of `width` x `height` with sips. */
function jpegFromPng(pngBytes, name, width, height) {
  const source = join(out, `.${name}.source.png`);
  const target = join(out, name);
  writeFileSync(source, pngBytes);
  try {
    execFileSync(
      "sips",
      ["-s", "format", "jpeg", "-s", "formatOptions", "85", "-z", String(height), String(width), source, "--out", target],
      { stdio: "pipe" },
    );
  } finally {
    rmSync(source, { force: true });
  }
  return target;
}

// ---------------------------------------------------------------- EXIF

/** A JPEG's segments up to the picture data, then the rest untouched. */
function splitJpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("not a JPEG");
  const segments = [];
  let at = 2;
  for (;;) {
    if (bytes[at] !== 0xff) throw new Error(`no marker at ${at}`);
    const marker = bytes[at + 1];
    if (marker === 0xda) break; // start of scan
    const length = bytes.readUInt16BE(at + 2);
    segments.push({ marker, bytes: bytes.subarray(at, at + 2 + length) });
    at += 2 + length;
  }
  return { segments, rest: bytes.subarray(at) };
}

/**
 * An EXIF block: orientation 6 (the top of the picture is the stored left
 * edge) and a GPS position. Big-endian TIFF, laid out by hand.
 */
function exifOrientationAndGps() {
  const tiff = Buffer.alloc(140);
  tiff.write("MM", 0, "ascii");
  tiff.writeUInt16BE(0x002a, 2);
  tiff.writeUInt32BE(8, 4); // IFD0 starts right after the header

  const entry = (at, tag, type, count, write) => {
    tiff.writeUInt16BE(tag, at);
    tiff.writeUInt16BE(type, at + 2);
    tiff.writeUInt32BE(count, at + 4);
    write(at + 8);
  };
  const SHORT = 3, LONG = 4, ASCII = 2, RATIONAL = 5;

  // IFD0 at 8: two entries
  tiff.writeUInt16BE(2, 8);
  entry(10, 0x0112, SHORT, 1, (v) => tiff.writeUInt16BE(6, v)); // Orientation
  entry(22, 0x8825, LONG, 1, (v) => tiff.writeUInt32BE(38, v)); // where the GPS IFD is
  tiff.writeUInt32BE(0, 34);

  // GPS IFD at 38: four entries, their numbers at 92 and 116
  tiff.writeUInt16BE(4, 38);
  entry(40, 0x0001, ASCII, 2, (v) => tiff.write("N\0", v, "ascii"));
  entry(52, 0x0002, RATIONAL, 3, (v) => tiff.writeUInt32BE(92, v));
  entry(64, 0x0003, ASCII, 2, (v) => tiff.write("W\0", v, "ascii"));
  entry(76, 0x0004, RATIONAL, 3, (v) => tiff.writeUInt32BE(116, v));
  tiff.writeUInt32BE(0, 88);

  const rationals = (at, values) =>
    values.forEach(([n, d], i) => {
      tiff.writeUInt32BE(n, at + i * 8);
      tiff.writeUInt32BE(d, at + i * 8 + 4);
    });
  rationals(92, [[51, 1], [28, 1], [4014, 100]]); // 51° 28' 40.14" N
  rationals(116, [[0, 1], [0, 1], [531, 100]]); //   0°  0'  5.31" W

  const payload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** Replace whatever metadata sips wrote with our EXIF block. */
function withExif(path, exif) {
  const { segments, rest } = splitJpeg(readFileSync(path));
  const kept = segments.filter((s) => s.marker !== 0xe1 && s.marker !== 0xed).map((s) => s.bytes);
  writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xd8]), exif, ...kept, rest]));
}

// ---------------------------------------------------------------- the pictures

const RED = [220, 30, 30, 255];
const BLUE = [30, 60, 220, 255];
const GREY = [200, 200, 200, 255];
const GREEN = [20, 160, 60, 255];
const CLEAR = [0, 0, 0, 0];

// Stored 4:3 landscape. With orientation 6 the stored LEFT edge is the top
// of the picture and the stored TOP edge is its right side.
const rotated = jpegFromPng(
  png(1000, 750, (x, y) => (x < 150 ? RED : y < 112 ? BLUE : GREY)),
  "rotated-gps.jpg",
  4000,
  3000,
);
withExif(rotated, exifOrientationAndGps());

// A gradient with a few hard edges, blown up to 48 megapixels
jpegFromPng(
  png(2016, 1512, (x, y) => [
    (x * 255) / 2016,
    (y * 255) / 1512,
    (Math.floor(x / 126) + Math.floor(y / 126)) % 2 ? 90 : 170,
    255,
  ]),
  "48mp.jpg",
  8064,
  6048,
);

writeFileSync(
  join(out, "transparent.png"),
  png(1000, 600, (x, y) => (x >= 400 && x < 600 && y >= 200 && y < 400 ? GREEN : CLEAR)),
);

jpegFromPng(png(640, 480, (x, y) => (x < 320 ? RED : BLUE)), "small.jpg", 640, 480);

// ---------------------------------------------------------------- report

const describe = (name) => {
  const bytes = readFileSync(join(out, name));
  const exif = bytes.indexOf(Buffer.from("Exif\0\0", "ascii")) !== -1;
  const what = name === "rotated-gps.jpg" ? "EXIF with orientation 6 and a GPS position" : "EXIF (sizes only)";
  return `${name.padEnd(18)} ${String(bytes.length).padStart(9)} bytes${exif ? `   ${what}` : ""}`;
};
console.log(`Wrote to ${out}:`);
for (const name of ["rotated-gps.jpg", "48mp.jpg", "transparent.png", "small.jpg"]) {
  console.log(`  ${describe(name)}`);
}
