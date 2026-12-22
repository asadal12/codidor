'use strict';
// Git for the project folder: what changed, commit, send to GitHub, pull request. Uses the Git that is installed.
// Never forces a push, never rewrites commits, never skips hooks.
const fs = require('fs');
const path = require('path');
const plat = require('./platform');

const MAX_FILES = 3000;
class GitError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }

/** Run git. Paths are always taken literally, and it never waits for a password in a window nobody sees. */
function git(cwd, args, { input, env, timeoutMs = 60000, ok = [0], buffer = false } = {}) {
  return new Promise((resolve, reject) => {
    const file = plat.resolveCommand('git');
    if (!file) return reject(new GitError('missing', 'Git is not installed on this PC.'));
    let child;
    try { child = plat.spawnTool(file, ['-c', 'core.quotepath=false', '-c', 'core.longpaths=true', ...args], { cwd, env: plat.childEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_EDITOR: 'true', ...env }) }); }
    catch (e) { return reject(new GitError('error', e.message)); }
    const out = []; let err = '', done = false;
    const fin = fn => { if (done) return; done = true; clearTimeout(t); fn(); };
    const t = setTimeout(() => { plat.killTree(child); fin(() => reject(new GitError('timeout', 'Git took too long and was stopped.'))); }, timeoutMs);
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => { err += d; });
    child.on('error', e => fin(() => reject(new GitError('error', e.message))));
    child.on('close', code => fin(() => {
      const buf = Buffer.concat(out);
      if (!ok.includes(code)) return reject(Object.assign(new GitError('error', clean(err) || clean(buf.toString('utf8')) || `Git stopped with code ${code}.`), { code, raw: err + buf.toString('utf8') }));
      resolve(ok.length > 1 ? { code, out: buffer ? buf : buf.toString('utf8') } : buffer ? buf : buf.toString('utf8'));
    }));
    child.stdin.on('error', () => {}); child.stdin.end(input || '');
  });
}
const clean = s => String(s || '').replace(/^(?:fatal|error|hint|remote):\s*/gm, '').replace(/(:\/\/)[^/@\s]+@/g, '$1').trim().slice(0, 1200);
const tryGit = async (cwd, args, opts) => { try { return (await git(cwd, args, opts)).trim(); } catch (e) { if (e.kind === 'missing') throw e; return ''; } };

// ---------- what should not be in a commit ----------
const SECRET_NAME = /(^|\/)(\.env(\.(?!example$|sample$|template$|dist$)[^/]+)?|[^/]+\.(pem|key|jks|keystore|p12|pfx)|id_(rsa|ed25519|ecdsa)|credentials\.json|service-account[^/]*\.json|\.npmrc|\.pypirc)$/i;
const SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{24,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{30,}|\bglpat-[\w-]{20,}|\bAKIA[A-Z0-9]{16}\b|\bAIza[\w-]{35}|\bxox[abprs]-[\w-]{20,}/;
function warning(top, rel, deleted) {
  if (deleted) return undefined;
  if (SECRET_NAME.test(rel)) return 'secret';
  try {
    const f = path.join(top, rel), st = fs.lstatSync(f); if (!st.isFile()) return undefined;
    if (st.size > 50 * 1024 * 1024) return 'big';
    if (st.size < 400000 && SECRET_TEXT.test(fs.readFileSync(f, 'utf8'))) return 'secret';
  } catch (_) {}
  return undefined;
}

/** Where a remote can be opened in the browser. */
function webUrl(url) {
  const m = String(url || '').trim().match(/^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/(?:[^/@]+@)?|[^/@\s]+@)([\w.-]+)(?::\d+(?=\/))?[:/](.+?)(?:\.git)?\/?$/);
  return m ? `https://${m[1]}/${m[2]}` : '';
}
const hostName = web => /\/\/github\./.test(web) ? 'GitHub' : /\/\/(?:[\w-]+\.)*gitlab\./.test(web) ? 'GitLab' : /\/\/bitbucket\./.test(web) ? 'Bitbucket' : web ? 'the server' : '';

