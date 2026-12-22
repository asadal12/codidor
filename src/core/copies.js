'use strict';
// Parallel tasks: a chat can work in its own copy of the project, so several AIs never touch the same files.
// The copy is a Git worktree in Codidor's data folder. It starts with everything as it is right now, also what isn't
// committed yet. "Add to project" brings only the task's changes back into the user's files and commits nothing.
const fs = require('fs');
const path = require('path');
const { git, tryGit, GitError } = require('./git');

let ROOT = null, LIST = null, items = {}; // id -> { root, dir, folder }
const key = f => { const p = path.resolve(String(f || '')); return process.platform === 'win32' ? p.toLowerCase() : p; };
function init(dataDir) {
  ROOT = path.join(dataDir, 'copies'); LIST = path.join(dataDir, 'copies.json');
  try { items = JSON.parse(fs.readFileSync(LIST, 'utf8')) || {}; } catch (_) { items = {}; }
}
function persist() { fs.writeFileSync(`${LIST}.tmp`, JSON.stringify(items, null, 2)); fs.renameSync(`${LIST}.tmp`, LIST); }

/** The project a folder belongs to. For everything that isn't a copy: the folder itself. */
function rootOf(folder) {
  if (!ROOT || !folder || !key(folder).startsWith(key(ROOT) + path.sep)) return folder;
  const k = key(folder), hit = Object.values(items).find(x => k === key(x.folder) || k.startsWith(key(x.dir) + path.sep));
  return hit ? hit.root : folder;
}
/** The same file in the copy. null when it isn't there. */
function inCopy(session, file) {
  const root = session.task.root, k = key(file); if (!k.startsWith(key(root) + path.sep)) return file;
  const f = path.join(session.folder, path.resolve(file).slice(path.resolve(root).length + 1)); return fs.existsSync(f) ? f : null;
}
/** Told to every AI in such a chat. Always the same text, so an AI can continue its session. */
const note = s => `## Separate copy\nYou work in a separate copy of the user's project (${s.folder}), so other tasks can run at the same time. Only change files in this copy, never in the original (${s.task.root}). Installed packages and build output are not in the copy: install them here if you need them. Don't create branches or worktrees and don't push. The user adds your changes to the project with one click.`;

// ---------- snapshots ----------
const WHO = { GIT_AUTHOR_NAME: 'Codidor', GIT_AUTHOR_EMAIL: 'codidor@localhost', GIT_COMMITTER_NAME: 'Codidor', GIT_COMMITTER_EMAIL: 'codidor@localhost' };
let n = 0;
/** Everything in the folder right now (except ignored files) as a commit nobody sees. The user's own index and branch stay untouched. */
async function snapshot(top) {
  const gitPath = async p => path.resolve(top, (await git(top, ['rev-parse', '--git-path', p])).trim());
  const real = await gitPath('index'), tmp = path.join(ROOT, `index-${process.pid}-${++n}`), env = { GIT_INDEX_FILE: tmp, ...WHO };
  fs.mkdirSync(ROOT, { recursive: true });
  try {
    if (fs.existsSync(real)) fs.copyFileSync(real, tmp); // knows which files are unchanged, so this is quick
    await git(top, ['add', '-A'], { env, timeoutMs: 600000 });
    const tree = (await git(top, ['write-tree'], { env })).trim(), head = await tryGit(top, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return (await git(top, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'Codidor: state of the files'], { env })).trim();
  } finally { for (const f of [tmp, `${tmp}.lock`]) fs.rmSync(f, { force: true }); }
}
/** Small ignored files like .env. Without them the project often doesn't start in the copy. */
async function ignoredFiles(top) {
  const out = (await git(top, ['ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'])).split('\0').filter(f => f && !f.endsWith('/'));
  return out.filter(f => { try { const st = fs.lstatSync(path.join(top, f)); return st.isFile() && st.size < 1024 * 1024; } catch (_) { return false; } }).slice(0, 200);
}
const copyFile = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

