// A new base drawing under existing positions, in the browser: the offer to
// align them, the two-point similarity fit, Undo and Cancel, the scale the
// aligned plan takes, and the data that follows the positions.
// The plan, its raster and its DXF are invented. Never use this as venue
// evidence.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { PLAN, MATCH, SCAN, scanPoint, planDxf, TRUE_POSITIONS, TARGET, REGISTRATION, scanProject } from './base-swap-fixture.mjs';

// ---------------------------------------------------------------------------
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
let loads = 0;

async function open({ timezoneId, init } = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, acceptDownloads: true, timezoneId });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  return page;
}
const loadText = async (page, text) => {
  const name = `fixture-${++loads}.json`;
  await page.locator('#file-project').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction((n) => document.getElementById('hint').textContent === 'Opened ' + n, name);
};
const loadDxf = async (page, text) => {
  await page.locator('#file-plan').setInputFiles({ name: 'hall.dxf', mimeType: 'application/dxf', buffer: Buffer.from(text) });
  await page.waitForFunction(() => document.querySelectorAll('#layer-vector path').length > 0 && !document.getElementById('vector-controls').hidden);
};
const save = async (page) => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#action-save-project').click()]);
  return readFile(await d.path(), 'utf8');
};
const scanRaster = (page) => page.evaluate(({ plan, scan }) => {
  const c = document.createElement('canvas'); c.width = scan.width; c.height = scan.height;
  const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
  const t = scan.theta * Math.PI / 180, at = (X, Y) => [scan.ox + scan.S * (Math.cos(t) * X + Math.sin(t) * Y), scan.oy + scan.S * (Math.sin(t) * X - Math.cos(t) * Y)];
  g.strokeStyle = '#202020'; g.lineWidth = 2;
  for (const [x1, y1, x2, y2] of plan) { g.beginPath(); g.moveTo(...at(x1, y1)); g.lineTo(...at(x2, y2)); g.stroke(); }
  return c.toDataURL('image/png');
}, { plan: PLAN, scan: SCAN });
// A click on the plan at a point given in content units, through the real
// pointer events, at the exact fractional screen position.
async function clickContent(page, p) {
  const at = await page.evaluate(({ x, y }) => {
    const m = document.getElementById('viewport').getScreenCTM();
    const s = { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
    return { ...s, onPlan: document.elementFromPoint(s.x, s.y)?.closest('#plan') !== null };
  }, p);
  assert.ok(at.onPlan, `the point ${JSON.stringify(p)} lies on the plan, not under a control`);
  await page.mouse.click(at.x, at.y);
}
const barText = (page) => page.locator('#align-text').textContent();
const visibleButtons = (page) => page.locator('#align-bar button:not([hidden])').evaluateAll((ns) => ns.map((n) => n.textContent));
// Where a point of the hall lies in the loaded DXF's drawing units.
const dxfPoint = (vector, [X, Y]) => ({
  x: (X * 1000 - vector.bounds.minX + vector.margin) * vector.pxPerUnit,
  y: (vector.bounds.maxY - Y * 1000 + vector.margin) * vector.pxPerUnit
});
const near = (a, b, t, message) => assert.ok(Math.abs(a - b) <= t, `${message}: ${a} vs ${b}`);
// Angles from two picked points, in degrees. The points reach the editor as
// pointer positions the browser carries in single precision, so a turn comes
// back within some millionths of a degree, by an amount that depends on
// where the view stands on the screen.
const ANGLE = 1e-5;

try {
  // -------------------------------------------------------------------------
  // Alignment of a scan to the declared-unit DXF of the same plan.
  {
    const page = await open();
    const background = await scanRaster(page);
    const source = JSON.stringify(scanProject(background));
    await loadText(page, source);
    const before = await save(page);
    assert.equal(await page.locator('#align-bar').isHidden(), true, 'no offer while nothing has replaced the drawing');

    // The offer, and Cancel from it.
    await loadDxf(page, planDxf(true));
    assert.equal(await page.locator('#align-bar').isVisible(), true, 'a new base under positions offers the alignment');
    assert.equal(await barText(page), 'Positions still stand where they were on the previous drawing.');
    assert.deepEqual(await visibleButtons(page), ['Align positions to the new drawing', 'Keep as placed', 'Cancel']);
    await page.locator('#align-cancel').click();
    assert.equal(await page.locator('#align-bar').isHidden(), true);
    assert.equal(await page.locator('#hint').textContent(), 'Previous drawing and positions restored.');
    assert.equal(await page.locator('#layer-vector path').count(), 0, 'the DXF is gone after Cancel');
    assert.equal(await page.locator('#layer-background').getAttribute('href'), background, 'the scan is back after Cancel');
    assert.equal(await save(page), before, 'Cancel restores the previous drawing and every value byte for byte');

    // Picking, with Undo and the too-close guard.
    await loadDxf(page, planDxf(true));
    await page.locator('#align-start').click();
    assert.equal(await page.locator('.panel').evaluate((n) => n.inert), true, 'the panel is inert while aligning');
    assert.equal(await page.locator('.toolbar').evaluate((n) => n.inert), true, 'the toolbar is inert while aligning');
    assert.equal(await page.locator('#previs-pane').evaluate((n) => n.inert), true, 'the previs pane is inert while aligning');
    assert.equal(await page.locator('#placement-notice').evaluate((n) => getComputedStyle(n).visibility), 'hidden', 'the placement notice steps aside for the bar');
    assert.equal(await barText(page), 'Point 1 of 2: click it on the previous drawing.');
    assert.deepEqual(await visibleButtons(page), ['Undo', 'Cancel']);
    assert.equal(await page.locator('#align-undo').isDisabled(), true, 'nothing to undo before the first pick');
    assert.equal(await page.locator('#plan').getAttribute('data-align'), 'old');
    assert.equal(await page.locator('#align-previous image').count(), 1, 'the previous drawing is shown to pick on');
    await clickContent(page, scanPoint(MATCH[0]));
    assert.equal(await barText(page), 'Point 1 of 2: click the same point on the new drawing.');
    assert.equal(await page.locator('#plan').getAttribute('data-align'), 'new');
    await page.locator('#align-undo').click();
    assert.equal(await barText(page), 'Point 1 of 2: click it on the previous drawing.');
    await clickContent(page, scanPoint(MATCH[0]));
    // The DXF's frame, computed the way installVector computes it; the
    // saved file confirms it at the end.
    const xs = PLAN.flatMap(([a, , c]) => [a, c]).map((v) => v * 1000), ys = PLAN.flatMap(([, b, , d]) => [b, d]).map((v) => v * 1000);
    const bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const margin = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.08;
    const frame = { bounds, margin, pxPerUnit: 4000 / (Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) + 2 * margin) };
    await clickContent(page, dxfPoint(frame, MATCH[0]));
    assert.equal(await barText(page), 'Point 2 of 2: click it on the previous drawing.');
    await clickContent(page, scanPoint([24.3, 32.2]));
    assert.equal(await barText(page), 'Too close to point 1: pick a point further away.');
    await clickContent(page, scanPoint(MATCH[1]));
    assert.equal(await barText(page), 'Point 2 of 2: click the same point on the new drawing.');
    // Saving is held back until the alignment is finished.
    await page.keyboard.press('Control+s');
    assert.equal(await page.locator('#hint').textContent(), 'Finish the alignment first.');
    await clickContent(page, dxfPoint(frame, MATCH[1]));

    // The preview: the previous drawing faded over the new one through the fit.
    const preview = await barText(page);
    assert.match(preview, /^Previous drawing faded over the new one\. Scale ×\d+\.\d{4}, rotation -?\d+\.\d{2}°\.$/);
    assert.match(preview, /rotation -4\.00°/, 'the scan was turned 4° clockwise');
    assert.deepEqual(await visibleButtons(page), ['Apply', 'Undo', 'Cancel']);
    assert.equal(await page.locator('#align-previous').getAttribute('opacity'), '0.4', 'previous drawing at reduced opacity');
    await page.locator('#align-undo').click();
    assert.equal(await barText(page), 'Point 2 of 2: click the same point on the new drawing.');
    await clickContent(page, dxfPoint(frame, MATCH[1]));
    await page.locator('#align-apply').click();
    assert.equal(await barText(page), 'Positions aligned to the new drawing.');
    assert.deepEqual(await visibleButtons(page), ['Undo', 'Done']);
    await page.locator('#align-undo').click();
    assert.deepEqual(await visibleButtons(page), ['Apply', 'Undo', 'Cancel'], 'Undo takes an applied alignment back to its preview');
    await page.locator('#align-apply').click();
    await page.locator('#align-done').click();
    assert.equal(await page.locator('#align-bar').isHidden(), true);
    assert.equal(await page.locator('.panel').evaluate((n) => n.inert), false);
    assert.equal(await page.locator('#previs-pane').evaluate((n) => n.inert), false);
    assert.equal(await page.locator('#placement-notice').evaluate((n) => getComputedStyle(n).visibility), 'visible', 'the placement notice returns');
    assert.equal(await page.locator('#plan').getAttribute('data-align'), null, 'no alignment attribute is left for an export to copy');
    assert.equal(await page.locator('#layer-align *:not(g)').count(), 0);

    const aligned = JSON.parse(await save(page));
    const v = aligned.vector, ppm = aligned.pxPerMetre, H = aligned.content.height;
    assert.equal(aligned.background, null);
    assert.deepEqual({ ...v.bounds }, bounds);
    near(ppm, v.pxPerUnit / 0.001, 1e-9, 'the declared DXF keeps its own scale');
    assert.match(aligned.scaleEvidence.method, /^DXF declared INSUNITS: mm$/);
    const metresOf = (p) => [p.x / ppm, (H - p.y) / ppm];
    for (const truth of TRUE_POSITIONS) {
      const c = aligned.cameras.find((x) => x.id === truth.id), want = metresOf(dxfPoint(v, truth.at)), got = metresOf(c);
      near(Math.hypot(got[0] - want[0], got[1] - want[1]), 0, 0.01, `position ${truth.number} lands within 0.01 m`);
      near(((c.heading - truth.facing + 540) % 360) - 180, 0, ANGLE, `position ${truth.number} faces as it truly does`);
      assert.equal(c.path.length, truth.path.length);
      c.path.forEach((q, i) => { const w = metresOf(dxfPoint(v, truth.path[i])), g = metresOf(q); near(Math.hypot(g[0] - w[0], g[1] - w[1]), 0, 0.01, `path point ${i} of ${truth.number}`); });
      for (const key of ['throwMetres', 'height', 'headPan', 'wide', 'tele']) assert.equal(c[key], JSON.parse(source).cameras.find((x) => x.id === truth.id)[key], key + ' unchanged');
    }
    const d = aligned.dimensions[0];
    for (const [q, at] of [[d.a, [10, 10]], [d.b, [50, 10]]]) { const w = metresOf(dxfPoint(v, at)), g = metresOf(q); near(Math.hypot(g[0] - w[0], g[1] - w[1]), 0, 0.01, 'dimension end follows'); }
    const target = metresOf(dxfPoint(v, TARGET)), reg = metresOf(dxfPoint(v, REGISTRATION.at));
    near(Math.hypot(aligned.previs.target[0] - target[0], aligned.previs.target[1] - target[1]), 0, 0.01, 'previs target follows');
    near(aligned.previs.target[2], 1.5, 0, 'previs target height unchanged');
    near(Math.hypot(aligned.previs.registration.x - reg[0], aligned.previs.registration.y - reg[1]), 0, 0.01, 'model registration point follows');
    near(aligned.previs.registration.rotation, REGISTRATION.rotation + SCAN.theta, ANGLE, 'model registration turns with the drawing');
    assert.deepEqual({ ...aligned.meta }, JSON.parse(source).meta, 'the title block is untouched');
    await page.context().close();
  }

  // -------------------------------------------------------------------------
  // A DXF without declared units takes the scale through the fit; a crop on
  // the scan is dropped with a note; Keep as placed leaves positions alone.
  {
    const page = await open();
    const background = await scanRaster(page);
    const cropped = scanProject(background, { underlay: { crop: { x: 100, y: 100, width: 1200, height: 800 }, reference: 'Synthetic scan' } });
    await loadText(page, JSON.stringify(cropped));
    await loadDxf(page, planDxf(false));
    const placed = JSON.parse(await save(page));
    await page.locator('#align-keep').click();
    assert.equal(await page.locator('#align-bar').isHidden(), true, 'Keep as placed closes the offer');
    assert.deepEqual(JSON.parse(await save(page)).cameras, placed.cameras, 'Keep as placed moves nothing');
    assert.deepEqual(placed.cameras.map((c) => [c.x, c.y]), cropped.cameras.map((c) => [c.x, c.y]), 'a new base alone moves nothing');

    await loadText(page, JSON.stringify(cropped));
    await loadDxf(page, planDxf(false));
    const v = JSON.parse(await save(page)).vector;
    await page.locator('#align-start').click();
    for (const m of MATCH) { await clickContent(page, scanPoint(m)); await clickContent(page, dxfPoint(v, m)); }
    await page.locator('#align-apply').click();
    assert.equal(await barText(page), 'Positions aligned to the new drawing. The crop was dropped: crop the new drawing again.');
    await page.locator('#align-done').click();
    const aligned = JSON.parse(await save(page)), ppm = aligned.pxPerMetre, H = aligned.content.height;
    // Pointer positions arrive as single-precision floats, so the picked
    // points, and the scale through them, agree to a few parts in 10^8.
    near(ppm / (v.pxPerUnit / 0.001), 1, 1e-6, 'the fit carries the scan\'s scale onto the DXF');
    assert.equal(aligned.scaleEvidence.status, 'estimated', 'a carried scale is an estimate until confirmed');
    assert.equal(aligned.scaleEvidence.method, 'Carried from the previous drawing by a two-point alignment');
    assert.deepEqual(aligned.underlay, { reference: 'Synthetic scan' }, 'the crop is dropped, the reference kept');
    for (const truth of TRUE_POSITIONS) {
      const c = aligned.cameras.find((x) => x.id === truth.id), w = dxfPoint(v, truth.at);
      near(Math.hypot((c.x - w.x) / ppm, (c.y - w.y) / ppm), 0, 0.01, `position ${truth.number} lands within 0.01 m (derived scale)`);
      near(Math.hypot(c.x / ppm - truth.at[0] - v.margin / 1000, (H - c.y) / ppm - truth.at[1] - v.margin / 1000), 0, 0.01, `position ${truth.number} in plan metres`);
    }
    await page.context().close();
  }

  assert.deepEqual(errors, []);
  console.log('Base drawing swap: offer, two-point alignment, Undo, Cancel, carried and declared scale, and the data that follows the positions passed');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