async function status(folder) {
  let top;
  try { top = (await git(folder, ['rev-parse', '--show-toplevel'])).trim(); }
  catch (e) { return { installed: e.kind !== 'missing', repo: false }; }
  const text = await git(folder, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--no-renames']);
  const r = { installed: true, repo: true, top: path.resolve(top), branch: '', commit: true, upstream: '', ahead: 0, behind: 0, files: [], more: 0 };
  for (const l of text.split('\0')) {
    if (l.startsWith('# branch.oid')) r.commit = !/\(initial\)/.test(l);
    else if (l.startsWith('# branch.head')) { r.branch = l.slice(14); if (r.branch === '(detached)') { r.branch = ''; r.detached = true; } }
    else if (l.startsWith('# branch.upstream')) r.upstream = l.slice(18);
    else if (l.startsWith('# branch.ab')) { const m = l.match(/\+(\d+) -(\d+)/); if (m) { r.ahead = +m[1]; r.behind = +m[2]; } }
    else if (/^[12u?] /.test(l)) {
      const kind = l[0] === '?' ? 'added' : l[0] === 'u' ? 'conflict' : /D/.test(l.slice(2, 4)) && !fs.existsSync(path.join(r.top, l.split(' ').slice(8).join(' '))) ? 'deleted' : l[2] === 'A' ? 'added' : 'modified';
      const file = l[0] === '?' ? l.slice(2) : l.split(' ').slice(l[0] === 'u' ? 10 : 8).join(' ');
      if (r.files.length >= MAX_FILES) { r.more++; continue; }
      r.files.push({ path: file, kind });
    }
  }
  const remotes = (await tryGit(folder, ['remote'])).split(/\r?\n/).filter(Boolean);
  r.remote = (r.upstream && remotes.find(x => r.upstream.startsWith(x + '/'))) || (remotes.includes('origin') ? 'origin' : remotes[0]) || '';
  if (r.remote) {
    r.web = webUrl(await tryGit(folder, ['remote', 'get-url', r.remote])); r.host = hostName(r.web) || 'the server';
    const head = await tryGit(folder, ['symbolic-ref', '--short', `refs/remotes/${r.remote}/HEAD`]);
    r.main = head ? head.slice(r.remote.length + 1) : '';
    // A branch that was never sent: count what the server doesn't have yet.
    if (!r.upstream && r.commit && r.branch) r.ahead = Number(await tryGit(folder, ['rev-list', '--count', 'HEAD', '--not', `--remotes=${r.remote}`])) || 0;
  }
  if (!r.main) { const all = (await tryGit(folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split(/\r?\n/); r.main = ['main', 'master'].find(b => all.includes(b)) || r.branch; }
  r.merging = fs.existsSync(path.resolve(folder, (await tryGit(folder, ['rev-parse', '--git-path', 'MERGE_HEAD'])) || 'none'));
  return r;
}
/** The list for the window: like status, plus a warning for files that probably don't belong into a commit. */
async function files(folder) { const s = await status(folder); if (s.repo) for (const f of s.files.slice(0, 500)) f.warn = warning(s.top, f.path, f.kind === 'deleted'); return s; }

const IGNORE = ['node_modules/', 'dist/', 'build/', '.venv/', '__pycache__/', '.env', '.env.*', '!.env.example', '*.log', '.DS_Store', 'Thumbs.db'];
async function init(folder) {
  await git(folder, ['init']); await tryGit(folder, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const f = path.join(folder, '.gitignore'); if (!fs.existsSync(f)) fs.writeFileSync(f, IGNORE.join('\n') + '\n');
  return files(folder);
}

/** A branch name from a sentence: "Add a dark mode" -> add-a-dark-mode */
const branchName = text => String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'changes';
async function newBranch(folder, title) {
  const base = branchName(title); let name = base;
  for (let i = 2; await tryGit(folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) || await tryGit(folder, ['for-each-ref', '--format=x', `refs/remotes/*/${name}`]); i++) name = `${base}-${i}`;
  await git(folder, ['switch', '-c', name]); return name;
}

/** Commit exactly these files. What the user prepared in other tools for other files stays as it is. */
async function commit(folder, { message, paths, who }) {
  message = String(message || '').trim(); if (!message) throw new GitError('input', 'Write a short message first.');
  const s = await status(folder); if (!s.repo) throw new GitError('norepo', 'This folder has no Git history yet.');
  if (s.files.some(f => f.kind === 'conflict')) throw new GitError('conflict', 'Some files still have conflicts. Solve them first, or ask your AI to.');
  const known = new Set(s.files.map(f => f.path)), list = (paths || []).filter(p => known.has(p)); if (!list.length) throw new GitError('input', 'Choose at least one file.');
  if (who && who.name && who.email) { await git(folder, ['config', 'user.name', who.name]); await git(folder, ['config', 'user.email', who.email]); }
  if (!(await tryGit(folder, ['config', 'user.email'])) || !(await tryGit(folder, ['config', 'user.name']))) return { need: 'who' };
  const input = list.join('\0') + '\0', from = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  await git(s.top, ['add', '-A', ...from], { input });
  // While a merge is open, Git only accepts everything together.
  if (s.merging) await git(s.top, ['commit', '-m', message], { timeoutMs: 600000 });
  else await git(s.top, ['commit', '-m', message, '--only', ...from], { input, timeoutMs: 600000 });
  return { id: (await git(folder, ['rev-parse', '--short', 'HEAD'])).trim(), count: list.length };
}

const AUTH = /authentication failed|could not read (?:username|password)|permission denied|access denied|403|repository not found|terminal prompts disabled/i;
async function push(folder) {
  const s = await status(folder);
  if (!s.repo || !s.commit) throw new GitError('input', 'There is nothing to send yet.');
  if (!s.remote) throw new GitError('noremote', 'This project isn\'t connected to GitHub yet.');
  if (!s.branch) throw new GitError('input', 'You are looking at an old version, not at a branch.');
  try { await git(folder, s.upstream ? ['push', s.remote, `HEAD:refs/heads/${s.upstream.slice(s.remote.length + 1)}`] : ['push', '-u', s.remote, `HEAD:refs/heads/${s.branch}`], { timeoutMs: 600000 }); }
  catch (e) {
    if (/non-fast-forward|fetch first|\[rejected\]/i.test(e.raw || '')) throw new GitError('behind', `${s.host} has newer changes that aren't on this PC yet.`);
    if (AUTH.test(e.raw || '')) throw new GitError('auth', `${s.host} didn't let you in. Sign in to ${s.host} for Git on this PC, or check that you may write to this project.`);
    if (/protected branch|GH006|GH013/i.test(e.raw || '')) throw new GitError('protected', `${s.host} doesn't allow sending to "${s.branch}" directly. Use a pull request.`);
    throw e;
  }
  return status(folder);
}
/** Get the newest changes. If both sides changed the same lines, everything goes back to how it was. */
async function pull(folder) {
  const s = await status(folder); if (!s.remote || !s.branch) throw new GitError('noremote', 'This project isn\'t connected to GitHub yet.');
  try { await git(folder, ['fetch', s.remote], { timeoutMs: 600000 }); } catch (e) { throw AUTH.test(e.raw || '') ? new GitError('auth', `${s.host} didn't let you in.`) : e; }
  const from = s.upstream || `${s.remote}/${s.branch}`; if (!(await tryGit(folder, ['rev-parse', '--verify', '--quiet', `refs/remotes/${from}`]))) return status(folder);
  try { await git(folder, ['merge', '--no-edit', from], { timeoutMs: 600000 }); }
  catch (e) {
    const now = await status(folder), both = now.files.filter(f => f.kind === 'conflict').map(f => f.path);
    if (now.merging) await git(folder, ['merge', '--abort']);
    if (both.length) throw Object.assign(new GitError('conflict', `You and ${s.host} changed the same lines in ${both.slice(0, 5).join(', ')}.`), { from });
    if (/would be overwritten/i.test(e.raw || '')) throw new GitError('dirty', 'Commit your changes first, then get the newest ones.');
    throw e;
  }
  return status(folder);
}

/** The page where the user checks and opens the pull request. */
function requestUrl(s, title) {
  if (!s.web) return ''; const b = encodeURIComponent(s.branch).replace(/%2F/g, '/'), main = encodeURIComponent(s.main).replace(/%2F/g, '/'), t = encodeURIComponent(String(title || '').split('\n')[0].slice(0, 200));
  if (s.host === 'GitLab') return `${s.web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(s.branch)}&merge_request%5Btarget_branch%5D=${encodeURIComponent(s.main)}&merge_request%5Btitle%5D=${t}`;
  if (s.host === 'Bitbucket') return `${s.web}/pull-requests/new?source=${encodeURIComponent(s.branch)}&dest=${encodeURIComponent(s.main)}`;
  return `${s.web}/compare/${main}...${b}?expand=1&title=${t}`;
}
const lastTitle = folder => tryGit(folder, ['log', '-1', '--format=%s']);
/** Everything the user asked for in one go. Stops at the first problem and says how far it got. */
async function save(folder, { message, paths, to = 'pc', who }) {
  const done = []; let s = await status(folder), c = null;
  if (!s.repo) throw new GitError('norepo', 'This folder has no Git history yet.');
  try {
    if (to === 'pr') {
      if (!s.remote) throw new GitError('noremote', 'This project isn\'t connected to GitHub yet.');
      if (!s.branch || s.branch === s.main) { if (!s.commit) throw new GitError('input', 'Commit once before you open a pull request.'); await newBranch(folder, message || await lastTitle(folder)); done.push('branch'); }
    }
    if (paths && paths.length) { c = await commit(folder, { message, paths, who }); if (c.need) return { ...c, done }; done.push('commit'); }
    if (to !== 'pc') { s = await push(folder); done.push('push'); } else s = await status(folder);
  } catch (e) { throw Object.assign(e, { done }); }
  return { done, count: c ? c.count : 0, id: c && c.id, status: s, url: to === 'pr' ? requestUrl(s, message || await lastTitle(folder)) : '' };
}
/** After a pull request: back to the main branch with the newest changes. */
async function home(folder) {
  const s = await status(folder); if (s.files.length) throw new GitError('dirty', 'Commit your changes first.');
  await git(folder, ['switch', s.main]); return s.remote ? pull(folder) : status(folder);
}

/** The question for an AI that writes the commit message. Only names and changed lines, never whole files or secrets. */
async function messagePrompt(folder, paths) {
  const s = await files(folder), want = new Set(paths), list = s.files.filter(f => want.has(f.path) && f.warn !== 'secret'); if (!list.length) throw new GitError('input', 'Choose at least one file.');
  let diff = '';
  if (s.commit) diff = await git(s.top, ['diff', 'HEAD', '--no-color', '--no-ext-diff', '-U1', '--', ...list.filter(f => f.kind !== 'added').slice(0, 60).map(f => f.path)]).catch(() => '');
  for (const f of list.filter(x => x.kind === 'added').slice(0, 10)) { if (diff.length > 12000) break; try { diff += `\nNew file ${f.path}:\n${fs.readFileSync(path.join(s.top, f.path), 'utf8').slice(0, 800)}\n`; } catch (_) {} }
  const log = await tryGit(folder, ['log', '-5', '--format=%s']);
  return `Write a Git commit message for these changes. First line: what changes, under 65 characters, no full stop. Only if it needs explaining: an empty line and one to three short sentences why. Reply with the message only, no quotes and no code block. Don't use any tools.\n\n${log ? `Recent messages in this project, for the style:\n${log}\n\n` : ''}Files:\n${list.slice(0, 80).map(f => `${f.kind}: ${f.path}`).join('\n')}\n\nChanges:\n${require('./memory').redact(diff.slice(0, 12000))}`;
}
const cleanMessage = t => String(t || '').replace(/^```\w*\n?|\n?```$/g, '').replace(/^["'`]+|["'`]+$/g, '').trim().slice(0, 1500);

module.exports = { git, tryGit, GitError, status, files, init, commit, push, pull, save, home, newBranch, branchName, webUrl, requestUrl, messagePrompt, cleanMessage };
