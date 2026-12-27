'use strict';
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sameText } = require('./crypto.cjs');

const MAX_BYTES = 64 * 1024;

// Windows: a named pipe with a random name per start. Elsewhere (tests, development): a socket file.
function pipeAddress({ platform = process.platform, dir } = {}) {
  if (platform === 'win32') return `\\\\.\\pipe\\daykey-${crypto.randomBytes(8).toString('hex')}`;
  return path.join(dir, 'daykey.sock');
}

/**
 * The bridge's door into the app: one JSON line in, one JSON line out, per connection. Every request carries the
 * token from bridge.json, which only this Windows account can read and which changes on every start.
 * `handle(request)` returns a result or throws an error with a `code`.
 */
function createPipeServer({ address, token, handle, maxBytes = MAX_BYTES, readMs = 10000, limit = 64 }) {
  const sockets = new Map();
  const tasks = new Set();
  let closing = false;
  const server = net.createServer(socket => {
    if (closing || sockets.size >= limit) {
      socket.on('error', () => {});
      socket.end(JSON.stringify({ ok: false, error: { code: 'busy', message: 'Daykey is busy.' } }) + '\n', () => socket.destroy());
      return;
    }
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    let timer = setTimeout(() => cancel('timeout'), readMs);
    let buffer = '';
    let dispatched = false;
    let done = false;
    function reply(payload) {
      if (done) return;
      const line = JSON.stringify(payload) + '\n';
      done = true;
      clearTimeout(timer);
      socket.end(line, () => socket.destroy());
      socket.setTimeout(2000, () => socket.destroy());
    }
    function cancel(code) {
      if (!done) {
        controller.abort();
        if (code) reply({ ok: false, error: { code, message: 'Request cancelled or expired.' } });
        else {
          done = true;
          clearTimeout(timer);
        }
      }
      if (!code) socket.destroy();
    }
    sockets.set(socket, cancel);
    socket.once('close', () => { sockets.delete(socket); cancel(); });
    socket.once('end', () => cancel());
    socket.on('error', () => cancel());
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      if (done || dispatched) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > maxBytes) {
        reply({ ok: false, error: { code: 'too-large', message: 'The request is too large.' } });
        return;
      }
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      let request;
      try { request = JSON.parse(buffer.slice(0, end)); } catch {
        reply({ ok: false, error: { code: 'bad-request', message: 'The request is not JSON.' } });
        return;
      }
      if (typeof request?.token !== 'string' || !sameText(request.token, token)) {
        reply({ ok: false, error: { code: 'unauthorized', message: 'The bridge token is out of date. Restart the agent so the bridge reads it again.' } });
        return;
      }
      dispatched = true;
      buffer = '';
      clearTimeout(timer);
      // Older clients do not advertise a deadline and close after six minutes.
      const now = Date.now();
      const cap = request.op === 'propose' ? 14 : 6;
      const deadline = Math.min(now + cap * 60000, Number.isSafeInteger(request.deadlineMs)
        ? request.deadlineMs : now + 360000) - 1000;
      if (deadline <= now) return cancel('timeout');
      timer = setTimeout(() => cancel('timeout'), deadline - now);
      const task = Promise.resolve()
        .then(() => handle(request, { signal: controller.signal, requestId, deadline }))
        .then(result => reply({ ok: true, result }))
        .catch(error => reply({ ok: false, error: { code: error.code || 'error', message: error.message || String(error), ...(error.candidates ? { candidates: error.candidates } : {}) } }))
        .finally(() => tasks.delete(task));
      tasks.add(task);
    });
  });

  function listen() {
    if (!address.startsWith('\\\\.\\pipe\\')) {
      try { fs.unlinkSync(address); } catch { /* not there */ }
    }
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        if (!address.startsWith('\\\\.\\pipe\\')) {
          try { fs.chmodSync(address, 0o600); } catch { /* best effort */ }
        }
        resolve(address);
      });
    });
  }

  function cancelAll() {
    for (const cancel of sockets.values()) cancel('cancelled');
  }

  async function close() {
    closing = true;
    for (const cancel of sockets.values()) cancel();
    const stopped = new Promise(resolve => server.close(resolve));
    let timer;
    try {
      await Promise.race([Promise.allSettled([stopped, ...tasks]), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
    } finally { clearTimeout(timer); }
  }

  return { listen, close, address, cancelAll, counts: () => ({ sockets: sockets.size, tasks: tasks.size }) };
}

// bridge.json: where the bridge finds the app. Readable only by this account (the folder is in its profile).
function writeBridgeConfig(file, { pipe, token, appPath, version }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ pipe, token, appPath, version }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

module.exports = { createPipeServer, pipeAddress, writeBridgeConfig, MAX_BYTES };
