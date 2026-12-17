// Tries 代填 against the Chrome and Edge installed on this Windows machine with the real bridge: a small local
// sign-in page gets focus in a fresh browser profile, then `daykey-bridge type` is asked to fill it. It must type
// only when focus is on a field of a page on the entry's site (a password only into a password box), and refuse
// everything else without typing. The page posts to a local server, so the log shows exactly what arrived.
// Used by CI; run it by hand with `node scripts/probe-fill.mjs <folder>`.
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { findBrowser } = require('../desktop/helpers.cjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || 'smoke');
const binary = path.join(root, 'build', 'bin', 'daykey-bridge.exe');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (process.platform !== 'win32') { console.log('Only on Windows.'); process.exit(0); }
if (!fs.existsSync(binary)) { console.error(`No bridge at ${binary}; run node scripts/build-bridge.mjs first.`); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const USER = 'probe-user';
const SECRET = 'probe-pass-123';
const posts = [];
const loads = [];

// focus: which element the page focuses. second: what follows the user name box (a password box or a text box).
function page({ focus, second }) {
  const next = second === 'text' ? '<input id="pass" name="pass" autocomplete="off">' : '<input id="pass" name="pass" type="password" autocomplete="off">';
  return `<!doctype html><meta charset="utf-8"><title>Daykey fill probe</title>
<form method="post" action="/login">
<p><input id="user" name="user" autocomplete="off"></p>
<p>${next}</p>
<p><input id="note" name="note" autocomplete="off"></p>
<p><button id="go" type="submit">Sign in</button></p>
</form>
<script>window.addEventListener('load', () => { document.getElementById(${JSON.stringify(focus)}).focus(); fetch('/ready'); });</script>`;
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (request.method === 'POST' && url.pathname === '/login') {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      posts.push(Object.fromEntries(new URLSearchParams(body)));
      response.end('<!doctype html><title>Signed in</title><p>Signed in</p>');
    });
    return;
  }
  if (url.pathname === '/ready') { loads.push(Date.now()); response.end('ok'); return; }
  if (url.pathname === '/form') {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(page({ focus: url.searchParams.get('focus') || 'user', second: url.searchParams.get('second') || 'password' }));
    return;
  }
  response.statusCode = 404;
  response.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function screenshot(file) {
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('${file.replace(/'/g, "''")}')`;
  try { execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' }); } catch { /* best effort */ }
}

function bridge(command, args = [], input = '') {
  return new Promise(resolve => {
    const child = spawn(binary, [command, ...args], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.end(input);
  });
}

const name = { text: USER, password: false };
const secret = { text: SECRET, password: true };
const CASES = [
  { id: 'fills its own site', query: 'focus=user', job: { parts: [name, secret], submit: true, site: '127.0.0.1', secure: false }, code: 0, post: { user: USER, pass: SECRET } },
  { id: 'refuses another site', query: 'focus=user', job: { parts: [name, secret], submit: true, site: 'example.com', secure: false }, code: 3, refusal: 'wrong-site host=127.0.0.1' },
  { id: 'refuses http for an https entry', query: 'focus=user', job: { parts: [name, secret], submit: true, site: '127.0.0.1', secure: true }, code: 3, refusal: 'not-secure host=127.0.0.1' },
  { id: 'password only into a password box', query: 'focus=note', job: { parts: [secret], submit: true, site: '127.0.0.1', secure: false }, code: 3, refusal: 'not-password' },
  { id: 'refuses a button', query: 'focus=go', job: { parts: [name], submit: false, site: '127.0.0.1', secure: false }, code: 3, refusal: 'not-a-field kind=button' },
  { id: 'stops after the user name when Tab lands on a text box', query: 'focus=user&second=text', job: { parts: [name, secret], submit: true, site: '127.0.0.1', secure: false }, code: 3, refusal: 'not-password after-username' },
];

let failed = false;
for (const id of ['chrome', 'edge']) {
  const browser = findBrowser(id);
  if (!browser) { console.log(`${id}: not installed`); continue; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `daykey-fill-${id}-`));
  let shot = 0;
  for (const item of CASES) {
    const seen = loads.length;
    const before = posts.length;
    const child = spawn(browser.file, ['--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--disable-features=PasswordManagerOnboarding', `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/form?${item.query}&n=${Date.now()}`], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    for (let waited = 0; loads.length === seen && waited < 20000; waited += 200) await sleep(200);
    await sleep(1500);
    const focus = await bridge('focus');
    const result = await bridge('type', [], JSON.stringify({ ...item.job, exclude: [] }));
    await sleep(2500);
    screenshot(path.join(out, `fill-${id}-${++shot}.png`));
    const arrived = posts.slice(before);
    let ok = result.code === item.code;
    if (item.refusal) ok = ok && result.stderr === item.refusal && arrived.length === 0;
    if (item.post) ok = ok && arrived.length === 1 && arrived[0].user === item.post.user && arrived[0].pass === item.post.pass && !arrived[0].note;
    // The probe's own made-up secret may be printed; a real one never reaches this script.
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}: ${item.id} | focus ${focus.stdout || focus.stderr} | exit ${result.code} ${result.stderr} | posted ${JSON.stringify(arrived)}`);
    if (!ok) failed = true;
  }
  try { execFileSync('taskkill', ['/IM', browser.exe, '/F', '/T'], { stdio: 'ignore' }); } catch { /* already gone */ }
  await sleep(1500);
}
server.close();
process.exit(failed ? 1 : 0);
