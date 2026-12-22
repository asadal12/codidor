'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const store = require('../src/core/store');
const projects = require('../src/core/projects');
const agents = require('../src/core/agents');
const attachments = require('../src/core/attachments');
const search = require('../src/core/search');
const bridge = require('../src/core/bridge');
const relay = require('../src/core/relay');
const { Channel, hello } = require('../codidor-android/www/secure');

const off = { state: 'stopped', url: '', error: '', message: '' };
const noRelay = { init() {}, status: () => ({ ...off }), start: async () => {}, stop: async () => {} };
/** A server with its own data folder, one project and an AI that repeats what it hears. */
async function setup(t, { relay = noRelay, remote } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-phone-')), dir = n => { const d = path.join(tmp, n); fs.mkdirSync(d, { recursive: true }); return d; };
  const data = dir('data'), work = dir('workspace'), outside = dir('outside'), www = dir('www');
  fs.writeFileSync(path.join(work, 'hello.js'), 'console.log("hi");\n'); fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope'); fs.writeFileSync(path.join(www, 'index.html'), '<title>Phone page</title>'); fs.writeFileSync(path.join(dir('www-private'), 'x.txt'), 'nope');
  store.init(data); projects.init(data); agents.init(data); attachments.init && attachments.init(data); projects.save({ name: 'Demo', folder: work });
  if (remote) { const c = store.loadConfig(); c.remote = remote; store.saveConfig(c); }
  const engine = {
    activeCooldowns: () => ({}), clearCooldowns() {}, isRunning: () => false, cancel() {}, handoff: () => true, compact: async id => ({ session: store.getSession(id), cooldowns: {} }),
    send: async ({ sessionId, content }, emit) => { emit({ type: 'delta', text: 'Echo: ' + content }); const s = store.getSession(sessionId); s.messages.push({ id: store.newId(), role: 'user', content, at: 1 }); store.saveSession(s); emit({ type: 'done', session: s, cooldowns: {} }); return s; }
  };
  const st = await bridge.init({ store, relay, engine, attachments, agents, projects, search, accounts: { info: () => ({}), statusAll: async () => ({}) }, models: { list: async () => ({ models: [], efforts: [] }) }, usage: { get: async () => ({}) }, plugins: { commands: f => [{ name: String(f) }] }, emitAiEvent: (sessionId, ev) => bridge.broadcast('ai:event', { sessionId, ev }), version: 'test', webRoot: www });
  t.after(async () => { await bridge.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  return { st, work, outside };
}
const codeOf = st => decodeURIComponent((st.links || st.addresses[0].links).web.split('#pair=')[1].split('&')[0]);
const local = st => `http://127.0.0.1:${new URL((st.links || st.addresses[0].links).web).port}`;
const fakeRelay = () => { let s = { ...off }, to = 0; return { init() {}, status: () => ({ ...s }), start: async p => { to = p; s = { ...off, state: 'running', url: 'https://demo.example', room: 'R' }; }, stop: async () => { s = { ...off }; }, port: () => to }; };
const raw = (port, text) => new Promise(r => { let o = ''; const s = net.connect(port, '127.0.0.1', () => s.write(text)); s.on('data', d => { o += d; }); s.on('error', () => {}); s.on('close', () => r(o)); });

test('phone access is off until the user turns it on, also with settings from older versions', async t => {
  const { st } = await setup(t, { remote: { enabled: true, tunnel: true, port: 4789, host: '0.0.0.0', token: 'old' } });
  assert.deepEqual([st.mode, st.running, st.links], ['off', false, null]);
});

test('every request needs the code, and a new code locks the old one out', async t => {
  const tun = fakeRelay(); await setup(t, { relay: tun });
  const st = await bridge.setMode('anywhere'), base = `http://127.0.0.1:${tun.port()}`, code = codeOf(st), auth = { Authorization: `Bearer ${code}` };
  assert.ok(code.length >= 24); assert.equal(st.links.web, `https://demo.example/#pair=${code}&pc=R`); assert.match(st.links.app, /^codidor-pair:\/\/\?url=https%3A%2F%2Fdemo/);
  assert.deepEqual(await (await fetch(base + '/api/health')).json(), { ok: true, app: 'codidor', version: 'test' });
  for (const p of ['bootstrap', 'chats', 'events', 'usage', 'fs/list?dir=x']) { assert.equal((await fetch(`${base}/api/${p}`)).status, 401, p); assert.equal((await fetch(`${base}/api/${p}${p.includes('?') ? '&' : '?'}token=${code}`)).status, 401, p + ' with the code in the address'); }
  const boot = await (await fetch(base + '/api/bootstrap', { headers: auth })).json(); assert.equal(boot.projects.length, 1); assert.equal(boot.config.remote, undefined);
  const next = await bridge.newCode(); assert.notEqual(codeOf(next), code); assert.equal((await fetch(base + '/api/bootstrap', { headers: auth })).status, 401); assert.equal((await fetch(base + '/api/bootstrap', { headers: { Authorization: `Bearer ${codeOf(next)}` } })).status, 200);
  let limited = false; for (let i = 0; i < 25 && !limited; i++) limited = (await fetch(base + '/api/bootstrap', { headers: { Authorization: 'Bearer nope' } })).status === 429; assert.ok(limited);
  const done = await bridge.setMode('off'); assert.deepEqual([done.mode, done.running, done.links], ['off', false, null]); await assert.rejects(fetch(base + '/api/health'));
});

test('broken addresses from strangers neither stop the app nor open other files', async t => {
  const tun = fakeRelay(); await setup(t, { relay: tun }); await bridge.setMode('anywhere'); const port = tun.port(), get = (p, h = 'a') => raw(port, `GET ${p} HTTP/1.1\r\nHost: ${h}\r\nConnection: close\r\n\r\n`);
  for (const [p, h] of [['/%E0%A4%A'], ['/', 'a b['], ['//'], ['/api/%'], ['/%00'], ['http://['], ['/..%2fwww-private%2fx.txt'], ['/..%5cwww-private%5cx.txt'], ['/%2e%2e/outside/secret.txt']]) assert.doesNotMatch(await get(p, h), /nope/, p);
  await raw(port, 'nonsense\r\n\r\n'); assert.match(await get('/'), /200 OK[\s\S]*frame-ancestors 'none'[\s\S]*Phone page/);
});

test('answers reach the phone without an event stream', async t => {
  const tun = fakeRelay(), { work, outside } = await setup(t, { relay: tun }), st = await bridge.setMode('anywhere'), base = `http://127.0.0.1:${tun.port()}`, auth = { Authorization: `Bearer ${codeOf(st)}`, 'Content-Type': 'application/json' };
  const get = async p => (await fetch(base + p, { headers: auth })).json(), post = (p, body) => fetch(base + p, { method: 'POST', headers: auth, body: JSON.stringify(body) }), ask = (feed, since) => get(`/api/events?phone=p1&feed=${feed}&since=${since}`);
  const first = await ask('', ''); assert.equal(first.reset, true); assert.equal(bridge.status().phones, 1);
  const chat = await (await post('/api/chats', { folder: work, providerId: 'claude' })).json(), one = await ask(first.feed, first.seq); assert.equal(one.events[0].event, 'sessions:changed');
  const waits = ask(one.feed, one.seq); await new Promise(r => setTimeout(r, 100)); assert.equal((await post(`/api/chats/${chat.id}/send`, { content: 'hello' })).status, 202);
  const got = await waits; assert.equal(got.reset, undefined); assert.deepEqual(got.events.map(e => [e.event, e.data.ev.type]), [['ai:event', 'delta'], ['ai:event', 'done']]); assert.equal(got.events[0].data.ev.text, 'Echo: hello');
  // Away too long: load again instead of showing half an answer.
  for (let i = 0; i < 700; i++) bridge.broadcast('x', i); assert.equal((await ask(got.feed, got.seq)).reset, true);
  const now = await ask('', ''), hangs = ask(now.feed, now.seq); await new Promise(r => setTimeout(r, 100)); await bridge.newCode(); assert.match((await hangs).error, /Invalid/, 'an old code hears nothing more');
  auth.Authorization = `Bearer ${codeOf(bridge.status())}`;
  assert.match((await get(`/api/fs/read?file=${encodeURIComponent(path.join(work, 'hello.js'))}`)).content, /console/); assert.equal((await fetch(`${base}/api/fs/read?file=${encodeURIComponent(path.join(outside, 'secret.txt'))}`, { headers: auth })).status, 403); assert.equal((await post('/api/chats', { folder: outside })).status, 403);
  assert.equal((await get(`/api/commands?folder=${encodeURIComponent(outside)}`))[0].name, 'null');
});

test('at home the choice survives a restart, and a used port is no problem', async t => {
  const blocker = net.createServer(); await new Promise(r => blocker.listen(0, '0.0.0.0', r)); t.after(() => blocker.close()); const used = blocker.address().port;
  await setup(t, { remote: { mode: 'off', port: used, token: '' } });
  const st = await bridge.setMode('home'); assert.equal(st.running, true); assert.ok(store.loadConfig().remote.port > used); assert.equal(store.loadConfig().remote.mode, 'home');
  if (st.addresses.length) { assert.equal((await fetch(local(st) + '/api/health')).status, 200); assert.match(await bridge.qrSvg(st.links.web), /<svg/); }
  await bridge.stop(); assert.equal(store.loadConfig().remote.mode, 'home');
});

test('when the connection fails, it is off again and says why', async t => {
  await setup(t, { relay: { ...noRelay, start: async () => { throw new Error('No internet connection.'); } } });
  await assert.rejects(bridge.setMode('anywhere'), /No internet/); const st = bridge.status(); assert.deepEqual([st.mode, st.running, st.error], ['off', false, 'No internet connection.']);
});

test('messages over the relay are encrypted, and copies or strangers are refused', async () => {
  const pair = code => { const phoneHello = hello(), pcHello = hello(), wire = [], got = [], bad = [], common = { room: 'r', phoneHello, pcHello }; const phone = new Channel({ ...common, isPc: false, code, post: b => wire.push(b), onMessage() {}, onBad() {} }), pc = new Channel({ ...common, isPc: true, code: 'right', post() {}, onMessage: (h, b) => got.push([h, b]), onBad: () => bad.push(1) }); return { phone, pc, wire, got, bad }; };
  const a = pair('right'), big = new Uint8Array(500000).fill(7); await a.phone.send({ p: '/api/secret' }); await a.phone.send({ n: 2 }, big);
  assert.equal(a.wire.length, 4); assert.ok(!Buffer.concat(a.wire).includes('secret')); for (const b of a.wire) a.pc.receive(b); await a.pc.incoming;
  assert.deepEqual(a.got.map(x => [x[0], x[1].length]), [[{ p: '/api/secret' }, 0], [{ n: 2 }, 500000]]);
  a.pc.receive(a.wire[0]); await a.pc.incoming; assert.equal(a.bad.length, 1, 'the same message again');
  const b = pair('wrong'); await b.phone.send({ p: 'x' }); b.pc.receive(b.wire[0]); await b.pc.incoming; assert.deepEqual([b.got.length, b.bad.length], [0, 1]);
  assert.match(relay.roomOf('x'), /^[A-Za-z0-9_-]{22}$/);
});
