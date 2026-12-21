'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/core/store');
const usage = require('../src/core/usage');
const providerPath = require.resolve('../src/core/providers');
const actual = require(providerPath);
let act, calls = [];
require.cache[providerPath].exports = { ...actual, runProvider: async (p, ctx, opts) => {
  if (/^You summarize/.test(ctx.system)) return { text: 'Summary' };
  calls.push({ p: p.id, text: ctx.transcript }); return act(p, ctx, opts);
} };
const engine = require('../src/core/engine');
const changes = require('../src/core/changes');
const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function setup(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-changes-')); roots.push(root);
  const data = path.join(root, 'data'), dir = path.join(root, 'project'); fs.mkdirSync(dir);
  store.init(data); usage.init(data); engine.clearCooldowns(); usage.liveFor = async () => null; calls = [];
  const ai = (id, name) => ({ id, name, type: 'openai', model: 'm', enabled: true, maxContextChars: 200000 });
  store.saveConfig({ ...require('../src/core/defaults').defaultConfig(), providers: [ai('a', 'Alpha'), ai('b', 'Beta')], order: ['a', 'b'], defaultProvider: 'a' });
  const put = (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  for (const [f, t] of Object.entries(files)) put(f, t);
  const read = rel => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch (_) { return null; } };
  const session = store.createSession(dir, 'a');
  const send = (more = {}) => engine.send({ sessionId: session.id, providerId: 'a', content: 'Do it', mode: 'edit', ...more }, () => {});
  return { root, data, dir, put, read, session, send, rm: rel => fs.unlinkSync(path.join(dir, rel)) };
}
const setOf = s => s.messages.at(-1).changes;
const brief = set => set.files.map(f => `${f.path} ${f.kind} +${f.add} -${f.del}`);

