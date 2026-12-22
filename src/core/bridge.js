'use strict';
// The server that a phone talks to (browser or Android app). It is off until the user turns it on.
// "home": reachable in the same Wi-Fi. "anywhere": only this PC listens, and relay.js brings in the requests over Codidor's fixed address.
// Zero external dependencies: uses Node's built-in http, crypto, os, fs and path modules.
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const path = require('path');
const relayMod = require('./relay');
const memory = require('./memory');

const DEFAULT_PORT = 4789;
const MAX_JSON_BODY = 32 * 1024 * 1024; // allows base64 photo/file attachments up to ~20 MB
const AUTH_WINDOW_MS = 60 * 1000;
const AUTH_MAX_FAILS = 20;
const HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '__pycache__', '.venv', 'dist', 'build', '.next', 'target', 'bin', 'obj']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

let deps = null;
let relay = relayMod;
let server = null;
let current = { mode: 'off', port: DEFAULT_PORT, token: '', secret: '' };
let lastError = null;
// What happened lately. Phones ask for everything after the last number they know.
let feed = { id: '', seq: 0, bytes: 0, items: [] };
const waiting = new Set();
const phones = new Map(); // phone id -> last seen
const authFailures = new Map();

function notifyStatus() {
  if (deps && typeof deps.onStatus === 'function') {
    try { deps.onStatus(status()); } catch (_) {}
  }
}

function clientIp(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isRateLimited(ip) {
  const rec = authFailures.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) { authFailures.delete(ip); return false; }
  return rec.count >= AUTH_MAX_FAILS;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  if (authFailures.size > 5000) authFailures.clear();
  const rec = authFailures.get(ip);
  if (!rec || now > rec.resetAt) authFailures.set(ip, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  else rec.count++;
}

function clearAuthFailure(ip) { authFailures.delete(ip); }

function generateToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function maskConfig(cfg) {
  const c = JSON.parse(JSON.stringify(cfg));
  delete c.remote;
  for (const p of c.providers || []) {
    p.hasKey = !!p.apiKey;
    if (p.apiKey) p.apiKey = '••••••••' + p.apiKey.slice(-4);
  }
  return c;
}

function listAddresses(port) {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const ip = info.address;
      const isTailscale = /tailscale/i.test(name) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
      const isLan = ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
      // Networks inside this PC (WSL, virtual machines) and addresses without a router can't be reached by a phone.
      const isVirtual = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|docker|virbr|br-|Loopback/i.test(name) || ip.startsWith('169.254.');
      const kind = isVirtual ? 'virtual' : isTailscale ? 'tailscale' : isLan ? 'lan' : 'other';
      out.push({ name, ip, url: `http://${ip}:${port}`, kind,
        // A VPN can have an address that looks like home, so the real network cards come first.
        rank: ['lan', 'tailscale', 'other', 'virtual'].indexOf(kind) * 2 + (/^(wi-?fi|wlan|wl|ethernet|en|eth|lan)/i.test(name) ? 0 : 1) });
    }
  }
  out.sort((a, b) => a.rank - b.rank || a.ip.localeCompare(b.ip));
  return out;
}

