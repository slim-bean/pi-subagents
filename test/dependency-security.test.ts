import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const host = createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const { minimatch } = host('minimatch');

test('normalized inherited options stay isolated when the JSON cache key is used', () => {
  const pattern = 'normalized-inherited-cache-é.txt';
  const file = pattern.toUpperCase().normalize('NFD');
  const prototype = { nocase: true };
  const options = Object.assign(Object.create(prototype), { normalize: 'NFC' });
  assert.equal(minimatch(file, pattern, options), true);
  prototype.nocase = false;
  assert.equal(minimatch(file, pattern, options), false);
  assert.equal(minimatch(file, pattern, { normalize: 'NFC' }), false);
  assert.equal(minimatch(file, pattern, { normalize: 'NFC', nocase: true }), true);
});

test('host semver range parsing never executes the backtracking comparator regex', () => {
  const semver = host('semver');
  const { re, safeRe, t } = host('semver/internal/re');
  const expressions = [re[t.COMPARATORTRIM], safeRe[t.COMPARATORTRIM]];
  const descriptors = expressions.map(regex => Object.getOwnPropertyDescriptor(regex, 'exec'));
  for (const regex of expressions) {
    regex.exec = () => { throw new Error('unsafe comparator regex executed'); };
  }
  try {
    for (const loose of [false, true]) {
      for (const includePrerelease of [false, true]) {
        const options = { loose, includePrerelease };
        const range = new semver.Range('>=\t1.8.2 <\n2.3.4', options);
        assert.equal(range.range, '>=1.8.2 <2.3.4');
        assert.equal(range.test('1.9.0'), true);
        assert.equal(range.test('2.3.4'), false);
      }
    }
  } finally {
    expressions.forEach((regex, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(regex, 'exec', descriptor);
      else delete regex.exec;
    });
  }
});

test('host semver preserves Unicode comparator boundaries and rejects long invalid prefixes', () => {
  const semver = host('semver');
  for (const whitespace of ['\t', '\n', '\u00a0', '\ufeff', '\u2028']) {
    const range = `>=${whitespace}1.2.3-beta.1 <${whitespace}2.0.0`;
    assert.equal(semver.minVersion(range).version, '1.2.3-beta.1');
    assert.equal(semver.satisfies('1.2.3-beta.1', range), true);
    assert.equal(semver.satisfies('2.0.0', range), false);
  }
  const prefix = 'v'.repeat(100000);
  assert.equal(semver.validRange(prefix), null);
  assert.equal(semver.satisfies('1.0.0', prefix), false);
  assert.equal(semver.validRange(`>= ${prefix}1`), '>=1.0.0');
  assert.equal(semver.validRange('1.2.3-beta.1= 1'), null);
});
