'use strict';
// MCP servers shared by every AI.
//
// Where servers come from:
//   global  - Codidor's own list (data/mcp.json), for every project
//   project - <folder>/.mcp.json, the same file Claude Code reads, so it can be committed with the code
//   plugin  - servers that come with an enabled plugin
//
// How each AI gets them:
//   Claude Code  --mcp-config <file> per run, and --allowedTools mcp__<name>__* so it can use them without asking
//                (plugin servers reach Claude natively through --plugin-dir)
//   Codex        -c mcp_servers.<name>.<key>=<value> per run
//   Antigravity  has no per-run option: Codidor keeps its own entries in ~/.gemini/config/mcp_config.json
//                (and <folder>/.agents/mcp_config.json for project servers), never touching the user's own
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

let DATA = null, FILE = null;
const AIS = ['claude', 'codex', 'agy'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function init(dataDir) { DATA = dataDir; FILE = path.join(dataDir, 'mcp.json'); }
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); }
function load() { const s = readJson(FILE, {}); return { mcpServers: s.mcpServers || {}, meta: s.meta || {}, agyOwned: s.agyOwned || {} }; }
function save(s) { writeJson(FILE, s); }
const fkey = f => path.resolve(String(f)).replace(/[\\/]+$/, '').toLowerCase();
const projectFile = folder => path.join(folder, '.mcp.json');

/** Turn any common shape (Claude, Cursor, VS Code, Antigravity, Codex) into one form. */
function normalize(name, c = {}) {
  const url = c.url || c.serverUrl || c.httpUrl || '';
  let type = String(c.type || c.transport || '').toLowerCase();
  if (type === 'streamable-http' || type === 'streamablehttp') type = 'http';
  if (!type) type = url ? (/\/sse\/?$/.test(url) ? 'sse' : 'http') : 'stdio';
  if (type !== 'stdio' && type !== 'http' && type !== 'sse') type = url ? 'http' : 'stdio';
  return {
    name, type,
    command: c.command ? String(c.command) : '',
    args: Array.isArray(c.args) ? c.args.map(String) : [],
    env: c.env && typeof c.env === 'object' ? Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, String(v)])) : {},
    cwd: c.cwd ? String(c.cwd) : '',
    url: url ? String(url) : '',
    headers: c.headers || c.http_headers ? Object.fromEntries(Object.entries(c.headers || c.http_headers).map(([k, v]) => [k, String(v)])) : {}
  };
}
/** Back to the .mcp.json shape Claude Code uses (also what we store). */
function toClaude(s) {
  if (s.type === 'stdio') {
    const o = { type: 'stdio', command: s.command };
    if (s.args.length) o.args = s.args; if (Object.keys(s.env).length) o.env = s.env; if (s.cwd) o.cwd = s.cwd;
    return o;
  }
  const o = { type: s.type, url: s.url };
  if (Object.keys(s.headers).length) o.headers = s.headers;
  return o;
}

/** ${VAR} and ${VAR:-default}, like Claude Code does in .mcp.json. */
function expand(v, extra = {}) {
  return String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (m, k, d) => {
    if (extra[k] !== undefined) return extra[k];
    if (process.env[k] !== undefined) return process.env[k];
    return d !== undefined ? d : m;
  });
}
function expanded(s, extra) {
  const e = v => expand(v, extra);
  return Object.assign({}, s, { command: e(s.command), args: s.args.map(e), cwd: s.cwd ? e(s.cwd) : '', url: e(s.url),
    env: Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, e(v)])), headers: Object.fromEntries(Object.entries(s.headers).map(([k, v]) => [k, e(v)])) });
}

const defMeta = () => ({ enabled: true, ais: { claude: true, codex: true, agy: true }, autoAllow: true });
function metaFor(st, key) { return Object.assign(defMeta(), st.meta[key] || {}, { ais: Object.assign(defMeta().ais, (st.meta[key] || {}).ais || {}) }); }

