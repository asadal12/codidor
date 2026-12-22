'use strict';
// Codidor desktop app: main process.
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, nativeTheme, Notification, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const plat = require('./core/platform');
const store = require('./core/store');
const engine = require('./core/engine');
const attachments = require('./core/attachments');
const accounts = require('./core/accounts');
const models = require('./core/models');
const agents = require('./core/agents');
const connect = require('./core/connect');
const usage = require('./core/usage');
const projects = require('./core/projects');
const bridge = require('./core/bridge');
const changes = require('./core/changes');
const memory = require('./core/memory');

let pty = null;
try { pty = require('node-pty'); } catch (e) { console.error('Terminal unavailable:', e.message); }

if (process.env.CODIDOR_DATA) {
  const profile = path.resolve(process.env.CODIDOR_DATA, '..', 'electron-profile');
  fs.mkdirSync(profile, { recursive: true }); app.setPath('userData', profile);
}
const APP_ROOT = app.getAppPath();
const MASK = '••••••••';
let win = null;

protocol.registerSchemesAsPrivileged([{ scheme: 'codidor', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const folder = folderFromArgv(argv);
  if (folder) send('app:openFolder', folder);
});

function folderFromArgv(argv) {
  for (const a of argv.slice(1)) {
    if (a.startsWith('-')) continue;
    try { if (fs.statSync(a).isDirectory() && path.resolve(a) !== path.resolve(APP_ROOT)) return path.resolve(a); } catch (_) {}
  }
  return null;
}
const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };
// While an AI works the PC can stay awake, and the user hears about the answer when another window is in front. Both can be changed in Settings.
const working = new Set(); let awake = null, note = null;
function watchWork(sessionId, ev) {
  if (ev.type !== 'done') {
    if (working.has(sessionId)) return;
    working.add(sessionId);
    if (awake === null && store.loadConfig().keepAwake) awake = powerSaveBlocker.start('prevent-app-suspension');
    return;
  }
  working.delete(sessionId);
  if (!working.size && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
  const last = ev.session && ev.session.messages.at(-1);
  if (!win || win.isDestroyed() || win.isFocused() || !last || last.role !== 'assistant' || last.stopped || store.loadConfig().notify === false) return;
  win.flashFrame(true); win.once('focus', () => { if (win) win.flashFrame(false); });
  if (!Notification.isSupported()) return;
  note = new Notification({ title: last.error ? 'No AI could answer' : `${last.providerName || 'Your AI'} has finished`, body: ev.session.title || '' });
  note.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  note.show();
}
const emitAiEvent = (sessionId, ev) => {
  try { watchWork(sessionId, ev); } catch (e) { console.error('Notification:', e.message); }
  send('ai:event', { sessionId, ev });
  bridge.broadcast('ai:event', { sessionId, ev });
};

function maskConfig(cfg) {
  const c = JSON.parse(JSON.stringify(cfg));
  delete c.remote;
  for (const p of c.providers) { p.hasKey = !!p.apiKey; if (p.apiKey) p.apiKey = MASK + p.apiKey.slice(-4); }
  return c;
}

function createWindow() {
  const st = store.loadState();
  const b = st.layout.bounds || { width: 1400, height: 900 };
  win = new BrowserWindow({
    width: b.width, height: b.height, x: b.x, y: b.y, minWidth: 900, minHeight: 560,
    title: 'Codidor', backgroundColor: nativeTheme.shouldUseDarkColors ? '#1B1E29' : '#F5F6F9',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: nativeTheme.shouldUseDarkColors ? '#1B1E29' : '#ECEEF3', symbolColor: nativeTheme.shouldUseDarkColors ? '#C9CCD8' : '#3A3F52', height: 38 } }),
    icon: path.join(APP_ROOT, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  if (st.layout.maximized) win.maximize();
  win.loadURL('codidor://app/src/renderer/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('codidor://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  const saveBounds = () => { const s = store.loadState(); s.layout.maximized = win.isMaximized(); if (!win.isMaximized()) s.layout.bounds = win.getBounds(); store.saveState(s); };
  win.on('close', saveBounds);
  win.on('closed', () => { win = null; killAllPty(); });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const cmd = c => () => send('menu', c);
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: cmd('openFolder') },
      { label: 'New File', accelerator: 'CmdOrCtrl+N', click: cmd('newFile') },
      { label: 'Save', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
      { label: 'Save All', accelerator: 'CmdOrCtrl+Alt+S', click: cmd('saveAll') },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: cmd('closeTab') },
      { type: 'separator' },
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
      { type: 'separator' }, isMac ? { role: 'close' } : { role: 'quit' }
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Explorer', accelerator: 'CmdOrCtrl+Shift+E', click: cmd('explorer') },
      { label: 'AI Chat', accelerator: 'CmdOrCtrl+L', click: cmd('chat') },
      { label: 'Terminal', accelerator: 'Ctrl+`', click: cmd('terminal') },
      { label: 'AI Accounts', click: cmd('accounts') },
      { label: 'Agents', accelerator: 'CmdOrCtrl+Shift+A', click: cmd('agents') },
      { label: 'Usage', accelerator: 'CmdOrCtrl+Shift+U', click: cmd('usage') },
      { type: 'separator' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' },
      { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }
    ] },
    { label: 'Help', submenu: [
      { label: 'How Codidor works', click: cmd('help') },
      { label: 'Open data folder', click: () => shell.openPath(store.dataDir()) }
    ] }
  ];
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate(template) : null);
}

