'use strict';
// Settings and chats, saved in the app's data folder (%APPDATA%\Codidor on Windows).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { defaultConfig } = require('./defaults');

let DATA, SESS, WORK, CONFIG, STATE;
function init(dataDir) {
  DATA = dataDir; SESS = path.join(DATA, 'chats'); WORK = path.join(DATA, 'scratch');
  CONFIG = path.join(DATA, 'config.json'); STATE = path.join(DATA, 'state.json');
  fs.mkdirSync(SESS, { recursive: true }); fs.mkdirSync(WORK, { recursive: true });
}

const newId = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
const validId = id => typeof id === 'string' && /^[a-z0-9]{6,40}$/.test(id);
/** Virus scanners and backup tools can lock a file for a moment on Windows. Try again before giving up, so no answer is lost. */
function moveOver(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); }
    catch (e) { if (i >= 9 || !/^(EPERM|EACCES|EBUSY)$/.test(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + i * 20); }
  }
}
function writeJson(file, obj) { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8'); moveOver(tmp, file); }
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; } }

function loadConfig() {
  const def = defaultConfig();
  if (!fs.existsSync(CONFIG)) { writeJson(CONFIG, def); return def; }
  const cfg = Object.assign({}, def, readJson(CONFIG, {}));
  if (!Array.isArray(cfg.providers)) cfg.providers = def.providers;
  // Upgrade settings from older versions: add new fields (model, effort, ...) to built-in AIs.
  for (const p of cfg.providers) {
    const d = def.providers.find(x => x.id === p.id);
    if (d) for (const [k, v] of Object.entries(d)) if (p[k] === undefined) p[k] = JSON.parse(JSON.stringify(v));
  }
  // Claude short names ("opus") become exact IDs, so an outdated Claude Code can't map them to older models.
  // "[1m]" is dropped: Opus and Sonnet have the large context built in since version 5.
  const { claudeAlias } = require('./models');
  for (const p of cfg.providers) if (p.models === 'claude' && p.model) p.model = p.model === 'default' ? '' : claudeAlias(p.model) || String(p.model).replace(/^(claude-(?:opus|sonnet)-5(?:-\d+)?)\[1m\]$/, '$1');
  // v2 -> v3: Codex used whatever model was in its own config file, which can be outdated. Use the account default.
  // v3 -> v4: "summary" was only the preset. The new preset decides by how strong the next AI is.
  if ((cfg.version || 0) < 4) { cfg.version = 4; if (cfg.handoffContext === 'compact') cfg.handoffContext = 'auto'; writeJson(CONFIG, cfg); }
  const ids = cfg.providers.map(p => p.id);
  cfg.order = (Array.isArray(cfg.order) ? cfg.order : []).filter(id => ids.includes(id)).concat(ids.filter(id => !(cfg.order || []).includes(id)));
  return cfg;
}
const saveConfig = cfg => writeJson(CONFIG, cfg);

// Small UI state: recent folders, last chat per folder, layout.
const loadState = () => readJson(STATE, { recent: [], lastChat: {}, layout: {} });
const saveState = s => writeJson(STATE, s);

const sessionFile = id => { if (!validId(id)) throw new Error('bad id'); return path.join(SESS, `${id}.json`); };
const getSession = id => { const f = sessionFile(id); return fs.existsSync(f) ? readJson(f, null) : null; };
function saveSession(s) { s.updatedAt = Date.now(); writeJson(sessionFile(s.id), s); return s; }
function createSession(folder, providerId) {
  return saveSession({ id: newId(), title: 'New chat', folder: folder || null, createdAt: Date.now(), updatedAt: Date.now(), providerId, messages: [], summary: null });
}
function deleteSession(id) {
  const f = sessionFile(id); if (fs.existsSync(f)) fs.unlinkSync(f);
  fs.rmSync(path.join(DATA, 'attachments', id), { recursive: true, force: true });
  fs.rmSync(path.join(WORK, id), { recursive: true, force: true });
}
function listSessions(folder) {
  const norm = f => (f || '').toLowerCase();
  return fs.readdirSync(SESS).filter(f => f.endsWith('.json')).map(f => {
    const s = readJson(path.join(SESS, f), null); if (!s) return null;
    return { id: s.id, title: s.title, folder: s.folder, updatedAt: s.updatedAt, providerId: s.providerId, count: s.messages.length, task: s.task, resume: s.resume };
  }).filter(s => s && (folder === undefined || norm(s.task ? s.task.root : s.folder) === norm(folder))).sort((a, b) => b.updatedAt - a.updatedAt);
}

module.exports = { init, newId, validId, loadConfig, saveConfig, loadState, saveState, getSession, saveSession, createSession, deleteSession, listSessions, scratch: id => path.join(WORK, id), dataDir: () => DATA };
