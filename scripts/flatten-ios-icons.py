#!/usr/bin/env python3
"""Flatten iOS app icons onto a solid background and save them without alpha.

App Store Connect rejects an app whose icon has an alpha channel (ITMS-90717),
even a fully opaque one. `tauri icon --ios-color` fills the transparent
corners but still writes RGBA PNGs, with a few antialiased edge pixels at
alpha 254. This composites every PNG in SRC_DIR over BG and writes 8-bit RGB
PNGs with the same names into DEST_DIR.

Usage (RELEASING.md -> Icons):
    python3 scripts/flatten-ios-icons.py SRC_DIR DEST_DIR '#12203c'

Standard library only, so it runs anywhere Python 3 does.
"""
import struct
import sys
import zlib
from pathlib import Path

PNG_SIG = b"\x89PNG\r\n\x1a\n"


def read_rgba(path: Path) -> tuple[int, int, bytes]:
    """Decode an 8-bit RGBA or RGB PNG (non-interlaced) to raw RGBA bytes."""
    data = path.read_bytes()
    if not data.startswith(PNG_SIG):
        raise ValueError(f"{path}: not a PNG")
    pos, idat = 8, b""
    width = height = color_type = None
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos : pos + 4])
        kind = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
            if depth != 8 or color_type not in (2, 6) or interlace:
                raise ValueError(f"{path}: need 8-bit non-interlaced RGB/RGBA (got depth {depth}, type {color_type})")
        elif kind == b"IDAT":
            idat += chunk
    bpp = 4 if color_type == 6 else 3
    stride = width * bpp
    raw = zlib.decompress(idat)
    out, prev, i = bytearray(), bytearray(stride), 0
    for _ in range(height):
        filt = raw[i]
        line = bytearray(raw[i + 1 : i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if filt == 1:
                line[x] = (line[x] + a) & 0xFF
            elif filt == 2:
                line[x] = (line[x] + b) & 0xFF
            elif filt == 3:
                line[x] = (line[x] + ((a + b) >> 1)) & 0xFF
            elif filt == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
        prev = line
        if bpp == 3:  # widen RGB to RGBA so the caller handles one layout
            line = bytearray(b"".join(bytes(line[j : j + 3]) + b"\xff" for j in range(0, stride, 3)))
        out += line
    return width, height, bytes(out)


def write_rgb(path: Path, width: int, height: int, rgb: bytes) -> None:
    """Encode raw RGB bytes as an 8-bit RGB PNG (color type 2, no alpha)."""
    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    stride = width * 3
    rows = b"".join(b"\x00" + rgb[y * stride : (y + 1) * stride] for y in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    path.write_bytes(PNG_SIG + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def flatten(rgba: bytes, bg: tuple[int, int, int]) -> bytes:
    """Composite RGBA pixels over an opaque background color."""
    out = bytearray(len(rgba) // 4 * 3)
    for p in range(len(rgba) // 4):
        r, g, b, a = rgba[p * 4 : p * 4 + 4]
        for k, (fg, back) in enumerate(((r, bg[0]), (g, bg[1]), (b, bg[2]))):
            out[p * 3 + k] = (fg * a + back * (255 - a) + 127) // 255
    return bytes(out)


def main() -> None:
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    src, dest, color = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3].lstrip("#")
    if len(color) != 6:
        sys.exit("background must be a #rrggbb color")
    bg = (int(color[0:2], 16), int(color[2:4], 16), int(color[4:6], 16))
    pngs = sorted(src.glob("*.png"))
    if not pngs:
        sys.exit(f"no PNGs in {src}")
    dest.mkdir(parents=True, exist_ok=True)
    for png in pngs:
        width, height, rgba = read_rgba(png)
        write_rgb(dest / png.name, width, height, flatten(rgba, bg))
        print(f"{png.name}: {width}x{height} RGB")


if __name__ == "__main__":
    main()
