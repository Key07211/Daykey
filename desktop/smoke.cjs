'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MASTER = 'smoke test master 123';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function runBridge(binary, args, env, input) {
  return new Promise(resolve => {
    const child = spawn(binary, args, { env: { ...process.env, ...env }, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 20000);
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: error.message }); });
    if (input) {
      // Keep the MCP client connected until its outstanding call completes.
      child.stdin.write(input);
      child.stdout.on('data', () => {
        if (stdout.split('\n').slice(0, -1).some(line => {
          try { return JSON.parse(line).id === 3; } catch { return false; }
        })) child.stdin.end();
      });
    }
  });
}

async function capture(window, file) {
  await wait(900);
  const image = await window.webContents.capturePage();
  fs.writeFileSync(file, image.toPNG());
  return image.getSize();
}

async function waitLoaded(window) {
  if (window.webContents.isLoading()) await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
}

/**
 * --smoke-test <out.json>: runs the real app against a throw-away profile. Creates a vault, checks the Windows
 * seal, talks to the app through the real bridge (status and an MCP session), and saves screenshots of the main
 * window and the panel, light and dark, next to out.json.
 */
async function run(ctx) {
  const { app, SMOKE, vault, ask, bridge, settings, createMainWindow, getMain, getPanel, afterUnlock, lockVault, outerSeal, userData, broadcast } = ctx;
  const outDir = path.dirname(path.resolve(SMOKE));
  fs.mkdirSync(outDir, { recursive: true });
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 500) }); };
  const started = Date.now();
  const setAppearance = appearance => { settings.update({ appearance }); ctx.applyAppearance(); broadcast(); };
  try {
    const main = createMainWindow({ show: true });
    await waitLoaded(main);
    setAppearance('light');
    await capture(main, path.join(outDir, 'create-light.png'));

    await vault.create(MASTER);
    afterUnlock();
    const github = vault.add({ title: 'GitHub', url: 'https://github.com/login', username: 'you@example.com', password: 'k#9Lq!vT2m@Xw7pZ-river' });
    vault.add({ title: 'Google', url: 'https://accounts.google.com', username: 'you@example.com', password: 'Maple-Orbit-42-lantern' });
    const key = vault.add({ kind: 'apikey', title: 'OpenAI', envName: 'OPENAI_API_KEY', password: 'sk-proj-SMOKESECRET0123456789' });
    vault.add({ title: 'Microsoft', url: 'https://login.live.com', username: 'you@example.com', password: 'Summer2024' });
    vault.add({ title: 'Steam', url: 'https://store.steampowered.com', username: 'dungeon_cat', password: 'qwerty123' });
    vault.add({ title: 'Forum', url: 'https://forum.example.org', username: 'dungeon_cat', password: 'qwerty123' });
    vault.importRows([{ url: 'https://github.com', username: 'YOU@example.com', password: 'k#9Lq!vT2m@Xw7pZ-river', notes: 'imported' }], { source: 'smoke' });
    check('merge on import', vault.entries().filter(entry => entry.title === 'GitHub').length === 1);
    vault.log({ agent: 'claude', action: 'fill', ref: github.id, title: 'GitHub', result: 'ok', detail: 'password' });
    broadcast();

    const bytes = fs.readFileSync(path.join(userData, 'vault.dkv'));
    check('vault file framed', bytes.subarray(0, 4).toString() === 'DKV1');
    check('vault file sealed when DPAPI is available', bytes[4] === (outerSeal() ? 1 : 0), `flag ${bytes[4]}, seal ${Boolean(outerSeal())}`);
    check('no plaintext in vault file', !bytes.includes('SMOKESECRET') && !bytes.includes('github'));

    lockVault();
    check('locks', !vault.unlocked());
    await vault.unlock(MASTER);
    afterUnlock();
    check('unlocks', vault.unlocked() && vault.entries().length === 6, vault.entries().length);

    const env = { DAYKEY_BRIDGE_CONFIG: path.join(userData, 'bridge.json') };
    check('bridge installed', bridge.path && fs.existsSync(bridge.path), bridge.path || bridge.error);
    if (bridge.path) {
      const status = await runBridge(bridge.path, ['status'], env);
      let parsed = null;
      try { parsed = JSON.parse(status.stdout); } catch { /* reported below */ }
      check('bridge status', status.code === 0 && parsed?.unlocked === true, status.stdout || status.stderr);
      const lines = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daykey_list', arguments: { query: 'openai' } } },
      ].map(line => JSON.stringify(line)).join('\n');
      const mcp = await runBridge(bridge.path, ['mcp', 'claude'], env, `${lines}\n`);
      const replies = mcp.stdout.trim().split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } });
      const list = replies.find(reply => reply.id === 3)?.result;
      check('MCP tools/list', replies.find(reply => reply.id === 2)?.result?.tools?.length === 7, mcp.stderr);
      // 按需连接: the same request as one short process, the way an agent with the Daykey skill makes it.
      const once = await runBridge(bridge.path, ['do', 'codex', 'list', 'query=openai'], env);
      let listed = null;
      try { listed = JSON.parse(once.stdout); } catch { /* reported below */ }
      check('on demand: one request per process, refs only', once.code === 0 && listed?.entries?.[0]?.ref === key.id && !once.stdout.includes('SMOKESECRET'), once.stdout.slice(0, 300) || once.stderr);
      check('MCP daykey_list returns refs only', list?.structuredContent?.entries?.[0]?.ref === key.id && !mcp.stdout.includes('SMOKESECRET'), mcp.stdout.slice(0, 300));
    }

    for (const theme of ['light', 'dark']) {
      setAppearance(theme);
      await capture(main, path.join(outDir, `main-${theme}.png`));

      const pending = ask.confirm({ agent: 'codex', agentName: 'Codex', op: 'run', grantable: true, command: 'python scripts/deploy.py --env prod', cwd: 'C:\\work\\shop',
        envNames: ['OPENAI_API_KEY'], entries: [{ ref: key.id, kind: 'apikey', title: 'OpenAI', site: null, username: null, envName: 'OPENAI_API_KEY' }] });
      await waitLoaded(getPanel());
      await capture(getPanel(), path.join(outDir, `panel-run-${theme}.png`));
      ask.answer(ask.current().id, 'deny');
      await pending;

      lockVault();
      const unlocking = ask.unlock({ agent: 'claude', agentName: 'Claude Code', reason: 'fill' });
      await capture(getPanel(), path.join(outDir, `panel-unlock-${theme}.png`));
      await capture(main, path.join(outDir, `locked-${theme}.png`));
      await vault.unlock(MASTER);
      afterUnlock();
      check(`unlock request answered (${theme})`, (await unlocking) === true);
    }
    // The other pages, for a person to look at.
    setAppearance('light');
    await wait(500);
    await main.webContents.executeJavaScript(`document.querySelector('.entry-main')?.click()`);
    await capture(main, path.join(outDir, 'page-entry.png'));
    for (const [index, name] of [[1, 'import'], [2, 'agents'], [3, 'log'], [4, 'settings']]) {
      await main.webContents.executeJavaScript(`document.querySelectorAll('nav.tabs button')[${index}]?.click()`);
      await capture(main, path.join(outDir, `page-${name}.png`));
      if (name === 'import') {
        const importOk = await main.webContents.executeJavaScript(`(async () => {
          const call = (channel, args) => window.daykey.invoke(channel, args);
          const before = await call('app:state');
          const preview = await call('import:text', { name: 'sample.csv', text: 'name,url,username,password\\nDemo,demo.example,test,dummy\\nEmpty,empty.example,test,' });
          if (preview.value?.summary?.skipped !== 1 || (await call('app:state')).value.count !== before.value.count) return false;
          const id = preview.value.id;
          const committed = await call('import:commit', { id });
          if (!committed.ok || (await call('import:commit', { id })).ok) return false;
          const undo = await call('import:undo', { batchId: committed.value.batchId });
          return undo.ok && (await call('app:state')).value.count === before.value.count;
        })()`);
        check('preview, commit once and undo through IPC', importOk);
        check('import screen rendered', await main.webContents.executeJavaScript("Boolean(document.querySelector('#fromfile'))"));
        const invoke = (channel, payload) => main.webContents.executeJavaScript(
          `window.daykey.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload || {})})`);
        const folder = path.join(userData, 'exports');
        const csv = 'name,url,username,password\nDemo,demo.example,user,dummy\n';
        await invoke('import:guided', { target: 'chrome' });
        for (const name of ['first.csv', 'second.csv']) fs.writeFileSync(path.join(folder, name), csv);
        let candidates = [];
        for (let i = 0; i < 60 && candidates.length < 2; i++) {
          await wait(100);
          candidates = (await invoke('app:state')).value.guided?.candidates || [];
        }
        check('guided discovery requires selection', candidates.length === 2 && vault.info().count === 6);
        const choice = await invoke('import:select', { id: candidates[0]?.id });
        check('selection only previews', choice.value?.kind === 'preview' && vault.info().count === 6);
        lockVault();
        await vault.unlock(MASTER);
        afterUnlock();
        const stale = await invoke('import:commit', { id: choice.value?.id });
        check('lock invalidates import and preserves exports', !stale.ok && vault.info().count === 6 &&
          ['first.csv', 'second.csv'].every(name => fs.readFileSync(path.join(folder, name), 'utf8') === csv));
        await invoke('import:guided', { target: 'edge' });
        lockVault();
        check('lock stops discovery', !(await invoke('app:state')).value.guided);
        await vault.unlock(MASTER);
        afterUnlock();

      }
    }
    if (process.platform === 'win32') {
      const setup = await main.webContents.executeJavaScript("window.daykey.invoke('browser:pair')");
      check('extension packaged and pairing available', setup.ok && /^\d{8}$/.test(setup.value.code) &&
        fs.existsSync(path.join(setup.value.folder, 'manifest.json')) && setup.value.folder.startsWith(userData));
      const pending = ask.confirm({ op: 'browser', agentName: 'Daykey', origin: 'https://demo.example',
        entries: [{ ref: github.id, title: 'Demo', username: 'test@example.test' }], allowSubmit: true });
      await wait(500);
      const panel = getPanel();
      const shown = await panel.webContents.executeJavaScript("document.querySelector('#account')?.value");
      check('desktop account selection', shown === github.id);
      if (shown === github.id) await panel.webContents.executeJavaScript("document.querySelector('.btn.primary.big-btn')?.click()");
      else ask.cancelAll();
      const answer = await Promise.race([pending, wait(2000)]);
      check('approval bound to account, no implicit submit', answer?.ref === github.id && answer.submit === false);
      ask.cancelAll();
    }
    check('main window rendered', Boolean(getMain()) && !getMain().isDestroyed());
  } catch (error) {
    check('smoke run', false, error.stack || error.message);
  }
  const ok = checks.every(item => item.ok);
  fs.writeFileSync(path.resolve(SMOKE), `${JSON.stringify({ ok, seconds: Math.round((Date.now() - started) / 1000), platform: process.platform, checks }, null, 2)}\n`);
  app.exit(ok ? 0 : 1);
}

module.exports = { run };
