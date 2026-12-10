'use strict';
// Finding and launching the AI tools on Windows / macOS / Linux.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const HOME = os.homedir();

// Folders the official installers use, so a fresh install is found without restarting.
function extraDirs() {
  const d = [path.join(HOME, '.local', 'bin')];
  if (IS_WIN) {
    const la = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
    const ad = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
    d.push(path.join(la, 'Microsoft', 'WinGet', 'Links'), path.join(ad, 'npm'),
      path.join(la, 'Programs', 'codex'), path.join(la, 'Programs', 'antigravity-cli'), path.join(la, 'Programs', 'agy'),
      path.join(HOME, '.codex', 'bin'), path.join(HOME, '.antigravity', 'bin'), path.join(la, 'Google', 'Antigravity', 'bin'));
  } else {
    d.push('/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.npm-global', 'bin'), path.join(HOME, '.codex', 'bin'), path.join(HOME, '.antigravity', 'bin'));
  }
  return d;
}

let currentPath = process.env.PATH || process.env.Path || '';

function regPath(key) {
  return new Promise(resolve => {
    execFile('reg', ['query', key, '/v', 'Path'], { windowsHide: true }, (err, out) => {
      if (err) return resolve('');
      const m = String(out).match(/Path\s+REG(?:_EXPAND)?_SZ\s+(.*)/i);
      resolve(m ? m[1].trim().replace(/%([^%]+)%/g, (_, v) => process.env[v] || `%${v}%`) : '');
    });
  });
}

/** Re-read PATH (on Windows from the registry) so tools installed after Codidor started are found. */
async function refreshPath() {
  const parts = [];
  if (IS_WIN) {
    parts.push(await regPath('HKCU\\Environment'));
    parts.push(await regPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'));
  }
  parts.push(process.env.PATH || process.env.Path || '');
  parts.push(extraDirs().join(path.delimiter));
  const seen = new Set();
  currentPath = parts.join(path.delimiter).split(path.delimiter).map(s => s.trim()).filter(s => {
    if (!s) return false; const k = IS_WIN ? s.toLowerCase() : s; if (seen.has(k)) return false; seen.add(k); return true;
  }).join(path.delimiter);
  return currentPath;
}

function childEnv(extra) {
  const env = Object.assign({}, process.env, extra || {});
  if (IS_WIN) { delete env.Path; }
  env.PATH = currentPath;
  return env;
}

/** Find an executable. Returns absolute path or null. */
// Prefer the official native installs over old npm copies earlier in PATH.
const PREFERRED = {
  claude: () => [path.join(HOME, '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude')]
};
function resolveCommand(cmd) {
  if (!cmd) return null;
  if (PREFERRED[cmd]) for (const f of PREFERRED[cmd]()) { try { if (fs.statSync(f).isFile()) return f; } catch (_) {} }
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];
  const tryFile = f => { try { return fs.statSync(f).isFile() ? f : null; } catch (_) { return null; } };
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
    for (const e of exts) { const f = tryFile(cmd + e); if (f) return f; }
    return null;
  }
  for (const dir of currentPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      if (IS_WIN && e === '' && !/\.[a-z]{2,4}$/i.test(cmd)) continue;
      const f = tryFile(path.join(dir, cmd + e));
      if (f) { if (!IS_WIN) { try { fs.accessSync(f, fs.constants.X_OK); } catch (_) { continue; } } return f; }
    }
  }
  return null;
}

function quoteWin(a) {
  a = String(a);
  if (/^[A-Za-z0-9_\-.:\\/=@+,]+$/.test(a)) return a;
  return '"' + a.replace(/%/g, ' percent').replace(/"/g, '""') + '"';
}

/** Spawn a resolved command with piped stdio. .cmd/.bat files go through cmd.exe. */
function spawnTool(file, args, opts) {
  if (IS_WIN && /\.(cmd|bat)$/i.test(file)) {
    const line = [quoteWin(file), ...args.map(quoteWin)].join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], Object.assign({ windowsHide: true, windowsVerbatimArguments: true }, opts));
  }
  return spawn(file, args, Object.assign({ windowsHide: true }, opts));
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else { try { child.kill('SIGTERM'); } catch (_) {} }
}

/** Run a command to completion and capture its output. */
function runCapture(file, args, { cwd, timeoutMs = 20000, input } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    let child;
    try { child = spawnTool(file, args, { cwd: cwd || HOME, env: childEnv({ NO_COLOR: '1' }) }); }
    catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const t = setTimeout(() => { killTree(child); fin(-2); }, timeoutMs);
    const fin = code => { if (done) return; done = true; clearTimeout(t); resolve({ code, out, err }); };
    child.stdout.on('data', d => out += d); child.stderr.on('data', d => err += d);
    child.on('error', e => { err += e.message; fin(-1); });
    child.on('close', code => fin(code));
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

/** All copies of a command on PATH (to spot an old npm install shadowing a new one). */
function resolveAll(cmd) {
  const out = [];
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat'] : [''];
  const dirs = [...(PREFERRED[cmd] ? PREFERRED[cmd]().map(f => path.dirname(f)) : []), ...currentPath.split(path.delimiter)];
  for (const dir of dirs) for (const e of exts) { const f = path.join(dir, cmd + e); try { if (fs.statSync(f).isFile() && !out.includes(f)) out.push(f); } catch (_) {} }
  return out;
}

module.exports = { resolveAll, IS_WIN, HOME, refreshPath, resolveCommand, spawnTool, killTree, childEnv, runCapture, getPath: () => currentPath };
