// A small folder of made-up notes, to try something out by hand without
// touching real ones (#174: selecting, moving, Recently deleted).
//
//   node scripts/make-test-vault.mjs <a folder that does not exist yet>
//
// Writes into a new folder only, and never over anything.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const [target] = process.argv.slice(2);
if (!target) {
  console.error("Usage: node scripts/make-test-vault.mjs <a folder that does not exist yet>");
  process.exit(1);
}
const root = resolve(target);

/** A PNG of stripes, `size` pixels wide and high. */
function picture(size, [r, g, b]) {
  const rows = Buffer.concat(
    Array.from({ length: size }, (_, y) => {
      const row = Buffer.alloc(1 + size * 3);
      for (let x = 0; x < size; x++) row.set((x + y) % 32 < 16 ? [r, g, b] : [255, 255, 255], 1 + x * 3);
      return row;
    }),
  );
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2], 8); // 8 bits, RGB
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const files = {
  "Ideas.md": "# Ideas\n\nSee [[Lisbon]].\n",
  "Plan.md": "# Plan\n\n- [ ] first\n- [ ] second\n",
  "Shopping.md": "# Shopping\n\n- [ ] oat milk\n- [ ] apples\n",
  "Travel/Lisbon.md": "# Lisbon\n\nTram 28. #travel\n\n![](Pictures/tram.png)\n",
  "Travel/Packing.md": "# Packing\n\nFor [[Lisbon]].\n",
  "Work/Budget.md": "# Budget\n\nMade up: 12.\n",
  "Work/Meeting.md": "# Meeting\n\nMade up.\n",
  "Work/Old/Last year.md": "# Last year\n\nMade up.\n",
  "Work/chart.png": picture(96, [40, 120, 200]),
  "Pictures/tram.png": picture(160, [230, 180, 30]),
};

mkdirSync(dirname(root), { recursive: true });
mkdirSync(root); // fails if it is there already
for (const [path, content] of Object.entries(files)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content, { flag: "wx" });
}
console.log(`${Object.keys(files).length} made-up files in ${root}`);
