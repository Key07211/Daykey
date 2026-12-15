import test from 'node:test';
import assert from 'node:assert/strict';
import { require, clock } from './helpers.mjs';

const { score, health, tier } = require('../core/strength.cjs');
const { createSession } = require('../core/session.cjs');
const { generatePassword } = require('../core/generate.cjs');
const { normalizeEntry } = require('../core/entries.cjs');

test('score: common and patterned passwords are weak, long random ones strong', () => {
  for (const weak of ['123456', 'password', 'Password1!', 'qwerty123', 'woaini1314', 'abcd1234', 'aaaaaaaa']) assert.ok(score(weak) <= 1, weak);
  assert.ok(score('Summer2024') <= 2);
  assert.equal(score('k#9Lq!vT2m@Xw7pZ'), 4);
  assert.equal(score(''), 0);
  assert.ok(score('correct horse battery staple') >= 3);
});

test('health finds reuse across sites, exposure and age', () => {
  const now = clock('2026-12-11T00:00:00Z');
  const entries = [
    normalizeEntry({ title: 'A', url: 'a.com', username: 'u', password: 'shared-Pass-9x' }, { now }),
    normalizeEntry({ title: 'B', url: 'b.com', username: 'u', password: 'shared-Pass-9x', exposedAt: '2026-12-01T00:00:00Z' }, { now }),
    normalizeEntry({ title: 'C', url: 'c.com', username: 'u', password: 'k#9Lq!vT2m@Xw7pZ', passwordChangedAt: '2024-01-01T00:00:00Z' }, { now }),
    normalizeEntry({ title: 'A2', url: 'login.a.com', username: 'v', password: 'unique-Pw-7#kq' }, { now }),
  ];
  const result = health(entries, { now });
  assert.equal(result.get(entries[0].id).reused, true);
  assert.equal(result.get(entries[1].id).exposed, true);
  assert.equal(result.get(entries[2].id).old, true);
  assert.equal(result.get(entries[2].id).reused, false);
  assert.equal(tier(result.get(entries[0].id)), 0);
  assert.equal(tier(result.get(entries[2].id)), 3);
});

test('generatePassword has every kind of character and no look-alikes', () => {
  for (let i = 0; i < 50; i++) {
    const value = generatePassword({ length: 16 });
    assert.equal(value.length, 16);
    assert.match(value, /[a-z]/);
    assert.match(value, /[A-Z]/);
    assert.match(value, /[2-9]/);
    assert.match(value, /[!#$%&*+\-=?@^_~]/);
    assert.doesNotMatch(value, /[0O1lI]/);
  }
  assert.match(generatePassword({ length: 12, symbols: false }), /^[A-Za-z2-9]{12}$/);
  assert.equal(generatePassword({ length: 3 }).length, 8);
});

test('session locks after 12 hours of wall-clock time, including sleep and clock changes', () => {
  const now = clock('2026-12-11T08:00:00Z');
  let expired = 0;
  const session = createSession({ now, onExpire: () => expired++ });
  assert.equal(session.check(), false);
  session.start();
  assert.equal(session.endsAt(), '2026-12-11T20:00:00.000Z');
  now.advance(11 * 3600e3);
  assert.equal(session.check(), false);
  assert.equal(session.remaining(), 3600e3);
  now.advance(3600e3);
  assert.equal(session.check(), true);
  assert.equal(expired, 1);
  assert.equal(session.active(), false);
  session.start();
  now.advance(-3600e3);
  assert.equal(session.check(), true, 'a clock moved back by an hour locks');
  session.setHours(4);
  session.start();
  now.advance(4 * 3600e3);
  assert.equal(session.check(), true);
  session.setHours(7);
  assert.equal(session.hours(), 12, 'unknown choices fall back to 12');
});
