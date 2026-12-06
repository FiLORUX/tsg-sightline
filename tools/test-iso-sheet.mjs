// The ISO drawing sheet, in the browser: paper sizes, frame, title block,
// scales, the Thåst Works logo, true-size exports and the print page, the
// base drawing crop, the panel's fields and the pictogram mount key.
// All projects are synthetic. Never use this as venue evidence.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import zlib from 'node:zlib';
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
    paper: layer.dataset.paper, arrangement: layer.dataset.arrangement, ratio: layer.dataset.ratio, titlePlace: layer.dataset.viewTitle,
    sheet: toMm(rect(document.getElementById('sheet-rect'))), drawing: toMm(drawing),
    frame: rect(frame), frameWidth: +frame.getAttribute('stroke-width'),
    block: box(document.querySelector('#layer-titleblock [data-sheet="block"]')),
    scale: box(document.querySelector('#layer-scalebar [data-sheet="scale"]')),
    key: box(document.querySelector('#layer-titleblock [data-sheet="key"]')),
    notes: box(document.querySelector('#layer-titleblock [data-sheet="notes"]')),
    // The notes' lettering alone, without the rule above the field.
    notesText: [...document.querySelectorAll('#layer-titleblock [data-sheet="notes"] [data-lettering]')].map(box).reduce(union),
    panel: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="panel-outline"]'); return n && rect(n); })(),
    revisions: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="revisions-outline"]'); return n && { ...rect(n), stroke: +n.getAttribute('stroke-width') }; })(),
    // The revision table's lettering as inked, its ruled lines, and its
    // text in drawing order (header captions, then the revision's values).
    revisionsInk: [...document.querySelectorAll('#layer-titleblock [data-sheet="revisions"] [data-lettering]')].map((n) => {
      const b = n.getBBox(), w = +n.getAttribute('stroke-width');
      return { text: n.getAttribute('aria-label'), x: b.x - w / 2, y: b.y - w / 2, w: b.width + w, h: b.height + w, size: +n.dataset.height, anchorX: +n.dataset.x, baseline: +n.dataset.y };
    }),
    revisionsRules: [...document.querySelectorAll('#layer-titleblock [data-sheet="revisions"] line')].map((n) => {
      const [x1, y1, x2, y2, w] = ['x1', 'y1', 'x2', 'y2', 'stroke-width'].map((a) => +n.getAttribute(a));
      return { x: Math.min(x1, x2) - w / 2, y: Math.min(y1, y2) - w / 2, w: Math.abs(x2 - x1) + w, h: Math.abs(y2 - y1) + w, x1, y1, x2, y2, width: w };
    }),
    viewport: toMm(rect(document.getElementById('paper-rect'))),
    // The view boundary and the view title under the drawing, in millimetres.
    viewFrame: (() => { const n = document.querySelector('#layer-viewframe [data-sheet="view-frame"]'); return n && { ...rect(n), stroke: +n.getAttribute('stroke-width') }; })(),
    viewTitle: box(document.querySelector('#layer-titleblock [data-sheet="view-title"]')),
    viewName: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="view-name"]'); return n && { text: n.getAttribute('aria-label'), h: +n.dataset.height }; })(),
    viewScale: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="view-scale"]'); return n && { text: n.getAttribute('aria-label'), h: +n.dataset.height }; })(),
    viewId: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="view-id"]'); return n && { text: n.getAttribute('aria-label'), ink: n.sheetInk }; })(),
    viewBubble: (() => { const n = document.querySelector('#layer-titleblock [data-sheet="view-bubble"]'); return n && { cx: +n.getAttribute('cx'), cy: +n.getAttribute('cy'), r: +n.getAttribute('r') }; })(),
    centring: [...layer.querySelectorAll('[data-sheet="centring"]')].map((n) => +n.getAttribute('stroke-width')),
    trims: layer.querySelectorAll('[data-sheet="trim"]').length,
    size: layer.querySelector('[data-sheet="size"]')?.getAttribute('aria-label'),
    // The size designation's baseline and capital height in the bottom border.
    footBaseline: +layer.querySelector('[data-sheet="size"]').dataset.y,
    footTop: (() => { const n = layer.querySelector('[data-sheet="size"]'); return +n.dataset.y - +n.dataset.height; })(),
    // The plot stamp's parts as inked on the sheet, in millimetres, through
    // whatever transform turns them: the box of their outline plus half the
    // stroke (the mark's strokes are 5 of its units).
    footInk: [['size', 0], ['tool', 0], ['tool-mark', 5]].map(([k, unitStroke]) => {
      const n = layer.querySelector(`[data-sheet="${k}"]`), b = n.getBBox();
      const m = layer.getCTM().inverse().multiply(n.getCTM());
      const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
        .map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
      const half = (+n.getAttribute('stroke-width') || unitStroke) * Math.hypot(m.a, m.b) / 2;
      const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
      return { part: k, x: Math.min(...xs) - half, y: Math.min(...ys) - half, w: Math.max(...xs) - Math.min(...xs) + 2 * half, h: Math.max(...ys) - Math.min(...ys) + 2 * half,
        // Reading upwards: the text's advance runs up the sheet.
        upward: Math.abs(m.a) < 1e-6 && Math.abs(m.d) < 1e-6 && m.b < 0 && m.c > 0 };
    }),
    trimInk: [...layer.querySelectorAll('[data-sheet="trim"]')].map(box),
    graduationInk: box(layer.querySelector('[data-sheet="graduation"]')),
    gridInk: [...layer.querySelectorAll('[data-sheet="grid"] [data-lettering]')].map((n) => { const b = n.getBBox(), w = +n.getAttribute('stroke-width'); return { text: n.getAttribute('aria-label'), x: b.x - w / 2, y: b.y - w / 2, w: b.width + w, h: b.height + w }; }),
    // Every grid reference tick as drawn, widened by half its stroke.
    gridTicks: [...layer.querySelectorAll('[data-sheet="grid"] line')].map((n) => {
      const [x1, y1, x2, y2, w] = ['x1', 'y1', 'x2', 'y2', 'stroke-width'].map((a) => +n.getAttribute(a));
      return { x: Math.min(x1, x2) - w / 2, y: Math.min(y1, y2) - w / 2, w: Math.abs(x2 - x1) + w, h: Math.abs(y2 - y1) + w };
    }),
    gridLabels: [...layer.querySelectorAll('[data-sheet="grid"] [data-lettering]')].map((n) => n.getAttribute('aria-label')),
    gridHeight: +layer.querySelector('[data-sheet="grid"] [data-lettering]').dataset.height,
    nonScaling: furniture.some((n) => n.querySelector('[vector-effect]')),
    // Sheet lettering is stroked centrelines, never text in a font: ISO 3098
    // type B, a stroke a tenth of the capital height, round caps and joins.
    fontText: furniture.reduce((sum, n) => sum + n.querySelectorAll('text').length, 0),
    lettering: furniture.flatMap((n) => [...n.querySelectorAll('[data-lettering]')]).map((n) => ({
      text: n.getAttribute('aria-label'), h: +n.dataset.height, w: +n.getAttribute('stroke-width'),
      tag: n.tagName, cap: n.getAttribute('stroke-linecap'), join: n.getAttribute('stroke-linejoin'), fill: n.getAttribute('fill'), ink: n.getAttribute('stroke') })),
    transparent: furniture.some((n) => n.querySelector('[fill-opacity],[stroke-opacity],[opacity]')),
    // Every line of title block lettering as inked (the strokes' centreline
    // bounds widened by half the stroke), and every ruled line of the block.
    blockInk: [...document.querySelectorAll('#layer-titleblock [data-sheet="block"] [data-lettering]')].map((n) => {
      const b = n.getBBox(), w = +n.getAttribute('stroke-width');
      return { text: n.getAttribute('aria-label'), x: b.x - w / 2, y: b.y - w / 2, w: b.width + w, h: b.height + w, baseline: +n.dataset.y };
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
const pad = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
const readout = (page) => page.locator('#readout-plot').textContent();
// The view boundary and the view title on every A-format at every offered
// scale: the boundary is the drawing's edge at 0.25 mm, the title repeats
// the block's Document type and Scale values verbatim, its identifier is
// centred in its bubble, and it stands in the free area, under the plan,
// clear of the furniture.
// The Thåst Works logo in the legal owner's cell (70 by 45 mm, at the
// block's top left): 22 mm high, centred, and clear of the cell's rules by
// more than the 2 mm the client logo is inset by. Beside a client logo it
// stands 6 mm high in the 9 mm responsible department row, 1.5 mm in from
// the rules above, below and to its right, as it always has.
function logoChecks(s, at, client = false) {
  const b = s.block, L = s.logoBox;
  if (client) {
    near(L.h, 6, 1e-6, at + ' Thåst Works logo 6 mm high beside a client logo');
    near(L.y - b.y, 1.5, 1e-6, at + ' logo 1.5 mm under the block outline');
    near(b.y + 9 - (L.y + L.h), 1.5, 1e-6, at + ' logo 1.5 mm over the department rule');
    near(b.x + 70 - (L.x + L.w), 1.5, 1e-6, at + ' logo 1.5 mm left of the cell rule');
    return;
  }
  near(L.h, 22, 1e-6, at + ' logo 22 mm high in the legal owner field');
  near(L.w, 22 * 1572.499 / 738.311, 1e-6, at + ' logo keeps its proportions');
  near(L.x + L.w / 2, b.x + 35, 1e-6, at + ' logo centred across the cell');
  near(L.y + L.h / 2, b.y + 22.5, 1e-6, at + ' logo centred down the cell');
  // White between the logo and each rule's inked edge: the outline is
  // 0.7 mm, the rule between the cell and the fields 0.35 mm.
  const white = [L.x - (b.x + 0.35), b.x + 70 - 0.175 - (L.x + L.w), L.y - (b.y + 0.35), b.y + 45 - 0.35 - (L.y + L.h)];
  assert.ok(white.every((w) => w >= 2), at + ' logo clears the cell rules by at least 2 mm: ' + white.map((w) => w.toFixed(2)).join(', '));
}

async function checkViewTitle(page, label) {
  for (const paper of Object.keys(ISO_216)) {
    await page.locator('#sheet-paper').selectOption(paper);
    for (const scale of SCALES) {
      await page.locator('#sheet-ratio').selectOption(scale);
      const s = await sheet(page), at = `${label} ${paper} ${scale}`;
      if (scale === SCALES[0]) logoChecks(s, at);
      const fits = !/Does not fit/.test(await readout(page));
      assert.ok(s.viewFrame, at + ' view boundary drawn');
      assert.equal(s.viewFrame.stroke, 0.25, at + ' view boundary 0.25 mm');
      const value = (caption) => { const i = s.blockInk.findIndex((n) => n.text === caption); return s.blockInk[i + 1].text; };
      assert.equal(s.viewName.text, value('Document type'), at + ' view title is the Document type');
      assert.equal(s.viewScale.text, value('Scale'), at + ' view scale is the Scale value');
      assert.equal(s.viewId.text, '1', at + ' view identifier');
      const ink = s.viewId.ink.reduce((u, g) => ({ x0: Math.min(u.x0, g.x), x1: Math.max(u.x1, g.x + g.w), y0: Math.min(u.y0, g.y), y1: Math.max(u.y1, g.y + g.h) }),
        { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
      near((ink.x0 + ink.x1) / 2, s.viewBubble.cx, 0.05, at + ' identifier centred across its bubble');
      near((ink.y0 + ink.y1) / 2, s.viewBubble.cy, 0.05, at + ' identifier centred down its bubble');
      const assemblyTop = Math.min(s.panel.y, s.block.y, s.revisions.y);
      const area = s.arrangement === 'band'
        ? { x: s.frame.x + 10, y: s.frame.y + 10, w: s.frame.w - 20, h: assemblyTop - 10 - (s.frame.y + 10) }
        : { x: s.frame.x + 10, y: s.frame.y + 10, w: s.block.x - 10 - (s.frame.x + 10), h: s.frame.h - 20 };
      // The boundary is the drawing's edge; where the plan overflows, it is
      // the view the outputs cut the plan at, closed on all four sides: the
      // free area less 16.5 mm where the title has its reserve, the whole
      // free area where it stands beside the band.
      const beside = s.titlePlace === 'beside-band';
      assert.ok(beside ? s.arrangement === 'band' : s.titlePlace === 'reserved', at + ' view title placement recorded');
      const view = beside ? { ...area } : { ...area, h: area.h - 16.5 };
      // Beside the band, the title keeps 10 mm from the panel and the frame.
      const room = beside ? { x: area.x, y: area.y, w: s.panel.x - 10 - area.x, h: s.frame.y + s.frame.h - 10 - area.y } : area;
      const x0 = Math.max(s.viewport.x, view.x), y0 = Math.max(s.viewport.y, view.y);
      const bound = { x: x0, y: y0, w: Math.min(s.viewport.x + s.viewport.w, view.x + view.w) - x0, h: Math.min(s.viewport.y + s.viewport.h, view.y + view.h) - y0 };
      if (fits) for (const k of ['x', 'y', 'w', 'h']) near(bound[k], s.viewport[k], 1e-3, `${at} a fitting drawing lies in the view (${k})`);
      for (const k of ['x', 'y', 'w', 'h']) near(s.viewFrame[k], bound[k], 1e-3, `${at} view boundary on the drawing's edge or the cut (${k})`);
      assert.ok(s.viewFrame.w > 0 && s.viewFrame.h > 0, at + ' view boundary closed');
      assert.ok(inside(s.viewTitle, room), at + ' view title inside its room');
      for (const part of ['block', 'panel', 'revisions']) assert.ok(!intersects(s.viewTitle, s[part]), `${at} view title clear of the ${part}`);
      // On a trusted scale the graphic scale stands on the title's line,
      // right of the bubble, within the title's height and its room.
      if (s.scale) {
        assert.ok(s.scale.x >= s.viewBubble.cx + s.viewBubble.r && s.scale.y >= s.viewBubble.cy - 6.5 - 0.15 && s.scale.y + s.scale.h <= s.viewBubble.cy + 6 + 1e-3, at + ' scale bar on the view title line');
        assert.ok(inside(s.scale, room), at + ' scale bar inside the title\'s room');
        for (const part of ['block', 'panel', 'revisions']) assert.ok(!intersects(s.scale, s[part]), `${at} scale bar clear of the ${part}`);
      }
      if (fits) assert.ok(s.viewTitle.y >= s.drawing.y + s.drawing.h + 4 - 1e-3, at + ' view title 4 mm under the plan');
    }
  }
  await page.locator('#sheet-ratio').selectOption('fit');
}
// The text a layer letters, from the aria-label each stroked line carries.
const lettered = (page, selector) => page.locator(selector).evaluate((n) => [...n.querySelectorAll('[data-lettering]')].map((t) => t.getAttribute('aria-label')).join('\n'));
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

  // The live plan's proportions, uncropped, on A1, Fit to paper: 1:200,
  // above the band. At 1:200 the drawing is 478.6 mm tall; the band of the
  // block and its revision table is 63 mm, and the view title stands beside
  // it, so the view is the whole 491 mm of free area.
  let s = await sheet(page);
  assert.equal(s.ratio, '200', 'A1 fit prints at 1:200');
  assert.equal(s.titlePlace, 'beside-band', 'A1 view title beside the band');
  near(s.panel.h, 63, 1e-6, 'A1 band no taller than the block and its revision table');
  assert.match(await readout(page), /^Prints at 1:200 on A1 landscape, 841 by 594 mm\./);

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
    // A numeral's ink is centred in its field, a 1 as well as a 2: between
    // two ticks of the top border it stands equally far from each.
    const topTicks = s.gridTicks.filter((t) => t.h > t.w && t.y + t.h <= s.frame.y + 0.5).map((t) => t.x + t.w / 2).sort((a, b) => a - b);
    for (const n of s.gridInk.filter((i) => i.y + i.h < s.frame.y)) {
      const c = n.x + n.w / 2, left = topTicks.filter((t) => t < c).at(-1), right = topTicks.find((t) => t > c);
      if (left !== undefined && right !== undefined) near(c - left, right - c, 1e-3, `${paper} numeral ${n.text} centred between its ticks`);
    }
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
      // The foot band's top edge is level: the panel and the block's column
      // start at one height, a whole number of 9 mm rows above the frame,
      // and the revision table fills the column above the block.
      near(s.panel.y, s.revisions.y, 1e-6, paper + ' panel and revision table level at the top');
      near(s.panel.h % 9, 0, 1e-6, paper + ' band height on the block\'s 9 mm grid');
      assert.ok(s.panel.h >= 45 + 18 - 1e-6, paper + ' band holds the block, the header and the revision');
      assert.ok(!intersects(s.scale, s.panel), paper + ' scale bar not in the panel');
    }
    // The drawing and its view title are centred together: the drawing
    // stands as far below the frame as the title's bubble stands above the
    // furniture's top edge (or above the frame, beside a column). With the
    // title beside the band, the drawing alone is centred between the frame
    // and the band.
    const assemblyTop = Math.min(s.panel.y, s.block.y, s.revisions.y);
    const below = s.arrangement === 'band' ? assemblyTop : s.frame.y + s.frame.h;
    if (s.titlePlace === 'beside-band') near(s.viewport.y - s.frame.y, assemblyTop - (s.viewport.y + s.viewport.h), 1e-3, paper + ' equal clearance above and below the drawing');
    else near(s.viewport.y - s.frame.y, below - (s.viewTitle.y + s.viewTitle.h), 1e-3, paper + ' equal clearance above the drawing and below its title');
    assert.ok(s.viewport.y - s.frame.y >= 10 - 1e-6, paper + ' at least 10 mm from the frame');
    // The size designation stands in the bottom border's outer 5 mm, 7 mm
    // clear of the numerals sideways. The tool line and its mark stand in
    // the filing margin, reading from the bottom up, mark first, 2.5 mm
    // from the left trimmed edge, from 12 mm above the bottom one, and 2 mm
    // clear of every tick, trimming mark and the reference graduation.
    const bottomNumerals = s.gridInk.filter((n) => n.y > s.frame.y + s.frame.h);
    assert.equal(bottomNumerals.length, paper === 'A4' ? 0 : s.gridInk.filter((n) => n.y < s.frame.y).length, paper + ' numerals in the bottom border except on A4');
    const [sizeInk, toolInk, markInk] = s.footInk;
    assert.ok(sizeInk.y >= H - 5 - 0.2 && sizeInk.y + sizeInk.h <= H - 2.5 + 0.2, `${paper} size designation in the outer 5 mm, 2.5 mm from the trimmed edge`);
    near(sizeInk.x + sizeInk.w, s.frame.x + s.frame.w - 2 + 0.125, 1e-3, `${paper} size designation's ink ends 2 mm inside the frame's right edge`);
    for (const n of bottomNumerals) {
      const gap = Math.max(n.x - (sizeInk.x + sizeInk.w), sizeInk.x - (n.x + n.w));
      assert.ok(gap >= 7 - 1e-6, `${paper} size designation ${gap.toFixed(2)} mm clear of numeral ${n.text}`);
    }
    assert.equal(toolInk.upward, true, paper + ' tool line reads from the bottom up');
    for (const ink of [toolInk, markInk]) {
      assert.ok(ink.x >= 2.5 - 1e-3 && ink.x + ink.w <= 10 - 2, `${paper} ${ink.part} in the filing margin, 2.5 mm from the trimmed edge: ${ink.x.toFixed(2)}`);
      assert.ok(ink.y + ink.h <= H - 12 + 1e-3, `${paper} ${ink.part} 12 mm or more above the bottom trimmed edge`);
      for (const other of [...s.trimInk, s.graduationInk]) assert.ok(!intersects(pad(ink, 2 - 1e-6), other), `${paper} ${ink.part} 2 mm clear of the trimming marks and the graduation`);
    }
    near(markInk.y + markInk.h, H - 12, 0.05, paper + ' stamp starts 12 mm above the bottom trimmed edge');
    assert.ok(markInk.y >= toolInk.y + toolInk.h, paper + ' mark before the tool line, reading upwards');
    for (const ink of [sizeInk, toolInk, markInk]) {
      for (const tick of s.gridTicks) assert.ok(!intersects(pad(ink, 2 - 1e-6), tick), `${paper} ${ink.part} 2 mm or more from every grid tick`);
    }
    // Lettering keeps at least 0.3 mm of white from every ruled line and from
    // the block's outline, and a value stands at least 1.5 mm under its caption.
    for (const ink of s.blockInk) {
      for (const rule of s.blockRules) assert.ok(!intersects(pad(ink, 0.3), rule), `${paper} "${ink.text}" clear of a ruled line`);
      assert.ok(inside(pad(ink, 0.3), { x: s.block.x + 0.35, y: s.block.y + 0.35, w: s.block.w - 0.7, h: s.block.h - 0.7 }), `${paper} "${ink.text}" inside the block outline`);
    }
    // The revision table stands on the block, as wide, its bottom edge the
    // block's top edge, outlined at the block's 0.7 mm and ruled at 0.35 mm
    // on 9 mm rows; stacked, it is the header and the revision's row.
    const r = s.revisions;
    assert.ok(r, paper + ' revision table drawn');
    near(r.x, s.block.x, 1e-6, paper + ' revision table on the block\'s left edge');
    near(r.w, 180, 1e-6, paper + ' revision table 180 mm wide');
    near(r.y + r.h, s.block.y, 1e-6, paper + ' revision table shares the block\'s top edge');
    near(r.stroke, 0.7, 1e-9, paper + ' revision table outlined at 0.7 mm');
    near(r.h % 9, 0, 1e-6, paper + ' revision table on the 9 mm grid');
    if (s.arrangement !== 'band' || paper === 'A4') {
      near(r.h, 18, 1e-6, paper + ' stacked revision table is the header and one row');
      near(s.panel.y + s.panel.h, r.y, 1e-6, paper + ' panel stands on the revision table');
    }
    assert.ok(s.revisionsRules.every((l) => l.width === 0.35), paper + ' revision table ruled at 0.35 mm');
    const rows = s.revisionsRules.filter((l) => l.y1 === l.y2).map((l) => l.y1).sort((a, b) => a - b);
    assert.deepEqual(rows.map((y) => Math.round((y - r.y) * 1e6) / 1e6), Array.from({ length: r.h / 9 - 1 }, (_, i) => 9 * (i + 1)), paper + ' a rule every 9 mm row');
    assert.deepEqual(s.revisionsRules.filter((l) => l.x1 === l.x2).map((l) => Math.round((l.x1 - r.x) * 1e6) / 1e6), [15, 125, 155], paper + ' columns 15, 110, 30 and 25 mm');
    assert.deepEqual(s.revisionsInk.map((i) => i.text), ['Rev.', 'Description', 'Date', 'By', 'T1', '2026-01-31', 'Test'], paper + ' header, then the revision\'s values');
    for (const ink of s.revisionsInk) {
      assert.equal(ink.size, ink.baseline < r.y + 9 ? 1.8 : 2.5, `${paper} "${ink.text}" caption 1.8 mm, value 2.5 mm`);
      for (const rule of s.revisionsRules) assert.ok(!intersects(pad(ink, 0.3), rule), `${paper} "${ink.text}" clear of a revision table rule`);
      assert.ok(inside(pad(ink, 0.3), { x: r.x + 0.35, y: r.y + 0.35, w: r.w - 0.7, h: r.h - 0.7 }), `${paper} "${ink.text}" inside the revision table outline`);
    }
    // Newest at the bottom: the revision stands in the row on the block.
    assert.ok(s.revisionsInk.filter((i) => i.size === 2.5).every((i) => i.y > s.block.y - 9), paper + ' the revision in the row next to the block');
    for (const [caption, value] of [['Document type', 'CAMERA PLAN'], ['Date of issue', '2026-01-31'], ['Rev.', 'T1']]) {
      const c = s.blockInk.find((i) => i.text === caption), v = s.blockInk.find((i) => i.text === value);
      assert.ok(c && v && v.y - c.baseline >= 1.5, `${paper} ${value} 1.5 mm under its caption`);
    }
    assert.ok(!s.nonScaling, paper + ' no non-scaling strokes in the furniture');
    assert.equal(s.fontText, 0, paper + ' no text elements in the furniture');
    assert.ok(s.lettering.length > 20, paper + ' furniture lettered');
    for (const l of s.lettering) {
      assert.ok([1.8, 2.5, 3.5, 5].includes(l.h), `${paper} "${l.text}" at an ISO 3098 height`);
      near(l.w, l.h / 10, 1e-9, `${paper} "${l.text}" stroke a tenth of its height`);
      assert.deepEqual([l.tag, l.cap, l.join, l.fill, l.ink], ['path', 'round', 'round', 'none', '#000000'], `${paper} "${l.text}" stroked in sheet ink`);
    }
    assert.ok(!s.transparent, paper + ' no transparency in the furniture');
  }
  assert.ok(s.gridLabels.includes('24') && s.gridLabels.includes('R'), 'A0 grid runs to 24 and R');
  await checkViewTitle(page, 'uncropped');

  // The operator's own text keeps clear of the block's captions and rules:
  // a drawing number with an accented capital, descenders and brackets, and
  // titles whose Å stands under the caption's descenders. The block's
  // captions under its outline keep 0.7 mm of white below the line.
  await page.locator('#sheet-paper').selectOption('A1');
  const blockGlyphs = () => page.evaluate(() => [...document.querySelectorAll('#layer-titleblock [data-sheet="block"] [data-lettering]')]
    .map((n) => ({ text: n.getAttribute('aria-label'), h: +n.dataset.height, y: +n.dataset.y, ink: n.sheetInk })));
  const clearOfEach = (a, b) => a.ink.every((g) => b.ink.every((q) =>
    g.x - 0.3 >= q.x + q.w - 1e-9 || g.x + g.w + 0.3 <= q.x + 1e-9 || g.y - 0.3 >= q.y + q.h - 1e-9 || g.y + g.h + 0.3 <= q.y + 1e-9));
  for (const [number, production, venue] of [['Åg-(p)', 'BLÅ ÅÄÉ HALL', 'Ågypy venue'], ['ÅÄÖ 12', 'ÅÅÅ', 'Åsa'], ['EX-0042', 'BLÅ', 'Venue gjp']]) {
    await page.locator('#meta-drawing-number').fill(number);
    await page.locator('#meta-production').fill(production);
    await page.locator('#meta-venue').fill(venue);
    const glyphs = await blockGlyphs();
    s = await sheet(page);
    for (const ink of s.blockInk) {
      for (const rule of s.blockRules) assert.ok(!intersects(pad(ink, 0.3), rule), `"${ink.text}" clear of a ruled line`);
      assert.ok(inside(pad(ink, 0.3), { x: s.block.x + 0.35, y: s.block.y + 0.35, w: s.block.w - 0.7, h: s.block.h - 0.7 }), `"${ink.text}" inside the block outline`);
    }
    const at = (text) => glyphs.find((g) => g.text === text);
    const idCaption = at('Identification number'), id = at(number);
    assert.ok(id, 'drawing number lettered: ' + number);
    assert.ok(Math.min(...id.ink.map((g) => g.y)) >= idCaption.y + 0.3 - 1e-9, `drawing number ${number} 0.3 mm under its caption's baseline`);
    assert.ok([2.5, 3.5].includes(id.h), 'drawing number at 3.5 or 2.5 mm');
    const titleCaption = at('Title, Supplementary title'), title = at(production), supplementary = at(venue);
    assert.ok(clearOfEach(title, titleCaption), `title ${production} 0.3 mm clear of its caption's descenders`);
    assert.ok(clearOfEach(supplementary, title), `supplementary title ${venue} 0.3 mm clear of the title`);
  }
  assert.equal((await blockGlyphs()).find((g) => g.text === 'EX-0042').h, 3.5, 'a plain drawing number keeps 3.5 mm');
  const createdBy = s.blockInk.find((i) => i.text === 'Created by');
  assert.ok(createdBy.y - (s.block.y + 0.35) >= 0.7 - 1e-6, 'Created by 0.7 mm under the block outline: ' + (createdBy.y - s.block.y - 0.35).toFixed(2));
  await page.locator('#meta-drawing-number').fill('');
  await page.locator('#meta-production').fill('Synthetic arena');
  await page.locator('#meta-venue').fill('Synthetic venue');

  // The Thåst Works logo: the owner's exact paths, light-background colour.
  const digest = createHash('sha256').update(s.logoPaths.join('')).digest('hex');
  assert.equal(digest, LOGO_DIGEST, 'logo paths rendered byte for byte');
  assert.equal(s.logoFill, '#1A1A1A');
  logoChecks(s, 'A1');
  assert.ok(inside(s.logoBox, s.block), 'logo inside the title block');

  // On A4 at 1:5000 the scale bar's leftmost figure ("100") keeps clear of
  // the frame line's inner edge, and the panel's notes do too.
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
  // The view boundary is drawn on the cut, so it stands outside it, whole,
  // and over the cut plan.
  assert.ok(!clipped.includes('layer-viewframe'), 'the view boundary is not cut');
  assert.match(over, /data-sheet="area-clip"[\s\S]*<g id="layer-viewframe"/, 'the view boundary is painted over the cut plan');
  const overFrame = s.viewFrame;
  // The cut is the view, the free area less the view title's 16.5 mm at its
  // foot, so the plan never runs under its own title.
  const overTop = Math.min(s.panel.y, s.block.y, s.revisions.y);
  const view = s.arrangement === 'band'
    ? { x: s.frame.x + 10, y: s.frame.y + 10, w: s.frame.w - 20, h: overTop - 10 - (s.frame.y + 10) - 16.5 }
    : { x: s.frame.x + 10, y: s.frame.y + 10, w: s.block.x - 10 - (s.frame.x + 10), h: s.frame.h - 20 - 16.5 };
  for (const k of ['x', 'y', 'w', 'h']) near(cut[k], view[k], 1e-3, 'the cut is the view (' + k + ')');
  // At 1:200 the plan overflows A3 on all four sides, so the boundary is
  // the cut itself, closed, not the drawing's edge off the paper.
  for (const k of ['x', 'y', 'w', 'h']) near(overFrame[k], cut[k], 1e-3, 'the view boundary is the cut (' + k + ')');
  assert.ok(s.viewTitle.y + s.viewTitle.h <= overTop - 10 + 1e-3 && s.viewTitle.y >= view.y + view.h - 1e-3, 'an overflowing plan keeps its view title in the free area, under the cut');
  await page.locator('#sheet-ratio').selectOption('fit');
  assert.equal((await sheet(page)).ratio, '1000', 'A3 fit prints at 1:1000');
  assert.doesNotMatch(await download(page, 'action-export-svg'), /sheet-area-clip/, 'a sheet that fits is not cut');

  // Beside Print / PDF, the one line a print shop needs about the ink.
  assert.equal(await page.locator('#print-note').textContent(), 'RGB PDF: ask the print shop to print 0/0/0 as 100 % K.');
  assert.ok(await page.locator('#print-note').isVisible(), 'print note shown');
  // Exports and the print page at the A-format's true size.
  await page.locator('#sheet-paper').selectOption('A1');
  const svg = await download(page, 'action-export-svg');
  assert.match(svg, /<svg[^>]* width="841mm"/); assert.match(svg, /<svg[^>]* height="594mm"/);
  assert.match(svg, /viewBox="0 0 841 594"/);
  assert.match(svg, /aria-label="1:200 · REF\. SPAN"/, 'Scale field holds the ratio under its caption');
  // The view boundary and the view title travel with the file.
  assert.match(svg, /<g id="layer-viewframe"[^>]*>.*?data-sheet="view-frame"/s, 'the export carries the view boundary');
  assert.match(svg, /data-sheet="view-title"/, 'the export carries the view title');
  assert.equal((svg.match(/aria-label="1:200 · REF\. SPAN"/g) || []).length, 2, 'the Scale value in the block and in the view title');
  assert.match(svg, /clip-path="url\(#drawing-clip\)"/, 'coverage clipped to the drawing');
  assert.match(svg, /^<svg[^>]*><!-- Sheet lettering: Hershey Simplex Roman, after Dr\. A\. V\. Hershey, U\. S\. National Bureau of Standards \(NBS\); data format by James Hurt, Cognition, Inc\. -->/, 'the file credits the lettering');
  const furnitureText = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    return ['layer-sheet', 'layer-scalebar', 'layer-titleblock'].map((id) => doc.getElementById(id).querySelectorAll('text').length);
  }, svg);
  assert.deepEqual(furnitureText, [0, 0, 0], 'no text elements in the exported furniture');
  await page.locator('#sheet-paper').selectOption('A3');
  const pngBytes = await download(page, 'action-export-png', null);
  const png = pngInfo(pngBytes);
  assert.deepEqual([png.width, png.height], [4961, 3508], 'PNG at 300 ppi of A3');
  assert.deepEqual(png.phys, [11811, 11811, 1], 'PNG records 300 ppi');
  // The PNG carries the view boundary: just outside the drawing's edge,
  // where only the boundary's outer half can be, the pixels are inked.
  const a3 = await sheet(page);
  const edgeInk = await page.evaluate(async ({ b64, points }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return points.map(([x, y]) => Math.max(...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)));
  }, { b64: pngBytes.toString('base64'), points: [
    [a3.viewFrame.x - 0.06, a3.viewFrame.y + a3.viewFrame.h / 2], [a3.viewFrame.x + a3.viewFrame.w / 2, a3.viewFrame.y - 0.06],
    [a3.viewFrame.x + a3.viewFrame.w + 0.06, a3.viewFrame.y + a3.viewFrame.h / 2], [a3.viewFrame.x + a3.viewFrame.w / 2, a3.viewFrame.y + a3.viewFrame.h + 0.06]
  ].map(([x, y]) => [x * png.width / 420, y * png.height / 297]) });
  assert.ok(edgeInk.every((v) => v < 160), 'the PNG carries the view boundary on all four edges: ' + edgeInk.join(','));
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
  assert.deepEqual(await page.evaluate(() => ['view-frame', 'view-title'].map((k) => document.querySelectorAll(`#print-sheet [data-sheet="${k}"]`).length)), [1, 1],
    'the print sheet carries the view boundary and the view title');
  for (const [id, own, count] of refs) assert.ok(own && count === 1, 'print reference ' + id + ' resolves inside the print copy only');
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(boxes.length, 1, 'one page');
  near(boxes[0][0], 841 / 25.4 * 72, 0.5, 'PDF page width A1'); near(boxes[0][1], 594 / 25.4 * 72, 0.5, 'PDF page height A1');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));

  // The view boundary and the view title are laid out the same on every
  // render.
  const furnitureNow = () => page.evaluate(() => ['layer-titleblock', 'layer-viewframe'].map((id) => document.getElementById(id).innerHTML));
  const once = await furnitureNow();
  await page.locator('#meta-date').evaluate((n) => n.dispatchEvent(new Event('input')));
  assert.deepEqual(await furnitureNow(), once, 'the title block and the view boundary render byte for byte the same twice');

  // Many cameras on one mount: the key wraps the numbers onto further lines
  // of its row and never cuts one short.
  const crowd = Array.from({ length: 40 }, (_, i) => cam('m' + i, String(i + 1), 'tripodHeavy', 300 + (i % 10) * 180, 300 + Math.floor(i / 10) * 250, 90));
  await load(page, project({ background, cameras: [...crowd, ...cameras.slice(1).map((c, i) => ({ ...c, number: String(41 + i) }))] }));
  const keyText = await page.locator('#layer-titleblock [data-sheet="key"]').evaluate((n) => [...n.querySelectorAll('[data-lettering]')].map((t) => t.getAttribute('aria-label')));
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
  for (const paper of Object.keys(ISO_216)) {
    await page.locator('#sheet-paper').selectOption(paper);
    logoChecks(await sheet(page), paper + ' client logo', true);
  }
  s = await sheet(page);
  assert.equal(await page.locator('#layer-titleblock [data-sheet="client-logo"]').count(), 1);
  assert.match(await lettered(page, '#layer-titleblock'), /Responsible dept\./);
  assert.doesNotMatch(await lettered(page, '#layer-titleblock'), /Legal owner/, 'no caption over the logo cell beside a client logo');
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
  const lettering = (page) => page.evaluate(() => [...document.querySelectorAll('#layer-titleblock [data-lettering], #layer-scalebar [data-lettering]')]
    .map((n) => [n.getAttribute('aria-label'), n.dataset.height, n.getAttribute('d')]));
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
  assert.match(await lettered(draft, '#layer-titleblock'), /DRAFT \/ NOT TO SCALE/);
  // Without a base drawing the view title names a position study, and on
  // A4 it stays at 3.5 mm or larger, never cut.
  assert.deepEqual([s.viewName.text, s.viewScale.text], ['POSITION STUDY · NO BASE DRAWING', 'DRAFT / NOT TO SCALE'], 'A4 view title of a position study');
  assert.ok(s.viewName.h >= 3.5, 'A4 position study title at 3.5 mm or larger: ' + s.viewName.h);
  assert.ok(![s.viewName.text, s.viewScale.text].some((t) => t.includes('\u2026')), 'A4 view title never cut');
  assert.ok(s.viewFrame && inside(s.viewTitle, s.frame), 'a position study has its boundary and title too');
  await draft.context().close();


  // ---- The base drawing crop, one title block and the pictogram key ----
  // An invented venue drawn the way a supplier's plan arrives: a white
  // margin, an outer frame at 8 px, an inner frame at 30 px and a grey
  // "title block" band at y 650 to 700 inside it.
  const registry = JSON.parse(await readFile(new URL('../assets/rig-pictograms-03.json', import.meta.url), 'utf8'));
  const hall = await open();
  const plan = { width: 1200, height: 800 };
  const CROP = { x: 31, y: 31, width: 1138, height: 618 };
  // The editor finds a closed frame on a raster and crops to it when the
  // project has no crop of its own (test-auto-frame.mjs). The older-project
  // and crop-mode checks below are about a project without any crop, so
  // they use the same sheet with both frames broken by a 40 px gap in every
  // edge, which no frame detection may close.
  const drawHall = (open) => hall.evaluate(({ width, height, open }) => {
    const c = document.createElement('canvas'); c.width = width; c.height = height;
    const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height);
    g.fillStyle = '#000000';
    for (const at of [8, 30]) {
      g.fillRect(at, at, width - 2 * at, 1); g.fillRect(at, height - at - 1, width - 2 * at, 1);
      g.fillRect(at, at, 1, height - 2 * at); g.fillRect(width - at - 1, at, 1, height - 2 * at);
    }
    if (open) {
      g.fillStyle = '#ffffff';
      g.fillRect(width / 2 - 20, 0, 40, height); g.fillRect(0, height / 2 - 20, width, 40);
    }
    g.fillStyle = '#c0c0c0'; g.fillRect(31, 650, width - 62, 50);
    return c.toDataURL('image/png');
  }, { ...plan, open });
  const hallRaster = await drawHall(false), hallOpenRaster = await drawHall(true);
  const hallCameras = [
    { ...cam('h1', '1', 'handheld', 300, 300, 0), rf: true },
    cam('h2', '2', 'tripodHeavy', 600, 300, 0),
    cam('h3', '3', 'jib', 850, 400, 0),
    { ...cam('h4', '4', 'special', 500, 500, 0), grip: { system: 'motor-gimbal' } }
  ];
  const hallProject = (extra = {}) => ({
    format: 'camera-plan/6', meta: { production: 'Example Event', venue: 'Example Arena Hall', date: '2026-02-14', revision: 'R7', author: 'Test' },
    content: plan, pxPerMetre: 10, calibrated: true,
    scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: 10 },
    sheet: { paper: 'A1', ratio: 'fit' }, background: { href: hallRaster, ...plan }, cameras: hallCameras, dimensions: [], nextNumber: 5, ...extra
  });
  // Opens exact bytes and waits for this file, not the one before it.
  let opened = 0;
  const loadText = async (page, text) => {
    const name = `hall-${(opened += 1)}.json`;
    await page.locator('#file-project').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.waitForFunction((n) => document.getElementById('hint').textContent === 'Opened ' + n, name);
  };
  const save = (page) => download(page, 'action-save-project');
  const rectOf = (page, selector) => page.locator(selector).evaluate((n) => ['x', 'y', 'width', 'height'].map((a) => +n.getAttribute(a)));
  const asArray = (r) => [r.x, r.y, r.width, r.height];
  // The panel, its fields and the viewport, in millimetres on the sheet.
  const assembly = (page) => page.evaluate(() => {
    const m = document.getElementById('layer-sheet').transform.baseVal.consolidate().matrix;
    const attr = (n) => ({ x: +n.getAttribute('x'), y: +n.getAttribute('y'), w: +n.getAttribute('width'), h: +n.getAttribute('height') });
    const box = (n) => { if (!n) return null; const b = n.getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    const v = attr(document.getElementById('paper-rect'));
    const texts = (sel) => [...document.querySelectorAll(sel + ' [data-lettering]')].map((n) => n.getAttribute('aria-label'));
    const scaleTexts = [...document.querySelectorAll('#layer-scalebar [data-sheet="scale"] [data-lettering]')];
    return {
      ratio: document.getElementById('layer-sheet').dataset.ratio,
      arrangement: document.getElementById('layer-sheet').dataset.arrangement,
      titlePlace: document.getElementById('layer-sheet').dataset.viewTitle,
      lineY: +document.querySelector('#layer-titleblock [data-sheet="view-bubble"]').getAttribute('cy'),
      viewport: { x: (v.x - m.e) / m.a, y: (v.y - m.f) / m.d, w: v.w / m.a, h: v.h / m.d },
      frame: attr(document.querySelector('#layer-sheet [data-sheet="frame"]')),
      block: box(document.querySelector('#layer-titleblock [data-sheet="block"]')),
      panel: attr(document.querySelector('#layer-titleblock [data-sheet="panel-outline"]')),
      content: +document.querySelector('#layer-titleblock [data-sheet="panel-outline"]').dataset.contentHeight,
      outline: +document.querySelector('#layer-titleblock [data-sheet="panel-outline"]').getAttribute('stroke-width'),
      key: box(document.querySelector('#layer-titleblock [data-sheet="key"]')),
      scale: box(document.querySelector('#layer-scalebar [data-sheet="scale"]')),
      scaleBaseline: scaleTexts.length ? +scaleTexts.at(-1).dataset.y : null,
      graduation: [...document.querySelectorAll('#layer-sheet [data-sheet="graduation"] line')].flatMap((n) => [+n.getAttribute('x1'), +n.getAttribute('x2')]),
      notes: texts('#layer-titleblock [data-sheet="notes"]'),
      client: texts('#layer-titleblock [data-sheet="client"]'),
      base: texts('#layer-titleblock [data-sheet="base-drawing"]'),
      block_: texts('#layer-titleblock [data-sheet="block"]'),
      revisions: texts('#layer-titleblock [data-sheet="revisions"]'),
      revisionsBox: attr(document.querySelector('#layer-titleblock [data-sheet="revisions-outline"]')),
      key_: texts('#layer-titleblock [data-sheet="key"]')
    };
  });

  // An older save, without underlay, client or notes, round-trips byte for byte.
  await loadText(hall, JSON.stringify(hallProject({ background: { href: hallOpenRaster, ...plan } })));
  const first = await save(hall);
  const firstProject = JSON.parse(first);
  assert.ok(!('underlay' in firstProject) && !('client' in firstProject.meta) && !('notes' in firstProject.meta) && !('drawingNumber' in firstProject.meta), 'nothing new written into an older project');
  await loadText(hall, first);
  assert.equal(await save(hall), first, 'older save round-trips byte for byte');
  // The same, against a file written by hand in the project format's key
  // order, so the test does not only compare the app with itself.
  const handText = JSON.stringify({
    format: 'camera-plan/6',
    meta: { production: 'Example Event', venue: 'Example Arena Hall', date: '2026-02-14', revision: 'R7', author: 'Test' },
    sheet: { paper: 'A1', ratio: 'fit' }, content: plan, pxPerMetre: 10, calibrated: true,
    scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: 10 },
    previs: firstProject.previs, plotRatio: null, background: { href: hallOpenRaster, ...plan }, vector: null, logo: null,
    cameras: firstProject.cameras, dimensions: [], nextNumber: 5
  }, null, 2);
  await loadText(hall, handText);
  assert.equal(await save(hall), handText, 'a hand-written older project saves byte for byte');
  assert.equal(await hall.locator('#underlay-controls').isVisible(), true, 'crop controls shown with a base drawing');
  assert.equal(await hall.locator('#action-clear-crop').isDisabled(), true, 'Clear crop disabled without a crop');
  assert.equal(await hall.locator('#readout-crop').textContent(), '');

  // Without data the panel has only the numbered standing notes.
  let a = await assembly(hall);
  assert.deepEqual(a.notes, ['Notes', '1. CAMERA PLACEMENT AND POSE REQUIRE REVIEW', '2. GLYPHS SCHEMATIC · FOOTPRINTS NOMINAL']);
  assert.deepEqual([a.client, a.base], [[], []], 'Client and Base drawing omitted without data');
  assert.ok(!a.block_.includes('Legal owner'), 'no caption over the logo cell');
  // Grip systems with their own pictogram are keyed apart from their mount.
  const icons = await hall.evaluate((registry) => [...document.querySelectorAll('#layer-titleblock [data-sheet="key"] svg[data-mount-icon]')].map((n) => {
    const spec = registry[n.dataset.mountIcon];
    const reference = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (spec) reference.innerHTML = spec.svg;
    return { id: n.dataset.mountIcon, known: Boolean(spec), viewBox: n.getAttribute('viewBox'), width: n.getAttribute('width'), height: n.getAttribute('height'),
      fill: n.getAttribute('fill'), color: n.getAttribute('color'), same: Boolean(spec) && n.innerHTML === reference.innerHTML };
  }), registry);
  assert.deepEqual(icons.map((i) => i.id), ['tripodHeavy', 'jib', 'handheld', 'gimbal', 'rf'], 'one pictogram per key row, in registry order');
  for (const i of icons) {
    assert.ok(i.known && i.same, i.id + ' drawn with the registry\'s main drawing unchanged, never the compact variant');
    assert.deepEqual([i.viewBox, i.width, i.height, i.fill, i.color], ['0 0 64 48', '8', '6', '#000000', '#000000'], i.id + ' 8 by 6 mm in sheet ink');
  }
  assert.ok(a.key_.includes('Motorised gimbal'), 'a separate Motorised gimbal row');
  // An RF position keeps its mount's row and is listed again in one RF row,
  // under the registry's label, with the RF pictogram.
  const rfAt = a.key_.indexOf('RF');
  assert.ok(rfAt >= 0 && a.key_[rfAt - 1] === '1', 'one RF row lists camera 1: ' + a.key_.join(' | '));
  assert.ok(a.key_.filter((t) => t === '1').length === 2, 'camera 1 also in its Handheld row');
  assert.equal(await hall.locator('#layer-titleblock [data-sheet="key"] svg[data-glyph]').count(), 0, 'no plan glyphs in the key');

  // Crop mode: the mouse and the keyboard give whole units; Esc cancels.
  const cropReadout = async () => (await hall.locator('#readout-crop').textContent()).match(/^Crop x (\d+), y (\d+) · (\d+) × (\d+) px$/)?.slice(1).map(Number);
  await hall.locator('#action-crop-plan').click();
  assert.equal(await hall.locator('#action-crop-plan').textContent(), 'Finish crop');
  assert.equal(await hall.locator('#hint').textContent(), 'Drag the corners or edges to the drawing area. Enter to finish, Esc to cancel.');
  assert.deepEqual(await rectOf(hall, '#underlay-clip-rect'), [0, 0, 1200, 800], 'the whole drawing shows while cropping');
  const frameShown = () => hall.locator('#layer-viewframe').evaluate((n) => getComputedStyle(n).display !== 'none');
  assert.equal(await frameShown(), false, 'the view boundary is hidden while the crop is edited');
  const centre = async (selector) => { const b = await hall.locator(selector).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  let [hx, hy] = await centre('[data-crop-handle="nw"]');
  await hall.mouse.move(hx, hy); await hall.mouse.down(); await hall.mouse.move(hx + 37.3, hy + 21.7, { steps: 6 }); await hall.mouse.up();
  const dragged = await cropReadout();
  assert.ok(dragged && dragged.every(Number.isInteger) && dragged[0] > 0 && dragged[1] > 0 && dragged[0] + dragged[2] === 1200 && dragged[1] + dragged[3] === 800, 'corner drag gives whole units: ' + dragged);
  await hall.locator('[data-crop-handle="se"]').focus();
  await hall.keyboard.press('Shift+ArrowLeft'); await hall.keyboard.press('ArrowUp');
  assert.deepEqual(await cropReadout(), [dragged[0], dragged[1], dragged[2] - 10, dragged[3] - 1], 'arrows nudge the focused handle by 10 and 1');
  await hall.keyboard.press('Escape');
  assert.equal(await hall.locator('#action-crop-plan').textContent(), 'Crop plan');
  assert.equal(await frameShown(), true, 'the view boundary is back after the crop is left');
  assert.equal(await hall.locator('#readout-crop').textContent(), '', 'Esc leaves no crop');
  assert.equal(await save(hall), first, 'a cancelled crop changes nothing');

  // A new rectangle drawn outside the current one, finished with Enter.
  await hall.locator('#action-crop-plan').click();
  [hx, hy] = await centre('[data-crop-handle="nw"]');
  await hall.mouse.move(hx, hy); await hall.mouse.down(); await hall.mouse.move(hx + 80, hy + 80, { steps: 4 }); await hall.mouse.up();
  await hall.mouse.move(hx + 20, hy + 20); await hall.mouse.down(); await hall.mouse.move(hx + 200, hy + 140, { steps: 6 }); await hall.mouse.up();
  const drawn = await cropReadout();
  assert.ok(drawn.every(Number.isInteger) && drawn[2] < 1200 && drawn[3] < 800, 'a drag outside the rectangle draws a new one: ' + drawn);
  await hall.keyboard.press('Enter');
  let saved = JSON.parse(await save(hall));
  assert.deepEqual(asArray(saved.underlay.crop), drawn, 'the finished crop is saved in whole units');
  assert.equal(await hall.locator('#action-clear-crop').isDisabled(), false);
  // An export taken in crop mode finishes the crop and carries no editor-only node.
  await hall.locator('#action-crop-plan').click();
  const midCrop = await download(hall, 'action-export-svg');
  assert.doesNotMatch(midCrop, /data-editor-only|data-crop/, 'no crop-mode node in the export');
  assert.equal(await hall.locator('#action-crop-plan').textContent(), 'Crop plan', 'an export finishes crop mode');
  // Clearing the crop restores the project's bytes from before it.
  await hall.locator('#action-clear-crop').click();
  assert.equal(await save(hall), first, 'set then cleared crop round-trips to the original bytes');

  // With an underlay and the new meta keys, the file round-trips too, the
  // underlay's own key order included.
  const rich = {};
  for (const [k, v] of Object.entries(firstProject)) {
    rich[k] = k === 'meta' ? { ...v, revision: 'R7 · example description', client: 'CLIENT A / CLIENT B', notes: 'FIRST NOTE\nSECOND NOTE' } : v;
    if (k === 'vector') rich.underlay = { reference: 'ORIGINATOR · DWG NO. · DATE', crop: { ...CROP } };
  }
  const richText = JSON.stringify(rich, null, 2);
  await loadText(hall, richText);
  assert.equal(await save(hall), richText, 'underlay, client and notes round-trip byte for byte');
  assert.equal(await hall.locator('#underlay-reference').inputValue(), 'ORIGINATOR · DWG NO. · DATE');
  assert.equal(await hall.locator('#readout-crop').textContent(), 'Crop x 31, y 31 · 1138 × 618 px');

  // The crop cuts the raster, the paper and the coverage, never a position.
  assert.deepEqual(await rectOf(hall, '#drawing-clip-rect'), asArray(CROP), 'coverage clipped at the crop');
  assert.deepEqual(await rectOf(hall, '#underlay-clip rect'), asArray(CROP), 'base drawing clipped at the crop');
  assert.equal(await hall.locator('#layer-symbols').getAttribute('clip-path'), null, 'positions are never cut');
  assert.equal(await hall.locator('#layer-badges').getAttribute('clip-path'), null, 'badges are never cut');

  // A label never floats outside the viewport: positions at the crop's left
  // and right edges, each crowded on its inner side, have their labels on
  // the inner side all the same, on screen and in the exported sheet.
  // A crop well inside the drawing, so the outer side of an edge position
  // is still drawing, not paper's edge.
  const EDGE_CROP = { x: 300, y: 200, width: 600, height: 400 };
  const edgeCameras = [cam('e1', '1', 'tripodHeavy', 320, 350, 0), cam('e2', '2', 'tripodHeavy', 375, 350, 0),
    { ...cam('e3', '3', 'tripodHeavy', 880, 450, 0), label: 'Long edge label' }, cam('e4', '4', 'tripodHeavy', 825, 450, 0),
    cam('e5', '5', 'tripodHeavy', 600, 215, 0), cam('e6', '6', 'tripodHeavy', 600, 585, 0)];
  await loadText(hall, JSON.stringify(hallProject({ cameras: edgeCameras, underlay: { crop: { ...EDGE_CROP } }, nextNumber: 7 })));
  const labelBoxes = (root) => [...root.querySelectorAll('#layer-badges g[data-id] > rect')].map((n) => ({ x: +n.getAttribute('x'), y: +n.getAttribute('y'), w: +n.getAttribute('width'), h: +n.getAttribute('height') }));
  const screenLabels = await hall.evaluate((src) => (new Function('return ' + src))()(document), labelBoxes.toString());
  assert.equal(screenLabels.length, 12, 'two frames per label');
  const cropBox = { x: EDGE_CROP.x, y: EDGE_CROP.y, w: EDGE_CROP.width, h: EDGE_CROP.height };
  for (const r of screenLabels) assert.ok(inside(r, cropBox), 'label inside the crop on screen: ' + JSON.stringify(r));
  const edgeSvg = await download(hall, 'action-export-svg');
  const sheetLabels = await hall.evaluate(([text, src]) => (new Function('return ' + src))()(new DOMParser().parseFromString(text, 'image/svg+xml')), [edgeSvg, labelBoxes.toString()]);
  assert.deepEqual(sheetLabels, screenLabels, 'the sheet carries the same labels');
  await loadText(hall, richText);

  // Fields, numbered notes and the Rev. split. The revision's description
  // stands in the revision table and is not repeated as a note.
  a = await assembly(hall);
  assert.deepEqual(a.notes, ['Notes', '1. CAMERA PLACEMENT AND POSE REQUIRE REVIEW', '2. GLYPHS SCHEMATIC · FOOTPRINTS NOMINAL',
    '3. FIRST NOTE', '4. SECOND NOTE'], 'notes numbered and verbatim, without the revision');
  assert.deepEqual(a.revisions, ['Rev.', 'Description', 'Date', 'By', 'R7', 'example description', '2026-02-14', 'Test'],
    'the revision table splits the revision at " · " into Rev. and Description, with the date of issue and the author');
  assert.deepEqual(a.client, ['Client', 'CLIENT A / CLIENT B']);
  assert.deepEqual(a.base, ['Base drawing', 'ORIGINATOR · DWG NO. · DATE']);
  const rev = a.block_.indexOf('Rev.');
  assert.equal(a.block_[rev + 1], 'R7', 'the Rev. cell holds the code before " · "');
  // The Identification number cell is empty without a drawing number and
  // holds it when one is given; Approved by stays empty for a signature.
  const after = (labels, caption) => labels[labels.indexOf(caption) + 1];
  assert.equal(after(a.block_, 'Identification number'), 'Rev.', 'Identification number empty without a drawing number');
  assert.equal(after(a.block_, 'Approved by'), 'Document type', 'Approved by left empty');
  await hall.locator('#meta-drawing-number').fill('EX-0042');
  a = await assembly(hall);
  assert.equal(after(a.block_, 'Identification number'), 'EX-0042', 'the drawing number fills the Identification number cell');
  assert.equal(after(a.block_, 'Approved by'), 'Document type', 'Approved by still empty');
  const numbered = await save(hall);
  assert.equal(JSON.parse(numbered).meta.drawingNumber, 'EX-0042', 'the drawing number is saved');
  await loadText(hall, numbered);
  assert.equal(await hall.locator('#meta-drawing-number').inputValue(), 'EX-0042', 'the drawing number is loaded');
  assert.equal(await save(hall), numbered, 'a drawing number round-trips byte for byte');
  await loadText(hall, richText);
  a = await assembly(hall);

  // A1: the viewport centred in the free area, the panel joined to the
  // block, the scale bar outboard, the graduation on the grid band.
  // The ruled panel starts at the key; a scale bar at its head adds its
  // 12 mm and the 5 mm above the key.
  // The view: the free area, less the view title's 16.5 mm at its foot
  // unless the title stands beside the band.
  const freeArea = (a) => {
    const top = Math.min(a.block.y, a.panel.y) - 10 - (a.titlePlace === 'beside-band' ? 0 : 16.5);
    return { x: a.frame.x + 10, y: a.frame.y + 10, r: a.frame.x + a.frame.w - 10, b: top };
  };
  const STANDARD = [20, 50, 100, 200, 500, 1000, 2000, 5000];
  for (const paper of ['A1', 'A3']) {
    await hall.locator('#sheet-paper').selectOption(paper);
    a = await assembly(hall);
    const f = freeArea(a), v = a.viewport;
    near(v.x - f.x, f.r - (v.x + v.w), 0.01, paper + ' viewport centred left and right');
    near(v.y - f.y, f.b - (v.y + v.h), 0.01, paper + ' viewport centred top and bottom');
    near(v.w / CROP.width, 1000 / (Number(a.ratio) * 10), 1e-9, paper + ' viewport is the crop at the ratio');
    const fits = STANDARD.find((r) => CROP.width / 10 * 1000 / r <= f.r - f.x && CROP.height / 10 * 1000 / r <= f.b - f.y);
    assert.equal(a.ratio, String(fits), paper + ' ratio chosen from the crop');
    near(a.panel.x + a.panel.w, a.block.x, 1e-6, paper + ' panel abuts the block');
    near(a.panel.y + a.panel.h, a.frame.y + a.frame.h, 1e-6, paper + ' panel stands on the frame');
    assert.equal(a.outline, 0.7, paper + ' panel outline at the frame weight');
    assert.ok(a.graduation.every((x) => x >= 10 - 1e-9 && x <= 15 + 1e-9) && a.graduation.includes(15), paper + ' graduation at x 10 to 15');
    assert.ok(a.scale.y >= a.lineY - 6.5 - 0.15 && a.scale.y + a.scale.h <= a.lineY + 6 + 1e-3, paper + ' scale bar on the view title line');
    if (a.titlePlace === 'beside-band') assert.ok(a.scale.x + a.scale.w <= a.panel.x - 10 + 1e-6, paper + ' scale bar 10 mm clear of the panel');
    near(a.key.y, a.panel.y, 1e-6, paper + ' the key heads the panel');
  }
  await checkViewTitle(hall, 'cropped');
  await hall.locator('#sheet-paper').selectOption('A3');

  // The exported PNG: outside the crop the sheet is paper white, the
  // supplier's frame lines and title band included; without a crop the band
  // keeps its exact grey, with no coverage tint. The inner frame line lies
  // directly beside the crop, under the view boundary's outer half, so the
  // outer one at 8 px stands for both.
  const samplePng = async (page, points) => {
    const svgText = await download(page, 'action-export-svg');
    const [, sv, , , , dx, dy] = svgText.match(/id="viewport"[^>]*transform="matrix\(([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\)"/).map(Number);
    const bytes = await download(page, 'action-export-png', null);
    const { width } = pngInfo(bytes), k = width / 420;
    return page.evaluate(async ({ b64, points }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return points.map(([x, y]) => '#' + [...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, '0')).join(''));
    }, { b64: bytes.toString('base64'), points: points.map(([x, y]) => [(dx + x * sv) * k, (dy + y * sv) * k]) });
  };
  const outside = [[600, 675], [1140, 690], [8.5, 400], [600, 8.5], [15, 400]];
  assert.deepEqual(await samplePng(hall, outside), outside.map(() => '#ffffff'), 'outside the crop the sheet is paper white');
  await loadText(hall, first);
  await hall.locator('#sheet-paper').selectOption('A3');
  assert.deepEqual(await samplePng(hall, [[1140, 690], [100, 660]]), ['#c0c0c0', '#c0c0c0'], 'without a crop the band keeps its exact grey');

  // A saved crop that does not fit the plan is not applied, is said so, and
  // is saved back unchanged.
  // A project file with an underlay in its place after `vector`.
  const withUnderlay = (underlay, base = firstProject) => {
    const out = {};
    for (const [k, v] of Object.entries(base)) {
      out[k] = v;
      if (k === 'vector') out.underlay = underlay;
    }
    return JSON.stringify(out, null, 2);
  };
  const outOfPlan = withUnderlay({ crop: { x: 1100, y: 0, width: 200, height: 100 } });
  await loadText(hall, outOfPlan);
  assert.equal(await hall.locator('#readout-crop').textContent(), 'Saved crop lies outside the plan and is not applied.');
  assert.deepEqual(await rectOf(hall, '#underlay-clip-rect'), [0, 0, 1200, 800], 'an invalid crop cuts nothing');
  assert.equal(await save(hall), outOfPlan, 'an invalid crop is saved back byte for byte');
  // An underlay that is not an object drives nothing and is written back.
  for (const odd of [[], 'text', null]) {
    const text = withUnderlay(odd);
    await loadText(hall, text);
    assert.equal(await hall.locator('#readout-crop').textContent(), '', 'a non-object underlay cuts nothing: ' + JSON.stringify(odd));
    assert.equal(await save(hall), text, 'a non-object underlay round-trips: ' + JSON.stringify(odd));
  }
  // Line breaks a field cannot show are kept until the field is edited.
  const breaks = JSON.parse(first);
  breaks.meta = { ...breaks.meta, client: 'CLIENT A\nCLIENT B', notes: 'FIRST NOTE\r\nSECOND NOTE' };
  const breaksText = JSON.stringify(breaks, null, 2);
  await loadText(hall, breaksText);
  assert.equal(await save(hall), breaksText, 'CRLF notes and a client with a line break round-trip byte for byte');

  // A file without a base drawing, opened over one, keeps that drawing's
  // crop: a crop measured on another drawing would cut the wrong part.
  await loadText(hall, withUnderlay({ crop: { ...CROP } }));
  const planless = JSON.parse(withUnderlay({ crop: { x: 0, y: 0, width: 500, height: 400 }, reference: 'OTHER DRAWING' }));
  planless.background = null;
  await loadText(hall, JSON.stringify(planless, null, 2));
  assert.equal(await hall.locator('#readout-crop').textContent(), 'Crop x 31, y 31 · 1138 × 618 px', 'the loaded drawing keeps its crop');
  assert.deepEqual(JSON.parse(await save(hall)).underlay, { crop: { ...CROP } }, 'the plan-less file brings no underlay');

  // Crop mode drops the camera selection, so Backspace deletes nothing; a
  // dialog keeps its own Esc; finishing on the whole drawing writes nothing.
  await loadText(hall, first);
  const positions = () => hall.locator('#layer-badges title').count();
  const placed = await positions();
  await hall.locator('#camera-rows tr').first().click();
  await hall.locator('#action-crop-plan').click();
  await hall.locator('#layer-crop').evaluate(() => document.activeElement.blur());
  await hall.keyboard.press('Backspace');
  await hall.keyboard.press('Delete');
  assert.equal(await positions(), placed, 'no position deleted while cropping');
  await hall.evaluate(() => document.getElementById('owner-dialog').showModal());
  await hall.keyboard.press('Escape');
  // The browser closes a modal dialog on Esc through its close watcher and
  // hands the focus back afterwards, not within the key press, so the test
  // waits for both before pressing the next key.
  await hall.waitForFunction(() => !document.getElementById('owner-dialog').open && !document.activeElement?.closest('dialog'), null, { timeout: 5000 })
    .catch(() => assert.fail('Esc closes the dialog and returns the focus'));
  assert.equal(await hall.locator('#action-crop-plan').textContent(), 'Finish crop', 'Esc in a dialog leaves crop mode on');
  assert.equal(await hall.locator('#action-crop-plan').getAttribute('title'), null, 'no Crop plan tooltip while cropping');
  await hall.keyboard.press('Enter');
  assert.equal(await hall.locator('#action-crop-plan').textContent(), 'Crop plan');
  assert.ok(await hall.locator('#action-crop-plan').getAttribute('title'), 'tooltip restored after cropping');
  assert.equal(await save(hall), first, 'finishing on the whole drawing writes no crop');

  // A long sheet note keeps 2.5 mm lettering, is never cut, and wraps under
  // a hanging indent; the notes field grows by a line pitch per line.
  const longNote = Array.from({ length: 20 }, (_, i) => 'EXAMPLE' + String(i).padStart(2, '0')).join(' ') + '.';
  assert.equal(longNote.length, 200);
  const notesLines = () => hall.evaluate(() => [...document.querySelectorAll('#layer-titleblock [data-sheet="notes"] [data-lettering]')].map((n) => ({
    text: n.getAttribute('aria-label'), x: +n.dataset.x, y: +n.dataset.y, size: n.dataset.height })));
  const panelHeight = async () => (await assembly(hall)).content;
  const shortPanel = await panelHeight();
  await hall.locator('#meta-notes').fill(longNote);
  const lines = (await notesLines()).slice(1);
  const own = lines.slice(2);
  assert.ok(own.length > 1, 'the long note wraps');
  assert.equal(own.map((l) => l.text).join(' '), '3. ' + longNote, 'the note is printed whole and verbatim');
  assert.ok(lines.every((l) => l.size === lines[0].size && !l.text.includes('…')), 'one lettering height, nothing cut');
  assert.ok(own.slice(1).every((l) => l.x > own[0].x && Math.abs(l.x - own[1].x) < 1e-9), 'continuation lines share a hanging indent');
  assert.ok(lines.every((l, i) => !i || Math.abs(l.y - lines[i - 1].y - 4) < 1e-9), 'every line 4 mm below the last');
  const expected = (n) => Math.max(9, Math.ceil((7.3 + 4 * (n - 1) + 1.7) / 4.5 - 1e-9) * 4.5);
  near(await panelHeight() - shortPanel, expected(lines.length) - expected(2), 1e-6, 'the notes field grows with its lines');
  const grown = await assembly(hall);
  near(grown.panel.h, Math.max(45 + 18, Math.ceil(grown.content / 9 - 1e-9) * 9), 1e-6, 'the band grows by whole rows to hold the panel');
  // The revision table fills the block's column to the band's top: the
  // header, empty 9 mm rows, and the revision in the row on the block.
  near(grown.revisionsBox.h, grown.panel.h - 45, 1e-6, 'the revision table runs from the band\'s top to the block');
  assert.deepEqual(grown.revisions, ['Rev.', 'Description', 'Date', 'By', 'R7', '2026-02-14', 'Test'], 'the empty rows carry no lettering');
  assert.doesNotMatch(await hall.locator('#readout-plot').textContent(), /Notes does not fit/);
  await hall.locator('#meta-notes').fill('');

  // A long description, date and author wrap in their columns at 2.5 mm,
  // whole and verbatim, never cut, and the revision's row grows by whole
  // rows; the band grows with it where the table needs more than the panel.
  const longDescription = Array.from({ length: 12 }, (_, i) => 'CHANGE' + String(i).padStart(2, '0')).join(' / ');
  const longAuthor = 'EXAMPLE DRAWING OFFICE';
  await hall.locator('#meta-revision').fill('R8 · ' + longDescription);
  await hall.locator('#meta-author').fill(longAuthor);
  const tableLines = () => hall.evaluate(() => [...document.querySelectorAll('#layer-titleblock [data-sheet="revisions"] [data-lettering]')].slice(4).map((n) => ({
    text: n.getAttribute('aria-label'), x: +n.dataset.x, y: +n.dataset.y, size: n.dataset.height })));
  const cells = await tableLines();
  const column = (x0) => cells.filter((l) => Math.abs(l.x - x0) < 1e-6);
  const table = await assembly(hall);
  const left = table.revisionsBox.x + 1.2;
  assert.deepEqual(column(left).map((l) => l.text), ['R8'], 'Rev. holds the code');
  const description = column(left + 15);
  assert.ok(description.length > 1, 'the description wraps');
  assert.equal(description.map((l) => l.text).join(' '), longDescription, 'the description is printed whole and verbatim');
  assert.equal(column(left + 155).map((l) => l.text).join(' '), longAuthor, 'the author wraps whole in By');
  assert.ok(cells.every((l) => l.size === '2.5' && !l.text.includes('\u2026')), 'values at 2.5 mm, nothing cut');
  assert.ok(description.every((l, i) => !i || Math.abs(l.y - description[i - 1].y - 4) < 1e-9), 'description lines 4 mm apart');
  const rowHeight = Math.ceil((2.5 + 4 * (description.length - 1) + 6.5) / 9 - 1e-9) * 9;
  assert.ok(table.revisionsBox.h >= 9 + rowHeight - 1e-6 && table.revisionsBox.h % 9 === 0, 'the revision\'s row grows by whole rows');
  assert.ok(description.every((l) => l.y > table.revisionsBox.y + table.revisionsBox.h - rowHeight), 'the grown row stands on the block');
  assert.doesNotMatch(await hall.locator('#readout-plot').textContent(), /does not fit/);
  await hall.locator('#meta-revision').fill('R7');
  await hall.locator('#meta-author').fill('Test');

  // The client and the base drawing reference keep 2.5 mm lettering too and
  // wrap like a note, whole and verbatim, without a number.
  const longClient = Array.from({ length: 12 }, (_, i) => 'CLIENT' + String(i).padStart(2, '0')).join(' / ');
  const longReference = Array.from({ length: 14 }, (_, i) => 'REFERENCE' + String(i).padStart(2, '0')).join(' · ');
  await hall.locator('#meta-client').fill(longClient);
  await hall.locator('#underlay-reference').fill(longReference);
  await hall.locator('#underlay-reference').dispatchEvent('change');
  const fieldLines = (id) => hall.evaluate((id) => [...document.querySelectorAll(`#layer-titleblock [data-sheet="${id}"] [data-lettering]`)].slice(1).map((n) => ({
    text: n.getAttribute('aria-label'), x: +n.dataset.x, y: +n.dataset.y, size: n.dataset.height })), id);
  for (const [id, value] of [['client', longClient], ['base-drawing', longReference]]) {
    const wrapped = await fieldLines(id);
    assert.ok(wrapped.length > 1, id + ' wraps');
    assert.equal(wrapped.map((l) => l.text).join(' '), value, id + ' printed whole and verbatim');
    assert.ok(wrapped.every((l) => l.size === '2.5' && Math.abs(l.x - wrapped[0].x) < 1e-9 && !l.text.includes('\u2026')), id + ' at 2.5 mm, flush left, nothing cut');
    assert.ok(wrapped.every((l, i) => !i || Math.abs(l.y - wrapped[i - 1].y - 4) < 1e-9), id + ' lines 4 mm apart');
    const box = await hall.evaluate((id) => document.querySelector(`#layer-titleblock [data-sheet="${id}"]`).getBBox().height, id);
    assert.ok(box >= 7.3 + 4 * (wrapped.length - 1) - 2.5, id + ' field holds its lines');
  }
  assert.doesNotMatch(await hall.locator('#readout-plot').textContent(), /Client does not fit|Base drawing does not fit/);
  await hall.locator('#meta-client').fill('');
  await hall.locator('#underlay-reference').fill('');
  await hall.locator('#underlay-reference').dispatchEvent('change');

  // Remove plan drops the underlay with the drawing.
  await loadText(hall, richText);
  await hall.locator('#action-clear-plan').click();
  assert.equal('underlay' in JSON.parse(await save(hall)), false, 'Remove plan deletes the underlay');
  assert.equal(await hall.locator('#underlay-controls').isVisible(), false, 'crop controls hidden without a base drawing');

  // A supplier's frame line two pixels wide directly beside the crop: the
  // exported sheet carries only the cropped pixels, and the first output
  // pixels inside each crop edge hold no frame ink, however far the print
  // enlarges the raster.
  const framed = { width: 600, height: 400 }, FRAMED_CROP = { x: 100, y: 50, width: 400, height: 300 };
  const framedRaster = await hall.evaluate(({ width, height, c }) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const g = canvas.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, width, height);
    g.fillStyle = '#4a4a4a';
    g.fillRect(c.x - 2, c.y - 2, c.width + 4, 2); g.fillRect(c.x - 2, c.y + c.height, c.width + 4, 2);
    g.fillRect(c.x - 2, c.y - 2, 2, c.height + 4); g.fillRect(c.x + c.width, c.y - 2, 2, c.height + 4);
    return canvas.toDataURL('image/png');
  }, { ...framed, c: FRAMED_CROP });
  await loadText(hall, JSON.stringify(hallProject({ content: framed, background: { href: framedRaster, ...framed }, sheet: { paper: 'A3', ratio: 'fit' },
    underlay: { crop: { ...FRAMED_CROP } }, cameras: [], nextNumber: 1 })));
  const framedSvg = await download(hall, 'action-export-svg');
  const embedded = framedSvg.match(/<image[^>]*id="layer-background"[^>]*>/)[0];
  const size = await hall.evaluate(async (href) => { const i = new Image(); i.src = href; await i.decode(); return [i.naturalWidth, i.naturalHeight]; },
    embedded.match(/href="([^"]+)"/)[1]);
  assert.deepEqual(size, [FRAMED_CROP.width, FRAMED_CROP.height], 'the export embeds only the cropped pixels');
  assert.match(embedded, /x="100" y="50" width="400" height="300"/, 'the cropped pixels lie exactly over the crop');
  const [, fs, , , , fdx, fdy] = framedSvg.match(/id="viewport"[^>]*transform="matrix\(([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)\)"/).map(Number);
  const framedPng = await download(hall, 'action-export-png', null);
  const k = pngInfo(framedPng).width / Number(framedSvg.match(/<svg[^>]*width="([\d.]+)mm"/)[1]);
  const ox = (x) => (fdx + x * fs) * k, oy = (y) => (fdy + y * fs) * k;
  const l = ox(FRAMED_CROP.x), r = ox(FRAMED_CROP.x + FRAMED_CROP.width), t = oy(FRAMED_CROP.y), b = oy(FRAMED_CROP.y + FRAMED_CROP.height);
  assert.ok(r - l > 4 * FRAMED_CROP.width, 'the export enlarges the raster');
  // The view boundary's inner half (0.125 mm) is ink by design; the
  // first pixels beyond it must hold no frame ink.
  const edge = [], inset = Math.ceil(0.125 * k);
  for (const f of [0.25, 0.5, 0.75]) {
    const mx = Math.floor(l + (r - l) * f), my = Math.floor(t + (b - t) * f);
    for (const d of [inset, inset + 1]) edge.push([Math.ceil(l) + d, my], [Math.floor(r) - 1 - d, my], [mx, Math.ceil(t) + d], [mx, Math.floor(b) - 1 - d]);
  }
  const ink = await hall.evaluate(async ({ b64, points }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return points.map(([x, y]) => Math.min(...g.getImageData(x, y, 1, 1).data.slice(0, 3)));
  }, { b64: framedPng.toString('base64'), points: edge });
  assert.ok(ink.every((v) => v >= 250), 'no frame ink inside the crop edges: ' + ink.join(','));

  // A DXF base drawing: linework lying wholly outside the crop is left out
  // of the exported file, not only hidden by its clip.
  const line = (y) => ['0', 'LINE', '8', 'EXAMPLE', '10', '0', '20', String(y), '11', '100', '21', String(y)];
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', ...line(0), ...line(60), '0', 'ENDSEC', '0', 'EOF'].join('\n');
  await hall.locator('#file-plan').setInputFiles({ name: 'example.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
  await hall.waitForFunction(() => document.querySelectorAll('#layer-vector path').length === 1);
  const vectorProject = JSON.parse(await save(hall));
  const runs = () => hall.evaluate(() => document.querySelector('#layer-vector path').getAttribute('d').split('M').length - 1);
  assert.equal(await runs(), 2, 'both lines drawn in the editor');
  const { width: vw, height: vh } = vectorProject.content;
  await loadText(hall, withUnderlay({ crop: { x: 0, y: 0, width: Math.floor(vw), height: Math.floor(vh / 2) } }, vectorProject));
  assert.equal(await hall.locator('#readout-crop').textContent(), `Crop x 0, y 0 · ${Math.floor(vw)} × ${Math.floor(vh / 2)} drawing units`, 'a DXF crop is stated in drawing units, not pixels');
  const vectorSvg = await download(hall, 'action-export-svg');
  const exported = vectorSvg.match(/<g id="layer-vector"[^>]*>(.*?)<\/g>/s)[1];
  assert.equal((exported.match(/d="([^"]*)"/)[1].match(/M/g) || []).length, 1, 'the line outside the crop is not in the export');
  assert.equal(await runs(), 2, 'the editor still holds the whole drawing');
  // The screen keeps its 0.9 px non-scaling linework. Every output plots
  // it as an ordinary stroke of 0.18 mm on paper (the ISO 128 line): the
  // SVG export, the print copy, and the PDF the Print path makes, where
  // the width is measured through the content stream's own transforms.
  assert.deepEqual(await hall.locator('#layer-vector path').first().evaluate((n) => [n.getAttribute('stroke-width'), n.getAttribute('vector-effect')]),
    ['0.9', 'non-scaling-stroke'], 'the screen keeps its linework');
  const plotScale = Number(vectorSvg.match(/id="viewport"[^>]*transform="matrix\(([-\d.e]+) /)[1]);
  for (const path of exported.matchAll(/<path[^>]*>/g)) {
    assert.doesNotMatch(path[0], /vector-effect/, 'no non-scaling stroke in the SVG export');
    near(Number(path[0].match(/stroke-width="([\d.e-]+)"/)[1]) * plotScale, 0.18, 1e-5, 'SVG export DXF linework (mm)');
  }
  await hall.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  const printed = await hall.evaluate(() => [...document.querySelectorAll('#print-layer-vector path')].map((n) => ({
    effect: n.getAttribute('vector-effect'), width: +n.getAttribute('stroke-width'), clip: n.closest('[clip-path]')?.getAttribute('clip-path') })));
  assert.ok(printed.length > 0, 'the print sheet carries the DXF linework');
  for (const p of printed) {
    assert.equal(p.effect, null, 'no non-scaling stroke in the print copy');
    near(p.width * plotScale, 0.18, 1e-5, 'print copy DXF linework (mm)');
    assert.equal(p.clip, 'url(#print-underlay-clip)', 'DXF linework printed under the crop clip');
  }
  await hall.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await hall.evaluate(() => { window.print = () => {}; });
  await hall.locator('#action-print').click();
  await hall.emulateMedia({ media: 'print' });
  const dxfPdf = await hall.pdf({ preferCSSPageSize: true, printBackground: true });
  await hall.emulateMedia({ media: 'screen' });
  const widths = strokedWidths(dxfPdf, [0x2f / 255, 0x3a / 255, 0x45 / 255]);
  assert.ok(widths.length > 0, 'the DXF linework is stroked as vectors in the PDF');
  for (const w of widths) near(w * 25.4 / 72, 0.18, 0.001, 'PDF DXF line weight on paper (mm)');
  assert.equal((dxfPdf.toString('latin1').match(/\/Subtype\s*\/Image/g) || []).length, 0, 'no raster image in the PDF of a DXF sheet');
  await hall.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await hall.context().close();

  assert.deepEqual(errors, []);
  console.log('ISO drawing sheet: sizes, frame, title block, scales, logo, exports, print page, base drawing crop, panel fields and pictogram key passed');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

// The line widths, in PDF points, of every stroke painted in a given RGB
// colour: the content streams are inflated and their graphics state
// followed (q, Q, cm, gs with /LW, w, RG), so a width is what reaches the
// page whatever transforms and state dictionaries carry it.
function strokedWidths(pdf, rgb) {
  const text = pdf.toString('latin1');
  const objects = new Map();
  for (const m of text.matchAll(/(\d+) 0 obj\s*<<([\s\S]*?)>>/g)) objects.set(m[1], m[2]);
  const states = new Map();
  for (const m of text.matchAll(/\/(G\d+) (\d+) 0 R/g)) { const lw = /\/LW ([\d.]+)/.exec(objects.get(m[2]) || ''); if (lw) states.set(m[1], Number(lw[1])); }
  const widths = [];
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length, end = text.indexOf('endstream', start);
    let content;
    try { content = zlib.inflateSync(pdf.subarray(start, end)).toString('latin1'); } catch { continue; }
    const stack = [], operands = [];
    let ctm = [1, 0, 0, 1, 0, 0], width = 1, colour = null;
    for (const token of content.split(/\s+/)) {
      if (/^-?[\d.]+$/.test(token) || /^\//.test(token)) { operands.push(token); continue; }
      if (token === 'q') stack.push({ ctm, width, colour });
      else if (token === 'Q') ({ ctm, width, colour } = stack.pop());
      else if (token === 'cm') { const [a, b, c, d, e, f] = operands.slice(-6).map(Number); const [A, B, C, D, E, F] = ctm; ctm = [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F]; }
      else if (token === 'w') width = Number(operands.at(-1));
      else if (token === 'gs') { const g = states.get(operands.at(-1).slice(1)); if (g !== undefined) width = g; }
      else if (token === 'RG') colour = operands.slice(-3).map(Number);
      else if (token === 'S' && colour && colour.every((v, i) => Math.abs(v - rgb[i]) < 0.002)) widths.push(width * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])));
      operands.length = 0;
    }
  }
  return widths;
}
