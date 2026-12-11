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
function createPipeServer({ address, token, handle, maxBytes = MAX_BYTES }) {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    let done = false;
    const reply = payload => {
      if (done) return;
      done = true;
      socket.end(`${JSON.stringify(payload)}\n`);
    };
    socket.on('error', () => {});
    socket.on('data', chunk => {
      if (done) return;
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
      Promise.resolve()
        .then(() => handle(request))
        .then(result => reply({ ok: true, result }))
        .catch(error => reply({ ok: false, error: { code: error.code || 'error', message: error.message || String(error), ...(error.candidates ? { candidates: error.candidates } : {}) } }));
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

  function close() {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => server.close(() => resolve()));
  }

  return { listen, close, address };
}

// bridge.json: where the bridge finds the app. Readable only by this account (the folder is in its profile).
function writeBridgeConfig(file, { pipe, token, appPath, version }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ pipe, token, appPath, version }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

module.exports = { createPipeServer, pipeAddress, writeBridgeConfig, MAX_BYTES };
