'use strict';
// What an AI changed in the project folder, and undoing it. Works without Git.
// Before an AI may edit, the folder's files are recorded. Afterwards they are compared, so changes made by
// commands, or by an AI that doesn't report its steps, are found too.
// The recorded files go into one temporary file per folder. Only the versions of files that really changed are kept.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const LIMIT = { files: 20000, file: 5 * 1024 * 1024, total: 300 * 1024 * 1024 };
// Never the user's own work.
const ALWAYS = new Set(['.git', '.hg', '.svn', 'node_modules', '.next', '.nuxt', '__pycache__', '.venv', 'venv', '.dart_tool', '.gradle', '.vs', '.pytest_cache', '.mypy_cache', '.turbo', '.parcel-cache']);
// Usually build output, but some projects keep real files there. Skipped when .gitignore names them, or when there is no .gitignore.
const OUTPUT = new Set(['dist', 'build', 'out', 'target', 'bin', 'obj', 'coverage']);

const hash = buf => crypto.createHash('sha1').update(buf).digest('hex');
const isHash = h => typeof h === 'string' && /^[a-f0-9]{40}$/.test(h);
const root = () => path.join(store.dataDir(), 'changes');
const blobFile = h => { if (!isHash(h)) throw new Error('bad id'); return path.join(root(), h); };
const keyOf = folder => { const p = path.resolve(folder); return process.platform === 'win32' ? p.toLowerCase() : p; };

async function saveBlob(h, buf) {
  const f = blobFile(h); if (fs.existsSync(f)) return;
  await fsp.mkdir(root(), { recursive: true });
  const tmp = `${f}.${store.newId()}.tmp`; await fsp.writeFile(tmp, buf); await fsp.rename(tmp, f);
}

// ---------- recording a folder ----------
let cleaning = Promise.resolve();
const folders = new Map(); // folder -> { files, pack, queue, watchers }
const entryFor = folder => { const k = keyOf(folder); if (!folders.has(k)) folders.set(k, { files: new Map(), pack: null, queue: Promise.resolve(), watchers: new Set() }); return folders.get(k); };

function ignoredOutput(dir) {
  let text; try { text = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'); } catch (_) { return null; }
  return new Set(text.split(/\r?\n/).map(l => l.trim().replace(/^\*\*\//, '').replace(/^\//, '').replace(/\/(\*+)?$/, '')).filter(n => OUTPUT.has(n)));
}
async function walk(folder, signal) {
  const files = [], dirs = new Set(), top = ignoredOutput(folder);
  const visit = async (rel, ignored) => {
    if (signal && signal.aborted) throw new Error('Stopped.');
    let ents; try { ents = await fsp.readdir(path.join(folder, rel), { withFileTypes: true }); } catch (e) { if (!rel) throw e; return; }
    const own = rel && ents.some(d => d.name === '.gitignore') ? ignoredOutput(path.join(folder, rel)) : null;
    if (own) ignored = new Set([...(ignored || []), ...own]);
    for (const d of ents) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) { if (ALWAYS.has(d.name) || (OUTPUT.has(d.name) && (!ignored || ignored.has(d.name)))) continue; dirs.add(r); await visit(r, ignored); }
      else if (d.isFile()) { files.push(r); if (files.length > LIMIT.files) throw Object.assign(new Error(`This folder has more than ${LIMIT.files.toLocaleString('en-US')} files.`), { code: 'TOO_BIG' }); }
    }
  };
  await visit('', top);
  return { files, dirs };
}
async function pool(list, n, fn) {
  let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await fn(list[i++]); }));
}

