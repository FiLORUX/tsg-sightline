// Sheet letter spacing: the Hershey advances were drawn for a hairline, and
// at the sheet's stroke of h/10 some capitals put their inks into each
// other. Every pair of adjacent glyphs must keep at least one stroke width
// of white between its inks, as drawn, and the width the layout measures
// must be the width that is drawn. The distances here are taken from the
// lettering path the page draws, with a distance function of the test's
// own, not from the page's spacing code. Runs without a browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('  // #region hershey-romans');
const end = html.indexOf('  function textWidth(node)');
assert.ok(start > 0 && end > start, 'lettering functions found');
const context = { sheetMissing: [] };
vm.runInNewContext(html.slice(start, end) + '\nthis.api = { letterGlyph, measureText, letteringPath, HERSHEY_ROMANS };', context);
const { letterGlyph, measureText, letteringPath, HERSHEY_ROMANS } = context.api;

const HEIGHT = 1.8, STROKE = HEIGHT / 10;
// The subpaths of a lettering path as point lists, in millimetres.
const subpaths = (d) => d.split('M').filter(Boolean).map((part) => part.split('L').map((xy) => xy.trim().split(' ').map(Number)));
const segments = (paths) => paths.flatMap((p) => (p.length === 1 ? [[p[0], p[0]]] : p.slice(1).map((q, i) => [p[i], q])));
const pointToSegment = (p, [a, b]) => {
  const vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy);
};
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const segmentGap = (s, t) => {
  if (cross(s[0], s[1], t[0]) * cross(s[0], s[1], t[1]) < 0 && cross(t[0], t[1], s[0]) * cross(t[0], t[1], s[1]) < 0) return 0;
  return Math.min(pointToSegment(s[0], t), pointToSegment(s[1], t), pointToSegment(t[0], s), pointToSegment(t[1], s));
};
// The white between the inks of the two glyphs of a pair as drawn at
// 1.8 mm: the least distance between their centrelines less one stroke
// width (half a stroke of ink on each side, round caps).
function inkGap(pair) {
  const paths = subpaths(letteringPath(pair, 10, 20, HEIGHT));
  const split = letterGlyph(pair[0]).strokes.length;
  const first = segments(paths.slice(0, split)), second = segments(paths.slice(split));
  let least = Infinity;
  for (const s of first) for (const t of second) least = Math.min(least, segmentGap(s, t));
  return least - STROKE;
}

// Paths are rounded to 0.001 mm; allow that rounding on both glyphs.
const TOLERANCE = 0.002;
const printable = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i));
const capitalsAndDigits = printable.filter((ch) => /[A-Z0-9]/.test(ch));
assert.equal(capitalsAndDigits.length, 36, '26 capitals and 10 digits');

const short = [];
for (const a of capitalsAndDigits) for (const b of capitalsAndDigits) {
  const gap = inkGap(a + b);
  if (gap < STROKE - TOLERANCE) short.push(`${a}${b} ${gap.toFixed(3)} mm`);
}
assert.deepEqual(short, [], 'every capital and digit pair at 1.8 mm keeps a stroke width (0.18 mm) of white');

// The fourteen pairs whose inks touched with the bare Hershey advances.
for (const pair of ['AA', 'FT', 'FV', 'FY', 'LA', 'TT', 'TV', 'TY', 'VT', 'VV', 'VY', 'YT', 'YV', 'YY']) {
  assert.ok(inkGap(pair) >= STROKE - TOLERANCE, `${pair} no longer touches`);
}

// The same holds for every printable ASCII pair, punctuation included.
const anyShort = [];
for (const a of printable) for (const b of printable) {
  const gap = inkGap(a + b);
  if (gap < STROKE - TOLERANCE) anyShort.push(`${a}${b} ${gap.toFixed(3)}`);
}
assert.deepEqual(anyShort, [], 'every printable ASCII pair at 1.8 mm keeps a stroke width of white');

// Measurement is drawing: the second glyph of a pair is drawn exactly where
// the pair's measured width less its own advance puts it, and a pair that
// already had its white keeps the bare Hershey advances, so words stay as
// compact as the data draws them.
const at = (v) => Number(v.toFixed(3));
for (const pair of ['AA', 'TY', 'LA', 'HH', 'R0', '7T', '__', 'F\\']) {
  const pen = 10 + measureText(pair, HEIGHT) - measureText(pair[1], HEIGHT);
  const drawn = subpaths(letteringPath(pair, 10, 20, HEIGHT)).slice(letterGlyph(pair[0]).strokes.length);
  assert.deepEqual(drawn, subpaths(letteringPath(pair[1], pen, 20, HEIGHT)).map((p) => p.map(([x, y]) => [at(x), at(y)])), `${pair}: drawn where measured`);
}
const advances = (text) => [...text].reduce((sum, ch) => sum + letterGlyph(ch).advance, 0) * HEIGHT / HERSHEY_ROMANS.metrics.capHeight;
for (const word of ['HH', 'IDENTIFICATION NUMBER', 'SCALE', 'NOTES', '2026-01-31']) {
  assert.ok(Math.abs(measureText(word, HEIGHT) - advances(word)) < 1e-9, `"${word}" keeps its Hershey advances`);
}
assert.ok(measureText('CAMERA PLAN', HEIGHT) > advances('CAMERA PLAN'), 'the L A of CAMERA PLAN opens up');
// Opened pairs grow by no more than two stroke widths.
for (const a of printable) for (const b of printable) {
  assert.ok(measureText(a + b, HEIGHT) - advances(a + b) <= 2 * STROKE + 1e-9, `${a}${b} opened by at most two stroke widths`);
}
// The spacing is in Hershey units, so it scales with the lettering.
for (const h of [2.5, 3.5, 5]) {
  assert.ok(Math.abs(measureText('TAVY', h) / h - measureText('TAVY', HEIGHT) / HEIGHT) < 1e-9, `spacing scales at ${h} mm`);
}
assert.deepEqual(JSON.parse(JSON.stringify(context.sheetMissing)), [], 'no glyph missing for printable ASCII');
console.log('Letter spacing: every printable ASCII pair keeps a stroke width of white at 1.8 mm; drawn as measured');
