// Invented rasters for the drawing frame tests: a supplier's sheet with a
// border, an inner frame round the plan's viewport, a title block band and
// a caption strip below the sheet, and the same plan without any frame.
// Never use these as venue evidence.
import { deflateSync, crc32 } from 'node:zlib';

// A white RGBA raster with drawing helpers in whole pixels.
export function raster(width, height) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 4;
    data[o] = data[o + 1] = data[o + 2] = v;
  };
  const hline = (y, x0, x1, v = 72) => { for (let x = x0; x <= x1; x++) set(x, y, v); };
  const vline = (x, y0, y1, v = 72) => { for (let y = y0; y <= y1; y++) set(x, y, v); };
  const fill = (x0, y0, x1, y1, v) => { for (let y = y0; y <= y1; y++) hline(y, x0, x1, v); };
  return { width, height, data, set, hline, vline, fill };
}

// Plan-like linework: diagonals, a grid of seat rows and a few long but
// interrupted lines, all inside the given box, so the detector has to tell
// the frame from a busy plan.
export function planContent(r, box, seed = 7) {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 400; i++) {
    const x = box.x0 + Math.floor(rand() * (box.x1 - box.x0 - 60)), y = box.y0 + Math.floor(rand() * (box.y1 - box.y0 - 20));
    r.hline(y, x, x + 50, 120);
  }
  for (let t = 0; t < Math.min(box.x1 - box.x0, box.y1 - box.y0); t++) {
    r.set(box.x0 + t, box.y0 + t, 40);
    r.set(box.x1 - t, box.y0 + t, 40);
  }
  // Long lines broken every 300 px: too short to be a frame edge.
  for (let x = box.x0 + 10; x < box.x1 - 10; x += 300) r.hline(Math.round((box.y0 + box.y1) / 2), x, Math.min(box.x1 - 10, x + 280), 30);
  // A centre line the full height of the plan but not closed by anything.
  r.vline(Math.round((box.x0 + box.x1) / 2), box.y0 + 5, box.y1 - 5, 60);
}

// A supplier's sheet on a 2400 by 1600 raster, laid out as such sheets are:
// an outer border, an inner frame with the plan's viewport in it, a title
// block band at the foot of the inner frame (ruled into cells), and a
// caption strip below the sheet. The frame lines are 1 px with a grey
// anti-aliased neighbour inside, as an exported raster draws them.
export function supplierSheet({ frame = true } = {}) {
  const r = raster(2400, 1600);
  if (frame) {
    r.hline(16, 18, 2145); r.hline(17, 18, 2145); r.hline(1518, 18, 2145);
    r.vline(18, 16, 1518); r.vline(19, 16, 1518); r.vline(2144, 16, 1518); r.vline(2145, 16, 1518);
    r.hline(59, 61, 2102); r.hline(60, 62, 2101, 200);
    r.vline(61, 59, 1476); r.vline(62, 60, 1476, 194);
    r.vline(2102, 59, 1476); r.vline(2101, 60, 1476, 215);
    r.hline(1366, 61, 2102, 50); r.hline(1367, 61, 2102, 35);
    r.hline(1439, 61, 2102, 40); r.hline(1476, 61, 1770, 40);
    for (const x of [221, 877, 1040, 1255, 1700]) r.vline(x, 1366, 1476, 40);
  }
  planContent(r, { x0: 63, y0: 61, x1: 2100, y1: 1365 });
  // The caption strip under the sheet: a tinted band with dark lettering.
  r.fill(20, 1530, 1710, 1590, 238);
  for (let x = 40; x < 1100; x += 14) r.fill(x, 1545, x + 8, 1560, 30);
  return r;
}

// The viewport the supplier's sheet draws its plan in, inside the lines.
export const VIEWPORT = Object.freeze({ x: 63, y: 61, width: 2038, height: 1305 });

// A raster as an 8-bit greyscale PNG, from its red channel.
export function pngOf(r) {
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(r.width, 0); ihdr.writeUInt32BE(r.height, 4); ihdr[8] = 8; ihdr[9] = 0;
  const rows = Buffer.alloc((r.width + 1) * r.height);
  for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) rows[y * (r.width + 1) + 1 + x] = r.data[(y * r.width + x) * 4];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
