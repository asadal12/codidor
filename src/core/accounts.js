'use strict';
// "Connect" flow for subscription AIs: install the official tool if missing, then sign in.
const fs = require('fs');
const path = require('path');
const plat = require('./platform');

const PS = (cmd) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd]];
const SH = (cmd) => [process.env.SHELL || '/bin/bash', ['-lc', cmd]];

const ACCOUNTS = {
  claude: {
    name: 'Claude', plan: 'Claude Pro or Max subscription', color: '#d97757', command: 'claude',
    site: 'https://claude.ai',
    install: () => plat.IS_WIN ? PS('irm https://claude.ai/install.ps1 | iex') : SH('curl -fsSL https://claude.ai/install.sh | bash'),
    npm: '@anthropic-ai/claude-code',
    update: () => plat.IS_WIN ? PS('irm https://claude.ai/install.ps1 | iex') : SH('curl -fsSL https://claude.ai/install.sh | bash'),
    login: ['auth', 'login', '--claudeai'],
    loginFallback: ['auth', 'login'],
    loginHint: 'A browser window opens. Sign in with your Claude account and approve. Then come back here.',
    async status(file) {
      const r = await plat.runCapture(file, ['auth', 'status', '--json'], { timeoutMs: 20000 });
      const txt = r.out + r.err;
      if (/"loggedIn"\s*:\s*true/i.test(txt)) return { signedIn: true, detail: (txt.match(/"email"\s*:\s*"([^"]+)"/) || [])[1] || '' };
      if (/"loggedIn"\s*:\s*false/i.test(txt)) return { signedIn: false };
      if (r.code === 0 && txt.trim()) return { signedIn: !/not logged|logged out/i.test(txt) };
      // Older versions: look for stored credentials.
      const cred = path.join(plat.HOME, '.claude', '.credentials.json');
      return { signedIn: fs.existsSync(cred), detail: '' };
    }
  },
  codex: {
    name: 'ChatGPT', plan: 'ChatGPT Plus, Pro or Business subscription (via Codex)', color: '#10a37f', command: 'codex',
    site: 'https://chatgpt.com',
    install: () => plat.IS_WIN ? PS('irm https://chatgpt.com/codex/install.ps1 | iex') : SH('curl -fsSL https://chatgpt.com/codex/install.sh | sh'),
    npm: '@openai/codex',
    update: () => plat.IS_WIN ? PS('irm https://chatgpt.com/codex/install.ps1 | iex') : SH('curl -fsSL https://chatgpt.com/codex/install.sh | sh'),
    login: ['login'],
    loginHint: 'A browser window opens. Sign in with your ChatGPT account. Then come back here.',
    async status(file) {
      const r = await plat.runCapture(file, ['login', 'status'], { timeoutMs: 20000 });
      const txt = r.out + r.err;
      if (/not logged in/i.test(txt)) return { signedIn: false };
      if (r.code === 0) return { signedIn: true, detail: (txt.match(/using ([^\n]+)/i) || [])[1] || '' };
      return { signedIn: fs.existsSync(path.join(plat.HOME, '.codex', 'auth.json')) };
    }
  },
  agy: {
    name: 'Gemini', plan: 'Google account (free) or Google AI Pro / Ultra (via Antigravity)', color: '#4285f4', command: 'agy',
    site: 'https://antigravity.google',
    install: () => plat.IS_WIN
      ? PS('if (Get-Command winget -ErrorAction SilentlyContinue) { winget install -e --id Google.AntigravityCLI --accept-source-agreements --accept-package-agreements } else { irm https://antigravity.google/install.ps1 | iex }')
      : SH('curl -fsSL https://antigravity.google/install.sh | bash'),
    update: () => { const f = plat.resolveCommand('agy'); return f ? [f, ['update']] : (plat.IS_WIN ? PS('irm https://antigravity.google/install.ps1 | iex') : SH('curl -fsSL https://antigravity.google/install.sh | bash')); },
    login: [],
    loginHint: 'Antigravity opens. Follow its sign-in (a browser window opens). When you see its chat prompt, type /exit or close this terminal tab.',
    async status(file) {
      const r = await plat.runCapture(file, ['usage'], { timeoutMs: 25000 });
      const txt = r.out + r.err;
      if (/sign ?in|log ?in|authenticat|not authorized/i.test(txt) && r.code !== 0) return { signedIn: false };
      return { signedIn: r.code === 0, detail: '' };
    }
  }
};

const semver = t => { const m = String(t || '').match(/(\d+)\.(\d+)\.(\d+)/); return m ? m.slice(1).map(Number) : null; };
const older = (a, b) => { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] < b[i]; } return false; };
const latestCache = {};
async function latestVersion(id) {
  const a = ACCOUNTS[id]; if (!a || !a.npm) return null;
  if (process.env['CODIDOR_LATEST_' + id.toUpperCase()]) return process.env['CODIDOR_LATEST_' + id.toUpperCase()];
  const c = latestCache[id]; if (c && Date.now() - c.at < 3600e3) return c.v;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 8000);
    const r = await fetch(`https://registry.npmjs.org/${a.npm}/latest`, { signal: ac.signal }); clearTimeout(t);
    const v = r.ok ? (await r.json()).version : null;
    latestCache[id] = { at: Date.now(), v }; return v;
  } catch (_) { return null; }
}
async function versionOf(id, file) {
  const r = await plat.runCapture(file, ['--version'], { timeoutMs: 15000 });
  const v = semver(r.out + r.err);
  return v ? v.join('.') : null;
}

async function statusOne(id) {
  const a = ACCOUNTS[id]; if (!a) return null;
  const file = plat.resolveCommand(a.command);
  if (!file) return { id, installed: false, signedIn: false };
  const [version, latest] = await Promise.all([versionOf(id, file).catch(() => null), latestVersion(id)]);
  const outdated = !!(version && latest && semver(version) && semver(latest) && older(semver(version), semver(latest)));
  const copies = plat.resolveAll(a.command);
  const base = { id, installed: true, path: file, version, latest, outdated, copies };
  try { const s = await a.status(file); return Object.assign(base, s); }
  catch (e) { return Object.assign(base, { signedIn: false, detail: e.message }); }
}

async function statusAll() {
  await plat.refreshPath();
  const ids = Object.keys(ACCOUNTS);
  const res = await Promise.all(ids.map(statusOne));
  return Object.fromEntries(ids.map((id, i) => [id, res[i]]));
}

/** Command lines for the terminal: install, then sign in. */
async function steps(id) {
  await plat.refreshPath();
  const a = ACCOUNTS[id]; if (!a) throw new Error('Unknown account');
  const file = plat.resolveCommand(a.command);
  const [ifile, iargs] = a.install();
  return {
    name: a.name, loginHint: a.loginHint,
    install: file ? null : { file: ifile, args: iargs },
    login: file ? { file, args: a.login, fallbackArgs: a.loginFallback || null } : null
  };
}

const info = () => Object.fromEntries(Object.entries(ACCOUNTS).map(([id, a]) => [id, { name: a.name, plan: a.plan, color: a.color, site: a.site, command: a.command, loginHint: a.loginHint }]));

function updateCommand(id) { const a = ACCOUNTS[id]; if (!a || !a.update) return null; const [file, args] = a.update(); return { file, args }; }

module.exports = { statusAll, statusOne, steps, info, ACCOUNTS, updateCommand };
