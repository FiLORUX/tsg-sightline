// The ISO drawing sheet, in the browser: paper sizes, frame, title block,
// scales, the Thåst Works logo, true-size exports and the print page.
// All projects are synthetic. Never use this as venue evidence.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const LOGO_DIGEST = 'eb25779dc73d565e92e7268b93b14748d1397293121246a0e2dcbd4ca6294b30';
const ISO_216 = { A4: [210, 297], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] };
const SCALES = ['fit', '20', '50', '100', '200', '500', '1000', '2000', '5000'];
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const intersects = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const inside = (a, b, t = 1e-3) => a.x >= b.x - t && a.y >= b.y - t && a.x + a.w <= b.x + b.w + t && a.y + a.h <= b.y + b.h + t;

// The live plan's proportions: a 2400 by 1600 px raster at 16.71 px/m,
// 143.6 by 95.7 m, with a stadium's spread of mounts.
const PX = 16.714640291524066;
const cam = (id, number, mount, x, y, heading) => ({
  id, number, label: 'Position ' + number, mount, x, y, heading, headPan: 0, wide: 4.5, tele: 63,
  imagerId: 'b4', imagerWidth: 9.59, throwMetres: 20, height: 2, path: [], grip: {}
});
const cameras = [
  cam('c1', '1', 'tripodHeavy', 500, 800, 90), cam('c2', '2', 'tripodDolly', 900, 500, 180),
  cam('c3', '3', 'tripodEng', 1500, 1000, 270), cam('c4', '4', 'steadicam', 1200, 800, 0),
  cam('c5', '5', 'handheld', 1800, 400, 220)
];
const project = (extra = {}) => ({
  format: 'camera-plan/6', meta: { production: 'Synthetic arena', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author: 'Test' },
  content: { width: 2400, height: 1600 }, pxPerMetre: PX, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: PX },
  sheet: { paper: 'A1', ratio: 'fit' }, cameras, dimensions: [], nextNumber: 6, ...extra
});

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/sightline/' ? 'index.html' : path === '/sightline/geometry-worker.js' ? 'geometry-worker.js' : null;
  if (!file) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'text/javascript' });
  res.end(await readFile(new URL('../' + file, import.meta.url)));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/sightline/`;
const browser = await chromium.launch({ args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];

async function open(viewport = { width: 1600, height: 1100 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  return page;
}
const raster = (page, { width, height }) => page.evaluate(({ width, height }) => {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, width, height);
  g.strokeStyle = '#000'; g.strokeRect(20, 20, width - 40, height - 40);
  return c.toDataURL('image/png');
}, { width, height });
const load = async (page, p) => {
  await page.locator('#file-project').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(p)) });
  await page.waitForFunction((n) => document.querySelectorAll('#layer-badges title').length === n, p.cameras.length);
};
const download = async (page, id, encoding = 'utf8') => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()]);
  return readFile(await d.path(), encoding);
};
// The sheet in millimetres, read from the rendered furniture itself.
const sheet = (page) => page.evaluate(() => {
  const layer = document.getElementById('layer-sheet');
  const m = layer.transform.baseVal.consolidate().matrix;
  const toMm = (r) => ({ x: (r.x - m.e) / m.a, y: (r.y - m.f) / m.d, w: r.w / m.a, h: r.h / m.d });
  const rect = (n) => ({ x: +n.getAttribute('x'), y: +n.getAttribute('y'), w: +n.getAttribute('width'), h: +n.getAttribute('height') });
  const box = (n) => { if (!n) return null; const b = n.getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const union = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };
  let drawing = rect(document.getElementById('paper-rect'));
  for (const id of ['layer-symbols', 'layer-badges', 'layer-dimensions']) { const b = box(document.getElementById(id)); if (b && (b.w || b.h)) drawing = union(drawing, b); }
  const frame = layer.querySelector('[data-sheet="frame"]');
  const furniture = [...document.querySelectorAll('#layer-sheet, #layer-scalebar, #layer-titleblock')];
  return {
    paper: layer.dataset.paper, arrangement: layer.dataset.arrangement, ratio: layer.dataset.ratio,
    sheet: toMm(rect(document.getElementById('sheet-rect'))), drawing: toMm(drawing),
    frame: rect(frame), frameWidth: +frame.getAttribute('stroke-width'),
    block: box(document.querySelector('#layer-titleblock [data-sheet="block"]')),
    scale: box(document.querySelector('#layer-scalebar [data-sheet="scale"]')),
    key: box(document.querySelector('#layer-titleblock [data-sheet="key"]')),
    notes: box(document.querySelector('#layer-titleblock [data-sheet="notes"]')),
    // The notes' lettering alone, without the rule above the field.
    notesText: [...document.querySelectorAll('#layer-titleblock [data-sheet="notes"] text')].map(box).reduce(union),
    panel: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="panel"]'); return n && rect(n); })(),
    centring: [...layer.querySelectorAll('[data-sheet="centring"]')].map((n) => +n.getAttribute('stroke-width')),
    trims: layer.querySelectorAll('[data-sheet="trim"]').length,
    size: layer.querySelector('[data-sheet="size"]')?.textContent,
    // Lowest baseline of the lettering in the bottom border.
    footBaseline: Math.max(...['size', 'tool'].map((k) => +layer.querySelector(`[data-sheet="${k}"]`).getAttribute('y'))),
    footTop: Math.min(...['size', 'tool'].map((k) => { const n = layer.querySelector(`[data-sheet="${k}"]`); const c = document.createElement('canvas').getContext('2d'); c.font = `500 100px ${n.getAttribute('font-family')}`; return +n.getAttribute('y') - +n.getAttribute('font-size') * c.measureText('H').actualBoundingBoxAscent / 100; })),
    gridLabels: [...layer.querySelectorAll('[data-sheet="grid"] text')].map((n) => n.textContent),
    // Capital height of the font the stack resolves to, measured as the page does.
    gridHeight: +layer.querySelector('[data-sheet="grid"] text').getAttribute('font-size') * (() => {
      const c = document.createElement('canvas').getContext('2d');
      c.font = '500 100px ' + layer.querySelector('[data-sheet="grid"] text').getAttribute('font-family');
      return c.measureText('H').actualBoundingBoxAscent / 100;
    })(),
    nonScaling: furniture.some((n) => n.querySelector('[vector-effect]')),
    transparent: furniture.some((n) => n.querySelector('[fill-opacity],[stroke-opacity],[opacity]')),
    // Every line of title block lettering as inked (from the font's glyph
    // bounds, not its line box), and every ruled line of the block.
    blockInk: [...document.querySelectorAll('#layer-titleblock [data-sheet="block"] text')].map((n) => {
      const c = document.createElement('canvas').getContext('2d');
      c.font = `${n.getAttribute('font-weight')} 100px ${n.getAttribute('font-family')}`;
      const m = c.measureText(n.textContent), k = +n.getAttribute('font-size') / 100, x = +n.getAttribute('x'), y = +n.getAttribute('y');
      return { text: n.textContent, x: x - m.actualBoundingBoxLeft * k, w: (m.actualBoundingBoxLeft + m.actualBoundingBoxRight) * k,
        y: y - m.actualBoundingBoxAscent * k, h: (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) * k, baseline: y };
    }),
    blockRules: [...document.querySelectorAll('#layer-titleblock [data-sheet="block"] line')].map((n) => {
      const [x1, y1, x2, y2, w] = ['x1', 'y1', 'x2', 'y2', 'stroke-width'].map((a) => +n.getAttribute(a));
      return { x: Math.min(x1, x2) - w / 2, y: Math.min(y1, y2) - w / 2, w: Math.abs(x2 - x1) + w, h: Math.abs(y2 - y1) + w };
    }),
    logoPaths: [...document.querySelectorAll('#layer-titleblock [data-sheet="works-logo"] path')].map((n) => n.getAttribute('d')),
    logoFill: document.querySelector('#layer-titleblock [data-sheet="works-logo"] g')?.getAttribute('fill'),
    // A nested svg reports its content box in its own view box units, so the
    // placed box is read from its attributes.
    logoBox: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="works-logo"]'); return n && rect(n); })()
  };
});
const readout = (page) => page.locator('#readout-plot').textContent();
const pngInfo = (bytes) => {
  assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG');
  const out = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at), type = bytes.subarray(at + 4, at + 8).toString('latin1');
    if (type === 'pHYs') out.phys = [bytes.readUInt32BE(at + 8), bytes.readUInt32BE(at + 12), bytes[at + 16]];
    at += 12 + length;
  }
  return out;
};

try {
  const page = await open();
  const content = { width: 2400, height: 1600 };
  const background = { href: await raster(page, content), ...content };
  await load(page, project({ background }));

  // Only the ISO 5455 recommended scales are offered.
  const offered = await page.locator('#sheet-ratio option:not([disabled])').evaluateAll((n) => n.map((o) => o.value));
  assert.deepEqual(offered, SCALES, 'recommended scales only');
  assert.deepEqual(await page.locator('#sheet-paper option').evaluateAll((n) => n.map((o) => o.value)), ['A4', 'A3', 'A2', 'A1', 'A0'], 'A-formats only');

  // The live plan's proportions on A1, Fit to paper: 1:200, above the band.
  let s = await sheet(page);
  assert.equal(s.ratio, '200', 'A1 fit prints at 1:200');
  assert.match(await readout(page), /^Prints at 1:200 on A1 landscape, 841 by 594 mm\./);
  assert.match(await readout(page), /Base drawing prints at 85 ppi at this scale; 300 ppi or a vector drawing is needed for a sharp print\./);

  // Every A-format: ISO 216 size and orientation, ISO 5457 borders and frame,
  // ISO 7200 title block in the bottom right corner, nothing on the drawing.
  for (const paper of Object.keys(ISO_216)) {
    await page.locator('#sheet-paper').selectOption(paper);
    s = await sheet(page);
    const [W, H] = ISO_216[paper];
    assert.equal(s.paper, paper);
    near(s.sheet.w, W, 1e-3, paper + ' width'); near(s.sheet.h, H, 1e-3, paper + ' height');
    near(s.sheet.x, 0, 1e-3, paper + ' origin x'); near(s.sheet.y, 0, 1e-3, paper + ' origin y');
    assert.equal(paper === 'A4' ? H > W : W > H, true, paper + ' orientation');
    assert.deepEqual([s.frame.x, s.frame.y, W - s.frame.x - s.frame.w, H - s.frame.y - s.frame.h], [20, 10, 10, 10], paper + ' borders 20/10/10/10');
    assert.equal(s.frameWidth, 0.7, paper + ' frame 0.7 mm');
    assert.deepEqual(s.centring, [0.7, 0.7, 0.7, 0.7], paper + ' four centring marks at 0.7 mm');
    assert.equal(s.trims, 4, paper + ' trimming marks in four corners');
    assert.equal(s.size, paper, paper + ' size designation');
    assert.ok(H - s.footBaseline >= 2.5 - 1e-6, paper + ' border lettering 2.5 mm or more from the trimmed edge');
    assert.ok(s.footTop >= H - 5 - 1e-6, paper + ' border lettering below the grid reference band');
    near(s.gridHeight, 3.5, 1e-6, paper + ' grid lettering 3.5 mm');
    assert.ok(!s.gridLabels.includes('I') && !s.gridLabels.includes('O'), paper + ' grid letters skip I and O');
    near(s.block.w, 180, 1e-6, paper + ' title block 180 mm wide');
    near(s.block.x + s.block.w, s.frame.x + s.frame.w, 1e-6, paper + ' title block on the right frame edge');
    near(s.block.y + s.block.h, s.frame.y + s.frame.h, 1e-3, paper + ' title block on the bottom frame edge');
    assert.ok(inside(s.drawing, s.frame), paper + ' drawing inside the frame');
    for (const part of ['block', 'scale', 'key', 'notes']) {
      assert.ok(s[part], paper + ' ' + part + ' drawn');
      assert.ok(inside(s[part], s.frame), paper + ' ' + part + ' inside the frame');
      assert.ok(!intersects(s[part], s.drawing), paper + ' ' + part + ' clear of the drawing');
    }
    for (const part of ['scale', 'key', 'notes']) assert.ok(!intersects(s[part], s.block), paper + ' ' + part + ' clear of the title block');
    // Beside the block, the panel stands on the frame like the block, and
    // its ruled lines keep to the block's half-row grid.
    if (s.arrangement === 'band' && paper !== 'A4') {
      near(s.panel.y + s.panel.h, s.block.y + s.block.h, 1e-3, paper + ' panel stands on the frame');
      near(((s.block.y - s.key.y) % 4.5 + 4.5) % 4.5, 0, 1e-3, paper + ' key starts on the block\'s half-row grid');
      assert.ok(s.notes.y >= s.key.y + s.key.h - 1e-3, paper + ' notes below the key');
    }
    // Lettering keeps at least 0.3 mm of white from every ruled line and from
    // the block's outline, and a value stands at least 1.5 mm under its caption.
    const pad = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
    for (const ink of s.blockInk) {
      for (const rule of s.blockRules) assert.ok(!intersects(pad(ink, 0.3), rule), `${paper} "${ink.text}" clear of a ruled line`);
      assert.ok(inside(pad(ink, 0.3), { x: s.block.x + 0.35, y: s.block.y + 0.35, w: s.block.w - 0.7, h: s.block.h - 0.7 }), `${paper} "${ink.text}" inside the block outline`);
    }
    for (const [caption, value] of [['Document type', 'CAMERA PLAN'], ['Date of issue', '2026-01-31'], ['Rev.', 'T1']]) {
      const c = s.blockInk.find((i) => i.text === caption), v = s.blockInk.find((i) => i.text === value);
      assert.ok(c && v && v.y - c.baseline >= 1.5, `${paper} ${value} 1.5 mm under its caption`);
    }
    assert.ok(!s.nonScaling, paper + ' no non-scaling strokes in the furniture');
    assert.ok(!s.transparent, paper + ' no transparency in the furniture');
  }
  assert.ok(s.gridLabels.includes('24') && s.gridLabels.includes('R'), 'A0 grid runs to 24 and R');

  // The Thåst Works logo: the owner's exact paths, light-background colour.
  const digest = createHash('sha256').update(s.logoPaths.join('')).digest('hex');
  assert.equal(digest, LOGO_DIGEST, 'logo paths rendered byte for byte');
  assert.equal(s.logoFill, '#1A1A1A');
  near(s.logoBox.h, 15, 1e-3, 'logo 15 mm high in the legal owner field');
  assert.ok(inside(s.logoBox, s.block), 'logo inside the title block');

  // On A4 the panel starts at the frame: at 1:5000 the scale bar's leftmost
  // figure ("100") still keeps clear of the frame line's inner edge.
  await page.locator('#sheet-paper').selectOption('A4');
  await page.locator('#sheet-ratio').selectOption('5000');
  s = await sheet(page);
  assert.ok(s.scale.x >= s.frame.x + 0.35 + 0.2, 'A4 1:5000 scale bar figures clear of the frame line: ' + s.scale.x);
  assert.ok(s.notesText.x >= s.frame.x + 0.35 + 0.2, 'A4 notes clear of the frame line');
  await page.locator('#sheet-ratio').selectOption('fit');

  // A fixed scale that does not fit names the smallest sheet that does.
  await page.locator('#sheet-paper').selectOption('A3');
  await page.locator('#sheet-ratio').selectOption('200');
  assert.match(await readout(page), /Does not fit A3 at 1:200; smallest sheet that fits: A1\./);
  // Its output cuts the plan at the frame's free area, clear of the title
  // block and the panel, instead of running under them and off the paper.
  const over = await download(page, 'action-export-svg');
  const [, sv, , , , dx, dy] = over.match(/id="viewport"[^>]*transform="matrix\(([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\)"/).map(Number);
  const clipRect = over.match(/<clipPath id="sheet-area-clip"><rect x="([-\d.e]+)" y="([-\d.e]+)" width="([-\d.e]+)" height="([-\d.e]+)"/).slice(1).map(Number);
  const cut = { x: clipRect[0] * sv + dx, y: clipRect[1] * sv + dy, w: clipRect[2] * sv, h: clipRect[3] * sv };
  s = await sheet(page);
  assert.ok(inside(cut, s.frame) && !intersects(cut, s.block) && !intersects(cut, s.key) && !intersects(cut, s.scale), 'plan cut inside the frame, clear of the furniture');
  const clipped = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    return [...doc.querySelectorAll('[data-sheet="area-clip"] > *')].map((n) => n.id);
  }, over);
  for (const id of ['paper-rect', 'layer-background', 'layer-cones', 'layer-symbols', 'layer-badges']) assert.ok(clipped.includes(id), id + ' cut at the free area');
  await page.locator('#sheet-ratio').selectOption('fit');
  assert.equal((await sheet(page)).ratio, '500', 'A3 fit prints at 1:500');
  assert.doesNotMatch(await download(page, 'action-export-svg'), /sheet-area-clip/, 'a sheet that fits is not cut');

  // Exports and the print page at the A-format's true size.
  await page.locator('#sheet-paper').selectOption('A1');
  const svg = await download(page, 'action-export-svg');
  assert.match(svg, /<svg[^>]* width="841mm"/); assert.match(svg, /<svg[^>]* height="594mm"/);
  assert.match(svg, /viewBox="0 0 841 594"/);
  assert.match(svg, />1:200 · REF\. SPAN</, 'Scale field holds the ratio under its caption');
  assert.match(svg, /clip-path="url\(#drawing-clip\)"/, 'coverage clipped to the drawing');
  await page.locator('#sheet-paper').selectOption('A3');
  const png = pngInfo(await download(page, 'action-export-png', null));
  assert.deepEqual([png.width, png.height], [4961, 3508], 'PNG at 300 ppi of A3');
  assert.deepEqual(png.phys, [11811, 11811, 1], 'PNG records 300 ppi');
  await page.locator('#sheet-paper').selectOption('A1');
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  assert.equal(await page.locator('#print-page').textContent(),
    '@page { size: 841mm 594mm; margin: 0; } #print-sheet { width: 841mm; height: 594mm; overflow: hidden; }');
  // The print copy references only its own definitions, so the coverage clip
  // holds in the PDF and not just on screen.
  const refs = await page.evaluate(() => {
    const root = document.getElementById('print-sheet');
    return [...root.querySelectorAll('[clip-path],[fill^="url("]')].map((n) => (n.getAttribute('clip-path') || n.getAttribute('fill')).match(/url\(#([^)]+)\)/)?.[1])
      .filter(Boolean).map((id) => [id, !!root.querySelector('#' + CSS.escape(id)), document.querySelectorAll('[id="' + id + '"]').length]);
  });
  assert.ok(refs.some(([id]) => id === 'print-drawing-clip'), 'print copy clips coverage to its own drawing clip');
  for (const [id, own, count] of refs) assert.ok(own && count === 1, 'print reference ' + id + ' resolves inside the print copy only');
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(boxes.length, 1, 'one page');
  near(boxes[0][0], 841 / 25.4 * 72, 0.5, 'PDF page width A1'); near(boxes[0][1], 594 / 25.4 * 72, 0.5, 'PDF page height A1');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));

  // Many cameras on one mount: the key wraps the numbers onto further lines
  // of its row and never cuts one short.
  const crowd = Array.from({ length: 40 }, (_, i) => cam('m' + i, String(i + 1), 'tripodHeavy', 300 + (i % 10) * 180, 300 + Math.floor(i / 10) * 250, 90));
  await load(page, project({ background, cameras: [...crowd, ...cameras.slice(1).map((c, i) => ({ ...c, number: String(41 + i) }))] }));
  const keyText = await page.locator('#layer-titleblock [data-sheet="key"]').evaluate((n) => [...n.querySelectorAll('text')].map((t) => t.textContent));
  const listed = keyText.join(' ').split(/[^0-9]+/).filter(Boolean).map(Number).sort((a, b) => a - b);
  assert.deepEqual(listed, Array.from({ length: 44 }, (_, i) => i + 1), 'every camera number in the key');
  assert.ok(!keyText.some((t) => t.includes('…')), 'no key entry cut short');
  s = await sheet(page);
  near((s.block.y + 36 - s.key.y) % 4.5, 0, 1e-3, 'wrapped key rows grow in half rows');
  assert.ok(!intersects(s.key, s.drawing) && inside(s.key, s.frame), 'a tall key stays clear of the drawing');

  // A client logo takes the legal owner field; the Thåst Works logo moves to
  // the responsible department row above it.
  const client = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 100; const g = c.getContext('2d'); g.fillRect(0, 0, 300, 100); return c.toDataURL('image/png'); });
  await load(page, project({ background, logo: { href: client, width: 300, height: 100 } }));
  s = await sheet(page);
  near(s.logoBox.h, 6, 1e-3, 'Thåst Works logo 6 mm high beside a client logo');
  assert.equal(await page.locator('#layer-titleblock [data-sheet="client-logo"]').count(), 1);
  assert.match(await page.locator('#layer-titleblock').textContent(), /Responsible dept\./);
  await page.context().close();

  // A project saved with 1:250 opens, keeps its ratio, prints as Fit to paper.
  const legacy = await open();
  await load(legacy, project({ background: { href: await raster(legacy, content), ...content }, sheet: { paper: 'A1', ratio: '250' } }));
  assert.equal(await legacy.locator('#sheet-ratio').inputValue(), '250', 'saved ratio shown');
  assert.equal(await legacy.locator('#sheet-ratio option[value="250"]').textContent(), '1:250 (saved; not an ISO 5455 scale, prints as Fit to paper)');
  assert.equal(await legacy.locator('#sheet-ratio option[value="250"]').isDisabled(), true);
  assert.equal((await sheet(legacy)).ratio, '200', 'legacy ratio printed as Fit to paper');
  assert.equal(JSON.parse(await download(legacy, 'action-save-project')).sheet.ratio, '250', 'saved ratio not rewritten');
  await legacy.locator('#sheet-ratio').selectOption('500');
  assert.equal(await legacy.locator('#sheet-ratio option[value="250"]').count(), 0, 'legacy entry gone after a choice');
  assert.equal(JSON.parse(await download(legacy, 'action-save-project')).sheet.ratio, '500');

  await legacy.context().close();

  // The title block is laid out the same at every window size and zoom: its
  // text is measured in the font's own units, not as hinted on screen. A
  // long title makes the step-down and the cut visible in the comparison.
  const lettering = (page) => page.evaluate(() => [...document.querySelectorAll('#layer-titleblock text, #layer-scalebar text')]
    .map((n) => [n.textContent, n.getAttribute('font-size'), n.getAttribute('x'), n.getAttribute('y')]));
  const long = project({ meta: { production: 'Synthetic arena with a deliberately long production title for the block',
    venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1 · a revision note longer than its field', author: 'Test' } });
  const wide = await open({ width: 1600, height: 1100 });
  await load(wide, long);
  const reference = await lettering(wide);
  await wide.context().close();
  const narrow = await open({ width: 700, height: 900 });
  await load(narrow, long);
  assert.deepEqual(await lettering(narrow), reference, 'title block identical in a narrow window');
  const before = await narrow.locator('#viewport').getAttribute('transform');
  await narrow.locator('#plan').evaluate((plan) => {
    const r = plan.getBoundingClientRect();
    // Far out, where a millimetre of paper is a small fraction of a pixel and
    // on-screen hinting distorts measured widths the most.
    for (let i = 0; i < 12; i += 1) {
      plan.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true, cancelable: true }));
    }
  });
  assert.notEqual(await narrow.locator('#viewport').getAttribute('transform'), before, 'the editor zoomed out');
  // Any edit to the title block lays it out again at the new zoom.
  await narrow.locator('#meta-date').evaluate((n) => n.dispatchEvent(new Event('input')));
  assert.deepEqual(await lettering(narrow), reference, 'title block identical after zooming out');
  await narrow.context().close();

  // An untrusted scale: no ratio, no scale bar, DRAFT in the Scale field, on
  // A4 portrait. A file without a base drawing keeps one already open, so
  // this needs a fresh page.
  const draft = await open();
  await load(draft, { ...project({ sheet: { paper: 'A4', ratio: 'fit' } }), calibrated: false, scaleEvidence: { status: 'uncalibrated' } });
  s = await sheet(draft);
  assert.equal(s.ratio, 'fit'); assert.equal(s.scale, null);
  near(s.sheet.w, 210, 1e-3, 'A4 width'); near(s.sheet.h, 297, 1e-3, 'A4 height');
  assert.ok(inside(s.drawing, s.frame) && !intersects(s.drawing, s.block), 'draft drawing inside the frame and off the title block');
  for (const part of ['key', 'notes']) assert.ok(!intersects(s[part], s.drawing) && !intersects(s[part], s.block), 'draft ' + part + ' clear');
  assert.match(await draft.locator('#layer-titleblock').textContent(), /DRAFT \/ NOT TO SCALE/);
  await draft.context().close();

  assert.deepEqual(errors, []);
  console.log('ISO drawing sheet: sizes, frame, title block, scales, logo, exports and print page passed');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