// ---------- file system ----------
const HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '__pycache__', '.venv', 'dist', 'build', '.next', 'target', 'bin', 'obj']);
ipcMain.handle('fs:list', async (_e, dir) => {
  const ents = await fs.promises.readdir(dir, { withFileTypes: true });
  return ents.map(d => ({ name: d.name, path: path.join(dir, d.name), dir: d.isDirectory(), dim: HIDDEN.has(d.name) || d.name.startsWith('.') }))
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
});
ipcMain.handle('fs:read', async (_e, file) => {
  const st = await fs.promises.stat(file);
  if (st.size > 15 * 1024 * 1024) return { tooBig: true, size: st.size };
  const buf = await fs.promises.readFile(file);
  const sample = buf.subarray(0, 8000);
  if (sample.includes(0)) return { binary: true, size: st.size };
  return { content: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size };
});
ipcMain.handle('fs:write', async (_e, file, content) => { changes.userTouched(file); await fs.promises.writeFile(file, content, 'utf8'); return (await fs.promises.stat(file)).mtimeMs; });
ipcMain.handle('fs:create', async (_e, p, isDir) => {
  changes.userTouched(p);
  if (fs.existsSync(p)) throw new Error('Already exists');
  if (isDir) await fs.promises.mkdir(p, { recursive: true }); else { await fs.promises.mkdir(path.dirname(p), { recursive: true }); await fs.promises.writeFile(p, ''); }
  return true;
});
ipcMain.handle('fs:rename', async (_e, a, b) => { if (fs.existsSync(b)) throw new Error('A file with that name already exists'); changes.userTouched(a); changes.userTouched(b); await fs.promises.rename(a, b); return true; });
ipcMain.handle('fs:trash', async (_e, p) => { changes.userTouched(p); await shell.trashItem(p); return true; });
ipcMain.handle('fs:reveal', (_e, p) => { shell.showItemInFolder(p); return true; });
ipcMain.handle('fs:walk', async (_e, root) => {
  const out = []; const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', 'target', 'bin', 'obj', '__pycache__', '.venv', 'venv', '.idea', '.vs', 'coverage', '.dart_tool', '.gradle']);
  async function walk(dir, depth) {
    if (out.length > 30000 || depth > 14) return;
    let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const d of ents) {
      if (d.isDirectory()) { if (!SKIP.has(d.name)) await walk(path.join(dir, d.name), depth + 1); }
      else out.push(path.join(dir, d.name));
    }
  }
  await walk(root, 0);
  return out;
});
const search = require('./core/search');
ipcMain.handle('fs:search', (_e, root, query, opts) => search.searchFiles(root, query, opts || {}));
ipcMain.handle('chats:search', (_e, query, folder) => search.searchChats(store, query, folder === undefined ? undefined : folder || null));
ipcMain.handle('fs:stat', async (_e, p) => { try { const s = await fs.promises.stat(p); return { mtime: s.mtimeMs, dir: s.isDirectory() }; } catch (_) { return null; } });