/** Bring the record of a folder up to date. Only files whose size or time changed are read again. */
function refresh(folder, signal) {
  const e = entryFor(folder);
  const job = e.queue.then(async () => {
    await cleaning;
    const { files, dirs } = await walk(folder, signal);
    if (!e.pack || e.pack.size > LIMIT.total * 2) {
      const dir = path.join(root(), 'tmp'); await fsp.mkdir(dir, { recursive: true });
      e.pack = { file: path.join(dir, store.newId()), size: 0 }; e.files = new Map();
      await fsp.writeFile(e.pack.file, '');
    }
    const next = new Map(), old = e.files, pack = e.pack; let total = 0;
    const out = await fsp.open(pack.file, 'r+');
    try {
      await pool(files, 16, async rel => {
        if (signal && signal.aborted) throw new Error('Stopped.');
        const file = path.join(folder, rel);
        let st; try { st = await fsp.lstat(file); } catch (_) { return; }
        if (!st.isFile()) return;
        const o = old.get(rel), meta = { size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, mode: st.mode };
        if (o && o.size === meta.size && o.mtime === meta.mtime && o.ctime === meta.ctime && (o.hash || o.size > LIMIT.file)) { if (o.hash) total += o.size; next.set(rel, o); return; }
        if (st.size > LIMIT.file || total + st.size > LIMIT.total) { next.set(rel, { ...meta, hash: null }); return; }
        total += st.size;
        let buf; try { buf = await fsp.readFile(file); } catch (_) { next.set(rel, { ...meta, hash: null }); return; }
        const h = hash(buf);
        if (o && o.hash === h) { next.set(rel, { ...o, ...meta }); return; }
        const off = pack.size; pack.size += buf.length;
        if (buf.length) await out.write(buf, 0, buf.length, off);
        next.set(rel, { ...meta, hash: h, pack, off, len: buf.length });
      });
    } finally { await out.close(); }
    e.files = next;
    return { files: next, dirs };
  });
  e.queue = job.catch(() => {});
  return job;
}
async function contentOf(x) {
  const buf = Buffer.alloc(x.len); if (!x.len) return buf;
  const f = await fsp.open(x.pack.file, 'r');
  try { await f.read(buf, 0, x.len, x.off); } finally { await f.close(); }
  if (hash(buf) !== x.hash) throw new Error('A recorded file could not be read back.');
  return buf;
}

// ---------- comparing ----------
const isBinary = buf => buf.subarray(0, 8000).includes(0);
const linesOf = text => { const l = text.split(/\r?\n/); if (l[l.length - 1] === '') l.pop(); return l; };
/** How many lines were added and removed (Myers' algorithm, only the length of the shortest edit). */
function lineCounts(before, after) {
  let a = linesOf(before), b = linesOf(after), s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let x = a.length, y = b.length; while (x > s && y > s && a[x - 1] === b[y - 1]) { x--; y--; }
  a = a.slice(s, x); b = b.slice(s, y);
  const n = a.length, m = b.length; if (!n || !m) return { add: m, del: n };
  const max = Math.min(n + m, 2500), v = new Int32Array(2 * max + 3), mid = max + 1;
  for (let d = 0; d <= max; d++) for (let k = -d; k <= d; k += 2) {
    let i = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
    while (i < n && i - k < m && i - k >= 0 && a[i] === b[i - k]) i++;
    v[mid + k] = i;
    if (i >= n && i - k >= m) return { add: (d + m - n) / 2, del: (d - m + n) / 2 };
  }
  // Very different files: count lines that don't appear on the other side.
  const left = new Map(); for (const l of a) left.set(l, (left.get(l) || 0) + 1);
  let common = 0; for (const l of b) { const c = left.get(l); if (c) { left.set(l, c - 1); common++; } }
  return { add: m - common, del: n - common };
}

