'use strict';
/* Start-up: load settings, editor, last folder. */
(async function boot() {
  App.state = Object.assign({ recent: [], lastChat: {}, layout: {} }, await C.state.get());
  Kit.applyTheme(); Kit.applyPrefs();
  restoreLayout();
  const st = await C.ai.state();
  App.config = st.config; App.cooldowns = st.cooldowns; App.version = st.version; Chat.setRunning(st.running);
  App.accInfo = await C.acc.info();
  Chat.renderProviders(); Chat.updateStatusAI();
  Explorer.render(); Welcome.render(); Accounts.renderAll();
  setView('explorer');
  Agents.init().catch(() => {});
  await Projects.load(); Projects.render();

  // Monaco editor (AMD build shipped with the app).
  window.require.config({ paths: { vs: '../../node_modules/monaco-editor/min/vs' } });
  window.require(['vs/editor/editor.main'], () => { Editor.init(window.monaco); Kit.applyTheme(); Kit.applyPrefs(); Chat.colorize($('#messages')); }, err => toast('Editor failed to load: ' + err));

  C.onMenu(cmd => ({
    openFolder: () => Explorer.openFolder(), newFile: () => Editor.newUntitled(), save: () => Editor.save(), saveAll: () => Editor.saveAll(),
    closeTab: () => Editor.close(), settings: () => Settings.open(), explorer: () => { document.body.classList.remove('side-hidden'); setView('explorer'); },
    chat: () => toggleChat(), terminal: () => Term.toggle(), accounts: () => { document.body.classList.remove('side-hidden'); setView('accounts'); }, help: () => Settings.help(),
    agents: () => { document.body.classList.remove('side-hidden'); setView('agents'); }, usage: () => { document.body.classList.remove('side-hidden'); setView('usage'); }
  }[cmd] || (() => {}))());
  C.onOpenFolder(f => Explorer.openFolder(f));
  window.addEventListener('beforeunload', e => { if (Editor.hasDirty()) { e.preventDefault(); e.returnValue = ''; } });

  if (App.state.lastFolder) await Explorer.openFolder(App.state.lastFolder);
  else await Chat.openForFolder();

  Phone.init(); Work.init();

  // Check which AIs are connected (runs the official tools briefly).
  await Accounts.refresh();
  const anyReady = Object.values(App.accStatus).some(s => s && s.installed && s.signedIn);
  const apiReady = App.config.providers.some(p => p.enabled && p.type !== 'cli');
  if (!anyReady && !apiReady && !App.state.seenAccounts) {
    document.body.classList.remove('side-hidden'); setView('accounts');
    toast('Welcome! Connect at least one AI to start. Click "Connect" next to an AI you pay for.', 9000);
    C.state.set({ seenAccounts: true });
  }
})();
