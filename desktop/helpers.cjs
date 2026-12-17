'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

// Runs the bridge with a JSON job on stdin, so secrets never appear on a command line.
function runHelper(binary, command, job, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [command], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        const error = new Error(stderr.trim() || `${command} failed`);
        error.code = stderr.trim().split(/\s+/)[0] || 'failed';
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(job));
  });
}

const TYPE_MESSAGES = {
  'focus-daykey': 'The Daykey window had focus, so nothing was typed. Focus the field to fill and call daykey_fill again.',
  'no-focus': 'No window had focus, so nothing was typed.',
  blocked: 'Windows blocked the typing (an app running as administrator does not accept it from Daykey).',
  unsupported: 'Typing is only available on Windows.',
};

// Refusals from the bridge's check of the focused field (bridge/target.go). Nothing was typed into the place
// focus was; the words say where that was, never what the field holds.
const TARGET_CODES = new Set(['wrong-site', 'no-page', 'not-a-field', 'not-password', 'not-secure', 'focus-moved', 'no-focus-info']);

function targetMessage(code, detail, site) {
  const host = /(?:^|\s)host=(\S+)/.exec(detail)?.[1] || '';
  const kind = /(?:^|\s)kind=(\S+)/.exec(detail)?.[1] || '';
  const afterName = /(?:^|\s)after-username(?:\s|$)/.test(detail);
  const again = 'Focus the right field in the sign-in page with your own tools and call daykey_fill again.';
  let why;
  switch (code) {
    case 'wrong-site': why = `The focused field is on ${host || 'another site'}, not on ${site}`; break;
    case 'no-page': why = 'The focused field is not inside a web page (for example a chat box or another app)'; break;
    case 'not-a-field': why = `Keyboard focus is not on a text field${kind ? ` (it is on a ${kind})` : ''}`; break;
    case 'not-password': why = 'The focused field is not a password box'; break;
    case 'not-secure': why = `The page on ${host || 'this site'} is plain http, while the entry's address is https`; break;
    case 'focus-moved': why = 'Focus moved to another window while Daykey was checking it'; break;
    default: why = 'Daykey could not tell which field has keyboard focus'; break;
  }
  if (afterName) {
    return `The user name was typed, then Tab was pressed. ${why}, so the password was not typed and nothing was sent. Focus the password box and call daykey_fill with field=password.`;
  }
  return `${why}, so nothing was typed. ${again}`;
}

/**
 * 代填: waits a moment after the user approves (so the approval click is over and the previous window is active
 * again), then lets the bridge type into the focused window. The bridge first checks, with UI Automation, that
 * focus is on a text field in a page of the entry's site (and on a password box for a password), and refuses
 * otherwise; typing into one of Daykey's own windows is refused too.
 */
function createTyper({ binary, excludePids = () => [process.pid], delayMs = 900, platform = process.platform, run = runHelper }) {
  return {
    async type({ parts, submit, site = '', secure = true }) {
      if (platform !== 'win32') {
        const error = new Error(TYPE_MESSAGES.unsupported);
        error.code = 'unsupported';
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, delayMs));
      try {
        await run(binary(), 'type', { parts, submit: Boolean(submit), exclude: excludePids(), site, secure: Boolean(secure) }, { timeoutMs: 60000 });
      } catch (error) {
        const detail = String(error.message || '').split(/\r?\n/)[0].slice(0, 200);
        if (TARGET_CODES.has(error.code)) {
          const wrapped = new Error(targetMessage(error.code, detail.slice(error.code.length).trim(), site || 'this entry\'s site'));
          wrapped.code = 'wrong-target';
          wrapped.detail = detail;
          throw wrapped;
        }
        const wrapped = new Error(TYPE_MESSAGES[error.code] || error.message);
        wrapped.code = error.code === 'focus-daykey' || error.code === 'no-focus' ? 'no-target' : 'type-failed';
        wrapped.detail = detail;
        throw wrapped;
      }
    },
  };
}

/**
 * 复制: on Windows through the bridge, which keeps the text out of clipboard history; cleared after `seconds`
 * if it is still what Daykey put there.
 */
function createClipboard({ clipboard, binary, seconds = 30, platform = process.platform }) {
  let timer = null;
  let fingerprint = null;
  const hash = text => crypto.createHash('sha256').update(String(text)).digest('hex');

  function clearLater() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        if (fingerprint && hash(clipboard.readText()) === fingerprint) clipboard.clear();
      } catch { /* clipboard busy */ }
      fingerprint = null;
    }, seconds * 1000);
    timer.unref?.();
  }

  return {
    copy(text) {
      fingerprint = hash(text);
      if (platform === 'win32') {
        runHelper(binary(), 'clip', { text }).catch(() => clipboard.writeText(text));
      } else {
        clipboard.writeText(text);
      }
      clearLater();
      return seconds;
    },
    clearNow() {
      clearTimeout(timer);
      try { if (fingerprint && hash(clipboard.readText()) === fingerprint) clipboard.clear(); } catch { /* busy */ }
      fingerprint = null;
    },
  };
}

