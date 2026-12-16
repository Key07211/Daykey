// Tries the "open the browser's password settings" step of the guided import against the Chrome and Edge that
// are installed on this Windows machine, with the real bridge helper: opens each with a fresh profile, lets the
// helper type the address, prints what the window in front shows (its title, its address bar and the words on
// the page, read through UI Automation) and saves a screenshot. Used by CI, where no person can look; run it by
// hand with `node scripts/probe-browser-page.mjs <folder>`.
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

// The address bar and the first words of the page in the window in front, so the log alone says where the
// browser ended up.
const READ_PAGE = `
param([string]$Press = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace Probe -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
$auto = [System.Windows.Automation.AutomationElement]
$type = [System.Windows.Automation.ControlType]
$window = $auto::FromHandle([Probe.Win]::GetForegroundWindow())
function Find($kind, $max) {
  $condition = New-Object System.Windows.Automation.PropertyCondition($auto::ControlTypeProperty, $kind)
  $found = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  $list = @()
  foreach ($element in $found) { if ($list.Count -ge $max) { break }; $list += ,$element }
  return ,$list
}
$pressed = $false
if ($Press) {
  foreach ($button in (Find ($type::Button) 300)) {
    $name = ''
    try { $name = $button.Current.Name } catch {}
    if ($name -ne $Press) { continue }
    try { $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $pressed = $true } catch {
      try { $button.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); $pressed = $true } catch {}
    }
    break
  }
  Start-Sleep -Milliseconds 1500
}
$bars = @()
foreach ($edit in (Find ($type::Edit) 4)) {
  $value = ''
  try { $value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch {}
  $name = ''
  try { $name = $edit.Current.Name } catch {}
  $bars += ,@{ name = $name; value = $value }
}
$words = @()
foreach ($kind in @($type::Text, $type::Button, $type::Hyperlink, $type::MenuItem)) {
  foreach ($element in (Find $kind 150)) { $name = ''; try { $name = $element.Current.Name } catch {}; if ($name -and $words -notcontains $name) { $words += $name } }
}
@{ bars = $bars; words = $words; pressed = $pressed } | ConvertTo-Json -Compress -Depth 4
`;

function readPage(press = '') {
  const file = path.join(os.tmpdir(), `daykey-probe-read-${process.pid}.ps1`);
  try {
    fs.writeFileSync(file, `\uFEFF${READ_PAGE}`, 'utf8');
    const text = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...(press ? ['-Press', press] : [])], { encoding: 'utf8', timeout: 60000 });
    return JSON.parse(text.trim().split(/\r?\n/).pop());
  } catch (error) {
    return { error: String(error.stderr || error.message).slice(0, 400) };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

// Extra addresses to try, for finding out where a browser keeps a page: DAYKEY_PROBE_ALSO="edge=edge://a,edge=edge://b".
const also = String(process.env.DAYKEY_PROBE_ALSO || '').split(',').map(item => item.trim()).filter(Boolean).map(item => {
  const at = item.indexOf('=');
  return { id: item.slice(0, at), url: item.slice(at + 1), extra: true };
});

// A button to press on a browser's page, to print what it opens: DAYKEY_PROBE_PRESS="edge=show more".
const press = Object.fromEntries(String(process.env.DAYKEY_PROBE_PRESS || '').split(',').map(item => item.trim()).filter(Boolean).map(item => {
  const at = item.indexOf('=');
  return [item.slice(0, at), item.slice(at + 1)];
}));

let failed = false;
let shot = 0;
for (const { id, url, extra } of [{ id: 'chrome' }, { id: 'edge' }, ...also]) {
  const found = findBrowser(id);
  if (!found) { console.log(`${id}: not installed`); continue; }
  const browser = url ? { ...found, url } : found;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), `daykey-probe-${id}-`));
  const result = await openBrowserPage({
    browser, binary, dir: path.join(out, `open-${id}`), zh: false,
    extraArgs: ['--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', `--user-data-dir=${profile}`],
  });
  await sleep(2500);
  screenshot(path.join(out, extra ? `browser-${id}-also-${++shot}.png` : `browser-${id}.png`));
  console.log(`${id}: ${JSON.stringify({ status: result.status, title: result.title, reason: result.reason, url: result.url })}`);
  const page = readPage();
  // "opened" only says the local page went away; the address bar says whether the browser kept the address.
  const stayed = (page.bars || []).some(bar => String(bar.value).replace(/\/$/, '') === browser.url);
  console.log(`${id} page: ${JSON.stringify({ stayed, ...page })}`);
  if ((result.status !== 'opened' || !stayed) && !extra) failed = true;
  if (press[id] && !extra) {
    const after = readPage(press[id]);
    const fresh = (after.words || []).filter(word => !(page.words || []).includes(word));
    console.log(`${id} after "${press[id]}": ${JSON.stringify({ pressed: after.pressed, new: fresh, error: after.error })}`);
    screenshot(path.join(out, `browser-${id}-pressed.png`));
  }
  try { execFileSync('taskkill', ['/IM', browser.exe, '/F', '/T'], { stdio: 'ignore' }); } catch { /* already gone */ }
  await sleep(1500);
}
process.exit(failed ? 1 : 0);