let watcher = null, watchTimer = null, changed = new Set();
ipcMain.handle('fs:watch', (_e, root) => {
  if (watcher) { watcher.close(); watcher = null; }
  if (!root) return false;
  try {
    watcher = fs.watch(root, { recursive: true }, (_ev, name) => {
      if (!name) return;
      const n = String(name);
      if (/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(n)) return;
      changed.add(path.join(root, n));
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => { send('fs:changed', [...changed]); changed = new Set(); }, 200);
    });
    watcher.on('error', () => {});
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- terminals ----------
const ptys = new Map();
function defaultShell() {
  if (plat.IS_WIN) return plat.resolveCommand('pwsh') || 'powershell.exe';
  return process.env.SHELL || '/bin/bash';
}
ipcMain.handle('pty:create', async (_e, { id, file, args, cwd, cols, rows }) => {
  if (!pty) throw new Error('The terminal component could not be loaded.');
  await plat.refreshPath();
  const shellFile = file || defaultShell();
  const p = pty.spawn(shellFile, args || [], {
    name: 'xterm-256color', cols: cols || 100, rows: rows || 30,
    cwd: cwd && fs.existsSync(cwd) ? cwd : plat.HOME, env: plat.childEnv({ TERM_PROGRAM: 'Codidor' }), useConpty: true
  });
  ptys.set(id, p);
  p.onData(d => send('pty:data', { id, data: d }));
  p.onExit(({ exitCode }) => { ptys.delete(id); send('pty:exit', { id, code: exitCode }); });
  return { pid: p.pid, shell: path.basename(shellFile) };
});
ipcMain.on('pty:write', (_e, id, data) => { const p = ptys.get(id); if (p) p.write(data); });
ipcMain.on('pty:resize', (_e, id, cols, rows) => { const p = ptys.get(id); if (p && cols > 0 && rows > 0) { try { p.resize(cols, rows); } catch (_) {} } });
ipcMain.on('pty:kill', (_e, id) => { const p = ptys.get(id); if (p) { try { p.kill(); } catch (_) {} ptys.delete(id); } });
function killAllPty() { for (const p of ptys.values()) { try { p.kill(); } catch (_) {} } ptys.clear(); }

// ---------- AI ----------
ipcMain.handle('ai:state', () => ({ config: maskConfig(store.loadConfig()), cooldowns: engine.activeCooldowns(), platform: process.platform, version: app.getVersion() }));
ipcMain.handle('ai:saveConfig', (_e, body) => {
  const old = store.loadConfig();
  if (!body || !Array.isArray(body.providers)) throw new Error('Invalid settings');
  const ids = new Set();
  for (const p of body.providers) {
    if (!p.id || !/^[a-z0-9_-]{1,40}$/i.test(p.id) || ids.has(p.id)) throw new Error(`Invalid or duplicate AI id "${p.id}"`);
    ids.add(p.id); delete p.hasKey;
    const prev = old.providers.find(x => x.id === p.id);
    if (typeof p.apiKey === 'string' && p.apiKey.startsWith(MASK)) p.apiKey = prev ? prev.apiKey : '';
    if (p.type === 'cli' && !Array.isArray(p.args)) p.args = [];
  }
  const kept = {};
  for (const k of ['proactiveHandoff', 'roundTable', 'reuseSessions', 'memory', 'notify', 'keepAwake']) if (typeof body[k] === 'boolean') kept[k] = body[k];
  for (const [k, min, max] of [['handoffRemainingPercent', 1, 20], ['teamRounds', 1, 5]]) if (Number.isFinite(body[k])) kept[k] = Math.min(max, Math.max(min, body[k]));
  for (const [k, max] of [['language', 40], ['instructions', 4000]]) if (typeof body[k] === 'string') kept[k] = body[k].trim().slice(0, max);
  if (['compact', 'full'].includes(body.handoffContext)) kept.handoffContext = body.handoffContext;
  const cfg = Object.assign({}, old, kept, {
    autoSwitch: !!body.autoSwitch,
    cooldownMinutes: Math.max(1, Number(body.cooldownMinutes) || 60),
    defaultProvider: ids.has(body.defaultProvider) ? body.defaultProvider : body.providers[0] && body.providers[0].id,
    defaultMode: ['ask', 'edit', 'full'].includes(body.defaultMode) ? body.defaultMode : old.defaultMode,
    order: (body.order || []).filter(id => ids.has(id)),
    providers: body.providers
  });
  for (const id of ids) if (!cfg.order.includes(id)) cfg.order.push(id);
  store.saveConfig(cfg);
  return maskConfig(cfg);
});
ipcMain.handle('ai:resetConfig', () => { const { defaultConfig } = require('./core/defaults'); const d = defaultConfig(); d.remote = store.loadConfig().remote; store.saveConfig(d); return maskConfig(d); });
ipcMain.handle('ai:clearCooldowns', () => { engine.clearCooldowns(); return {}; });
ipcMain.handle('ai:send', (_e, args) => engine.send(args, ev => emitAiEvent(args.sessionId, ev)).catch(e => { throw new Error(e.message); }));
ipcMain.handle('ai:handoff', (_e, id, request) => engine.handoff(id, request));
ipcMain.handle('attachments:add', (_e, id, files) => attachments.add(id, files));
ipcMain.handle('attachments:pick', async (_e, id) => {
  const r = await dialog.showOpenDialog(win, { title: 'Attach photos or files', properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : attachments.add(id, r.filePaths.map(p => ({ path: p })));
});
ipcMain.handle('attachments:open', (_e, id, fileId) => { shell.showItemInFolder(attachments.filePath(id, fileId)); return true; });
ipcMain.handle('ai:skipTable', (_e, id) => engine.skipTable(id));
ipcMain.handle('ai:cancel', (_e, id) => { engine.cancel(id); return true; });
ipcMain.handle('changes:file', (_e, id, changeId, file) => { const s = store.getSession(id); if (!s) throw new Error('Chat not found'); return changes.versions(s, changeId, file); });
ipcMain.handle('changes:undo', (_e, id, changeId, opts) => engine.undo(id, changeId, opts || {}));
ipcMain.handle('ai:compact', (_e, id) => engine.compact(id));
ipcMain.handle('ai:test', (_e, id) => engine.test(id));

ipcMain.handle('chats:list', (_e, folder) => store.listSessions(folder === undefined ? undefined : folder || null));
ipcMain.handle('chats:get', (_e, id) => store.getSession(id));
ipcMain.handle('chats:create', (_e, folder, providerId) => store.createSession(folder, providerId || store.loadConfig().defaultProvider));
ipcMain.handle('chats:patch', (_e, id, patch) => {
  const s = store.getSession(id); if (!s) throw new Error('Not found');
  if (typeof patch.title === 'string' && patch.title.trim()) s.title = patch.title.trim().slice(0, 100);
  if (typeof patch.providerId === 'string') s.providerId = patch.providerId;
  if (patch.contextMode === 'compact' || patch.contextMode === 'full') s.contextMode = patch.contextMode;
  if (patch.clearSummary) s.summary = null;
  return store.saveSession(s);
});
ipcMain.handle('chats:delete', (_e, id) => { engine.cancel(id); const s = store.getSession(id); store.deleteSession(id); if (s) memory.forgetChat(s.folder, id); return true; });

ipcMain.handle('state:get', () => store.loadState());
ipcMain.handle('state:set', (_e, patch) => { const s = Object.assign(store.loadState(), patch); store.saveState(s); return s; });

// ---------- accounts ----------
ipcMain.handle('acc:info', () => accounts.info());
ipcMain.handle('acc:status', () => accounts.statusAll());
ipcMain.handle('acc:statusOne', async (_e, id) => { await plat.refreshPath(); return accounts.statusOne(id); });
ipcMain.handle('acc:steps', (_e, id) => accounts.steps(id));
ipcMain.handle('acc:connect', (_e, id) => {
  if (!pty) throw new Error('The sign-in helper could not be loaded.');
  connect.setEmitter(ev => send('acc:event', ev));
  return connect.connect(id, { pty, emit: ev => { send('acc:event', ev); if (ev.type === 'done') models.clear(); } });
});
ipcMain.handle('acc:update', (_e, id) => connect.update(id, { emit: ev => { send('acc:event', ev); if (ev.type === 'done') models.clear(); } }));
ipcMain.on('acc:input', (_e, id, text) => connect.input(id, text));
ipcMain.handle('acc:cancel', (_e, id) => { connect.cancel(id); return true; });

// ---------- models ----------
ipcMain.handle('ai:models', async (_e, providerId, refresh) => {
  const p = store.loadConfig().providers.find(x => x.id === providerId);
  if (!p) return { models: [], efforts: [] };
  await plat.refreshPath();
  return models.list(p, { refresh });
});

ipcMain.handle('projects:list', () => projects.list());
ipcMain.handle('projects:save', (_e, p) => { const old = projects.list().find(x => x.id === p.id), from = old && old.folder, saved = projects.save(p); try { memory.move(from, saved.folder); } catch (e) { console.error('Project memory:', e.message); } return saved; });
ipcMain.handle('memory:get', (_e, folder) => memory.get(folder));
ipcMain.handle('memory:edit', (_e, folder, change) => memory.edit(folder, change || {}));
ipcMain.handle('projects:remove', (_e, id) => projects.remove(id));
ipcMain.handle('projects:touch', (_e, folder) => projects.touch(folder));
ipcMain.handle('projects:createFolder', (_e, name) => projects.createFolder(name));
ipcMain.handle('projects:context', (_e, folder) => projects.contextFor(folder));
ipcMain.handle('dialog:openFiles', async (_e, defaultPath) => {
  const r = await dialog.showOpenDialog(win, { defaultPath: defaultPath || undefined, properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('usage:get', () => usage.get(store.loadConfig()));
ipcMain.handle('bridge:status', () => bridge.status());
ipcMain.handle('bridge:setMode', (_e, mode) => bridge.setMode(mode));
ipcMain.handle('bridge:newCode', () => bridge.newCode());
ipcMain.handle('bridge:qr', (_e, text) => bridge.qrSvg(text));

// ---------- agents ----------
// ---------- MCP servers and plugins ----------
const mcp = require('./core/mcp');
const plugins = require('./core/plugins');
const syncAgy = folder => { try { return mcp.agySync(folder || null, plugins.mcpServers()); } catch (e) { return [e.message]; } };
ipcMain.handle('mcp:list', (_e, folder) => mcp.list(folder || null, plugins.mcpServers()));
ipcMain.handle('mcp:save', (_e, x) => { mcp.upsert(x); return syncAgy(x.folder); });
ipcMain.handle('mcp:remove', (_e, x) => { mcp.remove(x); return syncAgy(x.folder); });
ipcMain.handle('mcp:meta', (_e, key, patch, folder) => { mcp.setMeta(key, patch); return syncAgy(folder); });
ipcMain.handle('mcp:test', (_e, server, folder) => mcp.test(server, { folder: folder || null, env: plat.childEnv({}) }));
ipcMain.handle('mcp:read', (_e, text) => mcp.fromText(text));
ipcMain.handle('mcp:ready', () => mcp.READY);
ipcMain.handle('mcp:scan', () => mcp.scanExisting());
ipcMain.handle('mcp:import', (_e, items, folder) => { mcp.importExisting(items); return syncAgy(folder); });
const pluginsChanged = folder => { syncAgy(folder); send('plugins:changed'); };
ipcMain.handle('plugins:state', () => ({ marketplaces: plugins.marketplaces(), installed: plugins.installed(), suggested: plugins.SUGGESTED }));
ipcMain.handle('plugins:catalog', () => plugins.catalog());
ipcMain.handle('plugins:addMarketplace', async (_e, input) => plugins.addMarketplace(input));
ipcMain.handle('plugins:updateMarketplace', async (_e, name) => plugins.updateMarketplace(name));
ipcMain.handle('plugins:removeMarketplace', (_e, name, folder) => { plugins.removeMarketplace(name); pluginsChanged(folder); return true; });
ipcMain.handle('plugins:install', async (_e, id, folder) => { const r = await plugins.install(id); pluginsChanged(folder); return r; });
ipcMain.handle('plugins:update', async (_e, id, folder) => { await plugins.update(id); pluginsChanged(folder); return true; });
ipcMain.handle('plugins:uninstall', (_e, id, folder) => { plugins.uninstall(id); pluginsChanged(folder); return true; });
ipcMain.handle('plugins:enable', (_e, id, on, folder) => { plugins.setEnabled(id, on); pluginsChanged(folder); return true; });
ipcMain.handle('plugins:addLocal', (_e, dir, folder) => { const r = plugins.addLocal(dir); pluginsChanged(folder); return r; });
ipcMain.handle('plugins:commands', (_e, folder) => plugins.commands(folder || null).map(c => ({ name: c.name, alias: c.alias, description: c.description, argumentHint: c.argumentHint, source: c.source, plugin: c.plugin })));

ipcMain.handle('agents:list', (_e, folder) => agents.list(folder || null));
ipcMain.handle('agents:save', (_e, a, folder) => agents.save(a, folder || null));
ipcMain.handle('agents:remove', (_e, id, folder) => agents.remove(id, folder || null));
ipcMain.handle('agents:templates', () => agents.TEMPLATES);
ipcMain.handle('agents:import', (_e, files, scope, folder) => files.flatMap(f => agents.importMarkdown(f.text, f.name, scope, folder || null)));
ipcMain.handle('agents:detectClaude', (_e, folder) => agents.detectClaude(folder || null));
ipcMain.handle('agents:importClaude', (_e, files, folder) => agents.importClaude(files, folder || null));
ipcMain.handle('agents:draft', (_e, { text, providerId, model }) => agents.draft(text, providerId ? p => engine.oneShot(providerId, p, { model }) : null));
ipcMain.handle('agents:design', async (_e, { text, name, providerId, model, effort, folder, useAI }) => {
  const parsed = !useAI && agents.splitTeam(text);
  if (parsed && parsed.length) return { agents: parsed, by: 'Codidor (read directly from your file, no AI used)', parsed: true };
  const cfg = store.loadConfig();
  const ids = cfg.providers.filter(p => p.enabled).map(p => p.id);
  const r = await engine.oneShot(providerId, agents.designPrompt(text, name, ids), { model, effort, folder });
  return { agents: agents.parseDesign(r.text), by: r.provider };
});
ipcMain.handle('fs:readText', async (_e, file) => { const st = await fs.promises.stat(file); if (st.size > 2 * 1024 * 1024) throw new Error('File is too large (max 2 MB).'); return fs.promises.readFile(file, 'utf8'); });

ipcMain.handle('app:openExternal', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return true; });
ipcMain.handle('app:homeDir', () => plat.HOME);
ipcMain.handle('win:overlay', (_e, dark) => { try { if (win && process.platform !== 'darwin') win.setTitleBarOverlay({ color: dark ? '#1B1E29' : '#ECEEF3', symbolColor: dark ? '#C9CCD8' : '#3A3F52', height: 38 }); } catch (_) {} nativeTheme.themeSource = 'system'; return true; });
ipcMain.handle('win:action', (_e, a) => {
  if (!win) return;
  if (a === 'devtools') win.webContents.toggleDevTools();
  if (a === 'reload') win.webContents.reload();
  if (a === 'zoomIn') win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5);
  if (a === 'zoomOut') win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5);
  if (a === 'zoomReset') win.webContents.setZoomLevel(0);
  if (a === 'fullscreen') win.setFullScreen(!win.isFullScreen());
  if (a === 'quit') app.quit();
  if (a === 'dataFolder') shell.openPath(store.dataDir());
  return true;
});

// ---------- start ----------
app.whenReady().then(async () => {
  store.init(process.env.CODIDOR_DATA || path.join(app.getPath('userData'), 'data'));
  changes.clean();
  agents.init(store.dataDir());
  usage.init(store.dataDir());
  projects.init(store.dataDir()); memory.init(store.dataDir());
  mcp.init(store.dataDir());
  plugins.init(store.dataDir(), plat);
  agents.setExternal(() => plugins.agents());
  await bridge.init({
    store, engine, attachments, accounts, models, agents, usage, projects, plugins, search,
    emitAiEvent,
    onStatus: st => send('bridge:status', st),
    version: app.getVersion(),
    webRoot: path.join(APP_ROOT, 'codidor-android', 'www')
  });
  try { let t = null; fs.watch(agents.globalDir(), () => { clearTimeout(t); t = setTimeout(() => send('agents:changed'), 300); }); } catch (_) {}
  await plat.refreshPath();
  protocol.handle('codidor', req => {
    const u = new URL(req.url);
    if (u.hostname === 'attachment') {
      try {
        const [sid, id] = u.pathname.slice(1).split('/');
        const a = attachments.resolve(sid, [id])[0];
        if (a.kind !== 'image') return new Response('Preview unavailable', { status: 415 });
        return new Response(fs.readFileSync(attachments.filePath(sid, id)), { headers: { 'Content-Type': a.mime, 'X-Content-Type-Options': 'nosniff' } });
      } catch (_) { return new Response('Attachment not found', { status: 404 }); }
    }
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(APP_ROOT, rel));
    if (!file.startsWith(path.normalize(APP_ROOT))) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  buildMenu();
  createWindow();
  const folder = folderFromArgv(process.argv);
  if (folder) win.webContents.once('did-finish-load', () => send('app:openFolder', folder));
});
app.on('window-all-closed', () => { bridge.stop().catch(() => {}); killAllPty(); app.quit(); });
