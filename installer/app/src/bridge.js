/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Gives the installer page the window.moggcord interface it was written for.
// The page polls some values synchronously, so this keeps their latest state
// and refreshes it from the installer in the background.
(() => {
  const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
  const version = __VERSION__;
  const updates = __UPDATES__;
  let operation = { state: 'idle', result: '', error: '', warning: '' };
  let update = { state: 'checking', message: 'Checking for a newer installer…', percent: 0, error: '' };

  function follow(read, store, finished) {
    const timer = setInterval(async () => {
      try {
        const value = await read();
        store(value);
        if (finished(value)) clearInterval(timer);
      } catch (error) {
        clearInterval(timer);
        store(null, error);
      }
    }, 200);
  }

  window.moggcord = {
    detectDiscord: () => invoke('detect'),
    isInjected: async path => (await invoke('inspect', { path })).installed,
    hasThirdPartyMod: async path => (await invoke('inspect', { path })).otherMod,
    resolveDiscord: path => invoke('resolve', { path }),
    browseDiscord: () => invoke('browse'),
    startOperation(action, path, replaceOtherMod) {
      if (operation.state === 'running') return { started: false, error: 'An operation is already running.' };
      operation = { state: 'running', label: 'Preparing…', percent: 0, result: '', error: '', warning: '' };
      invoke('start_operation', { action, path, replaceOtherMod: Boolean(replaceOtherMod) }).then(started => {
        if (!started.started) {
          operation = { state: 'error', result: '', error: started.error || 'Could not start setup. Please try again.', warning: '' };
          return;
        }
        follow(() => invoke('operation_status'), (value, error) => {
          operation = value || { state: 'error', result: '', error: 'The installer connection was interrupted. ' + String(error), warning: '' };
        }, value => value.state !== 'running');
      }, error => { operation = { state: 'error', result: '', error: String(error), warning: '' }; });
      return { started: true };
    },
    getInjectStatus: () => operation,
    getInstallerVersion: () => version,
    startInstallerUpdate() {
      if (!updates) return false;
      invoke('start_installer_update').then(started => {
        if (!started) { update = { state: 'current', message: 'Your installer is up to date.', percent: 0, error: '' }; return; }
        follow(() => invoke('installer_update_status'), (value, error) => {
          update = value || { state: 'unavailable', message: 'Opening your current installer.', percent: 0, error: String(error) };
        }, value => value.state === 'current' || value.state === 'unavailable');
      }, error => { update = { state: 'unavailable', message: 'Opening your current installer.', percent: 0, error: String(error) }; });
      return true;
    },
    getInstallerUpdateStatus: () => update,
    openLog: () => invoke('open_log'),
    minimizeApp: () => invoke('minimize'),
    closeApp: () => invoke('close'),
    openUrl: url => invoke('open_url', { url })
  };

  document.addEventListener('mousedown', event => {
    if (event.button !== 0 || !event.target.closest('.titlebar') || event.target.closest('button, a, input, select, textarea')) return;
    invoke('drag');
  });
  window.addEventListener('DOMContentLoaded', () => { invoke('page_ready'); });
})();
