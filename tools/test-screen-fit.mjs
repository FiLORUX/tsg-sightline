// The editor on screen, in live mode against the real Worker: the tools,
// the shared project's status, the planning notice and the navigation stand
// outside the plan at every window size, the default view fits the sheet
// (or, in Plan only, the drawing) with an even margin, and the fit follows
// the window, Plan only and the paper until the user zooms. The project has
// the proportions of a stadium plan scanned with wide white margins (2400 by
// 1600 px at 16.71 px/m, 143.6 by 95.7 m), which prints at 1:200 on A1.
// All projects are synthetic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium } from 'playwright';
import { publicContext, publicRecord } from '../worker/public-projects.mjs';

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

// A light grey PNG with a dark rectangle inset by a twentieth: a scan whose
// drawing does not reach its edges. The rectangle's top edge is broken in
// the middle, so it is linework rather than a closed frame: these checks
// are about the uncropped plan, and the frame the editor finds and crops
// to on a supplier's sheet is covered by test-auto-frame.mjs.
function png(width, height) {
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0;
  const rows = Buffer.alloc((width + 1) * height, 0xf0);
  const ix = Math.round(width / 20), iy = Math.round(height / 20);
  for (let y = 0; y < height; y++) {
    rows[y * (width + 1)] = 0;
    const edgeRow = y === iy || y === height - iy, gap = (x) => y === iy && Math.abs(x - width / 2) < 40;
    for (let x = ix; x <= width - ix; x++) if (edgeRow && !gap(x) || ((x === ix || x === width - ix) && y > iy && y < height - iy)) rows[y * (width + 1) + 1 + x] = 0x30;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const W = 2400, H = 1600, PX = 16.714640291524066;
const raster = png(W, H), assetName = createHash('sha256').update(raster).digest('hex') + '.png';
const id = 'b'.repeat(32), latest = 'projects/' + id + '/latest.json';
const cam = (pid, number, mount, x, y, heading) => ({ id: pid, number, label: 'Position ' + number, mount, x, y, heading, path: [], grip: {} });
const project = {
  format: 'camera-plan/6', meta: { production: 'Synthetic arena', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1 · Synthetic review', author: 'A. Author' },
  content: { width: W, height: H }, pxPerMetre: PX, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic', source: 'Synthetic', pxPerMetre: PX },
  sheet: { paper: 'A1', ratio: 'fit' },
  cameras: [cam('p1', '1', 'tripodHeavy', 500, 800, 90), cam('p2', '2', 'tripodDolly', 900, 500, 180), cam('p3', '3', 'tripodEng', 1500, 1000, 270),
    cam('p4', '4', 'steadicam', 1200, 800, 0), cam('p5', '5', 'handheld', 1800, 400, 220)],
  dimensions: [], nextNumber: 6
};
store(latest, JSON.stringify(publicRecord({ format: 'sightline-live/1', publication: 'public-view/1', projectId: id, sequence: 1, publishedAt: '2026-01-31T12:00:00.000Z',
  project, assets: { background: { name: assetName, bytes: raster.length, width: W, height: H } } }, id)), { visibility: 'public', assets: JSON.stringify([assetName]) });
store('projects/' + id + '/assets/' + assetName, raster, { publicDerivative: '1' });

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
const url = `${local}/sightline/#project=${id}`;
const browser = await chromium.launch();
const errors = [];
const NOTICE = 'Camera positions and pose are planning inputs. Confirm against the production drawing and on site; verified scale does not verify placement.';
const MARGIN = 24;

async function open(viewport, { owner = false, touch = false } = {}) {
  const context = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch });
  if (owner) {
    await context.setExtraHTTPHeaders({ 'x-test-owner': '1' });
    await context.addInitScript(() => sessionStorage.setItem('sightline.owner-intent', '1'));
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => /· Current( · View only)?$/.test(document.getElementById('live-indicator')?.textContent || ''));
  if (owner) await page.waitForFunction(() => !document.getElementById('live-save').hidden);
  else await page.waitForFunction(() => !document.getElementById('live-owner').hidden);
  await page.waitForFunction(() => document.getElementById('layer-background').getAttribute('href'));
  await page.waitForTimeout(300);
  return page;
}

// Everything in CSS pixels: the plan's rectangle, the sheet and the view
// boundary as drawn in it, and each piece of chrome.
const screen = (page) => page.evaluate(() => {
  const box = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const shown = (sel) => { const n = document.querySelector(sel); if (!n || n.hidden || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden') return null; return box(n); };
  const m = document.getElementById('viewport').transform.baseVal.consolidate().matrix;
  return {
    plan: box(document.getElementById('plan')),
    sheet: box(document.getElementById('sheet-rect')),
    view: box(document.querySelector('#layer-viewframe [data-sheet="view-frame"]')),
    k: m.a,
    ratio: document.getElementById('layer-sheet').dataset.ratio,
    chrome: { toolbar: shown('.toolbar'), status: shown('#live-status'), notice: shown('#placement-notice'), zoom: shown('.zoom-controls'), scale: shown('.scale-bar') },
    notice: document.getElementById('placement-notice').textContent
  };
});
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const clip = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) }; };

