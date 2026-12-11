'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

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

/**
 * 代填: waits a moment after the user approves (so the approval click is over and the previous window is active
 * again), then lets the bridge type into the focused window. Typing into one of Daykey's own windows is refused.
 */
function createTyper({ binary, excludePids = () => [process.pid], delayMs = 900, platform = process.platform }) {
  return {
    async type({ parts, submit }) {
      if (platform !== 'win32') {
        const error = new Error(TYPE_MESSAGES.unsupported);
        error.code = 'unsupported';
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, delayMs));
      try {
        await runHelper(binary(), 'type', { parts, submit: Boolean(submit), exclude: excludePids() });
      } catch (error) {
        const wrapped = new Error(TYPE_MESSAGES[error.code] || error.message);
        wrapped.code = error.code === 'focus-daykey' || error.code === 'no-focus' ? 'no-target' : 'type-failed';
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
  chrome: { label: 'Chrome', url: 'chrome://password-manager/settings', paths: env => [
    env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ] },
  edge: { label: 'Edge', url: 'edge://settings/passwords', paths: env => [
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

module.exports = { runHelper, createTyper, createClipboard, installBridge, findBrowser, watchDownloads, BROWSERS };