async function compare(before, after, user) {
  const files = [];
  const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort();
  for (const rel of names) {
    const a = before.files.get(rel), b = after.files.get(rel);
    if (a === b) continue;
    if (a && b && (a.hash && b.hash ? a.hash === b.hash : a.size === b.size && a.mtime === b.mtime)) continue;
    const f = { path: rel, kind: !a ? 'added' : !b ? 'deleted' : 'modified', add: 0, del: 0 };
    if (user.has(rel)) f.user = true;
    if ((a && !a.hash) || (b && !b.hash)) { f.big = true; files.push(f); continue; }
    const x = a ? await contentOf(a) : null, y = b ? await contentOf(b) : null;
    if (x) { await saveBlob(a.hash, x); f.before = a.hash; f.mode = a.mode & 0o777; } else f.before = null;
    if (y) await saveBlob(b.hash, y); f.after = y ? b.hash : null;
    if ((x && isBinary(x)) || (y && isBinary(y))) f.bin = true;
    else Object.assign(f, lineCounts(x ? x.toString('utf8') : '', y ? y.toString('utf8') : ''));
    files.push(f);
  }
  if (!files.length) return null;
  const dirs = [...after.dirs].filter(d => !before.dirs.has(d));
  return { id: store.newId(), at: Date.now(), files, dirs: dirs.length ? dirs : undefined };
}

/** Start recording. next() returns what changed since the start or since the last next(), or null. */
async function begin(folder, { signal } = {}) {
  const e = entryFor(folder), w = { user: new Set(), shared: e.watchers.size > 0 };
  for (const o of e.watchers) o.shared = true;
  e.watchers.add(w);
  let before; try { before = await refresh(folder, signal); } catch (err) { e.watchers.delete(w); throw err; }
  return {
    async next() {
      const after = await refresh(folder), set = await compare(before, after, w.user);
      if (set && w.shared) set.shared = true;
      before = after; w.user = new Set(); w.shared = e.watchers.size > 1;
      return set;
    },
    end() { e.watchers.delete(w); }
  };
}
/** The user saved, renamed or deleted a file in the editor. If an AI is working there, the change isn't only the AI's. */
function userTouched(file) {
  const k = keyOf(file);
  for (const [folder, e] of folders) if (e.watchers.size && k.startsWith(folder + path.sep)) {
    const rel = path.resolve(file).slice(folder.length + 1).replace(/\\/g, '/');
    for (const w of e.watchers) w.user.add(rel);
  }
}

// ---------- undo ----------
const find = (session, id) => { const m = session.messages.find(x => x.changes && x.changes.id === id); if (!m) throw new Error('These changes are not in this chat any more.'); return m.changes; };

/** The full path, but only if it really is inside the project (also when a folder on the way is a link). */
async function inside(folder, rel) {
  const base = path.resolve(folder), file = path.resolve(base, rel);
  if (path.isAbsolute(rel) || !file.startsWith(base + path.sep)) throw new Error('This file is outside the project.');
  let dir = path.dirname(file); while (!fs.existsSync(dir) && dir !== base) dir = path.dirname(dir);
  const real = await fsp.realpath(dir), top = await fsp.realpath(base);
  if (real !== top && !real.startsWith(top + path.sep)) throw new Error('This file is outside the project.');
  return file;
}
async function current(file) {
  let st; try { st = await fsp.lstat(file); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { hash: null }; throw e; }
  if (!st.isFile()) return { hash: undefined };
  const buf = await fsp.readFile(file); return { hash: hash(buf), buf };
}

/**
 * Undo changes, or put them back (redo). Files that are different now than expected are never changed silently:
 * without onConflict nothing at all happens and they are returned. 'skip' leaves them alone, 'force' replaces them.
 * What gets replaced is always kept, so every undo can be reversed.
 */