// The chrome is on screen, outside the plan's rectangle, so it covers no
// part of the sheet or of the drawing wherever the view puts them.
function chromeClear(s, at) {
  for (const [name, r] of Object.entries(s.chrome)) {
    assert.ok(r && r.w > 0 && r.h > 0, `${at}: ${name} shown`);
    assert.equal(overlap(r, s.plan), 0, `${at}: ${name} outside the plan's rectangle`);
    assert.equal(overlap(r, clip(s.sheet, s.plan)), 0, `${at}: ${name} clear of the sheet`);
    assert.equal(overlap(r, clip(s.view, s.plan)), 0, `${at}: ${name} clear of the drawing`);
  }
  assert.equal(s.notice, NOTICE, `${at}: the planning notice keeps its wording`);
}
// A fit: the target inside the plan with at least the margin all round,
// centred both ways, and the margin met exactly on the binding axis.
function fitted(target, plan, at) {
  const l = target.x - plan.x, r = plan.x + plan.w - target.x - target.w, t = target.y - plan.y, b = plan.y + plan.h - target.y - target.h;
  const d = `l ${l.toFixed(1)} r ${r.toFixed(1)} t ${t.toFixed(1)} b ${b.toFixed(1)}`;
  assert.ok(Math.min(l, r, t, b) >= MARGIN - 0.6, `${at}: margin of at least ${MARGIN} px (${d})`);
  assert.ok(Math.abs(l - r) <= 1 && Math.abs(t - b) <= 1, `${at}: centred (${d})`);
  assert.ok(Math.abs(Math.min(l, r, t, b) - MARGIN) <= 0.6, `${at}: fills the plan to the margin (${d})`);
}

