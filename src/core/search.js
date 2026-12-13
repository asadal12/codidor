'use strict';
// Search inside the project's files and inside saved chats.
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', 'target', 'bin', 'obj', '__pycache__', '.venv', 'venv', '.idea', '.vs', '.vscode-test', 'coverage', '.dart_tool', '.gradle', '.cache', '.parcel-cache', '.turbo', 'Pods', 'DerivedData']);
const MAX_FILE = 1024 * 1024;   // larger files are skipped (minified bundles, data dumps)
const MAX_MATCHES = 5000;
const MAX_PER_FILE = 300;

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "*.ts, src/" → a test on the path relative to the project folder. */
function pathFilter(spec) {
  const parts = String(spec || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const tests = parts.map(p => {
    const norm = p.replace(/\\/g, '/');
    if (/[*?]/.test(norm)) {
      const re = new RegExp('(^|/)' + norm.split('*').map(x => escapeRe(x).replace(/\\\?/g, '.')).join('[^/]*').replace(/\[\^\/\]\*\[\^\/\]\*/g, '.*') + '($|/)', 'i');
      return rel => re.test(rel);
    }
    const low = norm.toLowerCase().replace(/^\.?\//, '');
    return rel => rel.toLowerCase().includes(low);
  });
  return rel => tests.some(t => t(rel));
}

function buildRegex(query, { regex, caseSensitive, wholeWord }) {
  let src = regex ? query : escapeRe(query);
  if (wholeWord) src = `(?<![\\w])(?:${src})(?![\\w])`;
  return new RegExp(src, 'g' + (caseSensitive ? '' : 'i') + 'u');
}

let generation = 0;

/**
 * Search every text file under root. A newer search cancels an older one that is still running.
 * Returns { files: [{ path, rel, matches: [{ line, col, len, text, start }] }], total, truncated, searched, ms }.
 */
async function searchFiles(root, query, opts = {}) {
  const gen = ++generation;
  const t0 = Date.now();
  if (!root || !query) return { files: [], total: 0, searched: 0, ms: 0 };
  let re;
  try { re = buildRegex(query, opts); } catch (e) { return { error: `That isn't a valid regular expression: ${e.message.split(': ').pop()}` }; }
  const include = pathFilter(opts.include), exclude = pathFilter(opts.exclude);
  const files = []; let total = 0, searched = 0, truncated = false, sinceYield = 0;

  async function visit(dir) {
    if (gen !== generation || truncated) return;
    let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? 1 : -1));
    for (const d of ents) {
      if (gen !== generation || truncated) return;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) await visit(full); continue; }
      if (!d.isFile()) continue;
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (include && !include(rel)) continue;
      if (exclude && exclude(rel)) continue;
      let buf;
      try { const st = await fs.promises.stat(full); if (st.size > MAX_FILE || st.size === 0) continue; buf = await fs.promises.readFile(full); } catch (_) { continue; }
      if (buf.subarray(0, 8000).includes(0)) continue; // binary
      searched++;
      const lines = buf.toString('utf8').split(/\r?\n/);
      const matches = [];
      for (let i = 0; i < lines.length && matches.length < MAX_PER_FILE; i++) {
        const line = lines[i];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) && matches.length < MAX_PER_FILE) {
          if (m[0].length === 0) { re.lastIndex++; continue; }
          const start = Math.max(0, m.index - 50);
          matches.push({ line: i + 1, col: m.index + 1, len: m[0].length, text: line.slice(start, start + 220), start });
        }
      }
      if (matches.length) {
        files.push({ path: full, rel, matches });
        total += matches.length;
        if (total >= MAX_MATCHES) truncated = true;
      }
      if (++sinceYield >= 40) { sinceYield = 0; await new Promise(r => setImmediate(r)); }
    }
  }
  await visit(root);
  if (gen !== generation) return { cancelled: true };
  return { files, total, truncated, searched, ms: Date.now() - t0 };
}

/** Search chat titles and messages. All words of the query must appear (in any order). */
function searchChats(store, query, folder) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const norm = f => (f || '').toLowerCase();
  const out = [];
  for (const meta of store.listSessions()) {
    if (folder !== undefined && norm(meta.folder) !== norm(folder)) continue;
    const s = store.getSession(meta.id); if (!s) continue;
    const title = String(s.title || '');
    const hits = [];
    for (const m of s.messages) {
      if (!m.content || (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'subagent')) continue;
      const low = m.content.toLowerCase();
      if (!words.every(w => low.includes(w))) continue;
      const at = low.indexOf(words[0]);
      const from = Math.max(0, at - 50);
      hits.push({ msgId: m.id, role: m.role, who: m.role === 'user' ? 'You' : (m.agentName || m.providerName || 'AI'), providerId: m.providerId,
        snippet: (from ? '…' : '') + m.content.slice(from, from + 170).replace(/\s+/g, ' ') + (from + 170 < m.content.length ? '…' : '') });
    }
    const titleHit = words.every(w => title.toLowerCase().includes(w));
    if (!hits.length && !titleHit) continue;
    out.push({ id: s.id, title, folder: s.folder, updatedAt: s.updatedAt, providerId: s.providerId, titleHit, count: hits.length, hits: hits.slice(0, 4) });
  }
  return out.sort((a, b) => (b.titleHit - a.titleHit) || (b.count - a.count) || (b.updatedAt - a.updatedAt)).slice(0, 100);
}

module.exports = { searchFiles, searchChats, pathFilter, buildRegex };
