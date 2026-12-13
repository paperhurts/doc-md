import { describe, it, expect } from "vitest";
import {
  base64ToBytes,
  bytesToBase64,
  decodeUtf8,
  gitBlobSha,
  sameBytes,
  sha1Hex,
  utf8,
} from "./gitBlob";

describe("sha1Hex", () => {
  it("matches the standard test vectors", () => {
    expect(sha1Hex(utf8(""))).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
    expect(sha1Hex(utf8("abc"))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(sha1Hex(utf8("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe(
      "84983e441c3bd26ebaae4aa1f95129e5e54670f1",
    );
  });

  it("is right at every length around the block boundaries", () => {
    // 55, 56, 63, 64 and 119, 120 are where the padding spills into another
    // block. Digests from Node's own SHA-1 over bytes (i * 31 + 7) & 0xff.
    const digests: Record<number, string> = {
      0: "da39a3ee5e6b4b0d3255bfef95601890afd80709",
      1: "5d1be7e9dda1ee8896be5b7e34a85ee16452a7b4",
      54: "d55036939dd1f1b82217b436fd60b32b5d015ab1",
      55: "749bbefb28edc4638b28b2b9a9e03ab9a4032b90",
      56: "a5b6e9c29d201c774753ff8e7fb64931656f5e63",
      57: "eb0737bed5451790722b2df351829ce117e3d9dd",
      63: "d1a454409359fc372b4d22b3cea6488d6ba1be00",
      64: "39a0d8b645ad85f1f976731ed112ac9455e28b78",
      65: "d0c96e18890114a14716e9686528d2e3fdba8d9e",
      119: "562ecf8a430f8e1056e3619bae33628e9a1d0a4e",
      120: "353f6d2bf0e91aa91b74a2e0b3f297510f7d825f",
      121: "851880ff7adea68af146cd4fb9214f491b4ff8d7",
      1000: "414475341017ec91703435a6f290324818f983e9",
      70000: "913526e9bdb19dc90fc8d7188965670efee5bca9",
    };
    for (const [length, digest] of Object.entries(digests)) {
      const bytes = new Uint8Array(Number(length));
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
      expect(sha1Hex(bytes), `length ${length}`).toBe(digest);
    }
  });
});

describe("gitBlobSha", () => {
  // The same values `git hash-object` prints; the Rust side tests these too
  it("gives git's SHA for an empty file", () => {
    expect(gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it("gives git's SHA for text", () => {
    expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(gitBlobSha("what is up, doc?")).toBe("bd9dbf5aae1a3862dd1526723246b20206e5fc37");
  });

  it("counts bytes, not characters", () => {
    // "é" is two bytes: the header must say 2
    expect(gitBlobSha("é")).toBe("4b04fff51468d8ab5201ab02b725dc477bc7cb45");
  });

  it("hashes bytes and the same text alike", () => {
    expect(gitBlobSha(utf8("- [ ] Oat milk\n"))).toBe(gitBlobSha("- [ ] Oat milk\n"));
  });
});

describe("decodeUtf8", () => {
  it("round-trips text exactly, byte-order mark and line endings included", () => {
    for (const text of ["plain", "﻿with a BOM", "crlf\r\nlines\r\n", "emoji 🍋 and é", "nul\0inside", ""]) {
      const bytes = utf8(text);
      const decoded = decodeUtf8(bytes);
      expect(decoded).toBe(text);
      expect(sameBytes(utf8(decoded!), bytes)).toBe(true);
    }
  });

  it("returns null for bytes that are not UTF-8", () => {
    expect(decodeUtf8(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]))).toBeNull();
    // A lone continuation byte
    expect(decodeUtf8(new Uint8Array([0x61, 0x80, 0x62]))).toBeNull();
  });
});

describe("base64", () => {
  it("round-trips bytes, large arrays included", () => {
    const big = new Uint8Array(100_000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 0xff;
    expect(sameBytes(base64ToBytes(bytesToBase64(big)), big)).toBe(true);
    expect(bytesToBase64(utf8("hello"))).toBe("aGVsbG8=");
  });

  it("ignores the line breaks GitHub puts in blob content", () => {
    expect(decodeUtf8(base64ToBytes("aGVs\nbG8=\n"))).toBe("hello");
  });
});