/** Can this folder have copies? */
async function check(folder) {
  const top = await tryGit(folder, ['rev-parse', '--show-toplevel']);
  if (!top) throw new GitError('norepo', 'For parallel tasks the project needs a Git history. Codidor can start one for you.');
  if (!(await tryGit(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']))) throw new GitError('nocommit', 'For parallel tasks the project needs its first commit.');
  return path.resolve(top);
}
async function create(id, folder) {
  folder = path.resolve(folder); const top = await check(folder), prefix = (await git(folder, ['rev-parse', '--show-prefix'])).trim();
  const dir = path.join(ROOT, id, path.basename(top) || 'project'), base = await snapshot(top);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    await git(top, ['worktree', 'add', '--detach', dir, base], { timeoutMs: 600000 });
    await git(top, ['update-ref', `refs/codidor/${id}`, base]); // keeps the start point, whatever happens in the copy
    for (const f of await ignoredFiles(top)) copyFile(path.join(top, f), path.join(dir, f));
  } catch (e) { items[id] = { root: folder, top, dir, folder: dir }; await remove(id).catch(() => {}); throw e; }
  const at = path.join(dir, prefix); fs.mkdirSync(at, { recursive: true });
  items[id] = { root: folder, top, dir, folder: at }; persist();
  return { folder: at, task: { id, root: folder, base } };
}

// ---------- merging ----------
const ZERO = /^0+$/;
/** path -> { mode, id } or null (deleted) for everything that is different between two commits */
async function diff(top, a, b) {
  const p = (await git(top, ['diff-tree', '-r', '-z', '--no-renames', '--raw', '--no-abbrev', a, b])).split('\0'), out = new Map();
  for (let i = 0; i + 1 < p.length; i += 2) { const [m1, m2, h1, h2] = p[i].slice(1).split(' '); out.set(p[i + 1], { from: ZERO.test(h1) ? null : { id: h1, mode: m1 }, to: ZERO.test(h2) ? null : { id: h2, mode: m2 } }); }
  return out;
}
const blob = (top, id) => git(top, ['cat-file', 'blob', id], { buffer: true });
const binary = b => b.subarray(0, 8000).includes(0);
/**
 * Bring the changes from `base` to `other` into the files of `dir`. Lines that only one side changed are combined.
 * With conflicts nothing is written, unless `mark` is set: then both versions are written into the file, marked.
 */
async function mergeInto(dir, base, other, { mark = false } = {}) {
  const now = await snapshot(dir), theirs = await diff(dir, base, other), ours = await diff(dir, base, now), take = [], gone = [], write = [], conflicts = [];
  for (const [file, t] of theirs) {
    const o = ours.get(file), mine = o ? o.to : t.from, full = path.join(dir, file);
    if (JSON.stringify(mine) === JSON.stringify(t.to)) continue;
    if (t.to && !mine && !(o && o.from) && fs.existsSync(full)) { conflicts.push(file); continue; } // an ignored file of the user has this name
    if (!o) { if (t.to) take.push(file); else gone.push(file); continue; }
    if (!t.to || !mine || t.to.mode === '160000' || t.to.mode === '120000') { conflicts.push(file); if (mark && t.to && !mine) take.push(file); continue; }
    const [a, b, c] = await Promise.all([blob(dir, mine.id), t.from ? blob(dir, t.from.id) : Buffer.alloc(0), blob(dir, t.to.id)]);
    if ([a, b, c].some(binary)) { conflicts.push(file); continue; }
    const tmp = path.join(ROOT, `merge-${process.pid}-${++n}`), f = ['mine', 'base', 'task'].map(x => `${tmp}-${x}`);
    try {
      [a, b, c].forEach((x, i) => fs.writeFileSync(f[i], x));
      const r = await git(dir, ['merge-file', '-p', '-L', mark ? 'task' : 'project', '-L', 'before', '-L', mark ? 'project' : 'task', ...f], { buffer: true, ok: Array.from({ length: 128 }, (_, i) => i) });
      if (r.code) conflicts.push(file);
      if (!r.code || mark) write.push([full, r.out]);
    } finally { f.forEach(x => fs.rmSync(x, { force: true })); }
  }
  if (conflicts.length && !mark) return { conflicts, count: 0 };
  // Git writes these itself, with the right file permissions. Its own index is used, not the user's.
  // A file that was there keeps its line endings.
  const eol = new Map(); for (const f of take) { try { const b = fs.readFileSync(path.join(dir, f)); if (!binary(b) && b.includes(10)) eol.set(f, b.includes('\r\n')); } catch (_) {} }
  if (take.length) {
    const env = { GIT_INDEX_FILE: path.join(ROOT, `index-${process.pid}-${++n}`) };
    try { await git(dir, ['read-tree', other], { env }); await git(dir, ['checkout-index', '-f', '-z', '--stdin'], { env, input: take.join('\0') + '\0', timeoutMs: 600000 }); }
    finally { fs.rmSync(env.GIT_INDEX_FILE, { force: true }); }
    for (const [f, crlf] of eol) { const at = path.join(dir, f), b = fs.readFileSync(at); if (binary(b) || fs.lstatSync(at).isSymbolicLink()) continue; const t = b.toString('latin1'), want = crlf ? t.replace(/\r?\n/g, '\r\n') : t.replace(/\r\n/g, '\n'); if (want !== t) fs.writeFileSync(at, Buffer.from(want, 'latin1')); }
  }
  for (const [file, buf] of write) { const crlf = fs.readFileSync(file).includes('\r\n'); fs.writeFileSync(file, crlf ? buf.toString('utf8').replace(/\r?\n/g, '\r\n') : buf); }
  for (const f of gone) { fs.rmSync(path.join(dir, f), { force: true }); for (let d = path.dirname(f); d && d !== '.'; d = path.dirname(d)) { try { fs.rmdirSync(path.join(dir, d)); } catch (_) { break; } } }
  return { conflicts, count: take.length + gone.length + write.length };
}

const entry = task => { const x = items[task.id]; if (!x || !fs.existsSync(x.dir)) throw new GitError('gone', 'The copy of this task no longer exists.'); return x; };
/** What the task changed so far. */
async function state(task) {
  const x = entry(task), d = await diff(x.dir, task.base, await snapshot(x.dir));
  return { files: [...d].map(([p, t]) => ({ path: p, kind: !t.from ? 'added' : !t.to ? 'deleted' : 'modified' })).sort((a, b) => a.path.localeCompare(b.path)) };
}
/** Add the task's changes to the project. { conflicts } = nothing was changed. */
async function add(task) {
  const x = entry(task), top = x.top;
  const open = (await state(task)).files.filter(f => { try { return f.kind !== 'deleted' && fs.readFileSync(path.join(x.dir, f.path), 'utf8').match(/^<{7} task\r?$/m); } catch (_) { return false; } });
  if (open.length) throw new GitError('marks', `Both versions are still marked in ${open.slice(0, 5).map(f => f.path).join(', ')}. Ask the AI to combine them first.`);
  const r = await mergeInto(top, task.base, await snapshot(x.dir)); if (r.conflicts.length) return r;
  r.left = [];
  for (const f of await ignoredFiles(x.dir)) {
    const to = path.join(top, f), from = path.join(x.dir, f);
    if (!fs.existsSync(to)) { copyFile(from, to); continue; }
    if (!/\.log$/i.test(f) && !fs.readFileSync(to).equals(fs.readFileSync(from))) r.left.push(f);
  }
  return r;
}
/** The project moved on: bring its changes into the copy. Places both sides changed are marked for the AI. */
async function sync(task) {
  const x = entry(task), now = await snapshot(x.top), r = await mergeInto(x.dir, task.base, now, { mark: true });
  await git(x.top, ['update-ref', `refs/codidor/${task.id}`, now]); return { ...r, base: now };
}
async function remove(id) {
  const x = items[id]; if (!x) return true;
  const holder = path.join(ROOT, id); if (!key(holder).startsWith(key(ROOT) + path.sep)) return false;
  if (fs.existsSync(x.top)) { await tryGit(x.top, ['worktree', 'remove', '--force', '--force', x.dir], { timeoutMs: 600000 }); }
  try { fs.rmSync(holder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* a program still uses it: the next start tries again */ }
  if (fs.existsSync(x.top)) { await tryGit(x.top, ['update-ref', '-d', `refs/codidor/${id}`]); if (!fs.existsSync(holder)) await tryGit(x.top, ['worktree', 'prune']); }
  if (fs.existsSync(holder)) { x.over = true; persist(); return false; }
  delete items[id]; persist(); return true;
}
/** Copies whose chat is gone, or that couldn't be deleted last time. */
async function cleanUp(store) { for (const id of Object.keys(items)) { const s = store.getSession(id); if (items[id].over || !s || !s.task) await remove(id).catch(() => {}); } }

module.exports = { init, rootOf, inCopy, note, check, create, state, add, sync, remove, cleanUp, snapshot, mergeInto };