try {
  const VIEWPORTS = [
    [{ width: 1440, height: 900 }], [{ width: 1512, height: 860 }], [{ width: 1728, height: 1000 }],
    [{ width: 1000, height: 760 }], [{ width: 1920, height: 1080 }], [{ width: 2560, height: 1300 }], [{ width: 1180, height: 820 }, true],
    [{ width: 820, height: 1180 }, true], [{ width: 390, height: 844 }, true]
  ];
  for (const [viewport, touch] of VIEWPORTS) for (const owner of [true, false]) {
    const at = `${viewport.width}x${viewport.height} ${owner ? 'owner' : 'public'}`;
    const page = await open(viewport, { owner, touch });
    let s = await screen(page);
    assert.equal(s.ratio, '200', `${at}: the stadium-sized plan prints at 1:200 on A1`);
    chromeClear(s, at);
    fitted(s.sheet, s.plan, `${at} sheet`);
    // Plan only fits the drawing, and the sheet again when the panel returns.
    await page.locator('#action-plan-only').click();
    await page.waitForTimeout(300);
    s = await screen(page);
    chromeClear(s, at + ' Plan only');
    fitted(s.view, s.plan, `${at} Plan only, the drawing`);
    await page.locator('#action-plan-only').click();
    await page.waitForTimeout(300);
    s = await screen(page);
    fitted(s.sheet, s.plan, `${at} panel back`);
    await page.context().close();
  }

  // The transient bars float over the plan alone, never over the header or
  // the footer, whatever height those take: the mode bar and a hint while
  // measuring, the restore bar, and on a wide screen the previs pane.
  for (const [viewport, touch] of [[{ width: 1000, height: 760 }], [{ width: 1440, height: 900 }], [{ width: 390, height: 844 }, true]]) {
    const at = `${viewport.width}x${viewport.height} transient`;
    const page = await open(viewport, { owner: true, touch });
    await page.locator('#mode-measure').click();
    await page.evaluate(() => {
      const hint = document.getElementById('hint'); hint.textContent = 'Set installed boom length in Spatial boom configuration.'; hint.classList.add('is-visible');
      document.getElementById('restore-bar').hidden = false;
    });
    await page.waitForTimeout(200);
    const bars = await page.evaluate(() => Object.fromEntries(['#plan', '#mode-bar', '#hint', '#restore-bar', '.plan-header', '#placement-notice', '.plan-controls'].map((sel) => {
      const r = document.querySelector(sel).getBoundingClientRect(); return [sel, { x: r.x, y: r.y, w: r.width, h: r.height }];
    })));
    const inside = (r, p) => r.x >= p.x - 0.5 && r.y >= p.y - 0.5 && r.x + r.w <= p.x + p.w + 0.5 && r.y + r.h <= p.y + p.h + 0.5;
    for (const sel of ['#mode-bar', '#hint', '#restore-bar']) assert.ok(inside(bars[sel], bars['#plan']), `${at}: ${sel} within the plan (${JSON.stringify(bars[sel])} in ${JSON.stringify(bars['#plan'])})`);
    // The footer never squeezes the notice into a narrow column.
    if (!touch) assert.ok(bars['#placement-notice'].w >= 400, `${at}: the notice is at least 400 px wide (${bars['#placement-notice'].w})`);
    if (viewport.width > 900) {
      await page.locator('#action-previs').click();
      await page.waitForTimeout(300);
      const pane = await page.locator('#previs-pane').boundingBox(), plan = await page.locator('#plan').boundingBox();
      assert.ok(inside({ x: pane.x, y: pane.y, w: pane.width, h: pane.height }, { x: plan.x, y: plan.y, w: plan.width, h: plan.height }), `${at}: the previs pane stands within the plan, clear of the footer`);
    }
    await page.context().close();
  }

  // The fit follows the window and the paper until the user zooms; then the
  // user's view stays as it was.
  const page = await open({ width: 1440, height: 900 }, { owner: true });
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.waitForTimeout(300);
  let s = await screen(page);
  fitted(s.sheet, s.plan, 'after a resize');
  await page.locator('#sheet-paper').selectOption('A3');
  await page.waitForTimeout(200);
  s = await screen(page);
  fitted(s.sheet, s.plan, 'after a paper change');
  await page.locator('#sheet-paper').selectOption('A1');
  await page.waitForTimeout(200);
  await page.locator('#action-zoom-in').click();
  const zoomed = (await screen(page)).k;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  s = await screen(page);
  assert.ok(Math.abs(s.k - zoomed) < 1e-9, 'a zoomed view keeps its zoom through a resize');
  await page.locator('#sheet-paper').selectOption('A2');
  await page.waitForTimeout(200);
  assert.ok(Math.abs((await screen(page)).k - zoomed) < 1e-9, 'a zoomed view keeps its zoom through a paper change');
  await page.locator('#action-fit').click();
  fitted((await screen(page)).sheet, (await screen(page)).plan, 'Fit after zooming');
  await page.context().close();

  assert.deepEqual(errors, []);
  console.log('Screen fit: chrome outside the plan at nine window sizes, transient bars within the plan, owner and public; an even 24 px fit of the sheet and, in Plan only, of the drawing; the fit follows window, panel and paper until a zoom; 1:200 on A1 passed');
} finally {
  await browser.close();
  server.close();
}
