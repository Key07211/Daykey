import test from 'node:test';
import assert from 'node:assert/strict';
import { require, clock } from './helpers.mjs';

const { planImport, dedupe, sameAccount } = require('../core/merge.cjs');
const { normalizeEntry } = require('../core/entries.cjs');
const { siteKey } = require('../core/sites.cjs');

const now = clock();
const make = input => normalizeEntry(input, { now });

test('siteKey groups subdomains and respects two-level suffixes', () => {
  assert.equal(siteKey('https://accounts.google.com/signin'), 'google.com');
  assert.equal(siteKey('mail.google.com'), 'google.com');
  assert.equal(siteKey('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteKey('shop.taobao.com.cn'), 'taobao.com.cn');
  assert.equal(siteKey('alice.github.io'), 'alice.github.io');
  assert.equal(siteKey('192.168.1.1:8080'), '192.168.1.1');
  assert.equal(siteKey('http://localhost:3000'), 'localhost');
  assert.equal(siteKey('android://abc@com.example.app/'), 'android:com.example.app');
  assert.equal(siteKey(''), '');
});

test('sameAccount: site + user, case-insensitive; no user means the password must match', () => {
  assert.ok(sameAccount(make({ url: 'github.com', username: 'Me', password: 'a' }), make({ url: 'https://gist.github.com', username: 'me', password: 'b' })));
  assert.ok(!sameAccount(make({ url: 'github.com', username: 'me', password: 'a' }), make({ url: 'github.com', username: 'you', password: 'a' })));
  assert.ok(!sameAccount(make({ url: 'github.com', password: 'a' }), make({ url: 'github.com', password: 'b' })));
  assert.ok(sameAccount(make({ url: 'github.com', password: 'a' }), make({ url: 'github.com', password: 'a' })));
  assert.ok(!sameAccount(make({ url: 'github.com', username: 'me', password: 'a' }), make({ url: 'gitlab.com', username: 'me', password: 'a' })));
  const keyA = make({ kind: 'apikey', title: 'OPENAI_API_KEY', password: 'sk-1' });
  const keyB = make({ kind: 'apikey', title: 'openai_api_key', password: 'sk-2' });
  assert.ok(sameAccount(keyA, keyB));
});

test('planImport: merge same password, update with history, keep older, skip bad rows, dedupe inside the file', () => {
  const existing = [
    make({ title: 'GitHub', url: 'https://github.com', username: 'me', password: 'same-pass', notes: 'work', tags: ['dev'] }),
    make({ title: 'Mail', url: 'https://mail.example.com', username: 'me', password: 'old-pass', passwordChangedAt: '2026-06-01T00:00:00Z' }),
    make({ title: 'Bank', url: 'https://bank.example', username: 'me', password: 'bank-now', passwordChangedAt: '2026-10-01T00:00:00Z' }),
  ];
  const snapshot = structuredClone(existing);
  const { entries, summary } = planImport(existing, [
    { url: 'github.com', username: 'ME', password: 'same-pass', notes: 'personal', tags: ['git'] },
    { url: 'example.com', username: 'me', password: 'new-pass' },
    { url: 'bank.example', username: 'me', password: 'bank-older', passwordChangedAt: '2026-01-01T00:00:00Z' },
    { url: 'new.site', username: 'a', password: 'n1' },
    { url: 'https://www.new.site/login', username: 'A', password: 'n2' },
    { url: '', title: '', username: 'x', password: 'p' },
    { url: 'nopass.com', username: 'x', password: '' },
  ], { now, source: 'test' });
  assert.deepEqual(existing, snapshot, 'existing list is not changed');
  assert.deepEqual({ added: summary.added, merged: summary.merged, updated: summary.updated, keptOlder: summary.keptOlder, skipped: summary.skipped },
    { added: 1, merged: 1, updated: 2, keptOlder: 1, skipped: 2 });
  const github = entries.find(entry => entry.title === 'GitHub');
  assert.equal(github.notes, 'work\npersonal');
  assert.deepEqual(github.tags, ['dev', 'git']);
  const mail = entries.find(entry => entry.title === 'Mail');
  assert.equal(mail.password, 'new-pass');
  assert.equal(mail.history[0].password, 'old-pass');
  const bank = entries.find(entry => entry.title === 'Bank');
  assert.equal(bank.password, 'bank-now');
  assert.equal(bank.history[0].password, 'bank-older');
  const site = entries.filter(entry => siteKey(entry.url) === 'new.site');
  assert.equal(site.length, 1);
  assert.equal(site[0].password, 'n2');
  assert.equal(site[0].source, 'test');
  assert.deepEqual(summary.skippedRows.map(row => row.reason), ['no-site', 'no-password']);
});

test('dedupe keeps the newest password and the older one in history', () => {
  const list = [
    make({ title: 'A', url: 'a.com', username: 'u', password: 'older', passwordChangedAt: '2025-01-01T00:00:00Z' }),
    make({ title: 'Other', url: 'b.com', username: 'u', password: 'b' }),
    make({ title: 'A again', url: 'https://login.a.com', username: 'U', password: 'newer', passwordChangedAt: '2026-01-01T00:00:00Z' }),
  ];
  const { entries, joined } = dedupe(list, { now });
  assert.equal(joined, 1);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, 'A');
  assert.equal(entries[0].password, 'newer');
  assert.equal(entries[0].history[0].password, 'older');
});
