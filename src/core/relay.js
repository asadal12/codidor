'use strict';
// "From anywhere": keeps a connection to Codidor's fixed address (folder relay/) and passes requests from phones on to
// the server in bridge.js. The PC calls out, so no port is opened. Messages are encrypted between phone and PC.
const crypto = require('crypto');
const http = require('http');
const { Channel, hello, isHello } = require('../../codidor-android/www/secure');

const RELAY_URL = process.env.CODIDOR_RELAY || 'https://codidor.aliarshadsadal.workers.dev';
const roomOf = secret => crypto.createHash('sha256').update(secret).digest('base64url').slice(0, 22);

let state = { state: 'stopped', url: '', room: '', error: '', message: '' };
let onChange = () => {};
let run = 0; // every start and stop gets a number, so an old connection can't change anything after a newer choice
let ws = null, timers = [], opts = null;
const phones = new Map(); // phone id -> { channel, proved, calls }

function setState(patch) { state = { ...state, ...patch }; try { onChange(status()); } catch (_) {} }
function status() { return { ...state }; }
function init(_dataDir, changed) { onChange = changed || (() => {}); }

function drop(id, code) {
  const p = phones.get(id); if (!p) return;
  phones.delete(id); clearTimeout(p.timer); if (p.channel) p.channel.close(); for (const c of p.calls.values()) c.destroy();
  if (code && ws && ws.readyState === 1) ws.send(JSON.stringify({ close: id, code }));
}

/** A new code: every phone has to scan again. */
function dropAll() { for (const id of [...phones.keys()]) drop(id, 4401); }

function fromPhone(id, bytes) {
  const p = phones.get(id); if (!p) return;
  if (p.channel) return p.channel.receive(bytes);
  if (!isHello(bytes)) return drop(id, 4400);
  const mine = hello(), to = Buffer.from(id), post = b => { if (ws && ws.readyState === 1 && phones.get(id) === p) ws.send(Buffer.concat([to, b])); };
  p.channel = new Channel({ isPc: true, code: opts.code(), room: state.room, phoneHello: bytes, pcHello: mine, post, onBad: () => drop(id, 4401), onMessage: (h, body) => { p.proved = true; answer(p, h, body); } });
  post(mine);
}

function answer(p, h, body) {
  if (h.stop) { const c = p.calls.get(h.id); if (c) c.destroy(); return; }
  const reply = (s, t, b) => { p.calls.delete(h.id); p.channel.send({ id: h.id, s, t }, b); };
  const no = (s, error) => reply(s, 'application/json', Buffer.from(JSON.stringify({ error })));
  if (typeof h.p !== 'string' || !/^\/api\/[\x21-\x7e]*$/.test(h.p) || !['GET', 'POST', 'PATCH', 'DELETE'].includes(h.m)) return no(400, 'Bad request.');
  if (p.calls.size >= 30) return no(429, 'Too many requests at once.');
  const req = http.request({ host: '127.0.0.1', port: opts.port, path: h.p, method: h.m, agent: false, headers: { Authorization: `Bearer ${opts.code()}`, 'Content-Type': 'application/json', 'Content-Length': body.length } }, res => {
    const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => reply(res.statusCode, res.headers['content-type'] || '', Buffer.concat(parts))); res.on('error', () => {});
  });
  p.calls.set(h.id, req); req.on('error', () => { if (p.calls.has(h.id)) no(502, 'Codidor did not answer.'); }); req.end(body);
}

function connect(mine, tries) {
  const sock = ws = new WebSocket(`${RELAY_URL.replace(/^http/, 'ws')}/pc/${state.room}`, ['codidor', opts.secret]); sock.binaryType = 'arraybuffer';
  let heard = Date.now(), open = false, over = false;
  const beat = setInterval(() => { if (Date.now() - heard > (open ? 60000 : 20000)) return end(); if (open) try { sock.send('ping'); } catch (_) {} }, 20000);
  const end = code => {
    if (over) return; over = true; clearInterval(beat); try { sock.close(); } catch (_) {}
    if (mine !== run || ws !== sock) return;
    ws = null; for (const id of [...phones.keys()]) drop(id);
    if (code === 4001) return setState({ state: 'error', error: 'Codidor is open somewhere else with the same settings. Close it there, then turn this on again.', message: '' });
    const n = open ? 0 : tries + 1;
    setState({ state: 'starting', error: n > 1 ? 'No connection to the internet, or the service is down. Codidor keeps trying.' : '', message: 'Connecting…' });
    timers.push(setTimeout(() => { if (mine === run) connect(mine, n); }, Math.min(30000, 1000 * 2 ** n) * (0.7 + Math.random() * 0.6)));
  };
  timers.push(beat);
  sock.onopen = () => { if (mine !== run) return end(); open = true; heard = Date.now(); setState({ state: 'running', url: RELAY_URL, error: '', message: '' }); };
  sock.onclose = e => end(e.code); sock.onerror = () => {};
  sock.onmessage = e => {
    heard = Date.now(); if (mine !== run || e.data === 'pong') return;
    if (typeof e.data !== 'string') { const b = new Uint8Array(e.data); return fromPhone(Buffer.from(b.subarray(0, 8)).toString(), b.slice(8)); }
    let m; try { m = JSON.parse(e.data); } catch (_) { return; }
    if (m.close) drop(m.close);
    // Whoever has no code gets ten seconds.
    if (m.open) { const p = { channel: null, proved: false, calls: new Map() }; p.timer = setTimeout(() => { if (!p.proved) drop(m.open, 4408); }, 10000); phones.set(m.open, p); }
  };
}

/** options: { secret, code } - secret keeps the address of this PC, code() is what the phone scanned. It reconnects by itself until stop(). */
async function start(port, { secret, code }) {
  await stop();
  const mine = ++run; opts = { port, secret, code };
  setState({ state: 'starting', room: roomOf(secret), error: '', message: 'Connecting…' });
  connect(mine, 0);
}

async function stop() {
  run++; for (const t of timers) clearTimeout(t); timers = [];
  for (const id of [...phones.keys()]) drop(id);
  const s = ws; ws = null; if (s) try { s.close(1000); } catch (_) {}
  setState({ state: 'stopped', url: '', room: '', error: '', message: '' });
}

module.exports = { init, start, stop, status, dropAll, roomOf };
