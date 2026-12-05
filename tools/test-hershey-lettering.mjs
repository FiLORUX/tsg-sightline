// Sheet lettering: the Hershey Simplex Roman data the application embeds is
// the shipped asset byte for byte, the asset is the reviewed conversion, its
// licence notice ships beside it, and the lettering functions measure and
// draw deterministically with the drawing corrections described in
// index.html. Runs without a browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// SHA-256 of assets/hershey-romans.json and assets/HERSHEY-NOTICE.txt as
// reviewed. A change to either file is a change to every printed sheet or to
// the licence terms, so it has to be made here on purpose.
const DATA_DIGEST = 'c315971e0d1631091d388dac5a287ab9761554ab743dd644adcd506e158128d7';
const NOTICE_DIGEST = 'd7a32175a7143505fd1100f791e4ba52fc421a5d0892cfa843b82a8dec67a4ee';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const asset = readFileSync(new URL('../assets/hershey-romans.json', import.meta.url));
const notice = readFileSync(new URL('../assets/HERSHEY-NOTICE.txt', import.meta.url));
assert.equal(sha(asset), DATA_DIGEST, 'glyph data is the reviewed conversion');
assert.equal(sha(notice), NOTICE_DIGEST, 'licence notice is the reviewed text');
assert.match(notice.toString('utf8'), /originally created by Dr\.\s+A\. V\. Hershey/, 'notice carries the Hershey acknowledgement');
assert.match(notice.toString('utf8'), /James Hurt\s+Cognition, Inc\./, 'notice carries the format acknowledgement');

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const region = html.match(/\/\/ #region hershey-romans\n([\s\S]*?)\n {2}\/\/ #endregion hershey-romans/);
assert.ok(region, 'hershey-romans region present');
const embedded = region[1].match(/\n {2}const HERSHEY_ROMANS = (.*);$/);
assert.ok(embedded, 'HERSHEY_ROMANS constant present');
assert.equal(embedded[1], asset.toString('utf8'), 'embedded data equals the asset byte for byte');
assert.match(region[1], /National Bureau of Standards/, 'acknowledgement distributed with the embedded data');
assert.match(region[1], /James Hurt, Cognition, Inc\./, 'format acknowledgement distributed with the embedded data');

const font = JSON.parse(asset.toString('utf8'));
assert.equal(Object.keys(font.glyphs).length, 106, '106 glyphs');
assert.deepEqual([font.metrics.capHeight, font.metrics.xHeight, font.metrics.descender], [21, 14, 7]);

// The lettering functions themselves, run as the page runs them.
const start = html.indexOf('  // #region hershey-romans');
const end = html.indexOf('  function textWidth(node)');
assert.ok(start > 0 && end > start, 'lettering functions found');
const context = { sheetMissing: [] };
vm.runInNewContext(html.slice(start, end) + '\nthis.api = { HERSHEY_ROMANS, HERSHEY_FIXES, letterGlyph, measureText, letteringPath, inkExtent, letterStart };', context);
const { HERSHEY_ROMANS, HERSHEY_FIXES, letterGlyph, measureText, letteringPath, inkExtent, letterStart } = context.api;
// Values from the page's realm, compared as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, `${message}: ${a} vs ${b}`);
const inkWidth = (glyph) => { const xs = glyph.strokes.flat().map(([x]) => x); return Math.max(...xs) - Math.min(...xs); };

// Widths are the sum of advances, scaled from the 21-unit capital height.
near(measureText('H', 2.1), 2.2, 'H advance at 2.1 mm');
near(measureText('A1', 2.5), (18 + 20) / 21 * 2.5, 'size designation width');
near(measureText('AB', 3.5), measureText('A', 3.5) + measureText('B', 3.5), 'widths add up');
near(measureText('A B', 2.1), measureText('AB', 2.1) + 1.26, 'word space 6/10 of the capital height');
// Drawing corrections.
assert.equal(letterGlyph('-').advance, 16, 'hyphen narrower than the minus');
assert.deepEqual(plain(letterGlyph('-').strokes), [[[4, -9], [12, -9]]], 'hyphen is a short stroke');
assert.equal(letterGlyph('^').strokes.length, 1, 'caret is one stroke, not an arrow');
assert.deepEqual(plain(letterGlyph("'").strokes), [[[5, -21], [5, -14]]], 'apostrophe is straight');
assert.deepEqual(plain(letterGlyph('"').strokes), [[[4, -21], [4, -14]], [[12, -21], [12, -14]]], 'double quote is straight');
assert.ok(inkWidth(letterGlyph('0')) < inkWidth(letterGlyph('O')) - 4, 'zero visibly narrower than capital O');
assert.equal(letterGlyph('0').advance, font.glyphs['0'].advance, 'zero keeps the figure advance');
assert.equal(letterGlyph('…').strokes.length, 3, 'ellipsis is three dots');
for (const ch of ['-', '^', "'", '0', ' ', '…']) assert.ok(Object.hasOwn(HERSHEY_FIXES, ch), ch + ' corrected');
// Typographic marks fall back to their plain forms; anything else is a
// question mark and is recorded for the output panel.
assert.equal(letterGlyph('–'), letterGlyph('-'), 'en dash lettered as a hyphen');
assert.equal(letterGlyph('’'), letterGlyph("'"), 'curly apostrophe lettered straight');
assert.equal(letterGlyph('å'), HERSHEY_ROMANS.glyphs['å'], 'composed a with ring kept');
assert.deepEqual(plain(context.sheetMissing), [], 'nothing recorded for known characters');
// Letters with a diaeresis, an acute or a ring that the data does not carry
// are composed from the base letter and the accent the data draws on ä, Ä,
// é, É, å and Å, centred over the base letter's ink; never the bare base
// letter, which would respell the text without a word.
const centreX = (strokes) => { const xs = strokes.flat().map(([x]) => x); return (Math.min(...xs) + Math.max(...xs)) / 2; };
const accentOf = (accented, base) => plain(font.glyphs[accented].strokes.slice(font.glyphs[base].strokes.length));
const composedAs = (ch, base, strokes, mark) => {
  const glyph = plain(letterGlyph(ch)), dx = centreX(strokes) - centreX(mark);
  assert.equal(glyph.advance, font.glyphs[base].advance, ch + ' keeps the advance of ' + base);
  assert.deepEqual(glyph.strokes, [...strokes, ...mark.map((s) => s.map(([x, y]) => [x + dx, y]))], ch + ' is ' + base + ' with its accent centred over it');
};
composedAs('ü', 'u', plain(font.glyphs.u.strokes), accentOf('ä', 'a'));
composedAs('Ü', 'U', plain(font.glyphs.U.strokes), accentOf('Ä', 'A'));
composedAs('ë', 'e', plain(font.glyphs.e.strokes), accentOf('ä', 'a'));
composedAs('Ó', 'O', plain(font.glyphs.O.strokes), accentOf('É', 'E'));
composedAs('ý', 'y', plain(font.glyphs.y.strokes), accentOf('é', 'e'));
composedAs('ï', 'i', plain(font.glyphs.i.strokes.slice(1)), accentOf('ä', 'a'));
assert.equal(letterGlyph('ü'), letterGlyph('ü'), 'a composed letter is composed once');
// A letter stored decomposed (u and a combining diaeresis, as some systems
// paste it) is lettered as the one composed letter, not as u and a '?'.
assert.equal(letteringPath('u\u0308', 0, 0, 2.5), letteringPath('\u00fc', 0, 0, 2.5), 'decomposed ü lettered as ü');
assert.equal(measureText('U\u0308BER', 2.5), measureText('\u00dcBER', 2.5), 'decomposed Ü measured as Ü');
assert.deepEqual(plain(context.sheetMissing), [], 'composed accented letters not recorded as missing');
// Every Latin-1 letter with an accent is either lettered with it or named;
// none is lettered as its bare base letter.
const latin1 = Array.from({ length: 0x100 - 0xc0 }, (_, i) => String.fromCharCode(0xc0 + i)).filter((ch) => /\p{L}/u.test(ch));
const reported = [];
for (const ch of latin1) {
  const base = ch.normalize('NFD')[0];
  if (base === ch) continue;
  const glyph = letterGlyph(ch);
  assert.notEqual(glyph, font.glyphs[base] && HERSHEY_ROMANS.glyphs[base], ch + ' is not lettered as a bare ' + base);
  if (glyph === HERSHEY_ROMANS.glyphs['?']) reported.push(ch);
}
assert.deepEqual(plain(context.sheetMissing), reported, 'every Latin-1 letter lettered as a question mark is named');
assert.deepEqual(reported.join(''), '', 'no Latin-1 letter with an accent is a question mark');
// Every letter of Latin-1, the ordinal indicators and the micro sign
// included, is lettered as itself, and nothing is named as missing.
const letters = [...latin1, '\u00aa', '\u00b5', '\u00ba'];
for (const ch of letters) assert.notEqual(letterGlyph(ch), HERSHEY_ROMANS.glyphs['?'], ch + ' is not a question mark');
assert.deepEqual(plain(context.sheetMissing), [], 'no Latin-1 letter named as missing');
// Grave, circumflex and tilde: the base letter (the i without its dot)
// with the drawn mark centred over its ink, unrounded; a capital's mark
// stands 7 units higher than a small letter's.
const GRAVE = [[[-2, -22], [1, -18]]], CIRCUMFLEX = [[[-3, -18], [0, -21], [3, -18]]];
const TILDE = [[[-4, -19], [-3, -21], [-2, -22], [-1, -22], [1, -19], [2, -19], [3, -20], [4, -22]]];
const raised = (mark) => mark.map((st) => st.map(([x, y]) => [x, y - 7]));
composedAs('è', 'e', plain(font.glyphs.e.strokes), GRAVE);
composedAs('Ê', 'E', plain(font.glyphs.E.strokes), raised(CIRCUMFLEX));
composedAs('ñ', 'n', plain(font.glyphs.n.strokes), TILDE);
composedAs('Õ', 'O', plain(font.glyphs.O.strokes), raised(TILDE));
composedAs('Ì', 'I', plain(font.glyphs.I.strokes), raised(GRAVE));
composedAs('î', 'i', plain(font.glyphs.i.strokes.slice(1)), CIRCUMFLEX);
const markTop = (ch, base) => Math.min(...plain(letterGlyph(ch).strokes).slice(base.strokes.length).flat().map(([, y]) => y));
near(markTop('È', font.glyphs.E) - markTop('è', font.glyphs.e), -7, 'a capital\'s grave 7 units above a small letter\'s');
near(markTop('Ñ', font.glyphs.N) - markTop('ñ', font.glyphs.n), -7, 'a capital\'s tilde 7 units above a small letter\'s');
// The composed letters, stroke for stroke.
const G = font.glyphs;
for (const [ch, advance, strokes] of [
  ['Ç', G.C.advance, [...G.C.strokes, [[11, 0], [11, 2], [13, 3], [13, 5], [11, 6], [9, 6]]]],
  ['ç', G.c.advance, [...G.c.strokes, [[10, 0], [10, 2], [12, 3], [12, 5], [10, 6], [8, 6]]]],
  ['Ð', G.D.advance, [...G.D.strokes, [[1, -11], [10, -11]]]],
  ['Þ', 21, [[[4, -21], [4, 0]], G.P.strokes[1].map(([x, y]) => [x, y + 5])]],
  ['þ', 19, [[[4, -21], [4, 7]], G.p.strokes[1]]],
  ['ð', 19, [...G.o.strokes, [[16, -8], [15, -12], [13, -16], [10, -19], [7, -21]], [[8, -16], [14, -20]]]],
  ['µ', G.u.advance, [...G.u.strokes, [[4, -4], [4, 7]]]]
]) {
  assert.equal(letterGlyph(ch).advance, advance, ch + ' advance');
  assert.deepEqual(plain(letterGlyph(ch).strokes), strokes, ch + ' drawn as composed');
}
// The ordinal indicators: the a and the o at 0.6, their ink from the
// capital height to -12.6, over a rule at -10.5 as wide as the ink.
for (const [ch, base] of [['ª', 'a'], ['º', 'o']]) {
  const glyph = plain(letterGlyph(ch)), letter = glyph.strokes.slice(0, -1), rule = glyph.strokes.at(-1);
  const ys = letter.flat().map(([, y]) => y), xs = letter.flat().map(([x]) => x);
  assert.equal(glyph.advance, 13, ch + ' advance');
  assert.equal(letter.length, G[base].strokes.length, ch + ' is the ' + base + ' reduced');
  near(Math.min(...ys), -21, ch + ' ink tops the capital height');
  near(Math.max(...ys), -12.6, ch + ' ink ends at -12.6');
  assert.deepEqual(rule, [[Math.min(...xs), -10.5], [Math.max(...xs), -10.5]], ch + ' rule under the reduced ink');
}
// No mark rises above the data's own accent height, and no cedilla falls
// below the descender.
for (const ch of letters) {
  const ys = letterGlyph(ch).strokes.flat().map(([, y]) => y);
  assert.ok(Math.min(...ys) >= font.metrics.diacriticTop, ch + ' within the accent height');
}
for (const ch of ['Ç', 'ç']) assert.ok(Math.max(...letterGlyph(ch).strokes.flat().map(([, y]) => y)) <= font.metrics.descender, ch + ' cedilla within the descender');
near(measureText('ÀÇÐÑÞàçðñþ', 3.5), measureText('ÀÇÐÑÞàçðñþ', 3.5), 'Latin-1 letters measured deterministically');
assert.equal(letteringPath('ÀÇÐÑÞàçðñþ', 3, 9, 3.5), letteringPath('ÀÇÐÑÞàçðñþ', 3, 9, 3.5), 'Latin-1 letters drawn deterministically');
assert.deepEqual(plain(context.sheetMissing), [], 'the composed Latin-1 letters are not recorded as missing');
// A character with no glyph is still a question mark and is named.
for (const ch of ['Ω', '¿']) assert.equal(letterGlyph(ch), HERSHEY_ROMANS.glyphs['?'], ch + ' lettered as a question mark');
assert.deepEqual(plain(context.sheetMissing), ['Ω', '¿'], 'characters without a glyph are named');
context.sheetMissing.length = 0;
// Ø, ø, Æ, æ and ß do not decompose under NFD ('ø'.normalize('NFD') is
// still ø), so they are composed glyphs, never a question mark and never
// the base letter: Ø is the O crossed by one stroke, æ is a and e joined.
for (const ch of ['Ø', 'ø', 'Æ', 'æ', 'ß']) {
  assert.equal(ch.normalize('NFD'), ch, ch + ' has no decomposition');
  assert.notEqual(letterGlyph(ch), HERSHEY_ROMANS.glyphs['?'], ch + ' is not a question mark');
}
assert.deepEqual(plain(letterGlyph('Ø').strokes), [...plain(font.glyphs.O.strokes), [[3, 1], [19, -22]]], 'Ø is O with a slash');
assert.deepEqual(plain(letterGlyph('ø').strokes), [...plain(font.glyphs.o.strokes), [[2, 1], [17, -15]]], 'ø is o with a slash');
assert.equal(letterGlyph('Ø').advance, font.glyphs.O.advance, 'Ø keeps the O advance');
assert.equal(letterGlyph('æ').advance, 30, 'æ is a and e joined, e moved 12 units');
assert.ok(letterGlyph('Æ').advance > font.glyphs.E.advance, 'Æ wider than E');
assert.equal(letterGlyph('ß').strokes.length, 2, 'sharp s in two strokes');
near(measureText('BLÅ KRØLLE Æ', 3.5), measureText('BLÅ ', 3.5) + measureText('KRØLLE Æ', 3.5), 'composed letters measured by their advances');
assert.deepEqual(plain(context.sheetMissing), [], 'composed letters not recorded as missing');
assert.equal(letterGlyph('Ω'), HERSHEY_ROMANS.glyphs['?'], 'unknown character lettered as a question mark');
assert.deepEqual(plain(context.sheetMissing), ['Ω'], 'unknown character recorded');
// Paths: one subpath per stroke, on the baseline, deterministic.
const d = letteringPath('L', 10, 20, 2.1);
assert.equal(d, 'M10.4 17.9 L10.4 20 M10.4 20 L11.6 20', 'L drawn stroke by stroke at 0.1 mm per unit');
assert.equal(letteringPath('R04 · 1:200', 5, 7, 2.5), letteringPath('R04 · 1:200', 5, 7, 2.5), 'same text, same path');
// Placement is by the ink, not the advances: text anchored at x starts,
// ends or is centred with its strokes exactly on x, whatever the side
// bearings of its first and last glyphs (the 1 has 9 units on its right).
const inkSpan = (d) => { const xs = [...d.matchAll(/([\d.-]+) [\d.-]+/g)].map((m) => +m[1]); return [Math.min(...xs), Math.max(...xs)]; };
for (const text of ['11', '15', '2', 'A1', 'Sheet', '1/1', 'TSG SIGHTLINE']) {
  const at = (anchor) => inkSpan(letteringPath(text, letterStart(text, 50, 2.5, anchor), 9, 2.5));
  near(at('start')[0], 50, `"${text}" ink starts at the anchor`);
  near(at('end')[1], 50, `"${text}" ink ends at the anchor`);
  near((at('middle')[0] + at('middle')[1]) / 2, 50, `"${text}" ink centred on the anchor`);
}
assert.deepEqual(plain(inkExtent('1')), { x0: 6, x1: 11, y0: -21, y1: 0 }, 'ink extent of 1 in Hershey units');
assert.equal(inkExtent(' '), null, 'a space has no ink');
near(letterStart(' ', 10, 2.1, 'end'), 10 - measureText(' ', 2.1), 'inkless text falls back to its advance');

// Cutting and wrapping work in whole characters: a character outside the
// Basic Multilingual Plane is never split into a lone surrogate, which the
// output panel would name as a broken character.
const sheetTextSource = html.slice(html.indexOf('  function sheetText('), html.indexOf('  // The owner\'s logo at a given height'));
const wrapSource = html.slice(html.indexOf('  const NOTE_HEIGHT = 2.5;'), html.indexOf('  // The captioned fields below the key'));
assert.ok(sheetTextSource.length > 100 && wrapSource.length > 100, 'sheetText and wrapNote found');
const made = [];
const cutContext = {
  sheetMissing: [], sheetOverflow: [], LETTERING: [1.8, 2.5, 3.5, 5], SHEET_INK: '#000000',
  create: (tag, attrs) => ({ tag, attrs, dataset: {} }), parent: { appendChild: (n) => (made.push(n), n) }
};
vm.runInNewContext(html.slice(start, end) + sheetTextSource + wrapSource + '\nthis.api = { sheetText, wrapNote };', cutContext);
const emoji = 'CAM \u{1F3A5}\u{1F3A5}\u{1F3A5}\u{1F3A5}';
const cutNode = cutContext.api.sheetText(cutContext.parent, emoji, 0, 0, 2.5, { width: measureText('CAM ', 2.5) + 2.5, min: 2.5, field: 'Title' });
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
assert.ok(!lone.test(cutNode.attrs['aria-label']), 'cut text keeps whole characters: ' + JSON.stringify(cutNode.attrs['aria-label']));
assert.ok(cutContext.sheetMissing.every((ch) => !lone.test(ch)), 'no half character named as missing');
const wrapped = cutContext.api.wrapNote('', '\u{1F3A5}'.repeat(40), 20);
assert.ok(wrapped.lines.length > 1 && wrapped.lines.every((line) => !lone.test(line)), 'a long word wraps between whole characters');
console.log('Hershey lettering: data, notice, embedding, corrections and measurement passed');
