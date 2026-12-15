'use strict';
const crypto = require('node:crypto');

// 主密码: Argon2id turns the master password into the key that unwraps the vault key. 64 MiB and 3 passes take
// about a quarter of a second on a laptop and make each guess of a stolen file cost the same.
const DEFAULT_KDF = Object.freeze({ alg: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 });
// Older or tampered files may ask for less; anything under OWASP's floor (19 MiB, 2 passes) is refused.
const KDF_FLOOR = Object.freeze({ memoryKiB: 19456, iterations: 2 });
const KDF_CEILING = Object.freeze({ memoryKiB: 1048576, iterations: 20, parallelism: 8 });

function b64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function unb64(text, what) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error(`The vault file has a damaged ${what}.`);
  return Buffer.from(text, 'base64');
}

function normalizePassword(password) {
  if (typeof password !== 'string') throw new TypeError('The password must be text.');
  // NFC: the same Chinese or accented password typed with another input method gives the same bytes.
  return password.normalize('NFC');
}

function checkKdf(kdf) {
  if (!kdf || kdf.alg !== 'argon2id') throw new Error('The vault file uses an unknown key derivation.');
  const { memoryKiB, iterations, parallelism } = kdf;
  for (const [name, value] of Object.entries({ memoryKiB, iterations, parallelism })) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`The vault file has a damaged ${name}.`);
  }
  if (memoryKiB < KDF_FLOOR.memoryKiB || iterations < KDF_FLOOR.iterations) throw new Error('The vault file asks for a key derivation that is too weak.');
  if (memoryKiB > KDF_CEILING.memoryKiB || iterations > KDF_CEILING.iterations || parallelism > KDF_CEILING.parallelism) {
    throw new Error('The vault file asks for a key derivation that is too expensive.');
  }
}

async function deriveKey(password, kdf) {
  checkKdf(kdf);
  const salt = unb64(kdf.salt, 'salt');
  if (salt.length < 16) throw new Error('The vault file has a damaged salt.');
  const { argon2id } = require('hash-wasm');
  const out = await argon2id({
    password: Buffer.from(normalizePassword(password), 'utf8'),
    salt,
    parallelism: kdf.parallelism,
    iterations: kdf.iterations,
    memorySize: kdf.memoryKiB,
    hashLength: 32,
    outputType: 'binary',
  });
  return Buffer.from(out);
}

function newKdf(overrides = {}) {
  return { ...DEFAULT_KDF, ...overrides, salt: b64(crypto.randomBytes(16)) };
}

// AES-256-GCM. The 16-byte tag is kept after the ciphertext; the IV is random per message.
function seal(key, plaintext, aad) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new TypeError('A 32-byte key is required.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { iv: b64(iv), data: b64(data) };
}

function open(key, box, aad) {
  if (!box || typeof box !== 'object') throw new Error('The vault file is damaged.');
  const iv = unb64(box.iv, 'nonce');
  const data = unb64(box.data, 'ciphertext');
  if (iv.length !== 12 || data.length < 16) throw new Error('The vault file is damaged.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
}

function wipe(buffer) {
  if (Buffer.isBuffer(buffer)) buffer.fill(0);
}

function randomId(prefix = 'k') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function sameText(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { DEFAULT_KDF, KDF_FLOOR, b64, unb64, normalizePassword, checkKdf, deriveKey, newKdf, seal, open, wipe, randomId, randomToken, sameText };
