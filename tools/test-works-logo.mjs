// The Thåst Works logo on the drawing sheet must be the owner's artwork, path
// for path, never a retyped, simplified or re-traced copy. The digest below is
// SHA-256 over the ten d attributes of the source file, concatenated in
// document order without a separator, so the check runs without the thast.se
// checkout; when that checkout is present (THAST_WORKS_LOGO, thast.se cloned
// beside this repository, or the owner's usual ~/code/thast.se) the strings
// are compared directly. CI has none of these and relies on the digest.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIGEST = 'eb25779dc73d565e92e7268b93b14748d1397293121246a0e2dcbd4ca6294b30';
const LENGTHS = [77, 137, 751, 1030, 78, 198, 1054, 524, 180, 1029];
const SOURCES = [
  process.env.THAST_WORKS_LOGO,
  new URL('../../thast.se/public/works/images/logo/thast-works-logo.svg', import.meta.url).pathname,
  join(homedir(), 'code/thast.se/public/works/images/logo/thast-works-logo.svg')
].filter(Boolean);

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const block = html.match(/const WORKS_LOGO = \{([\s\S]*?)\n {2}\};/);
assert.ok(block, 'WORKS_LOGO constant present');
const list = block[1].match(/paths: \[([\s\S]*?)\]/);
assert.ok(list, 'WORKS_LOGO paths present');
const embedded = [...list[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
assert.deepEqual(embedded.map((d) => d.length), LENGTHS, 'ten paths of the source lengths');
assert.equal(createHash('sha256').update(embedded.join('')).digest('hex'), DIGEST, 'path data digest');
assert.match(block[1], /viewBox: '163\.594 139\.355 1572\.499 738\.311'/, 'view box is the measured ink box');
assert.match(block[1], /ink: '#1A1A1A'/, 'light-background colour of the owner');

const source = SOURCES.find((path) => existsSync(path));
if (source) {
  const svg = readFileSync(source, 'utf8');
  const original = [...svg.matchAll(/<path[^>]*\sd="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(embedded, original, 'embedded paths equal the source file byte for byte');
  console.log('Thåst Works logo: passed (digest and source file)');
} else {
  console.log('Thåst Works logo: passed (digest; source checkout not present)');
}