/** Every server visible for this folder, with where it comes from and its settings. */
function list(folder, pluginServers = []) {
  const st = load(); const out = [];
  for (const [name, c] of Object.entries(st.mcpServers)) out.push(Object.assign(normalize(name, c), { scope: 'global', key: `global:${name}` }, metaFor(st, `global:${name}`)));
  if (folder) {
    const pj = readJson(projectFile(folder), null);
    if (pj && pj.mcpServers) for (const [name, c] of Object.entries(pj.mcpServers)) {
      const key = `project:${fkey(folder)}:${name}`;
      out.push(Object.assign(normalize(name, c), { scope: 'project', key, file: projectFile(folder) }, metaFor(st, key)));
    }
  }
  for (const p of pluginServers) {
    const key = `plugin:${p.pluginId}:${p.name}`;
    out.push(Object.assign(normalize(p.name, p.config), { scope: 'plugin', key, plugin: p.pluginId, pluginRoot: p.root }, metaFor(st, key)));
  }
  return out;
}

/** The servers one AI should get in this run. Later scopes win on a name clash: project over global over plugin. */
function forAI(ai, folder, pluginServers) {
  const rank = { plugin: 0, global: 1, project: 2 };
  const byName = new Map();
  for (const s of list(folder, pluginServers)) {
    if (!s.enabled || !s.ais[ai]) continue;
    const cur = byName.get(s.name);
    if (!cur || rank[s.scope] >= rank[cur.scope]) byName.set(s.name, s);
  }
  return [...byName.values()].map(s => expanded(s, s.pluginRoot ? { CLAUDE_PLUGIN_ROOT: s.pluginRoot, CLAUDE_PROJECT_DIR: folder || '' } : { CLAUDE_PROJECT_DIR: folder || '' }));
}

/** Add or change a server. scope: 'global' or 'project'. */
function upsert({ scope, folder, name, config, meta, oldName }) {
  if (!NAME_RE.test(name)) throw new Error('Use a short name with letters, numbers, - or _ (no spaces).');
  const s = normalize(name, config);
  if (s.type === 'stdio' && !s.command) throw new Error('Enter the command that starts the server.');
  if (s.type !== 'stdio' && !/^https?:\/\//i.test(s.url)) throw new Error('Enter the server address, starting with https://');
  const st = load();
  if (scope === 'project') {
    if (!folder) throw new Error('Open a folder first to add a server to this project.');
    const f = projectFile(folder); const pj = readJson(f, { mcpServers: {} }); pj.mcpServers = pj.mcpServers || {};
    if (oldName && oldName !== name) { delete pj.mcpServers[oldName]; moveMeta(st, `project:${fkey(folder)}:${oldName}`, `project:${fkey(folder)}:${name}`); }
    else if (!oldName && pj.mcpServers[name]) throw new Error(`This project already has a server called ${name}.`);
    pj.mcpServers[name] = toClaude(s); writeJson(f, pj);
    if (meta) st.meta[`project:${fkey(folder)}:${name}`] = Object.assign(metaFor(st, `project:${fkey(folder)}:${name}`), meta);
  } else {
    if (oldName && oldName !== name) { delete st.mcpServers[oldName]; moveMeta(st, `global:${oldName}`, `global:${name}`); }
    else if (!oldName && st.mcpServers[name]) throw new Error(`There is already a server called ${name}.`);
    st.mcpServers[name] = toClaude(s);
    if (meta) st.meta[`global:${name}`] = Object.assign(metaFor(st, `global:${name}`), meta);
  }
  save(st);
  return true;
}
function moveMeta(st, a, b) { if (st.meta[a]) { st.meta[b] = st.meta[a]; delete st.meta[a]; } }
function setMeta(key, patch) { const st = load(); const m = metaFor(st, key); if (patch.ais) patch.ais = Object.assign(m.ais, patch.ais); st.meta[key] = Object.assign(m, patch); save(st); return st.meta[key]; }
function remove({ scope, folder, name }) {
  const st = load();
  if (scope === 'project') { const f = projectFile(folder); const pj = readJson(f, null); if (pj && pj.mcpServers) { delete pj.mcpServers[name]; writeJson(f, pj); } delete st.meta[`project:${fkey(folder)}:${name}`]; }
  else { delete st.mcpServers[name]; delete st.meta[`global:${name}`]; }
  save(st); return true;
}

/** Read servers out of a pasted JSON block, e.g. from a README: {"mcpServers": {...}} or {"name": {...}} or one server. */
function parsePasted(text) {
  let j; try { j = JSON.parse(String(text).trim().replace(/,\s*([}\]])/g, '$1')); } catch (e) { throw new Error("That isn't valid JSON. Paste the whole block, including the outer { }."); }
  const map = j.mcpServers || j.servers || j['mcp.servers'] || (j.command || j.url || j.serverUrl ? { server: j } : j);
  const out = [];
  for (const [name, c] of Object.entries(map || {})) if (c && typeof c === 'object' && (c.command || c.url || c.serverUrl || c.httpUrl)) out.push({ name: name.replace(/[^A-Za-z0-9_-]/g, '-'), config: toClaude(normalize(name, c)) });
  if (!out.length) throw new Error('No MCP server found in that text.');
  return out;
}

