// Tries the "open the browser's password settings" step of the guided import against the Chrome and Edge that
// are installed on this Windows machine, with the real bridge helper: opens each with a fresh profile, lets the
// helper type the address, prints what the window in front shows and saves a screenshot. Used by CI, where no
// person can look; run it by hand with `node scripts/probe-browser-page.mjs <folder>`.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { findBrowser, openBrowserPage } = require('../desktop/helpers.cjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || 'smoke');
const binary = path.join(root, 'build', 'bin', 'daykey-bridge.exe');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (process.platform !== 'win32') { console.log('Only on Windows.'); process.exit(0); }
if (!fs.existsSync(binary)) { console.error(`No bridge at ${binary}; run node scripts/build-bridge.mjs first.`); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

function screenshot(file) {
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('${file.replace(/'/g, "''")}')`;
  try { execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' }); } catch (error) { console.log(`screenshot failed: ${error.message}`); }
}

let failed = false;
for (const id of ['chrome', 'edge']) {
  const browser = findBrowser(id);
  if (!browser) { console.log(`${id}: not installed`); continue; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `daykey-probe-${id}-`));
  const result = await openBrowserPage({
    browser, binary, dir: path.join(out, `open-${id}`), zh: false,
    extraArgs: ['--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`],
  });
  await sleep(2500);
  screenshot(path.join(out, `browser-${id}.png`));
  console.log(`${id}: ${JSON.stringify({ status: result.status, title: result.title, reason: result.reason, url: result.url })}`);
  if (result.status !== 'opened') failed = true;
  try { execFileSync('taskkill', ['/IM', browser.exe, '/F', '/T'], { stdio: 'ignore' }); } catch { /* already gone */ }
  await sleep(1500);
}
process.exit(failed ? 1 : 0);
