// Save to project under the timings an owner meets in a real browser, end to
// end against the real Worker: the sheet notes, the client and the drawing
// number typed and saved at once, typed and left, typed while a save is in
// flight, and saved while the editor is still reading the publication (the
// window regaining focus starts such a read). A second tab, the live change
// channel, a reload and the SVG export are checked for any path that could
// put older notes back. The change channel is a minimal local WebSocket that
// stands in for the ProjectEvents Durable Object. All projects are synthetic.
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

// The change channel: the Worker's notify() reaches every open socket.
const sockets = new Set();
const frame = (text) => { const b = Buffer.from(text); return Buffer.concat([Buffer.from([0x81, b.length]), b]); };
const events = { idFromName: (n) => n, get: () => ({ async fetch(u) {
  if (new URL(u).pathname === '/changed') for (const s of sockets) s.write(frame('changed'));
  return new Response(null, { status: 204 });
} }) };
const env = { SIGHTLINE_CONTEXTS: bucket, SIGHTLINE_ACCESS_ISSUER: issuer, SIGHTLINE_ACCESS_AUD: aud, SIGHTLINE_EVENTS: events };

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
const id = 'b'.repeat(32), latest = 'projects/' + id + '/latest.json';
const OLD = 'First synthetic note, not yet approved.';
function seed() {
  const record = publicRecord({ format: 'sightline-live/1', publication: 'public-view/1', projectId: id, sequence: 1, publishedAt: '2026-01-31T12:00:00.000Z',
    project: { format: 'camera-plan/6', meta: { production: 'Synthetic hall', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author: 'A. Author' },
      content: { width: 400, height: 300 }, pxPerMetre: 10, calibrated: true,
      scaleEvidence: { status: 'verified', method: 'Synthetic', source: 'Synthetic', pxPerMetre: 10 },
      sheet: { paper: 'A3', ratio: 'fit' }, underlay: { crop: { x: 10, y: 10, width: 300, height: 200 } },
      cameras: [{ id: 'p1', number: '1', label: 'Position 1', mount: 'tripodHeavy', x: 150, y: 150, heading: 0, path: [], grip: {} }],
      dimensions: [], nextNumber: 2 },
    assets: { background: { name: assetName, bytes: raster.length, width: 400, height: 300 } } }, id);
  store(latest, JSON.stringify({ ...record, ownerFields: { notes: OLD, client: 'Client one', drawingNumber: 'DWG-1' } }), { visibility: 'public', assets: JSON.stringify([assetName]) });
}
store('projects/' + id + '/assets/' + assetName, raster, { publicDerivative: '1' });
const stored = () => JSON.parse(data.get(latest).bytes.toString('utf8'));

// Gates hold a response back so a test can act while it is in flight.
const gates = { ownerRead: null, put: null };
const hold = () => { let open; const p = new Promise((r) => { open = r; }); p.open = open; p.reached = false; return p; };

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
  const admin = u.pathname.startsWith('/sightline/context/admin/project/');
  const gate = admin && req.method === 'GET' ? gates.ownerRead : req.method === 'PUT' ? gates.put : null;
  if (req.method === 'PUT') puts.push(JSON.parse(body.toString('utf8')));
  // A held read is answered from the version current when it arrived, as a
  // read already under way would be.
  const response = await publicContext(new Request(ORIGIN + u.pathname.slice('/sightline'.length) + u.search, { method: req.method, headers, body }), env, opts);
  const bytes = response.body ? Buffer.from(await response.arrayBuffer()) : undefined;
  if (gate) { gate.reached = true; await gate; }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(bytes);
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => sockets.delete(socket));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
local = `http://127.0.0.1:${server.address().port}`;
const url = `${local}/sightline/#project=${id}`;
const browser = await chromium.launch();
const errors = [];

async function open(context) {
  context ??= await ownerContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => !document.getElementById('live-save').hidden && /· Current$/.test(document.getElementById('live-indicator').textContent));
  return page;
}
async function ownerContext() {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, acceptDownloads: true });
  await context.setExtraHTTPHeaders({ 'x-test-owner': '1' });
  await context.addInitScript(() => sessionStorage.setItem('sightline.owner-intent', '1'));
  return context;
}
const indicator = (page) => page.locator('#live-indicator').textContent();
const settled = (page, sequence) => page.waitForFunction((n) => (document.getElementById('live-indicator').textContent || '').endsWith('· ' + n + ' · Current'), sequence, { timeout: 5000 });
const NEW = 'SYNTHETIC NOTE APPROVED. SECOND LINE APPROVED.';

