// The frame the editor finds on a raster base drawing, in the browser: a
// supplier's sheet opened without a crop is cropped to its own viewport on
// screen, in the saved file, the exported SVG and the print copy; Clear
// crop is remembered as an explicit "no crop"; a raster without a frame is
// left whole and its file untouched. Then in live mode against the real
// Worker: a viewer sees the detected crop and cannot change it, the
// publication carries it only once the owner saves, and the owner's
// cleared choice is published too. Every drawing and project is invented.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { publicContext, publicRecord } from '../worker/public-projects.mjs';
import { supplierSheet, pngOf, VIEWPORT } from './frame-fixture.mjs';

const OWNER = 'david@thast.se', ORIGIN = 'https://tsg.thast.live', issuer = 'https://test-team.cloudflareaccess.com', aud = 'test';
const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey); jwk.kid = 'test'; jwk.alg = 'RS256';
const b64 = (x) => Buffer.from(x).toString('base64url');
async function jwt(email) {
  const text = b64(JSON.stringify({ alg: 'RS256', kid: 'test' })) + '.' + b64(JSON.stringify({ iss: issuer, aud: [aud], email, exp: Date.now() / 1000 + 3600 }));
  return text + '.' + b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(text)));
}
const ownerToken = await jwt(OWNER);
const opts = { fetcher: async () => Response.json({ keys: [jwk] }), clock: Date.now };

const data = new Map(); let serial = 0;
const store = (k, bytes, meta = {}) => data.set(k, { bytes: Buffer.from(bytes), meta, etag: 'v' + (++serial) });
const obj = (o) => ({ size: o.bytes.length, body: new Response(o.bytes).body, etag: o.etag, httpEtag: '"' + o.etag + '"', customMetadata: o.meta });
const bucket = {
  async get(k) { return data.has(k) ? obj(data.get(k)) : null; },
  async head(k) { return data.has(k) ? obj(data.get(k)) : null; },
  async put(k, bytes, o) {
    const old = data.get(k);
    if (o.onlyIf?.etagDoesNotMatch === '*' && old || o.onlyIf?.etagMatches && old?.etag !== o.onlyIf.etagMatches) return null;
    store(k, bytes, o.customMetadata); return obj(data.get(k));
  }
};
const env = { SIGHTLINE_CONTEXTS: bucket, SIGHTLINE_ACCESS_ISSUER: issuer, SIGHTLINE_ACCESS_AUD: aud };

// The supplier's sheet, and the same plan with no frame, as PNG files.
const W = 2400, H = 1600, PX = 16.7;
const sheetPng = pngOf(supplierSheet()), planPng = pngOf(supplierSheet({ frame: false }));
const dataUrl = (png) => 'data:image/png;base64,' + png.toString('base64');
const DETECTED = `Crop: detected frame · x ${VIEWPORT.x}, y ${VIEWPORT.y} · ${VIEWPORT.width} × ${VIEWPORT.height} px`;
const SAVED = `Crop x ${VIEWPORT.x}, y ${VIEWPORT.y} · ${VIEWPORT.width} × ${VIEWPORT.height} px`;
// A position at the foot of the plan aimed down, so its coverage runs past
// the viewport over the title block band: the clip is what stops it.
const cameras = [{ id: 'p1', number: '1', label: 'Position 1', mount: 'tripodHeavy', x: 1100, y: 1250, heading: 180, headPan: 0, wide: 4.5, tele: 63,
  imagerId: 'b4', imagerWidth: 9.59, throwMetres: 30, height: 2, path: [], grip: {} }];
const project = (href, extra = {}) => ({
  format: 'camera-plan/6', meta: { production: 'Synthetic arena', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author: 'A. Author' },
  content: { width: W, height: H }, pxPerMetre: PX, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic', source: 'Synthetic', pxPerMetre: PX },
  sheet: { paper: 'A1', ratio: 'fit' }, background: href ? { href, width: W, height: H } : null, cameras, dimensions: [], nextNumber: 2, ...extra
});

const assetName = createHash('sha256').update(sheetPng).digest('hex') + '.png';
const id = 'b'.repeat(32), latest = 'projects/' + id + '/latest.json';
store(latest, JSON.stringify(publicRecord({ format: 'sightline-live/1', publication: 'public-view/1', projectId: id, sequence: 1, publishedAt: '2026-01-31T12:00:00.000Z',
  project: { ...project(null), background: null }, assets: { background: { name: assetName, bytes: sheetPng.length, width: W, height: H } } }, id)),
  { visibility: 'public', assets: JSON.stringify([assetName]) });