async function apply(session, id, { paths, redo = false, onConflict } = {}) {
  const set = find(session, id), folder = session.folder;
  if (!folder || !fs.existsSync(folder)) throw new Error('The project folder no longer exists.');
  const want = paths && new Set(paths), jobs = [], conflicts = [], failed = [], done = [];
  for (const f of set.files) {
    if (f.big || !!f.undone !== !!redo || (want && !want.has(f.path))) continue;
    try {
      const file = await inside(folder, f.path), now = await current(file);
      const to = redo ? (f.replaced !== undefined ? f.replaced : f.after) : f.before, expect = redo ? f.before : f.after;
      const same = now.hash === to;
      if (now.hash === undefined) { failed.push({ path: f.path, error: 'There is a folder with this name now.' }); continue; }
      if (!same && (now.hash !== expect || (f.user && !redo))) { conflicts.push({ path: f.path, why: now.hash !== expect ? 'later' : 'user' }); if (onConflict !== 'force') continue; }
      jobs.push({ f, file, now, to, same });
    } catch (e) { failed.push({ path: f.path, error: e.message }); }
  }
  if (conflicts.length && !onConflict) return { conflicts, done, failed: [] };
  for (const { f, file, now, to, same } of jobs) {
    try {
      if (!same) {
        const buf = to === null ? null : await fsp.readFile(blobFile(to));
        if (now.buf) await saveBlob(now.hash, now.buf);
        if (buf === null) await fsp.unlink(file);
        else { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, buf); if (now.hash === null && f.mode && process.platform !== 'win32') await fsp.chmod(file, f.mode); }
      }
      if (redo) { delete f.undone; delete f.replaced; } else { f.undone = true; if (now.hash !== f.after) f.replaced = now.hash; }
      done.push(f.path);
    } catch (e) { failed.push({ path: f.path, error: e.code === 'ENOENT' ? 'The saved version is missing.' : e.message }); }
  }
  // Folders the AI had created and that are empty now.
  if (!redo && done.length) for (const d of [...(set.dirs || [])].sort((a, b) => b.length - a.length)) { try { await fsp.rmdir(await inside(folder, d)); } catch (_) {} }
  return { conflicts: onConflict === 'skip' ? conflicts : [], done, failed };
}

/** Both versions of one file, for the comparison. */
async function versions(session, id, rel) {
  const f = find(session, id).files.find(x => x.path === rel); if (!f) throw new Error('This file is not part of these changes.');
  if (f.big || f.bin) return { ...f };
  const read = async h => h ? (await fsp.readFile(blobFile(h))).toString('utf8') : '';
  return { ...f, beforeText: await read(f.before), afterText: await read(f.after) };
}

/** What the next AI must know: the user undid something, or put it back. Undoing and putting back cancels out. */
function noteFor(list) {
  const net = new Map();
  for (const x of list || []) for (const p of x.paths) { const k = `${x.id}\n${p}`; if (net.has(k)) net.delete(k); else net.set(k, { redo: x.redo, path: p }); }
  const names = redo => { const l = [...new Set([...net.values()].filter(x => !!x.redo === redo).map(x => x.path))]; return l.length > 60 ? `${l.slice(0, 60).join(', ')} and ${l.length - 60} more` : l.join(', '); };
  const undone = names(false), back = names(true);
  return [undone && `The user undid earlier file changes from this chat. These files are back to how they were before those changes: ${undone}. Read them again before working on them, and don't redo the undone changes unless the user asks.`,
    back && `The user put back file changes that had been undone before: ${back}.`].filter(Boolean).join('\n');
}

/** Delete saved versions that no chat needs any more. Runs once when the app starts. */
function clean() {
  cleaning = (async () => {
    const dir = root(); if (!fs.existsSync(dir)) return;
    await fsp.rm(path.join(dir, 'tmp'), { recursive: true, force: true });
    const used = new Set(), chats = path.join(store.dataDir(), 'chats');
    for (const name of await fsp.readdir(chats)) {
      if (!name.endsWith('.json')) continue;
      // An unreadable chat ends the clean-up here, so nothing it may need is deleted.
      const s = JSON.parse(await fsp.readFile(path.join(chats, name), 'utf8'));
      for (const m of s.messages || []) for (const f of (m.changes && m.changes.files) || []) for (const h of [f.before, f.after, f.replaced]) if (h) used.add(h);
    }
    for (const name of await fsp.readdir(dir)) if (name !== 'tmp' && !used.has(name)) await fsp.rm(path.join(dir, name), { force: true });
  })().catch(() => {});
  return cleaning;
}

module.exports = { begin, userTouched, apply, versions, noteFor, clean, lineCounts, LIMIT };
