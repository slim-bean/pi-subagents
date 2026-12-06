import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const local = createRequire(import.meta.url);
const host = createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const { minimatch } = host('minimatch');

test('JSON proto options cannot poison a later independent default match', () => {
  const pattern = 'private-cache-isolation-20261206.txt';
  const file = pattern.toUpperCase();
  const options = JSON.parse('{"__proto__":{"nocase":true}}');
  assert.equal(minimatch(file, pattern, options), false);
  assert.equal(minimatch(file, pattern), false);
  assert.equal(minimatch(file, pattern, { nocase: true }), true);
  assert.equal(minimatch(file, pattern), false);
  assert.equal(Object.hasOwn(Object.prototype, 'nocase'), false);
});

test('inherited legitimate options are snapshotted without cross-caller leakage', () => {
  const pattern = 'inherited-options-isolation-20261206.txt';
  const file = pattern.toUpperCase();
  const prototype = { nocase: true };
  const options = Object.create(prototype);
  assert.equal(minimatch(file, pattern, options), true);
  prototype.nocase = false;
  assert.equal(minimatch(file, pattern, options), false);
  assert.equal(minimatch(file, pattern), false);
  assert.equal(minimatch(file, pattern, { nocase: true }), true);
});
