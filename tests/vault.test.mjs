import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { require, FAST_KDF, tempDir, clock, fakeOuter } from './helpers.mjs';

const { createVault, readBackup, VaultError } = require('../core/vault.cjs');

const MASTER = 'correct horse battery';

async function fresh(t, options = {}) {
  const dir = tempDir(t);
  const file = path.join(dir, 'vault.dkv');
  const now = clock();
  const vault = createVault({ file, kdf: FAST_KDF, now, ...options });
  await vault.create(MASTER);
  return { vault, file, now, dir };
}

test('create, add, lock and unlock keeps entries; the file holds no plaintext', async t => {
  const { vault, file, now } = await fresh(t, { outer: fakeOuter });
  const entry = vault.add({ title: 'GitHub', url: 'https://github.com/login', username: 'me@example.com', password: 'hunter2-very-secret' });
  assert.match(entry.id, /^k_/);
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.subarray(0, 4).toString(), 'DKV1');
  assert.equal(bytes[4], 1);
  for (const needle of ['hunter2', 'github', 'me@example.com', 'argon2id']) assert.ok(!bytes.includes(needle), needle);
  vault.lock();
  assert.equal(vault.unlocked(), false);
  assert.throws(() => vault.entries(), error => error.code === 'locked');
  await assert.rejects(vault.unlock('wrong password!'), error => error.code === 'wrong-password');
  const again = createVault({ file, kdf: FAST_KDF, now, outer: fakeOuter });
  await again.unlock(MASTER);
  assert.equal(again.entries()[0].password, 'hunter2-very-secret');
});

test('a sealed vault does not open without the seal; a backup does', async t => {
  const { vault, file, dir } = await fresh(t, { outer: fakeOuter });
  vault.add({ title: 'Site', url: 'site.com', password: 'p4ssword-xyz' });
  const elsewhere = createVault({ file, kdf: FAST_KDF });
  await assert.rejects(elsewhere.unlock(MASTER), error => error.code === 'sealed');
  const backup = vault.backupBytes();
  assert.equal(backup[4], 0);
  const entries = await readBackup(backup, MASTER);
  assert.equal(entries[0].password, 'p4ssword-xyz');
  await assert.rejects(readBackup(backup, 'not the master'), error => error.code === 'wrong-password');
  fs.writeFileSync(path.join(dir, 'other.dkv'), backup);
  const restored = createVault({ file: path.join(dir, 'other.dkv'), kdf: FAST_KDF });
  await restored.unlock(MASTER);
  assert.equal(restored.entries().length, 1);
});

test('weak, duplicate and damaged vaults are refused clearly', async t => {
  const { vault, file } = await fresh(t);
  await assert.rejects(vault.create(MASTER), error => error.code === 'exists');
  const dir = tempDir(t);
  const other = createVault({ file: path.join(dir, 'v.dkv'), kdf: FAST_KDF });
  await assert.rejects(other.create('short'), error => error instanceof VaultError && error.code === 'weak-master');
  await assert.rejects(other.unlock(MASTER), error => error.code === 'missing');
  fs.writeFileSync(path.join(dir, 'v.dkv'), 'hello');
  await assert.rejects(other.unlock(MASTER), error => error.code === 'not-a-vault');
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 5] ^= 0xff;
  fs.writeFileSync(path.join(dir, 'broken.dkv'), bytes);
  await assert.rejects(createVault({ file: path.join(dir, 'broken.dkv'), kdf: FAST_KDF }).unlock(MASTER), error => ['damaged', 'wrong-password'].includes(error.code));
});

test('saving keeps the previous file as .prev and leaves no temp files', async t => {
  const { vault, file, dir } = await fresh(t);
  vault.add({ title: 'A', url: 'a.com', password: 'aaaaaaaa1' });
  vault.add({ title: 'B', url: 'b.com', password: 'bbbbbbbb2' });
  assert.ok(fs.existsSync(`${file}.prev`));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['vault.dkv', 'vault.dkv.prev']);
});

test('changing a password keeps the old one in history and clears exposed', async t => {
  const { vault, now } = await fresh(t);
  const entry = vault.add({ title: 'Mail', url: 'mail.example.com', username: 'me', password: 'first-pass-1' });
  vault.markExposed(entry.id);
  assert.ok(vault.find(entry.id).exposedAt);
  now.advance(1000);
  const updated = vault.update(entry.id, { password: 'second-pass-2' });
  assert.equal(updated.password, 'second-pass-2');
  assert.equal(updated.history[0].password, 'first-pass-1');
  assert.equal(updated.exposedAt, null);
  assert.equal(updated.createdAt, entry.createdAt);
  for (let i = 0; i < 8; i++) vault.update(entry.id, { password: `pass-number-${i}` });
  assert.equal(vault.find(entry.id).history.length, 5);
  vault.remove(entry.id);
  assert.equal(vault.find(entry.id), null);
  assert.throws(() => vault.remove(entry.id), error => error.code === 'not-found');
});

test('import merges, can be undone, and dedupe joins what is already there', async t => {
  const { vault } = await fresh(t);
  vault.add({ title: 'GitHub', url: 'https://github.com', username: 'Me', password: 'old-password-1' });
  const summary = vault.importRows([
    { url: 'https://github.com/login', username: 'me', password: 'new-password-2' },
    { url: 'https://example.org', username: 'x', password: 'example-pass-3' },
    { url: '', username: 'y', password: 'no-site-4' },
  ], { source: 'chrome' });
  assert.equal(summary.updated, 1);
  assert.equal(summary.added, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(vault.entries().length, 2);
  assert.ok(vault.canUndo());
  vault.undoImport(summary.batchId);
  assert.equal(vault.entries().length, 1);
  assert.equal(vault.entries()[0].password, 'old-password-1');
  assert.throws(() => vault.undoImport(summary.batchId), error => error.code === 'no-undo');
  vault.add({ title: 'GitHub copy', url: 'github.com', username: 'ME', password: 'old-password-1' });
  assert.equal(vault.removeDuplicates(), 1);
  assert.equal(vault.entries().length, 1);
});

test('the access log is encrypted with the vault and records made while locked are kept', async t => {
  const { vault, file, now } = await fresh(t);
  vault.log({ agent: 'claude', action: 'fill', ref: 'k_123456', title: 'GitHub', result: 'ok' });
  vault.lock();
  vault.log({ agent: 'codex', action: 'list', result: 'denied' });
  await vault.unlock(MASTER);
  const logs = vault.logs();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].agent, 'codex');
  assert.ok(!fs.readFileSync(file).includes('claude'));
  const reopened = createVault({ file, kdf: FAST_KDF, now });
  await reopened.unlock(MASTER);
  assert.equal(reopened.logs().length, 2);
});

test('changing the master password', async t => {
  const { vault, file } = await fresh(t);
  vault.add({ title: 'A', url: 'a.com', password: 'secret-aaaa' });
  await assert.rejects(vault.changeMaster('wrong one!!', 'new master password'), error => error.code === 'wrong-password');
  await vault.changeMaster(MASTER, 'new master password');
  assert.equal(await vault.verify(MASTER), false);
  assert.equal(await vault.verify('new master password'), true);
  const reopened = createVault({ file, kdf: FAST_KDF });
  await reopened.unlock('new master password');
  assert.equal(reopened.entries()[0].password, 'secret-aaaa');
});
