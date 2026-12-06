// Save to project in live mode, end to end against the real Worker: the
// editor in a browser talks to publicContext behind a local HTTP server that
// stands in for the canonical proxy and for Cloudflare Access, over an
// in-memory R2 bucket. Every sheet and title field the owner edits is
// changed on its own, saved, and read back in a fresh page; a public viewer
// then reads the same publication. All projects are synthetic.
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

// R2 semantics the Worker relies on: strong ETags and conditional puts.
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

// A small grey PNG as the published base drawing.
function png(width, height) {
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0;
  const rows = Buffer.alloc((width + 1) * height, 0xd8); for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const raster = png(400, 300), assetName = createHash('sha256').update(raster).digest('hex') + '.png';
const id = 'a'.repeat(32), latest = 'projects/' + id + '/latest.json';
const project = (meta) => ({
  format: 'camera-plan/6', meta: { production: 'Synthetic hall', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author: 'A. Author', ...meta },
  content: { width: 400, height: 300 }, pxPerMetre: 10, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic', source: 'Synthetic', pxPerMetre: 10 },
  sheet: { paper: 'A3', ratio: 'fit' }, underlay: { crop: { x: 10, y: 10, width: 300, height: 200 } },
  cameras: [{ id: 'p1', number: '1', label: 'Position 1', mount: 'tripodHeavy', x: 150, y: 150, heading: 0, path: [], grip: {} }],
  dimensions: [], nextNumber: 2
});
// Seed the bucket exactly as the Worker itself would have stored it.
function seed(meta = {}) {
  const record = publicRecord({ format: 'sightline-live/1', publication: 'public-view/1', projectId: id, sequence: 1, publishedAt: '2026-01-31T12:00:00.000Z',
    project: project(meta), assets: { background: { name: assetName, bytes: raster.length, width: 400, height: 300 } } }, id);
  store(latest, JSON.stringify(record), { visibility: 'public', assets: JSON.stringify([assetName]) });
}
store('projects/' + id + '/assets/' + assetName, raster, { publicDerivative: '1' });
const stored = () => JSON.parse(data.get(latest).bytes.toString('utf8'));

// The proxy and Access: same-origin requests reach the Worker with the
// canonical Origin, and only the owner's browser carries a signed assertion.
let local = '';
const puts = [];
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
  if (req.method === 'PUT') puts.push(JSON.parse(body.toString('utf8')));
  const response = await publicContext(new Request(ORIGIN + u.pathname.slice('/sightline'.length) + u.search, { method: req.method, headers, body }), env, opts);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
local = `http://127.0.0.1:${server.address().port}`;
const url = `${local}/sightline/#project=${id}`;
const browser = await chromium.launch();
const errors = [];

async function open({ owner, author } = {}) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, acceptDownloads: true });
  if (owner) {
    await context.setExtraHTTPHeaders({ 'x-test-owner': '1' });
    await context.addInitScript(() => sessionStorage.setItem('sightline.owner-intent', '1'));
  }
  if (author) await context.addInitScript((name) => { try { localStorage.setItem('tsg-sightline/author', name); } catch {} }, author);
  await context.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => /· Current( · View only)?$/.test(document.getElementById('live-indicator')?.textContent || ''));
  if (owner) await page.waitForFunction(() => !document.getElementById('live-save').hidden && /· Current$/.test(document.getElementById('live-indicator').textContent));
  return page;
}
const indicator = (page) => page.locator('#live-indicator').textContent();
const sequence = () => stored().sequence;
// Saves through the owner's Save to project and waits for the new sequence.
async function saveToProject(page) {
  const next = sequence() + 1;
  if (await page.locator('#live-save').isDisabled()) return false;
  await page.locator('#action-save-project').click();
  await page.waitForFunction((n) => (document.getElementById('live-indicator').textContent || '').includes(n + ' · Current'), next);
  return true;
}
const cropText = (page) => page.locator('#readout-crop').textContent();
const value = (sel) => (page) => page.locator(sel).inputValue();
const FIELDS = [
  ['production', value('#meta-production'), (p) => p.locator('#meta-production').fill('Edited production')],
  ['venue', value('#meta-venue'), (p) => p.locator('#meta-venue').fill('Edited venue')],
  ['date', value('#meta-date'), (p) => p.locator('#meta-date').fill('2026-02-14')],
  ['revision', value('#meta-revision'), (p) => p.locator('#meta-revision').fill('T2 · Positions moved')],
  ['author', value('#meta-author'), (p) => p.locator('#meta-author').fill('B. Author')],
  ['drawingNumber', value('#meta-drawing-number'), (p) => p.locator('#meta-drawing-number').fill('DWG-0042')],
  ['client', value('#meta-client'), (p) => p.locator('#meta-client').fill('CLIENT A')],
  ['reference', value('#underlay-reference'), (p) => p.locator('#underlay-reference').fill('ORIGINATOR · DWG NO. · DATE')],
  ['notes', value('#meta-notes'), (p) => p.locator('#meta-notes').fill('First owner note\nSecond owner note')],
  ['crop', cropText, async (p) => {
    await p.locator('#action-crop-plan').click();
    await p.locator('[data-crop-handle="se"]').focus();
    await p.keyboard.press('Shift+ArrowLeft');
    await p.keyboard.press('Enter');
  }],
  ['paper', value('#sheet-paper'), (p) => p.locator('#sheet-paper').selectOption('A2')],
  ['ratio', value('#sheet-ratio'), (p) => p.locator('#sheet-ratio').selectOption('200')]
];

