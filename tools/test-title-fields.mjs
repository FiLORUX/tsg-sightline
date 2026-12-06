// The title block's fields as the editor fills them, in the browser: the
// date of issue that follows a revision change, in local time, and the
// author name a browser remembers and offers. All projects are synthetic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const project = (author = 'Test') => ({
  format: 'camera-plan/6', meta: { production: 'Synthetic hall', venue: 'Synthetic venue', date: '2026-01-31', revision: 'T1', author },
  content: { width: 1400, height: 1000 }, pxPerMetre: 16, calibrated: true,
  scaleEvidence: { status: 'verified', method: 'Synthetic reference', source: 'Synthetic', pxPerMetre: 16 },
  sheet: { paper: 'A3', ratio: 'fit' },
  cameras: [{ id: 'p1', number: '1', label: 'Position 1', mount: 'tripodHeavy', x: 600, y: 500, heading: 0, headPan: 0, wide: 4.5, tele: 63,
    imagerId: 'b4', imagerWidth: 9.59, throwMetres: 20, height: 2, path: [], grip: {} }],
  dimensions: [], nextNumber: 2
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
const browser = await chromium.launch();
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
const save = async (page) => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#action-save-project').click()]);
  return readFile(await d.path(), 'utf8');
};

try {
  // -------------------------------------------------------------------------
  // The date of issue follows a revision change, in local time.
  {
    const zone = 'Pacific/Kiritimati';
    const page = await open({ timezoneId: zone });
    const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await loadText(page, JSON.stringify(project()));
    assert.equal(await page.locator('#meta-date').inputValue(), '2026-01-31', 'opening a project keeps its date');
    const first = await save(page);
    await loadText(page, first);
    assert.equal(await save(page), first, 'a project opened and saved again is written back byte for byte');
    await page.locator('#meta-revision').press('End');
    await page.locator('#meta-revision').pressSequentially('X');
    assert.equal(await page.locator('#meta-date').inputValue(), today(), 'a revision change dates the issue today, local time');
    assert.match(await page.locator('#layer-titleblock').evaluate((n) => [...n.querySelectorAll('[data-lettering]')].map((t) => t.getAttribute('aria-label')).join('|')), new RegExp(today()), 'the sheet shows the new date');
    await page.locator('#meta-date').fill('2026-02-03');
    await page.locator('#meta-revision').press('End');
    await page.locator('#meta-revision').pressSequentially('Y');
    assert.equal(await page.locator('#meta-date').inputValue(), '2026-02-03', 'a date typed after the revision change is kept');
    const edited = JSON.parse(await save(page));
    assert.equal(edited.meta.date, '2026-02-03');
    assert.equal(edited.meta.revision, 'T1XY');
    // A new edit session starts with the next project.
    await loadText(page, first);
    assert.equal(await page.locator('#meta-date').inputValue(), '2026-01-31');
    await page.locator('#meta-revision').fill('T2');
    assert.equal(await page.locator('#meta-date').inputValue(), today(), 'the next session dates its revision again');
    await page.context().close();
  }

  // -------------------------------------------------------------------------
  // The remembered author.
  {
    const page = await open();
    assert.equal(await page.locator('#meta-author').evaluate((n) => n.placeholder), '', 'nothing remembered in a fresh browser');
    await loadText(page, JSON.stringify(project('A. Example')));
    await save(page);
    const empty = project('');
    await loadText(page, JSON.stringify(empty));
    assert.equal(await page.locator('#meta-author').inputValue(), '', 'the field stays empty');
    assert.equal(await page.locator('#meta-author').evaluate((n) => n.placeholder), 'A. Example', 'the last saved author is offered');
    const sheetText = () => page.locator('#layer-titleblock').evaluate((n) => [...n.querySelectorAll('[data-lettering]')].map((t) => t.getAttribute('aria-label')).join('|'));
    assert.match(await sheetText(), /A\. Example/i, 'the sheet letters the offered name, so a print before saving carries it');
    await page.waitForTimeout(1000);
    const autosaved = await page.evaluate(() => JSON.parse(localStorage.getItem('tsg-sightline/autosave') || '{}'));
    assert.equal(autosaved.meta?.author, '', 'the autosave does not carry an offered name');
    const saved = JSON.parse(await save(page));
    assert.equal(saved.meta.author, 'A. Example', 'saving writes the offered name');
    assert.equal(await page.locator('#meta-author').inputValue(), 'A. Example');
    assert.match(await sheetText(), /A\. Example/i, 'and the sheet still shows it');
    await page.context().close();

    // Site data blocked: no suggestion, no error, saving works.
    const blocked = await open({ init: () => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); } }) });
    await loadText(blocked, JSON.stringify(empty));
    assert.equal(await blocked.locator('#meta-author').evaluate((n) => n.placeholder), '');
    assert.equal(JSON.parse(await save(blocked)).meta.author, '');
    await blocked.context().close();
  }

  assert.deepEqual(errors, []);
  console.log('Title fields: revision date in local time and the remembered author passed');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