store('projects/' + id + '/assets/' + assetName, sheetPng, { publicDerivative: '1' });
const stored = () => JSON.parse(data.get(latest).bytes.toString('utf8'));

let local = '';
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const file = u.pathname === '/sightline/' ? 'index.html' : u.pathname === '/sightline/geometry-worker.js' ? 'geometry-worker.js' : null;
  if (file) {
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'text/javascript' });
    res.end(await readFile(new URL('../' + file, import.meta.url))); return;
  }
  if (!u.pathname.startsWith('/sightline/')) { res.writeHead(404); res.end(); return; }
  const chunks = []; for await (const c of req) chunks.push(c);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['host', 'origin', 'x-test-owner', 'connection'].includes(k)) headers.set(k, v);
  if (req.headers.origin === local) headers.set('Origin', ORIGIN);
  if (req.headers['x-test-owner'] === '1') headers.set('CF-Access-Jwt-Assertion', ownerToken);
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
  const response = await publicContext(new Request(ORIGIN + u.pathname.slice('/sightline'.length) + u.search, { method: req.method, headers, body }), env, opts);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
local = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const errors = [];

async function open({ live = false, owner = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, acceptDownloads: true });
  if (owner) {
    await context.setExtraHTTPHeaders({ 'x-test-owner': '1' });
    await context.addInitScript(() => sessionStorage.setItem('sightline.owner-intent', '1'));
  }
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: undefined });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${local}/sightline/${live ? '#project=' + id : ''}`);
  if (live) {
    await page.waitForFunction(() => document.getElementById('live-status').dataset.state === 'ready' && document.getElementById('layer-background').getAttribute('href'));
    if (owner) await page.waitForFunction(() => !document.getElementById('live-save').hidden);
  }
  return page;
}
let loads = 0;
const loadText = async (page, text) => {
  const name = `fixture-${++loads}.json`;
  await page.locator('#file-project').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction((n) => document.getElementById('hint').textContent === 'Opened ' + n, name);
};
const download = async (page, id) => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()]);
  return readFile(await d.path(), 'utf8');
};
const save = (page) => download(page, 'action-save-project');
const cropText = (page) => page.locator('#readout-crop').textContent();
const waitCrop = (page, text) => page.waitForFunction((t) => document.getElementById('readout-crop').textContent === t, text);
const rectOf = (page, selector) => page.locator(selector).evaluate((n) => ['x', 'y', 'width', 'height'].map((a) => +n.getAttribute(a)));
const asArray = (r) => [r.x, r.y, r.width, r.height];
const WHOLE = [0, 0, W, H];
// The pixel size of a PNG data URL, from its header.
const pngSize = (href) => { const b = Buffer.from(href.slice(href.indexOf(',') + 1, href.indexOf(',') + 64), 'base64'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

try {
  // ---- A supplier's sheet without a crop: the viewport is found ----------
  {
    const page = await open();
    const text = JSON.stringify(project(dataUrl(sheetPng)), null, 2);
    await loadText(page, text);
    await waitCrop(page, DETECTED);
    assert.deepEqual(await rectOf(page, '#drawing-clip-rect'), asArray(VIEWPORT), 'coverage is clipped to the detected frame');
    assert.deepEqual(await rectOf(page, '#underlay-clip-rect'), asArray(VIEWPORT), 'the raster is cut at the detected frame');
    assert.equal(await page.locator('#layer-cones').getAttribute('clip-path'), 'url(#drawing-clip)');
    assert.equal(await page.locator('#action-clear-crop').isDisabled(), false, 'a detected crop can be cleared');
    assert.equal(await page.locator('#action-crop-plan').isDisabled(), false, 'a detected crop can be adjusted');
    const href = await page.locator('#layer-background').getAttribute('href');
    assert.deepEqual(pngSize(href), [VIEWPORT.width, VIEWPORT.height], 'only the viewport\'s pixels are drawn');

    // Exports carry the crop before anything is saved.
    const svg = await download(page, 'action-export-svg');
    const image = svg.match(/<image[^>]*id="layer-background"[^>]*>/)[0];
    assert.deepEqual(pngSize(image.match(/href="([^"]+)"/)[1]), [VIEWPORT.width, VIEWPORT.height], 'the exported SVG embeds only the viewport');
    assert.match(svg, new RegExp(`<rect id="drawing-clip-rect" x="${VIEWPORT.x}" y="${VIEWPORT.y}" width="${VIEWPORT.width}" height="${VIEWPORT.height}"`), 'the exported coverage clip is the viewport');
    await page.evaluate(() => { window.print = () => {}; });
    await page.locator('#action-print').click();
    await page.waitForFunction(() => document.querySelector('#print-sheet image'));
    const printed = await page.evaluate(() => [...document.querySelectorAll('#print-sheet image')].map((n) => n.getAttribute('href') || n.href.baseVal).filter((h) => h.startsWith('data:image/png')));
    assert.ok(printed.length >= 1 && printed.every((h) => pngSize(h)[0] !== W), 'the print copy carries no whole raster');
    assert.ok(printed.some((h) => pngSize(h).join() === [VIEWPORT.width, VIEWPORT.height].join()), 'the print copy carries the viewport');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));

    // Crop plan starts from the detected frame; Esc leaves it detected.
    await page.locator('#action-crop-plan').click();
    assert.equal(await cropText(page), SAVED, 'crop mode opens on the detected rectangle');
    await page.keyboard.press('Escape');
    assert.equal(await cropText(page), DETECTED);

    // A save writes it as an ordinary crop, and the sheet now holds it.
    const saved = JSON.parse(await save(page));
    assert.deepEqual(saved.underlay, { crop: { ...VIEWPORT } }, 'the detected frame is saved as the crop');
    assert.equal(await cropText(page), SAVED, 'once saved, the crop is the project\'s own');
    await loadText(page, JSON.stringify(saved, null, 2));
    assert.equal(await save(page), JSON.stringify(saved, null, 2), 'the saved crop round-trips byte for byte');
    await page.context().close();
  }

  // ---- Clear crop is remembered as "no crop" -----------------------------
  {
    const page = await open();
    await loadText(page, JSON.stringify(project(dataUrl(sheetPng))));
    await waitCrop(page, DETECTED);
    await page.locator('#action-clear-crop').click();
    assert.equal(await cropText(page), '');
    assert.deepEqual(await rectOf(page, '#drawing-clip-rect'), WHOLE, 'cleared: the whole raster');
    assert.equal(await page.locator('#action-clear-crop').isDisabled(), true);
    const text = await save(page);
    assert.deepEqual(JSON.parse(text).underlay, { crop: null }, 'the cleared choice is written as an explicit "no crop"');
    await loadText(page, text);
    await page.waitForFunction(() => document.getElementById('layer-background').getAttribute('href'));
    await page.waitForTimeout(300);
    assert.equal(await cropText(page), '', 'the frame is not applied again on opening');
    assert.deepEqual(await rectOf(page, '#drawing-clip-rect'), WHOLE);
    assert.equal(await save(page), text, 'and the file round-trips byte for byte');
    const svg = await download(page, 'action-export-svg');
    assert.deepEqual(pngSize(svg.match(/<image[^>]*id="layer-background"[^>]*>/)[0].match(/href="([^"]+)"/)[1]), [W, H], 'the export shows the whole raster');
    // Crop plan finished on the whole raster keeps "no crop"; a drawn crop
    // replaces it.
    await page.locator('#action-crop-plan').click();
    await page.keyboard.press('Enter');
    assert.deepEqual(JSON.parse(await save(page)).underlay, { crop: null });
    await page.locator('#action-crop-plan').click();
    await page.locator('[data-crop-handle="se"]').focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Enter');
    assert.deepEqual(JSON.parse(await save(page)).underlay, { crop: { x: 0, y: 0, width: W - 10, height: H } }, 'a crop drawn after clearing is saved');
    await page.context().close();
  }

  // ---- Crop plan widened to the whole raster records "no crop" -----------
  {
    const page = await open();
    await loadText(page, JSON.stringify(project(dataUrl(sheetPng))));
    await waitCrop(page, DETECTED);
    await page.locator('#action-crop-plan').click();
    for (const [handle, key] of [['nw', 'ArrowLeft'], ['nw', 'ArrowUp'], ['se', 'ArrowRight'], ['se', 'ArrowDown']]) {
      await page.locator(`[data-crop-handle="${handle}"]`).focus();
      for (let i = 0; i < 40; i++) await page.keyboard.press('Shift+' + key);
    }
    assert.equal(await cropText(page), `Crop x 0, y 0 · ${W} × ${H} px`);
    await page.keyboard.press('Enter');
    assert.equal(await cropText(page), '');
    assert.deepEqual(JSON.parse(await save(page)).underlay, { crop: null }, 'the whole raster chosen in crop mode is "no crop"');
    await page.context().close();
  }

  // ---- A raster without a frame is left whole and its file untouched -----
  {
    const page = await open();
    const text = JSON.stringify(project(dataUrl(planPng)), null, 2);
    await loadText(page, text);
    await page.waitForFunction(() => document.getElementById('layer-background').getAttribute('href'));
    await page.waitForTimeout(500);
    assert.equal(await cropText(page), '');
    assert.deepEqual(await rectOf(page, '#drawing-clip-rect'), WHOLE);
    assert.equal(await page.locator('#action-clear-crop').isDisabled(), true);
    const first = await save(page);
    assert.equal('underlay' in JSON.parse(first), false, 'nothing is written into a project whose raster has no frame');
    await loadText(page, first);
    assert.equal(await save(page), first, 'and it round-trips byte for byte');
    await page.context().close();
  }

  // ---- Live: viewer, owner save, cleared choice published ----------------
  {
    const viewer = await open({ live: true });
    await waitCrop(viewer, DETECTED);
    assert.deepEqual(await rectOf(viewer, '#drawing-clip-rect'), asArray(VIEWPORT), 'a viewer sees the detected crop on screen');
    assert.match(await viewer.locator('#live-indicator').textContent(), /· Current · View only$/, 'detection is no local draft for a viewer');
    assert.equal(await viewer.locator('#action-crop-plan').isDisabled(), true, 'a viewer cannot adjust it');
    assert.equal(await viewer.locator('#action-clear-crop').isDisabled(), true, 'a viewer cannot clear it');
    assert.equal('underlay' in stored().project, false, 'the publication holds no crop until the owner saves');
    // The default view is fitted to the sheet laid out round the detected
    // crop, not left where the uncropped sheet stood.
    const fit = await viewer.evaluate(() => {
      const p = document.getElementById('plan').getBoundingClientRect(), s = document.getElementById('sheet-rect').getBoundingClientRect();
      return { l: s.left - p.left, r: p.right - s.right, t: s.top - p.top, b: p.bottom - s.bottom };
    });
    assert.ok(Math.abs(fit.l - fit.r) <= 1 && Math.abs(fit.t - fit.b) <= 1 && Math.min(fit.l, fit.r, fit.t, fit.b) >= 23, 'a viewer\'s default view is centred on the cropped sheet: ' + JSON.stringify(fit));
    await viewer.context().close();

    const owner = await open({ live: true, owner: true });
    await waitCrop(owner, DETECTED);
    await owner.waitForFunction(() => /· Unsaved changes$/.test(document.getElementById('live-indicator').textContent));
    assert.equal(await owner.locator('#live-save').isDisabled(), false, 'the owner is offered Save to project');
    await owner.locator('#action-save-project').click();
    await owner.waitForFunction(() => /2 · Current$/.test(document.getElementById('live-indicator').textContent));
    assert.deepEqual(stored().project.underlay, { crop: { ...VIEWPORT } }, 'the owner\'s save publishes the detected frame as the crop');
    assert.equal(await cropText(owner), SAVED);
    await owner.locator('#action-clear-crop').click();
    await owner.waitForFunction(() => /· Unsaved changes$/.test(document.getElementById('live-indicator').textContent));
    await owner.locator('#action-save-project').click();
    await owner.waitForFunction(() => /3 · Current$/.test(document.getElementById('live-indicator').textContent));
    assert.deepEqual(stored().project.underlay, { crop: null }, 'the owner\'s cleared choice is published as "no crop"');
    await owner.context().close();

    const again = await open({ live: true });
    await again.waitForTimeout(500);
    assert.equal(await cropText(again), '', 'a viewer then sees the whole raster');
    assert.deepEqual(await rectOf(again, '#drawing-clip-rect'), WHOLE);
    await again.context().close();
  }

  assert.deepEqual(errors, []);
  console.log('Raster frame in the editor: detected crop on screen and in every export, saved as a crop, cleared as "no crop", viewer and owner in live mode passed');
} finally {
  await browser.close();
  server.close();
}
