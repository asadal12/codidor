'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const update = require('../src/core/update');
const resume = require('../src/core/resume');
const models = require('../src/core/models');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-update-')); test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const body = Buffer.from('setup file'), sha = crypto.createHash('sha256').update(body).digest('hex'), base = 'https://github.com/asadal12/codidor/releases/';
const release = (v, more = {}) => ({ tag_name: `v${v}`, html_url: `${base}tag/v${v}`, assets: [{ name: `Codidor-Setup-${v}.exe`, size: body.length, digest: `sha256:${sha}`, browser_download_url: `${base}download/v${v}/Codidor-Setup-${v}.exe`, ...more }] });
const web = rel => async url => /api\.github/.test(url) ? { ok: true, json: async () => rel } : { ok: true, body: (async function* () { yield body.subarray(0, 4); yield body.subarray(4); })() };
const make = (rel, more = {}) => update.create({ version: '0.18.0', dir: path.join(dir, 'u'), platform: 'win32', arch: 'x64', fetch: web(rel), ...more });

test('versions are compared as numbers', () => { assert.ok(update.newer('0.18.10', '0.18.9')); assert.ok(update.newer('v1.0.0', '0.99.9')); assert.ok(!update.newer('0.18.0', '0.18.0')); assert.ok(!update.newer('x', '0.1.0')); });
test('a new version is downloaded, checked and started only on request', async () => {
  let ran = null; const u = make(release('0.18.1'), { run: (f, a) => { ran = [f, a]; return { on() {}, unref() {} }; } });
  assert.throws(() => u.install()); const s = await u.check(); assert.equal(s.state, 'ready'); assert.deepEqual(fs.readFileSync(s.file), body); assert.equal(ran, null);
  u.install(); assert.deepEqual(ran, [s.file, ['/S', '/RESTART']]);
});
test('a damaged file or one from elsewhere is never used', async () => {
  const u = make(release('0.18.2', { digest: `sha256:${'0'.repeat(64)}` })), s = await u.check(true); assert.equal(s.state, 'error'); assert.deepEqual(fs.readdirSync(path.join(dir, 'u')), []);
  assert.equal(update.assetFor(release('0.18.2', { browser_download_url: 'https://example.com/x.exe' }), 'win32', 'x64'), null);
});
test('switched off, same version, and other systems', async () => {
  assert.equal((await make(release('0.18.3'), { auto: () => false }).check()).state, 'available'); assert.equal((await make(release('0.18.0')).check()).state, 'latest');
  const mac = { ...release('0.18.3'), assets: [{ name: 'Codidor-0.18.3-mac-arm64.dmg', size: 1, digest: `sha256:${sha}`, browser_download_url: `${base}download/v0.18.3/Codidor-0.18.3-mac-arm64.dmg` }] };
  assert.equal((await make(mac, { platform: 'darwin', arch: 'arm64' }).check()).state, 'available');
});

test('waiting for usage: the AI that is back first, with a limit on tries', () => {
  const now = Date.now(), cfg = { autoSwitch: true, order: ['a', 'b'], providers: [{ id: 'a', enabled: true }, { id: 'b', enabled: true }] }, cooling = { a: now + 7200000, b: now + 3600000 }, args = { providerId: 'a', mode: 'edit', model: 'm' };
  const p = resume.plan({ cfg, args, cooling, now }); assert.equal(p.providerId, 'b'); assert.equal(p.at, cooling.b); assert.equal(p.model, undefined); assert.equal(p.mode, 'edit');
  assert.equal(resume.plan({ cfg: { ...cfg, autoSwitch: false }, args, cooling, now }).providerId, 'a'); assert.equal(resume.plan({ cfg: { ...cfg, autoContinue: false }, args, cooling, now }), null);
  assert.equal(resume.plan({ cfg, args, cooling: {}, now }), null); assert.equal(resume.plan({ cfg, args: { ...args, auto: 8 }, cooling, now }), null);
});
test('waiting chats start at their time, one per folder, and not after a long pause', async () => {
  const now = Date.now(), chats = {}, sent = [], events = []; let running = [];
  const chat = (id, folder, at, messages) => { chats[id] = { id, folder, messages, resume: { at, providerId: 'a', tries: 1, mode: 'edit' } }; };
  chat('one', null, now - 60000, [{ role: 'user' }, { role: 'assistant', error: true }]); chat('two', os.tmpdir(), now - 60000, [{ role: 'user' }, { role: 'assistant', stopped: true }]); chat('later', null, now + 60000, []); chat('old', null, now - 24 * 3600000, []);
  const w = resume.start({ store: { listSessions: () => Object.values(chats), getSession: id => chats[id], saveSession: s => s, loadConfig: () => ({}) }, engine: { isRunning: id => running.includes(id), runningIds: () => running, send: async a => { sent.push(a); } }, emit: (id, e) => events.push([id, e.type]), everyMs: 1e6 });
  chats.busy = { folder: os.tmpdir().toUpperCase() }; running = ['busy']; w.tick(now); assert.deepEqual(sent.map(s => s.sessionId), ['one']); assert.equal(sent[0].retry, true);
  running = []; w.tick(now); assert.equal(sent[1].sessionId, 'two'); assert.match(sent[1].content, /Continue/); assert.equal(chats.old.resume.missed, true); assert.deepEqual(events, [['old', 'waiting']]); assert.deepEqual([...w.waiting.keys()], ['later']); w.stop();
});
test('model strength', () => {
  assert.ok(models.weaker('claude-opus-5-6', 'claude-sonnet-5-6')); assert.ok(models.weaker('gpt-5.6-sol', 'gemini-3.5-flash')); assert.ok(models.weaker('claude-sonnet-5-6', 'gpt-6-luna'));
  assert.ok(!models.weaker('claude-haiku-5-5', 'claude-opus-5-6')); assert.ok(!models.weaker('claude-opus-5-6', 'something')); assert.ok(!models.weaker('gemini-3.5-pro', 'gpt-5.5')); assert.equal(models.strength('gemini-3.5-pro'), 3);
});
