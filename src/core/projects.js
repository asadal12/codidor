'use strict';
// Projects: a folder with a name, instructions for every AI, and knowledge files that are always in the context.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const copies = require('./copies');

let FILE = null, items = [];
const norm = f => path.resolve(String(f || '')).replace(/[\\/]+$/, '').toLowerCase();

function init(dataDir) {
  FILE = path.join(dataDir, 'projects.json');
  try { items = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!Array.isArray(items)) items = []; } catch (_) { items = []; }
}
function persist() { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8'); fs.renameSync(tmp, FILE); }

function list() {
  return items.map(p => Object.assign({}, p, { exists: fs.existsSync(p.folder) })).sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
}
const byFolder = folder => folder ? items.find(p => norm(p.folder) === norm(copies.rootOf(folder))) || null : null;

function save(input) {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Give the project a name.');
  const folder = String(input.folder || '').trim();
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('Choose a folder for the project.');
  const clash = items.find(p => norm(p.folder) === norm(folder) && p.id !== input.id);
  if (clash) throw new Error(`This folder already belongs to the project "${clash.name}".`);
  const p = items.find(x => x.id === input.id) || { id: crypto.randomBytes(6).toString('hex'), createdAt: Date.now() };
  Object.assign(p, {
    name: name.slice(0, 80), folder: path.resolve(folder), color: input.color || '#7385FF',
    instructions: String(input.instructions || ''), files: (input.files || []).filter(Boolean).slice(0, 40),
    defaultProvider: input.defaultProvider || '', defaultMode: ['ask', 'edit', 'full'].includes(input.defaultMode) ? input.defaultMode : '',
    updatedAt: Date.now()
  });
  if (!items.includes(p)) items.push(p);
  persist();
  return p;
}
function remove(id) { items = items.filter(p => p.id !== id); persist(); return true; }
function touch(folder) { const p = byFolder(folder); if (p) { p.lastOpened = Date.now(); persist(); } return p; }

/** A new empty folder in Documents for a new project. */
function createFolder(name) {
  const safe = String(name || 'New project').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').trim().slice(0, 60) || 'New project';
  const base = path.join(os.homedir(), 'Documents');
  let dir = path.join(base, safe), n = 2;
  while (fs.existsSync(dir)) dir = path.join(base, `${safe} ${n++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Text added to every AI's instructions for chats in this project's folder. */
function contextFor(folder) {
  const p = byFolder(folder);
  if (!p) return '';
  const parts = [`## Project: ${p.name}`];
  if (p.instructions && p.instructions.trim()) parts.push(`Project instructions from the user (follow them in every answer):\n${p.instructions.trim()}`);
  let budget = 80000;
  const big = [];
  const shown = [];
  for (const f of p.files || []) {
    let text = null;
    try { const st = fs.statSync(f); if (st.size <= 300000) text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    const rel = path.relative(p.folder, f).startsWith('..') ? f : path.relative(p.folder, f);
    if (text === null || text.includes('\u0000') || text.length > 30000 || text.length > budget) { big.push(rel); continue; }
    budget -= text.length;
    shown.push(`### ${rel}\n\`\`\`\n${text}\n\`\`\``);
  }
  if (shown.length) parts.push(`Project knowledge files (always relevant):\n\n${shown.join('\n\n')}`);
  if (big.length) parts.push(`More project files to read when relevant: ${big.join(', ')}`);
  return parts.join('\n\n');
}

module.exports = { init, list, byFolder, save, remove, touch, createFolder, contextFor };