// ---------- connectors that take one click ----------
const READY = [
  { name: 'playwright', title: 'Playwright', text: 'Lets the AIs use a browser', config: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } },
  { name: 'github', title: 'GitHub', text: 'Issues, pull requests and code', config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
    needs: { kind: 'header', key: 'Authorization', format: 'Bearer {}', label: 'Your GitHub key', link: 'https://github.com/settings/personal-access-tokens/new', help: 'GitHub needs a key (it calls it a "personal access token"). Create one there, give it only the projects it needs, and paste it here.' } },
  { name: 'context7', title: 'Context7', text: 'Up-to-date help for code libraries', config: { type: 'http', url: 'https://mcp.context7.com/mcp' } },
  { name: 'files', title: 'Files', text: 'Read and change another folder', config: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
    needs: { kind: 'folder', label: 'Folder', help: 'The AIs can read and change everything in this folder.' } },
  { name: 'chrome-devtools', title: 'Chrome DevTools', text: 'Finds errors and slow parts of a website', config: { type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] } },
  { name: 'deepwiki', title: 'DeepWiki', text: 'Explains public GitHub projects', config: { type: 'http', url: 'https://mcp.deepwiki.com/mcp' } },
  { name: 'memory', title: 'Memory', text: 'Remembers things between chats', config: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] } },
  { name: 'microsoft-learn', title: 'Microsoft Learn', text: 'Official help for Microsoft products', config: { type: 'http', url: 'https://learn.microsoft.com/api/mcp' } }
];

/** A short name from an address or a package: https://mcp.linear.app/sse -> linear, @playwright/mcp@latest -> playwright */
function nameFrom(v) {
  let n = '';
  if (/^https?:/i.test(v)) { try { const p = new URL(v).hostname.split('.').filter(x => !/^(www|mcp|api|app|server)$/i.test(x)); n = p.length > 1 ? p[p.length - 2] : p[0]; } catch (_) {} }
  else { const [, scope, pkg] = String(v).replace(/\\/g, '/').replace(/\/+$/, '').match(/^(?:@([^/]+)\/)?(.*)$/); const base = pkg.split('/').pop().replace(/@[^@]*$/, '').replace(/\.(js|mjs|cjs|ts|py|exe|cmd)$/i, ''); n = base.replace(/(^|[-_])(mcp|server)(?=[-_]|$)/gi, '').replace(/^[-_]+/, '') || scope || base; }
  n = String(n).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 40); return NAME_RE.test(n) ? n : 'connector';
}
const words = line => (String(line).match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []).map(x => x.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a !== undefined ? a : b));
const STARTERS = /^(npx|npm|pnpm|yarn|bunx?|node|deno|uvx?|pipx?|python3?|py|docker|podman|dotnet|go|java|cmd|powershell|pwsh|bash|sh)(\.exe|\.cmd)?$/i;
/**
 * Whatever a connector's website shows: an address, a start command, "claude mcp add ...", or a JSON or TOML block.
 * Returns [{ name, config }]. Nothing is started here.
 */
