import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const require = createRequire(import.meta.url);
export const FAST_KDF = { memoryKiB: 19456, iterations: 2, parallelism: 1 };

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daykey-test-'));
  // Windows holds a folder a just-ended process was using for a moment, so removal retries.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

export function clock(start = '2026-12-11T00:00:00Z') {
  let current = Date.parse(start);
  const now = () => new Date(current);
  now.advance = ms => { current += ms; };
  now.set = iso => { current = Date.parse(iso); };
  return now;
}

// A stand-in for the DPAPI seal: reversible, but different bytes, and refuses data it did not seal.
export const fakeOuter = {
  seal: buffer => Buffer.concat([Buffer.from('SEAL'), Buffer.from(buffer).reverse()]),
  open: buffer => {
    if (!buffer.subarray(0, 4).equals(Buffer.from('SEAL'))) throw new Error('not sealed here');
    return Buffer.from(buffer.subarray(4)).reverse();
  },
};