test('new, changed and deleted files are found and can be undone and put back exactly', async () => {
  const bin = Buffer.from([0, 1, 2, 255]);
  const s = setup({ 'a.js': 'one\r\ntwo\r\nthree\r\n', 'old.txt': 'bye\n', 'same.txt': 'same\n', 'pic.bin': bin });
  act = async () => { s.put('a.js', 'one\r\n2\r\nthree\r\nfour\r\n'); s.rm('old.txt'); s.put('src/deep/new.js', 'x\ny\n'); s.put('pic.bin', Buffer.from([0, 9])); return { text: 'Done' }; };
  const out = await s.send(), set = setOf(out);
  assert.deepEqual(brief(set), ['a.js modified +2 -1', 'old.txt deleted +0 -1', 'pic.bin modified +0 -0', 'src/deep/new.js added +2 -0']);
  let r = await engine.undo(s.session.id, set.id);
  assert.equal(r.done.length, 4); assert.equal(s.read('a.js'), 'one\r\ntwo\r\nthree\r\n'); assert.equal(s.read('old.txt'), 'bye\n');
  assert.deepEqual(fs.readFileSync(path.join(s.dir, 'pic.bin')), bin); assert.ok(!fs.existsSync(path.join(s.dir, 'src')), 'folders the AI made are gone too');
  assert.ok(setOf(store.getSession(s.session.id)).files.every(f => f.undone));
  r = await engine.undo(s.session.id, set.id, { redo: true });
  assert.equal(r.done.length, 4); assert.equal(s.read('a.js'), 'one\r\n2\r\nthree\r\nfour\r\n'); assert.equal(s.read('old.txt'), null); assert.equal(s.read('src/deep/new.js'), 'x\ny\n');
});
test('nothing is recorded in Ask mode or when no file changed', async () => {
  const s = setup({ 'a.js': '1' }); act = async () => ({ text: 'Hi' });
  assert.equal(setOf(await s.send()), undefined);
  act = async () => { s.put('a.js', '2'); return { text: 'Hi' }; }; assert.equal(setOf(await s.send({ mode: 'ask' })), undefined);
});
test('later changes are never overwritten without asking, and forcing can be reversed', async () => {
  const s = setup({ 'a.js': '1\n', 'b.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); s.put('b.js', '2\n'); return { text: 'Done' }; };
  const set = setOf(await s.send()); s.put('a.js', 'mine\n');
  let r = await engine.undo(s.session.id, set.id); assert.deepEqual(r.conflicts, [{ path: 'a.js', why: 'later' }]); assert.equal(s.read('b.js'), '2\n', 'nothing happens before the user decided');
  r = await engine.undo(s.session.id, set.id, { onConflict: 'skip' }); assert.deepEqual(r.done, ['b.js']); assert.equal(s.read('a.js'), 'mine\n');
  r = await engine.undo(s.session.id, set.id, { onConflict: 'force' }); assert.equal(s.read('a.js'), '1\n');
  r = await engine.undo(s.session.id, set.id, { redo: true, paths: ['a.js'] }); assert.equal(s.read('a.js'), 'mine\n'); assert.equal(s.read('b.js'), '1\n');
});
test('a file the user saved while the AI worked is not undone silently', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { const f = path.join(s.dir, 'a.js'); changes.userTouched(f); s.put('a.js', 'both\n'); return { text: 'Done' }; };
  const set = setOf(await s.send()); assert.deepEqual((await engine.undo(s.session.id, set.id)).conflicts, [{ path: 'a.js', why: 'user' }]); assert.equal(s.read('a.js'), 'both\n');
});
test('after a switch, each AI has its own changes', async () => {
  const s = setup({ 'a.js': '1\n' });
  act = async (p, ctx, o) => { if (p.id === 'a') { s.put('a.js', 'alpha\n'); o.onDelta('Half'); throw new actual.ProviderError('limit', 'Usage limit reached'); } s.put('b.js', 'beta\n'); return { text: 'Done' }; };
  const with_ = (await s.send()).messages.filter(m => m.changes);
  assert.deepEqual(with_.map(m => [m.providerName, brief(m.changes)]), [['Alpha', ['a.js modified +1 -1']], ['Beta', ['b.js added +1 -0']]]);
});
test('changes of an AI that failed without a word, or was stopped, are kept', async () => {
  const s = setup({ 'a.js': '1\n' });
  act = async p => { if (p.id === 'a') { s.put('a.js', 'silent\n'); throw new actual.ProviderError('limit', 'Usage limit reached'); } return { text: 'Done' }; };
  const n = (await s.send()).messages.find(m => m.changes); assert.equal(n.role, 'notice'); assert.match(n.content, /Alpha changed these files/);
  act = async (p, ctx, o) => { s.put('a.js', 'stopped\n'); o.onDelta('Working'); setImmediate(() => engine.cancel(s.session.id)); await new Promise(r => o.signal.addEventListener('abort', r)); throw new actual.ProviderError('cancelled', 'Stopped.'); };
  engine.clearCooldowns(); const last = (await s.send()).messages.at(-1); assert.ok(last.stopped); assert.deepEqual(brief(last.changes), ['a.js modified +1 -1']);
});
test('asking again keeps the changes of the replaced answer', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); return { text: 'First' }; }; const id = setOf(await s.send()).id;
  act = async () => ({ text: 'Second' }); const out = await s.send({ retry: true });
  assert.equal(out.messages.filter(m => m.content === 'First').length, 0); assert.ok(out.messages.some(m => m.role === 'notice' && m.changes.id === id));
  assert.equal((await engine.undo(s.session.id, id)).done.length, 1); assert.equal(s.read('a.js'), '1\n');
});
test('the next AI is told what was undone, once, and not if it was put back', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); return { text: 'Done' }; }; const id = setOf(await s.send()).id;
  act = async () => ({ text: 'Ok' });
  await engine.undo(s.session.id, id); await engine.undo(s.session.id, id, { redo: true }); await s.send({ providerId: 'b' }); assert.doesNotMatch(calls.at(-1).text, /undid/);
  await engine.undo(s.session.id, id);
  for (const contextMode of ['full', 'compact']) { const out = await s.send({ providerId: 'b', contextMode, content: 'Go on ' + contextMode }); assert.match(contextMode === 'full' ? calls.at(-1).text : require('../src/core/handoff').source(out), /undid earlier file changes[\s\S]*a\.js/); }
  assert.equal(store.getSession(s.session.id).messages.filter(m => m.note).length, 1);
});
test('undo waits until no AI is working in the folder', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); return { text: 'Done' }; }; const id = setOf(await s.send()).id;
  let go; act = () => new Promise(r => { go = () => r({ text: 'Done' }); }); const other = store.createSession(s.dir, 'a');
  const run = engine.send({ sessionId: other.id, providerId: 'a', content: 'x', mode: 'edit' }, () => {}); while (!go) await new Promise(r => setTimeout(r, 5));
  await assert.rejects(engine.undo(s.session.id, id), /still working/); go(); await run; assert.equal((await engine.undo(s.session.id, id)).done.length, 1);
});
test('generated folders are left out, but real files in them are not', async () => {
  const work = s => async () => { for (const f of ['node_modules/x/i.js', 'dist/o.js', 'build/icon.txt', 'src/bin/run.js']) s.put(f, 'x\n'); return { text: 'Done' }; };
  let s = setup({ '.gitignore': 'node_modules/\n/dist/\n' }); act = work(s); assert.deepEqual(setOf(await s.send()).files.map(f => f.path), ['build/icon.txt', 'src/bin/run.js']);
  s = setup({ 'a.js': '' }); act = work(s); assert.equal(setOf(await s.send()), undefined);
});
test('files outside the project can never be written, even with a changed chat file', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); return { text: 'Done' }; }; await s.send();
  for (const bad of ['../evil.js', path.join(s.root, 'evil.js')]) {
    const c = store.getSession(s.session.id), set = setOf(c); set.files[0] = { ...set.files[0], path: bad, before: set.files[0].before, after: null, undone: undefined }; store.saveSession(c);
    const r = await engine.undo(s.session.id, set.id, { onConflict: 'force' }); assert.equal(r.done.length, 0); assert.match(r.failed[0].error, /outside the project/); assert.ok(!fs.existsSync(path.join(s.root, 'evil.js')));
  }
});
test('large files and too large folders are handled without losing the answer', async () => {
  const s = setup({ 'a.js': '1\n' }), old = { ...changes.LIMIT }, info = [];
  try {
    changes.LIMIT.file = 100; act = async () => { s.put('big.txt', 'x'.repeat(500)); return { text: 'Done' }; };
    const set = setOf(await s.send()); assert.equal(set.files[0].big, true); assert.equal((await engine.undo(s.session.id, set.id)).done.length, 0); assert.ok(s.read('big.txt'));
    changes.LIMIT.files = 1; const out = await engine.send({ sessionId: s.session.id, providerId: 'a', content: 'x', mode: 'edit' }, e => info.push(e.text)); assert.equal(out.messages.at(-1).content, 'Done'); assert.ok(info.some(t => /undo isn't available/.test(t)));
  } finally { Object.assign(changes.LIMIT, old); }
});
test('cleaning up keeps what a chat still needs and removes the rest', async () => {
  const s = setup({ 'a.js': '1\n' }); act = async () => { s.put('a.js', '2\n'); return { text: 'Done' }; }; const id = setOf(await s.send()).id, dir = path.join(s.data, 'changes');
  await changes.clean(); assert.equal(fs.readdirSync(dir).length, 2); assert.equal((await engine.undo(s.session.id, id)).done.length, 1);
  store.deleteSession(s.session.id); await changes.clean(); assert.deepEqual(fs.readdirSync(dir), []);
});
test('line counts match the shortest edit', () => {
  const c = changes.lineCounts; assert.deepEqual(c('a\nb\nc\n', 'a\nc\nd\n'), { add: 1, del: 1 }); assert.deepEqual(c('', 'a\nb'), { add: 2, del: 0 }); assert.deepEqual(c('a\r\nb\r\n', 'a\nb\n'), { add: 0, del: 0 });
  // Compared with a simple, slow and obviously correct way.
  const slow = (a, b) => { const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0)); for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]); return { add: b.length - t[0][0], del: a.length - t[0][0] }; };
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let i = 0; i < 400; i++) { const l = () => Array.from({ length: rnd(14) }, () => 'xyzw'[rnd(4)]), a = l(), b = l(); assert.deepEqual(c(a.join('\n'), b.join('\n')), slow(a, b), `${a} | ${b}`); }
  const big = n => Array.from({ length: 6000 }, (_, i) => `${n}${i}`).join('\n'); assert.deepEqual(c(big('a'), big('b')), { add: 6000, del: 6000 });
});