try {
  seed();
  const results = [];

  // a) Typed and saved at once, by the button and by the keyboard, for each
  // of the owner's three fields.
  for (const [field, selector, value] of [['notes', '#meta-notes', NEW], ['client', '#meta-client', 'Client two'], ['drawingNumber', '#meta-drawing-number', 'DWG-2']]) {
    for (const how of ['button', 'keyboard']) {
      const page = await open(), next = stored().sequence + 1;
      await page.locator(selector).fill('');
      await page.locator(selector).pressSequentially(value + ' ' + how, { delay: 5 });
      const status = (await indicator(page)).replace(/^.*?· \d+ · /, '');
      if (how === 'button') await page.locator('#live-save').click(); else await page.locator(selector).press('ControlOrMeta+s');
      await settled(page, next);
      assert.equal(status, 'Unsaved changes', `${field}: typing marks the project changed`);
      assert.equal(puts.at(-1).meta[field], value + ' ' + how, `${field}: the save carries what was typed (${how})`);
      assert.equal(stored().ownerFields[field], value + ' ' + how, `${field}: stored (${how})`);
      results.push({ case: `${field} typed, saved at once by ${how}`, ok: true });
      await page.context().close();
    }
  }

  // a) Typed, then the field left (blur), then saved.
  {
    const page = await open(), next = stored().sequence + 1;
    await page.locator('#meta-notes').fill(NEW + ' blurred');
    await page.locator('#meta-client').focus();
    await page.locator('#plan').click({ position: { x: 5, y: 5 } }).catch(() => {});
    assert.match(await indicator(page), /Unsaved changes$/);
    await page.locator('#live-save').click();
    await settled(page, next);
    assert.equal(stored().ownerFields.notes, NEW + ' blurred');
    results.push({ case: 'notes typed, field left, then saved', ok: true });
    await page.context().close();
  }

  // a) Typed while a save is in flight: the save carries what was there when
  // it was pressed, the rest stays an unsaved change and the next save
  // carries it.
  {
    const page = await open(), next = stored().sequence + 1;
    await page.locator('#meta-notes').fill('In flight one');
    gates.put = hold();
    await page.locator('#live-save').click();
    await page.waitForFunction(() => /Saving…$/.test(document.getElementById('live-indicator').textContent));
    await page.locator('#meta-notes').press('End');
    await page.locator('#meta-notes').pressSequentially(' and two', { delay: 5 });
    gates.put.open(); gates.put = null;
    await page.waitForFunction((n) => document.getElementById('live-indicator').textContent.includes('· ' + n + ' · '), next);
    await page.waitForFunction(() => /Unsaved changes$/.test(document.getElementById('live-indicator').textContent));
    assert.equal(stored().ownerFields.notes, 'In flight one');
    await page.locator('#live-save').click();
    await settled(page, next + 1);
    assert.equal(stored().ownerFields.notes, 'In flight one and two');
    results.push({ case: 'notes typed during a save in flight', ok: true });
    await page.context().close();
  }

  // a) Save pressed while the editor is reading the publication. Returning
  // to the window (focus) starts such a read; the first click into the
  // window is the Save itself. The save must not be lost in silence.
  {
    const page = await open(), next = stored().sequence + 1;
    await page.locator('#meta-notes').fill('Saved while reading');
    gates.ownerRead = hold();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const deadline = Date.now() + 3000; while (!gates.ownerRead.reached && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert(gates.ownerRead.reached, 'the focus read is under way');
    const count = puts.length;
    await page.locator('#action-save-project').click();
    await page.waitForTimeout(150);
    assert.equal(puts.length, count, 'nothing is sent while the read is under way');
    const waiting = await indicator(page);
    gates.ownerRead.open(); gates.ownerRead = null;
    let saved = true;
    try { await settled(page, next); } catch { saved = false; }
    results.push({ case: 'Save to project pressed during a read in flight', ok: saved, puts: puts.length - count, indicator: await indicator(page), stored: stored().ownerFields.notes });
    assert(saved, 'a Save pressed during a read is carried out once the read is done: ' + await indicator(page));
    assert.equal(stored().ownerFields.notes, 'Saved while reading');
    assert.match(waiting, /Saving…$/, 'the waiting save is shown as saving');
    await page.context().close();
  }

  // a) Save pressed again while the first save is still in flight: the
  // second press carries what was typed after the first.
  {
    const page = await open(), next = stored().sequence + 1;
    await page.locator('#meta-notes').fill('Twice one');
    gates.put = hold();
    await page.locator('#action-save-project').click();
    await page.waitForFunction(() => /Saving…$/.test(document.getElementById('live-indicator').textContent));
    await page.locator('#meta-notes').fill('Twice two');
    await page.locator('#meta-notes').press('ControlOrMeta+s');
    await page.waitForTimeout(100);
    gates.put.open(); gates.put = null;
    let saved = true;
    try { await settled(page, next + 1); } catch { saved = false; }
    results.push({ case: 'Save pressed again during a save in flight', ok: saved, indicator: await indicator(page), stored: stored().ownerFields.notes });
    assert(saved, 'the second Save is carried out after the first: ' + await indicator(page));
    assert.equal(stored().ownerFields.notes, 'Twice two');
    await page.context().close();
  }

  // b) A second tab: a clean tab takes the newer notes from the change
  // channel; a tab with its own unsaved change is held as a conflict and
  // cannot write its older notes back.
  {
    const a = await open(), b = await open(), c = await open();
    await c.locator('#meta-drawing-number').fill('DWG-from-stale-tab');
    const next = stored().sequence + 1;
    await a.locator('#meta-notes').fill('Newest from tab A');
    await a.locator('#live-save').click();
    await settled(a, next);
    await b.waitForFunction(() => document.getElementById('meta-notes').value === 'Newest from tab A', null, { timeout: 5000 });
    await settled(b, next);
    await c.waitForFunction(() => /update available$/.test(document.getElementById('live-indicator').textContent), null, { timeout: 5000 });
    assert.equal(await c.locator('#live-save').isDisabled(), true, 'a stale tab cannot save');
    const count = puts.length;
    await c.locator('#action-save-project').click();
    await c.locator('#meta-notes').press('ControlOrMeta+s');
    await c.waitForTimeout(300);
    assert.equal(puts.length, count, 'nothing is sent from the stale tab');
    assert.match(await c.locator('#hint').textContent(), /^Not saved: a newer publication exists/, 'the stale tab says why nothing was saved');
    assert.equal(stored().ownerFields.notes, 'Newest from tab A');
    // A stale If-Match is refused by the Worker even if a client tried.
    const forced = await c.evaluate(async (path) => (await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"v1"' }, body: '{}' })).status, `${local}/sightline/context/admin/project/${id}.json`);
    assert.equal(forced, 412);
    results.push({ case: 'second tab: clean tab updates, stale tab held as conflict', ok: true });
    for (const p of [a, b, c]) await p.context().close();
  }

  // b) and c) A reload shows the stored notes; nothing in this browser's
  // storage holds a draft of a live project, so nothing older is restored.
  {
    const context = await ownerContext();
    const page = await open(context);
    await page.locator('#meta-notes').fill('Typed, never saved');
    await page.waitForTimeout(1200);
    const storage = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));
    assert(!Object.values(storage).some((v) => v.includes('Typed, never saved')), 'no local draft of a live project is kept: ' + Object.keys(storage).join(','));
    await page.reload();
    await page.waitForFunction(() => /· Current$/.test(document.getElementById('live-indicator').textContent));
    assert.equal(await page.locator('#meta-notes').inputValue(), stored().ownerFields.notes);
    assert.equal(await page.locator('#restore-bar').isHidden(), true);
    results.push({ case: 'reload: stored notes shown, no local draft', ok: true, storageKeys: Object.keys(storage).join(',') || '-' });

    // The SVG export letters the notes the field holds at that moment.
    await page.locator('#meta-notes').fill('Exported note');
    const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#action-export-svg').click()]);
    const svg = await readFile(await d.path(), 'utf8');
    assert.match(svg, /EXPORTED NOTE|Exported note/i, 'the export letters the current field');
    results.push({ case: 'SVG export reads the current field', ok: true });
    await context.close();
  }

  console.table(results);
  assert.deepEqual(errors, []);
  console.log('Live notes: owner fields typed and saved under every timing reach the project; no stale path writes older notes');
} finally {
  for (const s of sockets) s.destroy();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
