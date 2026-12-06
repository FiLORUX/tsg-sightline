// The drawing frame found on a raster base drawing: the viewport inside a
// supplier's sheet border with a title block band below it, nothing on a
// raster without a closed frame, and the limits that keep a legend, a thick
// band or an open frame from passing as one. Every raster here is invented.
import assert from 'node:assert/strict';
import { createFrameDetect } from './frame-core.mjs';
import { raster, planContent, supplierSheet, VIEWPORT } from './frame-fixture.mjs';

const F = createFrameDetect();

// ---- The supplier's sheet: the viewport, not the sheet border ------------
{
  const r = supplierSheet();
  assert.deepEqual(F.detect(r.data, r.width, r.height), VIEWPORT, 'the viewport inside the frame, above the title block band, the lines and their anti-aliased half left out');
  assert.deepEqual(F.detect(r.data, r.width, r.height), VIEWPORT, 'the same raster gives the same rectangle');
}

// ---- The same plan with no frame: nothing --------------------------------
{
  const r = supplierSheet({ frame: false });
  assert.equal(F.detect(r.data, r.width, r.height), null, 'a raster without a closed frame has none');
  const blank = raster(800, 600);
  assert.equal(F.detect(blank.data, blank.width, blank.height), null, 'a blank raster has none');
}

// ---- A single frame round the drawing -----------------------------------
{
  const r = raster(1200, 800);
  r.hline(40, 50, 1150); r.hline(760, 50, 1150); r.vline(50, 40, 760); r.vline(1150, 40, 760);
  planContent(r, { x0: 52, y0: 42, x1: 1148, y1: 758 }, 11);
  assert.deepEqual(F.detect(r.data, r.width, r.height), { x: 51, y: 41, width: 1099, height: 719 });
}

// ---- A frame drawn 1 px off the axis over its length is still one --------
{
  const r = raster(1200, 800);
  r.hline(40, 50, 600); r.hline(41, 600, 1150);
  r.hline(760, 50, 1150); r.vline(50, 40, 760); r.vline(1150, 41, 400); r.vline(1151, 400, 760);
  assert.deepEqual(F.detect(r.data, r.width, r.height), { x: 51, y: 42, width: 1099, height: 718 });
}

// ---- What is not a viewport ----------------------------------------------
{
  // Closed, but enclosing under half of the raster: a legend or a detail.
  const small = raster(1200, 800);
  small.hline(100, 100, 850); small.hline(600, 100, 850); small.vline(100, 100, 600); small.vline(850, 100, 600);
  assert.equal(F.detect(small.data, small.width, small.height), null, 'a closed rectangle under half the area is not the viewport');
  // Open: a 40 px gap in one edge.
  const open = raster(1200, 800);
  open.hline(40, 50, 1150); open.hline(760, 50, 1150); open.vline(50, 40, 760); open.vline(1150, 40, 380); open.vline(1150, 420, 760);
  assert.equal(F.detect(open.data, open.width, open.height), null, 'a frame with a gap in an edge is not closed');
  // A thick band is a fill, not a line.
  const thick = raster(1200, 800);
  thick.fill(50, 40, 1150, 60, 20); thick.fill(50, 740, 1150, 760, 20); thick.fill(50, 40, 70, 760, 20); thick.fill(1130, 40, 1150, 760, 20);
  assert.equal(F.detect(thick.data, thick.width, thick.height), null, 'a 21 px border is a band, not a frame line');
  // Light grey linework is not ink.
  const grey = raster(1200, 800);
  grey.hline(40, 50, 1150, 200); grey.hline(760, 50, 1150, 200); grey.vline(50, 40, 760, 200); grey.vline(1150, 40, 760, 200);
  assert.equal(F.detect(grey.data, grey.width, grey.height), null, 'a light grey rectangle is not a frame');
  // Transparent pixels are paper, whatever their colour channels hold.
  const clear = raster(1200, 800);
  for (let o = 3; o < clear.data.length; o += 4) { clear.data[o] = 0; clear.data[o - 1] = clear.data[o - 2] = clear.data[o - 3] = 0; }
  assert.equal(F.detect(clear.data, clear.width, clear.height), null, 'a transparent raster has no ink');
  // Rasters too small or with too little data are refused.
  assert.equal(F.detect(new Uint8ClampedArray(16), 2, 2), null);
  assert.equal(F.detect(new Uint8ClampedArray(10), 100, 100), null);
}

// ---- Fast enough to run on every raster as it loads ----------------------
{
  const r = supplierSheet();
  let best = Infinity;
  for (let i = 0; i < 3; i++) { const t = performance.now(); F.detect(r.data, r.width, r.height); best = Math.min(best, performance.now() - t); }
  assert.ok(best < 150, `2400 by 1600 examined in ${best.toFixed(1)} ms, under 150 ms`);
}

// ---- The raster key -------------------------------------------------------
{
  const a = 'data:image/png;base64,AAAA', b = 'data:image/png;base64,AAAB';
  assert.equal(F.rasterKey(a), F.rasterKey(a), 'the key is stable');
  assert.notEqual(F.rasterKey(a), F.rasterKey(b), 'one changed byte changes the key');
}

console.log('Raster drawing frame detection: passed');