function fileHash(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}

/**
 * The bridge lives at a path that does not change between versions (%LOCALAPPDATA%\Daykey\bin), because agents
 * keep that path in their settings. A running copy cannot be overwritten on Windows but can be renamed, so the old
 * one is moved aside and removed on a later start.
 */
function installBridge({ source, target }) {
  if (!fs.existsSync(source)) return { path: null, error: 'The bridge is missing from this build.' };
  if (path.resolve(source) === path.resolve(target)) return { path: target };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  for (const name of fs.readdirSync(path.dirname(target))) {
    if (name.startsWith(`${path.basename(target)}.old-`)) {
      try { fs.unlinkSync(path.join(path.dirname(target), name)); } catch { /* still running */ }
    }
  }
  if (fileHash(source) === fileHash(target)) return { path: target };
  try {
    if (fs.existsSync(target)) {
      try { fs.unlinkSync(target); } catch { fs.renameSync(target, `${target}.old-${Date.now()}`); }
    }
    fs.copyFileSync(source, target);
    return { path: target, updated: true };
  } catch (error) {
    return { path: fs.existsSync(target) ? target : null, error: error.message };
  }
}

const BROWSERS = {
  chrome: { label: 'Chrome', exe: 'chrome.exe', url: 'chrome://password-manager/settings', menu: ['⋮ → 密码和自动填充 → Google 密码管理工具 → 设置', '⋮ → Passwords and autofill → Google Password Manager → Settings'], how: ['点「导出密码」那一行的「下载文件」', 'Click Download file in the Export passwords row'], paths: env => [
    env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ] },
  edge: { label: 'Edge', exe: 'msedge.exe', url: 'edge://settings/autofill/passwords', menu: ['⋯ → 设置 → 密码和自动填充 → Microsoft 密码管理器', '⋯ → Settings → Passwords and autofill → Microsoft Password Manager'], how: ['点「密码」标题右边的 ⋯，选「导出密码」', 'Click the ⋯ beside the Passwords heading and choose Export passwords'], paths: env => [
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ] },
};

function findBrowser(id, env = process.env) {
  const browser = BROWSERS[id];
  if (!browser) return null;
  const file = browser.paths(env).filter(Boolean).find(item => fs.existsSync(item));
  return file ? { ...browser, file } : null;
}

const escapeHtml = text => String(text).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

/**
 * 导入直达: browsers refuse their own pages (chrome://…, edge://…) on the command line and open their start page
 * instead. So Daykey opens this small local page, whose title carries a one-time marker, and the bridge's `nav`
 * helper types the address into that very tab once it is in front. If that does not happen, the page itself says
 * what to do by hand.
 */
function landingPage({ marker, browser, zh }) {
  const t = (a, b) => (zh ? a : b);
  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}" translate="no"><head><meta charset="utf-8"><meta name="google" content="notranslate">
