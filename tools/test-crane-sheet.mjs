// Telescopic crane extension and sheet layout, in the browser.
// All projects are synthetic. Never use this as venue evidence.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const viewId = 'c'.repeat(32);
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const PX = 16.7;
const crane = {
  id: 'cam-crane', number: '2', label: 'Crane', mount: 'crane', x: 600, y: 700, heading: 90, headPan: 0,
  reach: 2.6, reachMin: 2.6, reachMax: 13.72, tail: 2.6, baseSize: 1.7, swing: 30, grip: {},
  wide: 4.5, tele: 63, imagerId: 'b4', imagerWidth: 9.59, throwMetres: 20, height: 2, path: []
};
const jib = { ...crane, id: 'cam-jib', number: '3', label: 'Jib', mount: 'jib', x: 1400, y: 900, heading: 270,
  reach: 9.45, reachMin: 9.45, reachMax: 9.45, tail: 2.1, baseSize: 1.5 };
const tripod = { ...crane, id: 'cam-tripod', number: '1', label: 'Tripod', mount: 'tripodHeavy', x: 300, y: 300, heading: 120, grip: {} };
const project = (content, extra = {}) => ({
  format: 'camera-plan/6', meta: { production: 'Synthetic arena', venue: 'Synthetic venue', revision: 'T1' },
  content, pxPerMetre: PX, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: PX },
  sheet: { paper: 'A1', ratio: 'fit' }, cameras: [tripod, crane, jib], dimensions: [], nextNumber: 4, ...extra
});

let manifest = null;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === `/sightline/view/project/${viewId}.json` && manifest) {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"v1"', 'X-Sightline-Version': '"v1"' });
    res.end(JSON.stringify(manifest));
    return;
  }
  const file = path === '/sightline/' ? 'index.html' : path === '/sightline/geometry-worker.js' ? 'geometry-worker.js' : null;
  if (!file) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'text/javascript' });
  res.end(await readFile(new URL('../' + file, import.meta.url)));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/sightline/`;
const browser = await chromium.launch({ args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];

async function open(viewport = { width: 1600, height: 1100 }, options = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, ...options });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}
const raster = (page, { width, height }) => page.evaluate(({ width, height }) => {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, width, height);
  // A synthetic client title block in the bottom corners, where ours used to land.
  g.strokeStyle = '#000'; g.strokeRect(20, 20, width - 40, height - 40); g.strokeRect(20, height - 140, width - 40, 120);
  return c.toDataURL('image/png');
}, { width, height });
// Opening a file is asynchronous; wait until the sheet has the new drawing size.
const load = async (page, p) => {
  await page.locator('#file-project').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(p)) });
  await page.waitForFunction(({ width, height }) => {
    const r = document.getElementById('paper-rect');
    return Number(r.getAttribute('width')) === width && Number(r.getAttribute('height')) === height && document.querySelectorAll('#layer-badges title').length > 0;
  }, p.content);
};
const download = async (page, id) => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()]);
  return readFile(await d.path(), 'utf8');
};
// Sheet cells in millimetres on paper, from the rendered geometry itself. The
// furniture layers draw in millimetres; their transform maps them to drawing
// units, so the drawing and the plan's own extent are mapped back with it.
const sheetBoxes = (page) => page.evaluate(() => {
  const layer = document.getElementById('layer-titleblock');
  const m = layer.transform.baseVal.consolidate().matrix;
  const toMm = (r) => ({ x: (r.x - m.e) / m.a, y: (r.y - m.f) / m.d, w: r.w / m.a, h: r.h / m.d });
  const box = (node) => { if (!node) return null; const b = node.getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const rect = (n) => ({ x: +n.getAttribute('x'), y: +n.getAttribute('y'), w: +n.getAttribute('width'), h: +n.getAttribute('height') });
  const union = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };
  let drawing = rect(document.getElementById('paper-rect'));
  for (const id of ['layer-symbols', 'layer-badges']) { const b = box(document.getElementById(id)); if (b && (b.w || b.h)) drawing = union(drawing, b); }
  const sheet = document.getElementById('layer-sheet');
  return { drawing: toMm(drawing), sheet: toMm(rect(document.getElementById('sheet-rect'))),
    border: box(document.querySelector('#layer-sheet [data-sheet="frame"]')),
    arrangement: sheet.dataset.arrangement, paper: sheet.dataset.paper,
    scale: box(document.querySelector('#layer-scalebar [data-sheet="scale"]')),
    card: box(document.querySelector('#layer-titleblock [data-sheet="block"]')),
    key: box(document.querySelector('#layer-titleblock [data-sheet="key"]')),
    notes: box(document.querySelector('#layer-titleblock [data-sheet="notes"]')) };
});
const intersects = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const inside = (a, b) => a.x >= b.x - 1e-3 && a.y >= b.y - 1e-3 && a.x + a.w <= b.x + b.w + 1e-3 && a.y + a.h <= b.y + b.h + 1e-3;
function assertSheet(boxes, { scale = true } = {}) {
  assert.ok(boxes.card, 'title block drawn');
  assert.ok(!intersects(boxes.card, boxes.drawing), 'title block stays off the drawing');
  assert.ok(inside(boxes.card, boxes.border), 'title block inside the frame');
  assert.ok(inside(boxes.drawing, boxes.border), 'drawing inside the frame');
  for (const part of ['key', 'notes']) {
    if (!boxes[part]) continue;
    assert.ok(!intersects(boxes[part], boxes.drawing), part + ' stays off the drawing');
    assert.ok(!intersects(boxes[part], boxes.card), part + ' clear of the title block');
    assert.ok(inside(boxes[part], boxes.border), part + ' inside the frame');
  }
  if (scale) {
    assert.ok(boxes.scale, 'scale bar drawn');
    assert.ok(!intersects(boxes.scale, boxes.drawing), 'scale bar stays off the base drawing');
    assert.ok(!intersects(boxes.scale, boxes.card), 'scale bar and title block do not overlap');
    assert.ok(inside(boxes.scale, boxes.border), 'scale bar inside the frame');
  } else {
    assert.equal(boxes.scale, null, 'no scale bar without trusted scale');
  }
  assert.ok(inside(boxes.border, boxes.sheet), 'frame inside the paper');
}
// The aim line of each coverage group starts at the lens origin.
const coneOrigin = (page, index) => page.evaluate((index) => {
  const line = document.querySelectorAll('#layer-cones > g')[index].querySelector('line');
  return { x: Number(line.getAttribute('x1')), y: Number(line.getAttribute('y1')) };
}, index);
const select = async (page, number) => {
  const id = await page.evaluate((n) => [...document.querySelectorAll('#layer-badges title')].find((t) => t.textContent.startsWith('Cam ' + n + ' '))?.parentNode.dataset.id, number);
  const box = await page.locator(`#layer-badges g[data-id="${id}"] circle`).first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

