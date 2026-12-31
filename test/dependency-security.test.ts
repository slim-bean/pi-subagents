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

import { spawnSync } from 'node:child_process';

// These exercise the resolved external dependency, not Pi's prebundled CLI.
const run = (source: string) => {
  const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--expose-gc', '--input-type=module', '-e', source], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 20000,
  });
  assert.equal(child.error, undefined, String(child.error));
  assert.equal(child.status, 0, child.stderr);
};

test('resolved matcher compiles disjoint brace rows without repeated full rekey stalls', () => {
  run(`
        import { Minimatch } from 'minimatch';
    const M = 40, d = 8, alts = [];
    for (let j = 0; j < M; j++) {
      for (const prefix of ['a', 'b']) {
        const row = Array(M).fill('0'); row[j] = prefix + '*'; alts.push(row.join('/'));
      }
    }
    const pattern = '{' + alts.join(',') + '}' + '/{0,1}'.repeat(d);
    const start = performance.now();
    const mm = new Minimatch(pattern);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 2500, 'brace-row compilation took ' + elapsed + 'ms');
    assert.ok(mm.match(alts[0].replace('a*', 'alpha') + '/0'.repeat(d)));
    assert.ok(!mm.match('not/a/matching/path'));
  `);
});

test('resolved matcher evicts Unicode transitions within a bounded child heap', () => {
  run(`
        import { Minimatch } from 'minimatch';
    const matchers = ['@(*.txt|*.json)', '@(*.csv|*.tsv)', '@(*.js|*.mjs)', '@(*.md|*.html)'].map(p => new Minimatch(p));
    global.gc(); const baseline = process.memoryUsage().heapUsed;
    let cp = 0x1000;
    for (let i = 0; i < 6400; i++) {
      let name = '';
      for (let j = 0; j < 50; j++) { if (cp === 0xd800) cp = 0xe000; name += String.fromCodePoint(cp++); }
      name += '.txt';
      for (let k = 0; k < matchers.length; k++) assert.equal(matchers[k].match(name), k === 0);
      if ((i + 1) % 400 === 0) global.gc();
    }
    global.gc(); const retained = process.memoryUsage().heapUsed - baseline;
    assert.ok(retained < 50 * 1024 * 1024, 'retained Unicode transitions: ' + retained);
    assert.ok(matchers[0].match('after-eviction.json'));
    assert.ok(!matchers[0].match('after-eviction.csv'));
  `);
});

test('resolved websocket receiver drains tiny chunks without shifting the queue', () => {
  run(`
    import assert from 'node:assert/strict';
    import { Receiver } from 'ws';
    const receiver = new Receiver({ isServer: false, maxPayload: 256000, maxBufferedChunks: 0 });
    const size = 100000, header = Buffer.alloc(10);
    header[0] = 0x82; header[1] = 127; header.writeUInt32BE(size, 6);
    let received = 0;
    receiver.on('message', data => { received++; assert.equal(data.length, size); assert.ok(data.every(b => b === 97)); });
    receiver.on('error', error => { throw error; });
    receiver.write(header);
    // The security fix indexes/drains chunks rather than repeatedly shifting
    // an attacker-sized array. Reject that quadratic implementation directly.
    receiver._buffers.shift = () => { throw new Error('quadratic queue shift'); };
    for (let i = 0; i < size; i++) receiver.write(Buffer.from('a'));
    assert.equal(received, 1);
    receiver.end();
  `);
});
