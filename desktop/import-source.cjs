'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { MAX_BYTES } = require('../core/importers.cjs');

function identity(stat) {
  if (!stat.isFile()) throw new Error('Choose a regular file.');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function readChecked(file, expected, head = false, io = fs) {
  let fd;
  try {
    const before = io.lstatSync(file, { bigint: true });
    const id = identity(before);
    if (expected && expected !== id) throw new Error();
    if (!head && before.size > MAX_BYTES) throw new RangeError();
    fd = io.openSync(file, 'r');
    const check = () => {
      if (identity(io.fstatSync(fd, { bigint: true })) !== id ||
          identity(io.lstatSync(file, { bigint: true })) !== id) throw new Error();
    };
    check();
    const size = Math.min(Number(before.size), head ? 1024 : MAX_BYTES);
    const bytes = Buffer.alloc(size);
    for (let pos = 0; pos < size;) {
      const n = io.readSync(fd, bytes, pos, size - pos, pos);
      if (!n) throw new Error();
      pos += n;
    }
    check();
    return bytes;
  } catch (error) {
    throw new Error(error instanceof RangeError ? 'The file is larger than 20 MB.' :
      'File unavailable, incomplete or changed. Wait for the download to finish and choose it again.');
  } finally {
    if (fd !== undefined) io.closeSync(fd);
  }
}

async function stableRead(file, expected, active = () => {}) {
  let id;
  try { id = identity(fs.lstatSync(file, { bigint: true })); }
  catch { throw new Error('Choose a readable regular file.'); }
  await new Promise(resolve => setTimeout(resolve, 400));
  active();
  if (expected && expected !== id) throw new Error('File changed. Choose the file again.');
  return readChecked(file, id);
}

// Discovery only. Never trust the name or a matching header as permission to import.
function watchDownloads({ dir, since = Date.now(), timeoutMs = 600000, onFile, onTimeout, onRemove }) {
  const seen = new Map();
  let stopped = false;
  function scan() {
    if (stopped) return;
    let names;
    try { names = fs.readdirSync(dir).filter(name => /\.csv$/i.test(name)); } catch { return; }
    const present = new Set();
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const stat = fs.lstatSync(file, { bigint: true });
        if (stat.mtimeMs < Math.floor(since) || !stat.size) continue;
        const id = identity(stat);
        present.add(file);
        const last = seen.get(file);
        if (last?.id !== id) {
          if (last?.reported) onRemove?.(file);
          seen.set(file, { id });
          continue;
        }
        if (last.reported) continue;
        const header = readChecked(file, id, true).toString('utf8').split(/\r?\n/)[0];
        last.reported = true;
        if (!/^\uFEFF?"?(name|url)"?,/i.test(header) || !/password/i.test(header)) continue;
        onFile(file, id);
      } catch { /* unavailable or still changing */ }
    }
    for (const [file, last] of seen) {
      if (present.has(file)) continue;
      seen.delete(file);
      if (last.reported) onRemove?.(file);
    }
  }
  const interval = setInterval(scan, 1200);
  const timeout = setTimeout(() => { stop(); onTimeout?.(); }, timeoutMs);
  function stop() {
    stopped = true;
    clearInterval(interval);
    clearTimeout(timeout);
    seen.clear();
  }
  return { stop, scan };
}

module.exports = { watchDownloads, stableRead, readChecked };