try {
  seed();
  const results = [];
  for (const [name, read, edit] of FIELDS) {
    const page = await open({ owner: true });
    await edit(page);
    const expected = await read(page);
    await page.waitForTimeout(100);
    const status = await indicator(page);
    const before = puts.length, saved = await saveToProject(page);
    const sent = puts.length > before ? puts.at(-1) : null;
    await page.context().close();
    const again = await open({ owner: true });
    const reloaded = await read(again);
    await again.context().close();
    results.push({ field: name, status: status.replace(/^.*?· \d+ · /, ''), saved, sentKeys: sent ? Object.keys(sent).join(',') : '-', expected, reloaded, roundTrip: reloaded === expected });
  }
  console.table(results);

  for (const r of results) {
    assert.equal(r.saved, true, `${r.field}: Save to project is possible (status ${r.status})`);
    assert.equal(r.roundTrip, true, `${r.field}: saved value comes back on reload (${JSON.stringify(r.expected)} → ${JSON.stringify(r.reloaded)})`);
  }

  // The owner and a public viewer read the same publication: the viewer
  // sees the published fields, and nothing the owner keeps to himself.
  const readAll = async (page) => Object.fromEntries(await Promise.all(FIELDS.map(async ([name, read]) => [name, await read(page)])));
  const ownerPage = await open({ owner: true });
  const ownerView = await readAll(ownerPage);
  await ownerPage.context().close();
  const viewer = await open();
  const shown = await readAll(viewer);
  const publicJson = await (await fetch(`${local}/sightline/view/project/${id}.json`)).text();
  await viewer.context().close();
  for (const name of ['production', 'venue', 'date', 'revision', 'author', 'crop', 'paper', 'ratio']) assert.equal(shown[name], ownerView[name], `${name} is published`);
  for (const [name, secret] of [['client', 'CLIENT A'], ['notes', 'owner note'], ['drawingNumber', 'DWG-0042'], ['reference', 'ORIGINATOR']]) {
    assert.notEqual(ownerView[name], '', `${name} is the owner's`);
    assert.equal(shown[name], '', `${name} is not shown to a public viewer`);
    assert(!publicJson.includes(secret), `${name} is not in the public publication`);
  }

  // Opening a project saves nothing; a save of the plot alone keeps every
  // title field exactly as stored.
  {
    const before = data.get(latest).bytes.toString('utf8'), count = puts.length;
    const page = await open({ owner: true });
    assert.equal(await page.locator('#live-save').isDisabled(), true, 'an opened project is not dirty');
    await page.locator('#action-save-project').click();
    await page.waitForTimeout(300);
    assert.equal(puts.length, count, 'nothing to save, nothing sent');
    assert.equal(data.get(latest).bytes.toString('utf8'), before);
    await page.locator('#sheet-paper').selectOption('A1');
    assert(await saveToProject(page));
    const after = stored(), was = JSON.parse(before);
    assert.deepEqual(after.project.meta, was.project.meta);
    assert.deepEqual(after.project.underlay, was.project.underlay);
    assert.deepEqual(after.ownerFields, was.ownerFields);
    await page.context().close();
  }

  // The drawing's frame is still not saved over the publication: a logo
  // loaded in the editor is a local source change, as it always was.
  {
    const page = await open({ owner: true });
    await page.locator('#file-logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: raster });
    await page.waitForFunction(() => document.getElementById('live-indicator').textContent.includes('Local source change'));
    assert.equal(await page.locator('#live-save').isDisabled(), true);
    await page.context().close();
  }

  // A value over the Worker's limit is named, and nothing is sent.
  {
    const worker = await import('../worker/private-context.mjs');
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const mirrored = Object.fromEntries(JSON.parse(html.match(/const LIVE_LIMITS=(\[.*?\]);/)[1].replace(/'/g, '"')).map(([k, , n]) => [k, n]));
    assert.deepEqual(mirrored, { ...worker.LIVE_META, ...worker.OWNER_FIELDS }, 'the editor names the Worker\'s own limits');
    const page = await open({ owner: true }), count = puts.length;
    await page.locator('#meta-client').fill('C'.repeat(257));
    await page.locator('#action-save-project').click();
    await page.waitForFunction(() => document.getElementById('hint').textContent === 'Client is too long to save to the project: at most 256 characters.');
    assert.equal(puts.length, count);
    await page.context().close();
  }

  // The remembered author: an empty Drawn by in the owner's editor takes the
  // name this browser remembers, on the sheet before saving and in the
  // project when saved. A viewer never sees it; without one nothing is filled.
  {
    const editor = await open({ owner: true });
    await editor.locator('#meta-author').fill('');
    assert(await saveToProject(editor));
    assert.equal(stored().project.meta.author, '', 'nothing remembered, nothing filled');
    await editor.context().close();

    const sheetText = (page) => page.locator('#layer-titleblock').evaluate((n) => [...n.querySelectorAll('[data-lettering]')].map((t) => t.getAttribute('aria-label')).join('|'));
    const viewer = await open({ author: 'C. Remembered' });
    assert.equal(await viewer.locator('#meta-author').evaluate((n) => n.placeholder), '');
    assert.doesNotMatch(await sheetText(viewer), /C\. Remembered/i, 'a viewer\'s sheet never carries a remembered name');
    await viewer.context().close();

    const owner = await open({ owner: true, author: 'C. Remembered' });
    assert.equal(await owner.locator('#meta-author').inputValue(), '');
    assert.equal(await owner.locator('#meta-author').evaluate((n) => n.placeholder), 'C. Remembered');
    assert.match(await sheetText(owner), /C\. Remembered/i, 'the owner\'s sheet carries it before saving');
    await owner.locator('#meta-drawing-number').fill('DWG-0043');
    assert(await saveToProject(owner));
    assert.equal(puts.at(-1).meta.author, 'C. Remembered', 'Save to project writes the remembered name');
    assert.equal(stored().project.meta.author, 'C. Remembered');
    assert.equal(await owner.locator('#meta-author').inputValue(), 'C. Remembered');
    assert.equal(await owner.locator('#live-save').isDisabled(), true, 'the saved name is not a further change');
    // Every save with a name remembers it.
    await owner.locator('#meta-author').fill('D. Owner');
    assert(await saveToProject(owner));
    assert.equal(await owner.evaluate(() => localStorage.getItem('tsg-sightline/author')), 'D. Owner');
    await owner.context().close();
    const reloaded = await open({ owner: true });
    assert.equal(await reloaded.locator('#meta-author').inputValue(), 'D. Owner');
    await reloaded.context().close();
  }

  assert.deepEqual(errors, []);
  console.log('Live save: every title and sheet field round-trips, the public view keeps its privacy rules, the remembered author is written');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