function fromText(text) {
  text = String(text || '').trim().replace(/^```[\w-]*[ \t]*\r?\n?/, '').replace(/\r?\n?```$/, '').trim();
  if (!text) throw new Error('Paste an address, a command or a block of code.');
  if (text[0] === '{') return parsePasted(text);
  if (/^"[^"]+"\s*:/.test(text)) return parsePasted(`{${text}}`);
  if (/^\[mcp_servers\./m.test(text)) {
    let t; try { t = require('smol-toml').parse(text); } catch (_) { throw new Error('This block is not complete. Copy all of it and paste it again.'); }
    return parsePasted(JSON.stringify({ mcpServers: t.mcp_servers }));
  }
  if (/^https?:\/\/\S+$/i.test(text)) return [{ name: nameFrom(text), config: toClaude(normalize('x', { url: text })) }];
  const w = words(text.replace(/[\\^`][ \t]*\r?\n\s*/g, ' ').split(/\r?\n/).find(l => l.trim() && !/^\s*#/.test(l)).replace(/^\s*(\$|>|PS [^>]*>)\s+/, ''));
  const c = { env: {}, headers: {} }, pair = (o, v, sep) => { const i = v.indexOf(sep); if (i > 0) o[v.slice(0, i).trim()] = v.slice(i + sep.length).trim(); }, isPair = v => /^[A-Za-z_]\w*=/.test(v || '');
  let name = '', rest = [];
  if (/^(claude|codex|gemini)$/i.test(w[0]) && w[1] === 'mcp' && /^add(-json)?$/.test(w[2])) {
    if (w[2] === 'add-json') { const n = w.slice(3).find(x => x[0] !== '-' && !/^(user|local|project)$/.test(x)), from = text.indexOf('{'); if (!n || from < 0) throw new Error('This command is not complete.'); return parsePasted(`{${JSON.stringify(n)}:${text.slice(from, text.lastIndexOf('}') + 1)}}`); }
    for (let i = 3; i < w.length; i++) {
      const [flag, inline] = /^--\w[\w-]*=/.test(w[i]) ? [w[i].slice(0, w[i].indexOf('=')), w[i].slice(w[i].indexOf('=') + 1)] : [w[i]], value = () => inline !== undefined ? inline : w[++i] || '';
      if (flag === '--') { rest = w.slice(i + 1); break; }
      if (/^(-e|--env)$/.test(flag)) { pair(c.env, value(), '='); while (isPair(w[i + 1])) pair(c.env, w[++i], '='); }
      else if (/^(-H|--header)$/.test(flag)) pair(c.headers, value(), ':');
      else if (flag === '--url') rest = [value()];
      else if (/^(-t|--transport|-s|--scope)$/.test(flag)) { const v = value(); if (/^(-t|--transport)$/.test(flag)) c.type = v; }
      else if (flag[0] === '-') continue;
      else if (!name) name = flag;
      else if (/^https?:/i.test(flag)) rest = [flag];
      else { rest = w.slice(i); break; }
    }
  } else { while (isPair(w[0])) pair(c.env, w.shift(), '='); rest = w; if (!rest.length || !(STARTERS.test(rest[0]) || /[\\/]/.test(rest[0]) || /\.exe$/i.test(rest[0]))) throw new Error("Codidor doesn't recognize this. Paste the address, the command or the code block from the connector's website."); }
  if (!rest.length) throw new Error('This command is not complete.');
  if (/^https?:/i.test(rest[0])) c.url = rest[0]; else { c.command = rest[0]; c.args = rest.slice(1); delete c.type; }
  // The package is the first thing after the starter that is no option.
  if (!name) name = nameFrom(c.url || (STARTERS.test(c.command) && c.args.find(a => a[0] !== '-' && !/^(run|exec|dlx|x|tool|\/c)$/.test(a) && !STARTERS.test(a) && !isPair(a))) || c.command);
  return [{ name: name.replace(/[^A-Za-z0-9_-]/g, '-'), config: toClaude(normalize(name, c)) }];
}

// ---------- per-AI wiring ----------

/** Claude Code: a config file plus permission to use the tools without a prompt. */
function claudeArgs(servers, scratchDir, mode) {
  if (!servers.length) return [];
  const cfg = { mcpServers: Object.fromEntries(servers.map(s => [s.name, toClaude(s)])) };
  const body = JSON.stringify(cfg, null, 2);
  const f = path.join(scratchDir, `mcp-${crypto.createHash('sha1').update(body).digest('hex').slice(0, 10)}.json`);
  fs.mkdirSync(scratchDir, { recursive: true }); fs.writeFileSync(f, body);
  const args = ['--mcp-config', f];
  const allow = servers.filter(s => s.autoAllow).map(s => `mcp__${s.name}__*`);
  if (allow.length && mode !== 'full') args.push('--allowedTools', allow.join(','));
  return args;
}

/** Codex: config overrides. Values are TOML. */
const tq = v => JSON.stringify(String(v));
const ttable = o => '{ ' + Object.entries(o).map(([k, v]) => `${tq(k)} = ${tq(v)}`).join(', ') + ' }';
function codexArgs(servers) {
  const out = [];
  for (const s of servers) {
    const k = `mcp_servers.${s.name}`;
    const set = (key, val) => out.push('-c', `${k}.${key}=${val}`);
    if (s.type === 'stdio') {
      set('command', tq(s.command));
      if (s.args.length) set('args', '[' + s.args.map(tq).join(', ') + ']');
      if (Object.keys(s.env).length) set('env', ttable(s.env));
      if (s.cwd) set('cwd', tq(s.cwd));
    } else {
      set('url', tq(s.url));
      if (Object.keys(s.headers).length) set('http_headers', ttable(s.headers));
    }
    set('enabled', 'true');
  }
  return out;
}

/** Antigravity: keep Codidor's entries in its config files. Entries the user made themselves are never touched. */
function agyEntry(s) {
  if (s.type === 'stdio') { const o = { command: s.command, args: s.args }; if (Object.keys(s.env).length) o.env = s.env; if (s.cwd) o.cwd = s.cwd; return o; }
  const o = { serverUrl: s.url }; if (Object.keys(s.headers).length) o.headers = s.headers; return o;
}
function agySync(folder, pluginServers) {
  const st = load(); const notes = [];
  const all = list(folder, pluginServers).filter(s => s.enabled && s.ais.agy);
  const targets = [{ key: 'global', file: path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'), servers: all.filter(s => s.scope !== 'project') }];
  if (folder) targets.push({ key: fkey(folder), file: path.join(folder, '.agents', 'mcp_config.json'), servers: all.filter(s => s.scope === 'project') });
  for (const t of targets) {
    const owned = new Set(st.agyOwned[t.key] || []);
    const exists = fs.existsSync(t.file);
    if (!exists && !t.servers.length) { st.agyOwned[t.key] = []; continue; }
    let cfg = { mcpServers: {} };
    if (exists) { cfg = readJson(t.file, null); if (!cfg) { notes.push(`Couldn't read ${t.file}, so Gemini's MCP servers weren't updated.`); continue; } cfg.mcpServers = cfg.mcpServers || {}; }
    const before = JSON.stringify(cfg);
    for (const n of owned) if (!t.servers.some(s => s.name === n)) delete cfg.mcpServers[n];
    const nowOwned = [];
    for (const s0 of t.servers) {
      const s = expanded(s0, s0.pluginRoot ? { CLAUDE_PLUGIN_ROOT: s0.pluginRoot, CLAUDE_PROJECT_DIR: folder || '' } : { CLAUDE_PROJECT_DIR: folder || '' });
      if (cfg.mcpServers[s.name] && !owned.has(s.name)) { notes.push(`Gemini already has its own server called ${s.name}, so Codidor left it alone.`); continue; }
      cfg.mcpServers[s.name] = agyEntry(s); nowOwned.push(s.name);
    }
    st.agyOwned[t.key] = nowOwned;
    if (JSON.stringify(cfg) !== before) writeJson(t.file, cfg);
  }
  save(st);
  return notes;
}

// ---------- test a server: connect and list its tools ----------
async function test(server, { folder, env, timeoutMs = 30000 } = {}) {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const s = expanded(normalize(server.name, server), server.pluginRoot ? { CLAUDE_PLUGIN_ROOT: server.pluginRoot, CLAUDE_PROJECT_DIR: folder || '' } : { CLAUDE_PROJECT_DIR: folder || '' });
  let transport;
  if (s.type === 'stdio') {
    const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
    transport = new StdioClientTransport({ command: s.command, args: s.args, env: Object.assign({}, env || process.env, s.env), cwd: s.cwd || folder || undefined, stderr: 'pipe' });
  } else if (s.type === 'sse') {
    const { SSEClientTransport } = require('@modelcontextprotocol/sdk/client/sse.js');
    transport = new SSEClientTransport(new URL(s.url), { requestInit: { headers: s.headers } });
  } else {
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    transport = new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers } });
  }
  let stderr = '';
  if (transport.stderr) transport.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  const client = new Client({ name: 'codidor', version: '1.0.0' });
  const t0 = Date.now();
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error(`No answer after ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs));
  try {
    await Promise.race([client.connect(transport), timer]);
    const r = await Promise.race([client.listTools(), timer]);
    const info = client.getServerVersion ? client.getServerVersion() : null;
    return { ok: true, ms: Date.now() - t0, server: info ? `${info.name || ''} ${info.version || ''}`.trim() : '', tools: (r.tools || []).map(t => ({ name: t.name, description: (t.description || '').split('\n')[0].slice(0, 200) })) };
  } catch (e) {
    let msg = e.message || String(e);
    if (/ENOENT/.test(msg)) msg = /^np[xm]$/i.test(s.command) ? 'This connector needs Node.js. Install it from nodejs.org, restart Codidor and check again.' : /^uvx?$/i.test(s.command) ? 'This connector needs uv. Install it from docs.astral.sh/uv, restart Codidor and check again.' : `The program "${s.command}" was not found on this PC.`;
    else if (/401|403|Unauthorized|Forbidden|Authorization header/i.test(msg)) msg = Object.keys(s.headers).length ? 'The key was not accepted. Click Change and paste a new one.' : 'It needs a sign-in. If its website gives you a key, click Change and add it.';
    else if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(msg)) msg = 'The address does not answer. Check the address and your internet connection.';
    else if (/Connection closed/i.test(msg)) msg = 'It started, but stopped right away. Often a key or a setting is missing.';
    else if (/^No answer after/.test(msg)) msg += ' The first start can take longer, so check again.';
    return { ok: false, error: msg, stderr: stderr.trim().split('\n').slice(-6).join('\n') };
  } finally { try { await client.close(); } catch (_) {} }
}

// ---------- servers the user already has in Claude Code or Codex ----------
function scanExisting() {
  const out = [];
  const st = load();
  const known = new Set(Object.keys(st.mcpServers));
  const cj = readJson(path.join(os.homedir(), '.claude.json'), null);
  if (cj && cj.mcpServers) for (const [name, c] of Object.entries(cj.mcpServers)) if (!known.has(name)) out.push({ name, from: 'claude', config: toClaude(normalize(name, c)) });
  try {
    const TOML = require('smol-toml');
    const t = TOML.parse(fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8'));
    for (const [name, c] of Object.entries(t.mcp_servers || {})) if (!known.has(name) && !out.some(o => o.name === name)) out.push({ name, from: 'codex', config: toClaude(normalize(name, c)) });
  } catch (_) {}
  const ag = readJson(path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'), null);
  const owned = new Set(st.agyOwned.global || []);
  if (ag && ag.mcpServers) for (const [name, c] of Object.entries(ag.mcpServers)) if (!owned.has(name) && !known.has(name) && !out.some(o => o.name === name)) out.push({ name, from: 'agy', config: toClaude(normalize(name, c)) });
  return out;
}
/** Share servers from one AI with all of them. The AI they came from keeps its own copy, so it is skipped. */
function importExisting(items) {
  const st = load();
  for (const it of items) {
    if (!NAME_RE.test(it.name) || st.mcpServers[it.name]) continue;
    st.mcpServers[it.name] = it.config;
    const ais = { claude: true, codex: true, agy: true }; if (AIS.includes(it.from)) ais[it.from] = false;
    st.meta[`global:${it.name}`] = Object.assign(defMeta(), { ais });
  }
  save(st); return true;
}

module.exports = { init, list, forAI, upsert, remove, setMeta, parsePasted, fromText, READY, claudeArgs, codexArgs, agySync, test, scanExisting, importExisting, normalize, toClaude, NAME_RE };
