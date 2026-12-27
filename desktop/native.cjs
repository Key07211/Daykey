'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HOST = 'com.daykey.autofill';
const ORIGIN = 'chrome-extension://jjenhbbblkpamdaloiddeahcbamobldg/';

function registerHost(binary, name = HOST, run = execFileSync) {
  const manifest = path.join(path.dirname(binary), name + '.json');
  const data = { name, description: 'Daykey', path: binary, type: 'stdio', allowed_origins: [ORIGIN] };
  fs.writeFileSync(manifest, JSON.stringify(data, null, 2), { mode: 0o600 });
  const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
  for (const product of ['Google\\Chrome', 'Microsoft\\Edge']) {
    const key = 'HKCU\\Software\\' + product + '\\NativeMessagingHosts\\' + name;
    run(reg, ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { windowsHide: true, stdio: 'ignore' });
  }
}

function extensionFolder(source, binary) {
  const dest = path.join(path.dirname(binary), '..', 'extension');
  fs.mkdirSync(dest, { recursive: true });
  for (const file of ['manifest.json', 'worker.js', 'form.js', 'popup.html', 'popup.js', 'popup.css']) {
    fs.copyFileSync(path.join(source, file), path.join(dest, file));
  }
  return dest;
}

module.exports = { registerHost, extensionFolder, HOST, ORIGIN };
