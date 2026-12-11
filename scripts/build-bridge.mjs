// Builds the Go bridge into build/bin. `--target windows` cross-builds daykey-bridge.exe for the installer;
// without it, the bridge is built for this machine (tests and development).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const target = args.includes('--target') ? args[args.indexOf('--target') + 1] : process.platform === 'win32' ? 'windows' : process.platform;
const goos = target === 'win32' ? 'windows' : target;
const out = path.join(root, 'build', 'bin', goos === 'windows' ? 'daykey-bridge.exe' : 'daykey-bridge');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
  cwd: path.join(root, 'bridge'),
  stdio: 'inherit',
  env: { ...process.env, GOOS: goos, GOARCH: process.env.GOARCH || 'amd64', CGO_ENABLED: '0' },
});
console.log(`bridge: ${path.relative(root, out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