try {
  // Landscape arena with a raster base drawing.
  const page = await open();
  await page.goto(url);
  const content = { width: 2400, height: 1600 };
  const landscape = project(content, { background: { href: await raster(page, content), ...content } });
  await load(page, landscape);
  await page.waitForFunction(() => document.querySelectorAll('#layer-cones > g').length === 3);

  // A saved crane opens exactly as saved: no migration of its extension.
  const saved = JSON.parse(await download(page, 'action-save-project'));
  const savedCrane = saved.cameras.find((c) => c.id === crane.id);
  for (const key of ['reach', 'reachMin', 'reachMax', 'tail', 'heading', 'x', 'y']) assert.equal(savedCrane[key], crane[key], 'saved crane ' + key + ' unchanged');
  assert.deepEqual(savedCrane.grip, {}, 'saved crane grip unchanged');

  // Coverage starts at the head at the current extension, not at the post.
  let origin = await coneOrigin(page, 1);
  near(origin.x, crane.x + crane.reach * PX, 0.2, 'crane lens origin x at stored reach');
  near(origin.y, crane.y, 0.2, 'crane lens origin y at stored reach');
  origin = await coneOrigin(page, 2);
  near(origin.x, jib.x - jib.reach * PX, 0.2, 'jib lens origin at its fixed length');
  assert.equal(await page.locator('#layer-symbols [data-ghost="full-extension"]').count() > 0, true, 'full extension drawn as a phantom position');

  // Telescoping by dragging the head: clamped, pivot and heading untouched.
  await select(page, '2');
  assert.equal(await page.locator('#cam-reach').inputValue(), '2.6');
  const grip = await page.locator('#layer-handles [data-role="telescope"]').boundingBox();
  assert.ok(grip, 'telescope grip drawn for the editor');
  const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
  await page.mouse.move(gx, gy); await page.mouse.down();
  // A short drag: the 143.7 m plan prints at 1:500 on A1 once the view
  // title's height is reserved, so a screen pixel spans more of the floor.
  await page.mouse.move(gx + 16, gy + 12, { steps: 4 });
  const mid = Number(await page.locator('#cam-reach').inputValue());
  assert.ok(mid > 2.6 && mid < 13.72, 'intermediate extension ' + mid);
  assert.match(await page.locator('#layer-handles [data-live="telescope"] text').textContent(), /^\d+(\.\d+)? m$/, 'live extension dimension');
  await page.mouse.move(gx + 4000, gy, { steps: 4 });
  assert.equal(await page.locator('#cam-reach').inputValue(), '13.72', 'clamped to maximum');
  await page.mouse.move(gx - 4000, gy, { steps: 4 });
  assert.equal(await page.locator('#cam-reach').inputValue(), '2.6', 'clamped to minimum');
  await page.mouse.move(gx + 4000, gy, { steps: 4 });
  await page.mouse.up();
  assert.equal(await page.locator('#layer-handles [data-live="telescope"]').count(), 0, 'live dimension cleared on release');
  assert.equal(await page.locator('#cam-heading').inputValue(), '90', 'heading unchanged by telescoping');
  origin = await coneOrigin(page, 1);
  near(origin.x, crane.x + 13.72 * PX, 0.2, 'lens origin follows the head to full extension');
  assert.equal(await page.locator('#layer-symbols [data-ghost="full-extension"]').count(), 0, 'no phantom when fully extended');
  const after = JSON.parse(await download(page, 'action-save-project')).cameras.find((c) => c.id === crane.id);
  assert.equal(after.reach, 13.72, 'drag is saved like an inspector edit');
  assert.equal(after.x, crane.x); assert.equal(after.y, crane.y);

  // A new crane is placed at full extension, even after a retracted one.
  await page.locator('#cam-reach').fill('3'); await page.locator('#cam-reach').blur();
  assert.equal(await page.locator('#cam-reach').inputValue(), '3');
  await page.locator('[data-mount="crane"]').click();
  const plan = await page.locator('#plan').boundingBox();
  await page.mouse.click(plan.x + plan.width * 0.3, plan.y + plan.height * 0.2);
  assert.equal(await page.locator('#cam-reach').inputValue(), await page.locator('#cam-reach-max').inputValue(), 'new crane at maximum extension');

  // Sheet: scale bar, key, notes and title block off the drawing and off each other.
  let boxes = await sheetBoxes(page);
  assertSheet(boxes);
  const svgOut = await download(page, 'action-export-svg');
  const viewBox = svgOut.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.deepEqual(viewBox, [0, 0, 841, 594], 'export is the A1 sheet in millimetres');
  near(boxes.sheet.x, 0, 1e-3, 'paper starts at the sheet origin');
  near(boxes.sheet.w, 841, 1e-3, 'paper spans the whole sheet');
  assert.match(svgOut, /clip-path="url\(#drawing-clip\)"/, 'coverage clipped to the drawing in the export');

  // A click on the title strip in place mode places nothing.
  const symbolCount = await page.locator('#layer-symbols > g').count();
  await page.locator('[data-mount="crane"]').click();
  const cardBox = await page.locator('#layer-titleblock [data-sheet="block"]').boundingBox();
  await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  assert.equal(await page.locator('#layer-symbols > g').count(), symbolCount, 'no position placed on the title strip');
  await page.locator('#mode-select').click();

  // With a zero throw the rotate handle sits on the head: it stays on top, and
  // the telescope grip steps back along the arm to clear it.
  await select(page, '2');
  await page.locator('#cam-throw').fill('0');
  const rotateBox = await page.locator('#layer-handles [data-role="handle"] circle').first().boundingBox();
  const onTop = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-role]')?.dataset.role,
    { x: rotateBox.x + rotateBox.width / 2, y: rotateBox.y + rotateBox.height / 2 });
  assert.equal(onTop, 'handle', 'rotate handle stays on top of the telescope grip');
  const gripBox = await page.locator('#layer-handles [data-role="telescope"]').boundingBox();
  const screen = (b) => ({ x: b.x, y: b.y, w: b.width, h: b.height });
  assert.ok(!intersects(screen(gripBox), screen(rotateBox)), 'telescope grip clear of the rotate handle');

  // A jib converted to a crane takes the crane's own travel and starts at full extension.
  await select(page, '3');
  await page.locator('#cam-mount').selectOption('crane');
  assert.equal(Number(await page.locator('#cam-reach-min').inputValue()), 2.43, 'converted jib takes the crane minimum');
  assert.equal(Number(await page.locator('#cam-reach-max').inputValue()), 13.77, 'converted jib takes the crane maximum');
  assert.equal(Number(await page.locator('#cam-reach').inputValue()), 13.77, 'converted jib starts at full extension');
  assert.equal(Number(await page.locator('#cam-tail').inputValue()), 2.55, 'converted jib takes the crane rear arm');
  assert.equal(await page.locator('#layer-handles [data-role="telescope"]').count(), 1, 'converted jib telescopes');

  // Portrait studio: on landscape paper the drawing takes the frame beside a
  // right-hand column.
  const portraitContent = { width: 1200, height: 1800 };
  await load(page, project(portraitContent, { background: { href: await raster(page, portraitContent), ...portraitContent } }));
  boxes = await sheetBoxes(page);
  assertSheet(boxes);
  assert.equal(boxes.arrangement, 'column', 'portrait drawing beside a right-hand column');

  await page.context().close();

  // Small venue, no base drawing, untrusted scale: no scale bar, card still clear.
  // A file without a base drawing keeps a drawing already open, so this needs a fresh page.
  const study = await open();
  await study.goto(url);
  await load(study, { ...project({ width: 400, height: 300 }), calibrated: false, scaleEvidence: { status: 'uncalibrated' }, cameras: [tripod] });
  boxes = await sheetBoxes(study);
  assertSheet(boxes, { scale: false });
  await study.context().close();

  // A long, shallow drawing with seven mount types prints at a larger scale
  // above a band along the foot than beside a column, and nothing leaves the
  // paper. A crane at the right edge, short of its maximum, keeps
  // its full-extension phantom on the drawing.
  const pano = await open({ width: 1440, height: 900 });
  await pano.goto(url);
  const panoContent = { width: 4000, height: 600 };
  const mounts = ['tripodDolly', 'steadicam', 'handheld', 'ped', 'robo', 'pov'];
  const extra = mounts.map((mount, i) => ({ ...tripod, id: 'cam-p' + i, number: String(10 + i), label: '', mount, x: 600 + i * 400, y: 200 }));
  const edgeCrane = { ...crane, x: panoContent.width - 100, y: 300, heading: 90 };
  await load(pano, project(panoContent, { background: { href: await raster(pano, panoContent), ...panoContent },
    cameras: [tripod, edgeCrane, { ...jib, x: 1400, y: 400 }, ...extra], nextNumber: 20 }));
  boxes = await sheetBoxes(pano);
  assertSheet(boxes);
  assert.equal(boxes.arrangement, 'band', 'panoramic drawing above a band along the foot');
  const panoSvg = await download(pano, 'action-export-svg');
  const panoView = panoSvg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(inside(boxes.card, { x: panoView[0], y: panoView[1], w: panoView[2], h: panoView[3] }), 'export holds the whole title block');
  const ghost = await pano.evaluate(() => ({
    right: document.getElementById('paper-rect').getBoundingClientRect().right,
    parts: [...document.querySelectorAll('#layer-symbols [data-ghost="full-extension"]')].map((n) => ({ tag: n.tagName, right: n.getBoundingClientRect().right }))
  }));
  assert.deepEqual(ghost.parts.map((p) => p.tag), ['rect'], 'phantom arm drawn, phantom head off the drawing omitted');
  assert.ok(ghost.parts[0].right <= ghost.right + 1, 'phantom stops at the drawing frame');
  await pano.context().close();

  // A spatial boom: the drag writes the pivot-to-head length and nothing else,
  // a new crane after it starts at full extension, and a second finger landing
  // mid-telescope rolls the extension back.
  const spatialGrip = { boomMode: 'spatial', boomLength: 8, boomElevation: 30, pivotHeight: 1.5, headOffsetZ: 0, boomMin: 3, boomMax: 14, rearLength: 2.8 };
  const spatialCrane = { ...crane, grip: spatialGrip };
  const sp = await open({ width: 1600, height: 1100 }, { hasTouch: true });
  await sp.goto(url);
  await load(sp, project(content, { background: { href: await raster(sp, content), ...content }, cameras: [tripod, spatialCrane, jib] }));
  await sp.waitForFunction(() => document.querySelectorAll('#layer-cones > g').length === 3);
  const cos30 = Math.cos(Math.PI / 6);
  near((await coneOrigin(sp, 1)).x, crane.x + 8 * cos30 * PX, 0.2, 'spatial lens origin at the entered boom length');
  await select(sp, '2');
  let tg = await sp.locator('#layer-handles [data-role="telescope"]').boundingBox();
  await sp.mouse.move(tg.x + tg.width / 2, tg.y + tg.height / 2); await sp.mouse.down();
  await sp.mouse.move(tg.x + 4000, tg.y + tg.height / 2, { steps: 4 }); await sp.mouse.up();
  near((await coneOrigin(sp, 1)).x, crane.x + 14 * cos30 * PX, 0.2, 'spatial lens origin at full boom length');
  let spSaved = JSON.parse(await download(sp, 'action-save-project')).cameras;
  const spAfter = spSaved.find((c) => c.id === crane.id);
  assert.deepEqual(spAfter.grip, { ...spatialGrip, boomLength: 14 }, 'drag writes only the boom length');
  assert.equal(spAfter.reach, crane.reach, 'spatial drag leaves the legacy reach alone');

  await sp.locator('[data-mount="crane"]').click();
  const spPlan = await sp.locator('#plan').boundingBox();
  await sp.mouse.click(spPlan.x + spPlan.width * 0.3, spPlan.y + spPlan.height * 0.2);
  spSaved = JSON.parse(await download(sp, 'action-save-project')).cameras;
  const placed = spSaved.find((c) => ![tripod.id, crane.id, jib.id].includes(c.id));
  assert.deepEqual(placed.grip, { ...spatialGrip, boomLength: 14 }, 'new crane after a spatial one starts at full boom length');

  await select(sp, '2');
  assert.equal(Number(await sp.locator('#grip-length').inputValue()), 14);
  tg = await sp.locator('#layer-handles [data-role="telescope"]').boundingBox();
  const cdp = await sp.context().newCDPSession(sp);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id, radiusX: 2, radiusY: 2, force: 1 })) });
  const tx = tg.x + tg.width / 2, ty = tg.y + tg.height / 2;
  await touch('touchStart', [[tx, ty, 1]]);
  await touch('touchMove', [[tx - 60, ty, 1]]);
  await touch('touchMove', [[tx - 120, ty, 1]]);
  await sp.waitForFunction(() => Number(document.getElementById('grip-length').value) < 14);
  await touch('touchStart', [[tx - 120, ty, 1], [tx - 120, ty + 150, 2]]);
  await touch('touchEnd', []);
  await sp.waitForFunction(() => Number(document.getElementById('grip-length').value) === 14);
  spSaved = JSON.parse(await download(sp, 'action-save-project')).cameras;
  assert.deepEqual(spSaved.find((c) => c.id === crane.id).grip, { ...spatialGrip, boomLength: 14 }, 'second finger rolls the telescope back');
  await sp.context().close();

  // Read-only public viewer: crane renders, no telescope grip.
  manifest = { format: 'sightline-live/1', publication: 'public-view/1', projectId: viewId, sequence: 1, publishedAt: '2026-01-01T00:00:00Z', viewKind: 'position-study',
    project: { ...project({ width: 2400, height: 1600 }), previs: { registration: { x: 0, y: 0, z: 0, rotation: 0 }, target: [10, 10, 1.5] } }, assets: {} };
  const viewer = await open();
  await viewer.goto(`${url}#project=${viewId}`);
  await viewer.waitForFunction(() => document.getElementById('live-status').dataset.state === 'ready');
  await viewer.waitForFunction(() => document.querySelectorAll('#layer-cones > g').length === 3);
  await select(viewer, '2');
  assert.equal(await viewer.locator('#layer-handles [data-role="telescope"]').count(), 0, 'no telescope grip for a read-only viewer');
  // A published position study carries no base drawing, so its scale is not
  // trusted and the sheet has a title block but no graphic scale.
  assertSheet(await sheetBoxes(viewer), { scale: false });
  await viewer.context().close();

  assert.deepEqual(errors, []);
  console.log('Crane extension, telescope drag, sheet furniture and public view: passed');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
