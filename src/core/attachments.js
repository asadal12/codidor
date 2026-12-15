'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const MAX_FILE = 20 * 1024 * 1024, MAX_TOTAL = 50 * 1024 * 1024, MAX_COUNT = 10;
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const TEXT = /\.(txt|md|mdx|csv|tsv|json|jsonl|xml|html?|css|scss|[cm]?js|jsx|tsx?|py|rb|rs|go|java|kt|c|h|cpp|hpp|cs|swift|sh|ps1|ya?ml|toml|ini|cfg|log|sql|vue|svelte|svg)$/i;
function dir(sid) { if (!store.validId(sid) || !store.getSession(sid)) throw new Error('Chat not found'); return path.join(store.dataDir(), 'attachments', sid); }
function recordPath(sid, id) { if (!store.validId(id)) throw new Error('Invalid attachment'); return path.join(dir(sid), id); }
function filePath(sid, id) {
  const base = recordPath(sid, id), m = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
  return base + (/^\.[a-z0-9]{1,12}$/i.test(m.extension || '') ? m.extension : '');
}
function describe(sid, id) {
  const file = filePath(sid, id);
  const m = JSON.parse(fs.readFileSync(recordPath(sid, id) + '.json', 'utf8'));
  return { id, name: m.name, size: fs.statSync(file).size, mime: m.mime, kind: m.kind, url: `codidor://attachment/${sid}/${id}` };
}
function add(sid, inputs) {
  if (!Array.isArray(inputs) || inputs.length > MAX_COUNT) throw new Error('Attach up to 10 files at a time.');
  const prepared = inputs.map(i => {
    const name = path.basename(String(i.name || i.path || 'attachment')).replace(/[\x00-\x1f]/g, '_');
    if (i.path && fs.statSync(i.path).size > MAX_FILE) throw new Error(`${name} exceeds 20 MB.`);
    const bytes = i.path ? fs.readFileSync(i.path) : Buffer.from(i.bytes || []);
    if (!bytes.length || bytes.length > MAX_FILE) throw new Error(`${name} must be between 1 byte and 20 MB.`);
    const ext = path.extname(name).toLowerCase();
    const mime = IMAGE[ext] || (ext === '.pdf' ? 'application/pdf' : TEXT.test(name) ? 'text/plain' : 'application/octet-stream');
    const kind = IMAGE[ext] ? 'image' : ext === '.pdf' ? 'pdf' : TEXT.test(name) && !bytes.subarray(0, 8000).includes(0) ? 'text' : 'file';
    return { name, bytes, mime, kind };
  });
  if (prepared.reduce((n, i) => n + i.bytes.length, 0) > MAX_TOTAL) throw new Error('Attachments must total 50 MB or less.');
  fs.mkdirSync(dir(sid), { recursive: true });
  return prepared.map(i => {
    const id = store.newId(), base = recordPath(sid, id), ext = path.extname(i.name).toLowerCase();
    const extension = /^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : '';
    fs.writeFileSync(base + extension, i.bytes); fs.writeFileSync(base + '.json', JSON.stringify({ name: i.name, mime: i.mime, kind: i.kind, extension }));
    return describe(sid, id);
  });
}
function resolve(sid, ids) {
  if (!Array.isArray(ids) || ids.length > MAX_COUNT) throw new Error('Attach up to 10 files per message.');
  const list = [...new Set(ids)].map(id => describe(sid, id));
  if (list.reduce((n, i) => n + i.size, 0) > MAX_TOTAL) throw new Error('Attachments must total 50 MB or less.');
  return list;
}
function materialize(sid, attachments) {
  return (attachments || []).map(a => { const m = describe(sid, a.id); return { ...m, path: filePath(sid, a.id) }; });
}
function note(sid, a, cli) {
  const m = describe(sid, a.id), file = filePath(sid, a.id);
  let t = `[Attached ${m.kind}: ${m.name}, ${m.size} bytes]`;
  if (cli) t += `\nLocal file: ${file}`;
  if (m.kind === 'text') {
    const text = fs.readFileSync(file, 'utf8');
    t += `\n<attached_file name=${JSON.stringify(m.name)}>\n${text.slice(0, 80000)}\n</attached_file>`;
    if (text.length > 80000) t += '\n[Excerpt limited to 80,000 characters. The CLI can read the original file.]';
  }
  return t;
}
function apiParts(sid, list, type) {
  const parts = [];
  for (const a of materialize(sid, list)) {
    if (a.kind === 'text') continue;
    if (a.kind === 'file') throw new Error(`${a.name}: use a subscription AI to work on this file type, or export it as text or PDF for an API AI.`);
    const data = fs.readFileSync(a.path).toString('base64');
    if (type === 'gemini') parts.push({ inlineData: { mimeType: a.mime, data } });
    else if (type === 'anthropic') parts.push({ type: a.kind === 'image' ? 'image' : 'document', source: { type: 'base64', media_type: a.mime, data } });
    else if (a.kind === 'image') parts.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${data}` } });
    else parts.push({ type: 'file', file: { filename: a.name, file_data: `data:${a.mime};base64,${data}` } });
  }
  return parts;
}
module.exports = { add, resolve, filePath, materialize, note, apiParts, MAX_FILE, MAX_TOTAL, MAX_COUNT };
