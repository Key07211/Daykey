'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// The page gets a fixed list of calls; it never sees Node or Electron.
const CHANNELS = new Set([
  'browser:pair', 'browser:forget', 'browser:answer',
  'app:state', 'app:quit', 'window:minimize', 'window:close', 'window:open-main',
  'vault:create', 'vault:unlock', 'vault:lock', 'vault:list', 'vault:reveal', 'vault:add', 'vault:update', 'vault:remove',
  'vault:copy', 'vault:generate', 'vault:set-readable', 'vault:dedupe', 'vault:change-master', 'vault:history',
  'import:select', 'import:commit', 'import:file', 'import:text', 'import:mapping', 'import:undo', 'import:guided', 'import:guided-cancel', 'import:backup',
  'export:csv', 'export:env', 'export:backup',
  'log:list', 'agents:status', 'agents:connect', 'agents:disconnect', 'settings:set', 'bridge:info',
  'panel:state', 'panel:unlock', 'panel:answer', 'panel:propose', 'panel:dismiss', 'panel:generate',
]);
const EVENTS = new Set(['state:changed', 'panel:update', 'import:guided-page']);

contextBridge.exposeInMainWorld('daykey', {
  invoke(channel, payload) {
    if (!CHANNELS.has(channel)) return Promise.reject(new Error(`Unknown call ${channel}`));
    return ipcRenderer.invoke(channel, payload);
  },
  on(event, callback) {
    if (!EVENTS.has(event)) return () => {};
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
});