function normalizePath(p) {
  const r = path.resolve(String(p || ''));
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function allowedRoots() {
  const roots = new Set();
  const add = f => { if (f && typeof f === 'string') { try { if (fs.existsSync(f)) roots.add(normalizePath(f)); } catch (_) {} } };
  const st = deps.store.loadState();
  add(st.lastFolder);
  for (const r of st.recent || []) add(r);
  for (const p of deps.projects.list()) add(p.folder);
  for (const s of deps.store.listSessions()) add(s.folder);
  return [...roots];
}

function isAllowedPath(target) {
  if (!target) return false;
  const norm = normalizePath(target);
  const sep = path.sep;
  return allowedRoots().some(root => norm === root || norm.startsWith(root.endsWith(sep) ? root : root + sep));
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_JSON_BODY) {
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function extractToken(req, url) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  // Pictures can't send a header, so only they may carry the code in the address.
  return url.pathname.startsWith('/api/attachments/') ? url.searchParams.get('token') || '' : '';
}

function newFeed() { feed = { id: crypto.randomBytes(6).toString('hex'), seq: 0, bytes: 0, items: [] }; }

function broadcast(event, payload) {
  if (!server) return;
  const text = JSON.stringify({ event, data: payload });
  feed.items.push({ seq: ++feed.seq, text }); feed.bytes += text.length;
  while (feed.items.length > 1 && (feed.items.length > 600 || feed.bytes > 8 * 1024 * 1024)) feed.bytes -= feed.items.shift().text.length;
  for (const wake of [...waiting]) wake();
}

/** Everything after `since`. Waits up to 25 seconds when nothing is new. */
async function poll(req, res, url) {
  const id = (url.searchParams.get('phone') || '').slice(0, 40), since = Number(url.searchParams.get('since'));
  if (id) { const isNew = !phones.has(id); phones.set(id, Date.now()); if (isNew) notifyStatus(); }
  const known = url.searchParams.get('feed') === feed.id && Number.isInteger(since) && since <= feed.seq && since >= (feed.items.length ? feed.items[0].seq - 1 : feed.seq);
  const send = body => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  // A new phone, or one that was away for too long, loads the chat again.
  if (!known) return send(JSON.stringify({ feed: feed.id, seq: feed.seq, reset: true, events: [] }));
  if (since === feed.seq) {
    const came = await new Promise(done => {
      const end = v => { clearTimeout(timer); waiting.delete(wake); done(v); }, wake = () => end(true), timer = setTimeout(() => end(false), 25000);
      waiting.add(wake); req.on('close', () => { if (res.destroyed) end(null); }); res.on('close', () => end(null));
    });
    if (came === null || res.destroyed) return;
    if (came) await new Promise(r => setTimeout(r, current.mode === 'anywhere' ? 250 : 120)); // a few words at a time instead of one request per word
  }
  if (id) phones.set(id, Date.now());
  // Stopped or a new code while waiting: this phone may no longer read.
  if (!server || !safeEqual(extractToken(req, url), current.token)) return sendJson(res, 401, { error: 'Invalid or missing pairing token.' });
  const list = feed.items.filter(x => x.seq > since);
  send(`{"feed":"${feed.id}","seq":${feed.seq},"events":[${list.map(x => x.text).join(',')}]}`);
}

function serveStatic(req, res, pathname) {
  const webRoot = deps.webRoot;
  if (!webRoot || !fs.existsSync(webRoot)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Codidor Android web UI not found. Build or place files in codidor-android/www.');
    return;
  }
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch (_) { res.writeHead(400); res.end('Bad address'); return; }
  const rootNorm = path.resolve(webRoot);
  const full = path.resolve(rootNorm, './' + rel);
  if (rel.includes('\0') || (full !== rootNorm && !full.startsWith(rootNorm + path.sep))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  const target = fs.existsSync(full) && fs.statSync(full).isFile() ? full : path.join(rootNorm, 'index.html');
  if (!fs.existsSync(target)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  fs.promises.readFile(target).then(buf => {
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data: blob:; connect-src *; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
    res.end(buf);
  }).catch(() => {
    if (!res.headersSent) { res.writeHead(404); res.end('Not found'); }
  });
}

const knownFolder = url => { const f = url.searchParams.get('folder'); return f && isAllowedPath(f) ? f : null; };

async function handleApi(req, res, url) {
  const method = req.method.toUpperCase();
  const pathname = url.pathname;

  // Unauthenticated reachability probe (exposes no private data).
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, app: 'codidor', version: deps.version });
  }

  // Authenticate all other API endpoints (with brute-force rate limiting).
  const ip = clientIp(req);
  if (isRateLimited(ip)) {
    return sendJson(res, 429, { error: 'Too many invalid pairing attempts. Try again in a minute.' });
  }
  const token = extractToken(req, url);
  if (!current.token || !safeEqual(token, current.token)) {
    recordAuthFailure(ip);
    return sendJson(res, 401, { error: 'Invalid or missing pairing token.' });
  }
  clearAuthFailure(ip);

  // What happened since the phone last asked.
  if (method === 'GET' && pathname === '/api/events') return poll(req, res, url);

  // Bootstrap snapshot for mobile startup.
  if (method === 'GET' && pathname === '/api/bootstrap') {
    const cfg = deps.store.loadConfig();
    const st = deps.store.loadState();
    const sessions = deps.store.listSessions();
    const runningIds = sessions.filter(s => deps.engine.isRunning(s.id)).map(s => s.id);
    return sendJson(res, 200, {
      version: deps.version,
      hostname: os.hostname(),
      platform: process.platform,
      config: maskConfig(cfg),
      cooldowns: deps.engine.activeCooldowns(),
      projects: deps.projects.list(),
      recentFolders: (st.recent || []).filter(f => { try { return fs.existsSync(f); } catch (_) { return false; } }),
      lastFolder: st.lastFolder || null,
      runningIds
    });
  }

  // Accounts status (optional refresh; can be slightly slower so separate from bootstrap).
  if (method === 'GET' && pathname === '/api/accounts') {
    const info = deps.accounts.info();
    const status = await deps.accounts.statusAll();
    return sendJson(res, 200, { info, status });
  }

  // Models for a provider.
  let m = pathname.match(/^\/api\/models\/([A-Za-z0-9_-]+)$/);
  if (method === 'GET' && m) {
    const pid = m[1];
    const p = deps.store.loadConfig().providers.find(x => x.id === pid);
    if (!p) return sendJson(res, 404, { error: 'Unknown provider.' });
    const refresh = url.searchParams.get('refresh') === '1';
    const data = await deps.models.list(p, { refresh });
    return sendJson(res, 200, data);
  }

  // Cooldowns reset.
  if (method === 'POST' && pathname === '/api/cooldowns/clear') {
    deps.engine.clearCooldowns();
    broadcast('cooldowns', { cooldowns: {} });
    return sendJson(res, 200, { cooldowns: {} });
  }

  // Usage.
  if (method === 'GET' && pathname === '/api/usage') {
    const data = await deps.usage.get(deps.store.loadConfig());
    return sendJson(res, 200, data);
  }

  // Projects.
  if (method === 'GET' && pathname === '/api/projects') {
    const st = deps.store.loadState();
    return sendJson(res, 200, {
      projects: deps.projects.list(),
      recentFolders: (st.recent || []).filter(f => { try { return fs.existsSync(f); } catch (_) { return false; } })
    });
  }

  // Agents & slash commands.
  if (method === 'GET' && pathname === '/api/agents') {
    return sendJson(res, 200, deps.agents.list(knownFolder(url)));
  }
  if (method === 'GET' && pathname === '/api/commands') {
    const cmds = deps.plugins.commands(knownFolder(url)).map(c => ({
      name: c.name, alias: c.alias, description: c.description, argumentHint: c.argumentHint, source: c.source, plugin: c.plugin
    }));
    return sendJson(res, 200, cmds);
  }

  // Chats search.
  if (method === 'GET' && pathname === '/api/chats/search') {
    const q = url.searchParams.get('q') || '';
    const folder = url.searchParams.has('folder') ? (url.searchParams.get('folder') || null) : undefined;
    return sendJson(res, 200, deps.search.searchChats(deps.store, q, folder));
  }

  // List chats.
  if (method === 'GET' && pathname === '/api/chats') {
    const folder = url.searchParams.has('folder') ? (url.searchParams.get('folder') || null) : undefined;
    const list = deps.store.listSessions(folder).map(s => ({ ...s, running: deps.engine.isRunning(s.id) }));
    return sendJson(res, 200, list);
  }

  // Create chat.
  if (method === 'POST' && pathname === '/api/chats') {
    const body = await readJsonBody(req);
    const folder = body.folder || null;
    if (folder && !isAllowedPath(folder)) return sendJson(res, 403, { error: 'Folder is not an allowed Codidor workspace.' });
    const s = deps.store.createSession(folder, body.providerId || deps.store.loadConfig().defaultProvider);
    broadcast('sessions:changed', { id: s.id });
    return sendJson(res, 201, s);
  }

  // Single chat routes.
  m = pathname.match(/^\/api\/chats\/([a-z0-9]{6,40})$/);
  if (m) {
    const id = m[1];
    if (method === 'GET') {
      const s = deps.store.getSession(id);
      if (!s) return sendJson(res, 404, { error: 'Chat not found.' });
      return sendJson(res, 200, { ...s, running: deps.engine.isRunning(id) });
    }
    if (method === 'PATCH') {
      const s = deps.store.getSession(id);
      if (!s) return sendJson(res, 404, { error: 'Chat not found.' });
      const patch = await readJsonBody(req);
      if (typeof patch.title === 'string' && patch.title.trim()) s.title = patch.title.trim().slice(0, 100);
      if (typeof patch.providerId === 'string') s.providerId = patch.providerId;
      if (['auto', 'compact', 'full'].includes(patch.contextMode)) s.contextMode = patch.contextMode;
      if (patch.clearSummary) s.summary = null;
      const saved = deps.store.saveSession(s);
      broadcast('sessions:changed', { id });
      return sendJson(res, 200, saved);
    }
    if (method === 'DELETE') {
      deps.engine.cancel(id);
      const gone = deps.store.getSession(id);
      deps.store.deleteSession(id);
      if (gone) memory.forgetChat(gone.folder, id);
      if (gone && gone.task) require('./copies').remove(id).catch(() => {});
      broadcast('sessions:changed', { id, deleted: true });
      return sendJson(res, 200, { ok: true });
    }
  }

  // Chat actions: send, cancel, handoff, compact, attachments.
  m = pathname.match(/^\/api\/chats\/([a-z0-9]{6,40})\/(send|cancel|handoff|compact|attachments)$/);
  if (m && method === 'POST') {
    const [, id, action] = m;
    if (action === 'cancel') {
      deps.engine.cancel(id);
      return sendJson(res, 200, { ok: true });
    }
    const body = await readJsonBody(req);
    if (action === 'handoff') {
      deps.engine.handoff(id, body);
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'compact') {
      const r = await deps.engine.compact(id);
      broadcast('sessions:changed', { id });
      return sendJson(res, 200, r);
    }
    if (action === 'attachments') {
      const files = Array.isArray(body.files) ? body.files : [];
      const prepared = files.map(f => ({
        name: f.name || 'file',
        bytes: Buffer.from(String(f.base64 || ''), 'base64')
      }));
      const added = deps.attachments.add(id, prepared);
      return sendJson(res, 201, added);
    }
    if (action === 'send') {
      const s = deps.store.getSession(id);
      if (!s) return sendJson(res, 404, { error: 'Chat not found.' });
      if (deps.engine.isRunning(id)) return sendJson(res, 409, { error: 'This chat is still waiting for an answer.' });
      // Fire asynchronously so HTTP returns immediately while live events stream over SSE.
      const runPromise = deps.engine.send({
        sessionId: id,
        content: body.content,
        providerId: body.providerId,
        retry: !!body.retry,
        mode: body.mode || 'edit',
        activeFile: body.activeFile || null,
        selection: body.selection || '',
        model: body.model,
        effort: body.effort,
        agentId: body.agentId || null,
        team: Array.isArray(body.team) ? body.team : [],
        attachmentIds: Array.isArray(body.attachmentIds) ? body.attachmentIds : [],
        contextMode: body.contextMode
      }, ev => deps.emitAiEvent(id, ev));
      runPromise.catch(err => {
        deps.emitAiEvent(id, { type: 'error', message: err.message });
      });
      return sendJson(res, 202, { ok: true, sessionId: id });
    }
  }

  // Attachment preview image / file download.
  m = pathname.match(/^\/api\/attachments\/([a-z0-9]{6,40})\/([a-z0-9]{6,40})$/);
  if (m && method === 'GET') {
    const [, sid, fileId] = m;
    const item = deps.attachments.resolve(sid, [fileId])[0];
    const file = deps.attachments.filePath(sid, fileId);
    res.writeHead(200, {
      'Content-Type': item.mime || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, max-age=3600'
    });
    fs.createReadStream(file).pipe(res);
    return;
  }

  // Workspace file browser (read-only & scoped strictly to known workspace folders).
  if (method === 'GET' && pathname === '/api/fs/list') {
    const dir = url.searchParams.get('dir') || '';
    if (!isAllowedPath(dir)) return sendJson(res, 403, { error: 'Folder is outside allowed Codidor workspaces.' });
    const ents = await fs.promises.readdir(dir, { withFileTypes: true });
    const list = ents
      .map(d => ({ name: d.name, path: path.join(dir, d.name), dir: d.isDirectory(), dim: HIDDEN.has(d.name) || d.name.startsWith('.') }))
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    return sendJson(res, 200, { dir: path.resolve(dir), entries: list });
  }

  if (method === 'GET' && pathname === '/api/fs/read') {
    const file = url.searchParams.get('file') || '';
    if (!isAllowedPath(file)) return sendJson(res, 403, { error: 'File is outside allowed Codidor workspaces.' });
    const st = await fs.promises.stat(file);
    if (st.isDirectory()) return sendJson(res, 400, { error: 'Path is a directory.' });
    if (st.size > 2 * 1024 * 1024) return sendJson(res, 200, { tooBig: true, size: st.size });
    const buf = await fs.promises.readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return sendJson(res, 200, { binary: true, size: st.size });
    return sendJson(res, 200, { path: path.resolve(file), content: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size });
  }

  if (method === 'GET' && pathname === '/api/fs/search') {
    const root = url.searchParams.get('root') || '';
    const q = url.searchParams.get('q') || '';
    if (!isAllowedPath(root)) return sendJson(res, 403, { error: 'Folder is outside allowed Codidor workspaces.' });
    const resSearch = await deps.search.searchFiles(root, q, {
      caseSensitive: url.searchParams.get('case') === '1',
      wholeWord: url.searchParams.get('word') === '1',
      regex: url.searchParams.get('regex') === '1'
    });
    return sendJson(res, 200, resSearch);
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

function handleRequest(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  // Anyone can send anything here, so a broken address must never stop the app.
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); }
  catch (_) { res.writeHead(400); res.end('Bad address'); return; }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(err => {
      if (res.headersSent) return;
      sendJson(res, err.status || 400, { error: err.message || 'Request failed.' });
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  try { serveStatic(req, res, url.pathname); }
  catch (_) { if (!res.headersSent) res.writeHead(500); res.end(); }
}

/** Settings from before 0.14 (enabled, tunnel) were switched on without asking, so they count as off. */
function loadSettings() {
  const r = deps.store.loadConfig().remote || {};
  return { mode: ['home', 'anywhere'].includes(r.mode) ? r.mode : 'off', port: Math.max(1024, Math.min(65535, Number(r.port) || DEFAULT_PORT)), token: r.token || '', secret: r.secret || '' };
}

function saveSettings() {
  const cfg = deps.store.loadConfig();
  cfg.remote = { mode: current.mode, port: current.port, token: current.token, secret: current.secret };
  deps.store.saveConfig(cfg);
}

function close() {
  const s = server; server = null;
  for (const wake of [...waiting]) wake();
  phones.clear();
  if (!s) return Promise.resolve();
  return new Promise(done => { s.close(() => done()); setTimeout(() => s.closeAllConnections(), 300); });
}

/** Stops everything, for example when the app closes. The choice of the user stays saved. */
async function stop() {
  await Promise.all([relay.stop().catch(() => {}), close()]);
  notifyStatus();
}

function listen(port, host) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(handleRequest);
    s.on('error', reject);
    s.on('clientError', (_e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
    s.listen(port, host, () => { s.removeListener('error', reject); s.on('error', () => {}); resolve(s); });
  });
}

async function start() {
  await close();
  lastError = null; newFeed(); authFailures.clear();
  const host = current.mode === 'home' ? '0.0.0.0' : '127.0.0.1';
  for (let i = 0; !server; i++) {
    try { server = await listen(current.port + i, host); }
    catch (e) { if (e.code !== 'EADDRINUSE' || i >= 8) throw new Error(e.code === 'EADDRINUSE' ? 'All ports for the phone are in use on this PC. Restart the PC and try again.' : e.message); }
  }
  current.port = server.address().port;
}

const goOnline = () => relay.start(current.port, { secret: current.secret, code: () => current.token });

async function init(options) {
  deps = options;
  relay = options.relay || relayMod;
  if (relay.init) relay.init(deps.store.dataDir(), () => notifyStatus());
  current = loadSettings();
  if (current.mode === 'off') return status();
  if (!current.token || !current.secret) { current.token = current.token || generateToken(); current.secret = current.secret || crypto.randomBytes(32).toString('base64url'); saveSettings(); }
  try {
    await start();
    if (current.mode === 'anywhere') await goOnline();
  } catch (e) { lastError = e.message; }
  return status();
}

/** 'home', 'anywhere' or 'off'. Turning on makes the code if there is none yet. */
async function setMode(mode) {
  if (!['home', 'anywhere', 'off'].includes(mode)) throw new Error('Unknown choice.');
  await relay.stop().catch(() => {});
  current = { ...loadSettings(), mode };
  if (!current.token) current.token = generateToken();
  if (!current.secret) current.secret = crypto.randomBytes(32).toString('base64url'); // keeps the address of this PC the same
  if (mode === 'off') { lastError = null; saveSettings(); await close(); notifyStatus(); return status(); }
  try {
    await start();
    saveSettings(); notifyStatus();
    if (mode === 'anywhere') await goOnline();
  } catch (e) {
    current.mode = 'off'; saveSettings(); await relay.stop().catch(() => {}); await close(); lastError = e.message; notifyStatus();
    throw e;
  }
  return status();
}

async function qrSvg(text) {
  if (!text) return '';
  const QRCode = require('qrcode');
  return QRCode.toString(String(text), {
    type: 'svg',
    margin: 2,
    width: 210,
    errorCorrectionLevel: 'M',
    color: { dark: '#141722', light: '#FFFFFF' }
  });
}

/** A new code. Every phone has to scan again. */
async function newCode() {
  current.token = generateToken();
  saveSettings();
  authFailures.clear(); phones.clear(); newFeed();
  if (relay.dropAll) relay.dropAll();
  for (const wake of [...waiting]) wake();
  notifyStatus();
  return status();
}

function status() {
  const port = server ? server.address().port : current.port, t = relay.status();
  const addresses = server && current.mode === 'home' ? listAddresses(port) : [];
  const url = !server ? '' : current.mode === 'anywhere' ? (t.state === 'running' ? t.url : '') : addresses.length ? addresses[0].url : '';
  const pc = current.mode === 'anywhere' ? `&pc=${t.room}` : '';
  const links = u => ({ web: `${u}/#pair=${encodeURIComponent(current.token)}${pc}`, app: `codidor-pair://?url=${encodeURIComponent(u)}&token=${encodeURIComponent(current.token)}${pc}` });
  for (const [id, at] of phones) if (Date.now() - at > 60000) phones.delete(id);
  return { mode: current.mode, running: !!server, url, links: url ? links(url) : null, addresses: addresses.map(a => ({ name: a.name, ip: a.ip, kind: a.kind, links: links(a.url) })), online: { state: t.state, error: t.error, message: t.message }, phones: phones.size, error: lastError };
}

module.exports = { init, stop, setMode, newCode, status, broadcast, qrSvg, listAddresses };