<title>${escapeHtml(marker)} · ${escapeHtml(t(`正在打开 ${browser.label} 的密码设置`, `Opening ${browser.label} password settings`))}</title>
<style>
  body { font: 16px/1.6 system-ui, "Segoe UI", "Microsoft YaHei", sans-serif; background: #f6f6f3; color: #1d1d1b; margin: 0; display: grid; place-items: center; min-height: 100vh; }
  main { max-width: 560px; padding: 32px; background: #fff; border: 1px solid #e2e1dc; border-radius: 12px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 8px 0; color: #55544f; }
  ol { padding-left: 20px; }
  code { display: block; padding: 10px 12px; margin: 8px 0; background: #f1f0ec; border-radius: 8px; font: 15px/1.4 Consolas, monospace; user-select: all; }
  button { font: inherit; padding: 6px 14px; border-radius: 8px; border: 1px solid #c9c8c2; background: #fff; cursor: pointer; }
</style></head>
<body><main>
  <h1>${escapeHtml(t(`Daykey 正在打开 ${browser.label} 的密码设置…`, `Daykey is opening ${browser.label}’s password settings…`))}</h1>
  <p>${escapeHtml(t('这一页几秒内会自己跳转，请先不要点别的窗口。', 'This page moves on by itself in a few seconds. Please do not click another window meanwhile.'))}</p>
  <p>${escapeHtml(t('如果没有跳转，手动做一次：', 'If it does not, do it by hand once:'))}</p>
  <ol>
    <li>${escapeHtml(t('按 Ctrl+L，粘贴下面的地址，按回车：', 'Press Ctrl+L, paste this address and press Enter:'))}
      <code id="address">${escapeHtml(browser.url)}</code>
      <button type="button" id="copy">${escapeHtml(t('复制地址', 'Copy the address'))}</button></li>
    <li>${escapeHtml(t(`或者从菜单进去：${browser.menu[0]}`, `Or go through the menu: ${browser.menu[1]}`))}</li>
    <li>${escapeHtml(t(`${browser.how[0]}，存到「下载」文件夹。Daykey 会自动导入，然后删掉这个明文文件。`, `${browser.how[1]}, and save to Downloads. Daykey imports the file and then deletes it.`))}</li>
  </ol>
</main>
<script>
  document.getElementById('copy').addEventListener('click', function () {
    var text = document.getElementById('address').textContent;
    var done = function () { document.getElementById('copy').textContent = ${JSON.stringify(t('已复制', 'Copied'))}; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
    else { var range = document.createRange(); range.selectNodeContents(document.getElementById('address')); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); document.execCommand('copy'); done(); }
  });
</script>
</body></html>
`;
}

// Runs a bridge helper that answers with one JSON line on stdout.
function runHelperJson(binary, command, job, { timeoutMs = 30000 } = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(binary, [command], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (error) { resolve({ code: -1, error: error.message }); return; }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, error: error.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      let data = null;
      try { data = JSON.parse(stdout.trim().split(/\r?\n/).pop()); } catch { /* no answer */ }
      resolve({ code, data, error: stderr.trim() || null });
    });
    child.stdin.end(JSON.stringify(job));
  });
}

/**
 * Opens the browser on its own password settings page. Resolves to { status, url }:
 *   opened   the browser went to the page
 *   typed    the address was typed, but the page title did not change in time
 *   manual   the address could not be typed (not Windows, the browser never came to the front, input blocked):
 *            the page the browser shows says what to do by hand
 */
async function openBrowserPage({ browser, binary, dir, zh = true, extraArgs = [], platform = process.platform, spawnImpl = spawn, waitMs = 15000 }) {
  const marker = `Daykey-${crypto.randomBytes(3).toString('hex')}`;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'open-passwords.html');
  fs.writeFileSync(file, landingPage({ marker, browser, zh }));
  const child = spawnImpl(browser.file, [...extraArgs, pathToFileURL(file).href], { detached: true, stdio: 'ignore' });
  child.on?.('error', () => {});
  child.unref?.();
  if (platform !== 'win32' || !binary) return { status: 'manual', url: browser.url, marker, file };
  const result = await runHelperJson(binary, 'nav', { url: browser.url, exe: browser.exe, marker, waitMs }, { timeoutMs: waitMs + 20000 });
  const status = result.data?.status === 'opened' || result.data?.status === 'typed' ? result.data.status : 'manual';
  return { status, url: browser.url, marker, file, title: result.data?.title || '', reason: status === 'manual' ? (result.data?.status || result.error || 'failed') : null };
}

const PASSWORD_HEADER = /^﻿?"?(name|url)"?,/i;

/**
 * 一键导入 Google / Microsoft: Daykey opens the browser's own password page; the user clicks Export there (the
 * browser asks for the Windows password); Daykey notices the new CSV in Downloads, imports it, and deletes it,
 * because it holds every password in plain text. Daykey never reads the browser's password store itself.
 */
function watchDownloads({ dir, since = Date.now(), timeoutMs = 10 * 60 * 1000, onFile, onTimeout }) {
  const seen = new Map();
  let stopped = false;
  function scan() {
    if (stopped) return;
    let names = [];
    try { names = fs.readdirSync(dir).filter(name => name.toLowerCase().endsWith('.csv')); } catch { return; }
    for (const name of names) {
      const file = path.join(dir, name);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (stat.mtimeMs < since - 2000 || stat.size === 0) continue;
      const last = seen.get(file);
      seen.set(file, stat.size);
      // Ready once the size has stopped growing between two scans.
      if (last !== stat.size) continue;
      let head = '';
      try {
        const handle = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(200);
        fs.readSync(handle, buffer, 0, 200, 0);
        fs.closeSync(handle);
        head = buffer.toString('utf8');
      } catch { continue; }
      if (!PASSWORD_HEADER.test(head) || !/password/i.test(head.split(/\r?\n/)[0])) continue;
      stop();
      onFile(file);
      return;
    }
  }
  const interval = setInterval(scan, 1200);
  const timeout = setTimeout(() => { stop(); onTimeout?.(); }, timeoutMs);
  function stop() {
    stopped = true;
    clearInterval(interval);
    clearTimeout(timeout);
  }
  return { stop };
}

module.exports = { targetMessage, runHelper, runHelperJson, createTyper, createClipboard, installBridge, findBrowser, landingPage, openBrowserPage, watchDownloads, BROWSERS };
