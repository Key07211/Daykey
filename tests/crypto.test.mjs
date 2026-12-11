import test from 'node:test';
import assert from 'node:assert/strict';
import { require, FAST_KDF } from './helpers.mjs';

const c = require('../core/crypto.cjs');

test('deriveKey is stable for the same password and salt, and NFC-normalizes', async () => {
  const kdf = c.newKdf(FAST_KDF);
  const a = await c.deriveKey('café-密码', kdf);
  const b = await c.deriveKey('café-密码', kdf);
  assert.equal(a.length, 32);
  assert.deepEqual(a, b);
  const other = await c.deriveKey('cafe-密码', kdf);
  assert.notDeepEqual(a, other);
});

test('deriveKey refuses weak or absurd parameters', async () => {
  await assert.rejects(c.deriveKey('x', { ...c.newKdf(), memoryKiB: 1024 }), /too weak/);
  await assert.rejects(c.deriveKey('x', { ...c.newKdf(), iterations: 1 }), /too weak/);
  await assert.rejects(c.deriveKey('x', { ...c.newKdf(), memoryKiB: 4 * 1024 * 1024 }), /too expensive/);
  await assert.rejects(c.deriveKey('x', { ...c.newKdf(), alg: 'pbkdf2' }), /unknown/);
  await assert.rejects(c.deriveKey('x', { ...c.newKdf(FAST_KDF), salt: 'c2hvcnQ=' }), /salt/);
});

test('seal and open round-trip, and any change is caught', () => {
  const key = Buffer.alloc(32, 7);
  const box = c.seal(key, Buffer.from('hello'), 'aad');
  assert.equal(c.open(key, box, 'aad').toString(), 'hello');
  assert.throws(() => c.open(key, box, 'other aad'));
  assert.throws(() => c.open(Buffer.alloc(32, 8), box, 'aad'));
  const data = Buffer.from(box.data, 'base64');
  data[0] ^= 1;
  assert.throws(() => c.open(key, { ...box, data: data.toString('base64') }, 'aad'));
  assert.notEqual(c.seal(key, Buffer.from('hello'), 'aad').iv, box.iv);
});

test('ids, tokens and sameText', () => {
  assert.match(c.randomId('k'), /^k_[0-9a-f]{12}$/);
  assert.equal(c.randomToken().length, 43);
  assert.ok(c.sameText('abc', 'abc'));
  assert.ok(!c.sameText('abc', 'abd'));
  assert.ok(!c.sameText('abc', 'abcd'));
});
