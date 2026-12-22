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
const roundtable = require('../src/core/roundtable');
let calls = [], say = {};
const kindOf = c => /^You summarize/.test(c.system) ? 'write' : /Decide on each one/.test(c.transcript) ? 'decide' : /^You help several/.test(c.system) ? 'check' : 'answer';
require.cache[providerPath].exports = { ...actual, runProvider: async (p, ctx, opts) => {
  const kind = kindOf(ctx); calls.push({ p: p.id, kind, text: ctx.transcript, ctx, opts });
  const r = say[kind] ? await say[kind](p, ctx, opts) : 'Ok'; return typeof r === 'string' ? { text: r, model: 'm' } : r;
} };
const engine = require('../src/core/engine');
const roots = []; test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
const DRAFT = '## Task\nBuild a shop.\n## User decisions\nRefunds for 30 days.\n\n## Why\nI kept the rules and left out **side questions**.';
function setup(opts = {}, ids = ['a', 'b', 'c']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-table-')); roots.push(root); store.init(root); usage.init(root); engine.clearCooldowns(); usage.liveFor = async () => null;
  const names = { a: 'Alpha', b: 'Beta', c: 'Gamma', d: 'Delta' };
  store.saveConfig({ ...require('../src/core/defaults').defaultConfig(), providers: ids.map(id => ({ id, name: names[id], type: 'openai', model: 'm', enabled: true, maxContextChars: 200000 })), order: ids, defaultProvider: 'a', ...opts });
  calls = []; say = { write: () => DRAFT, check: () => 'VERDICT: AGREE\nREASON: All rules are there.' };
  const s = store.createSession(null, 'a'); s.messages.push({ id: store.newId(), role: 'user', content: 'Refunds only for 14 days.' });
  for (let i = 0; i < 20; i++) s.messages.push({ id: store.newId(), role: 'assistant', content: `Answer ${i} ` + 'x'.repeat(2000), providerId: 'a', providerName: 'Alpha', activity: [{ tool: 'Edit', detail: `file${i}.js` }] }, { id: store.newId(), role: 'user', content: 'Question ' + i });
  s.messages.pop(); store.saveSession(s); return s;
}
const go = (s, more = {}, emit = () => {}) => engine.send({ sessionId: s.id, providerId: 'b', content: 'Go on', mode: 'ask', ...more }, emit);
const count = k => calls.filter(c => c.kind === k).length;

test('one AI writes, the others check once, and everyone gives a reason', async () => {
  const s = setup(), seen = []; const out = await go(s, {}, e => e.type === 'table' && seen.push(e.table)), h = out.handoff;
  assert.deepEqual([count('write'), count('check'), count('decide'), count('answer')], [1, 2, 0, 1]); assert.deepEqual(calls.filter(c => c.kind === 'check').map(c => c.p), ['b', 'c']);
  assert.deepEqual(h.table.members.map(m => [m.name, m.role, m.state]), [['Alpha', 'writer', 'done'], ['Beta', 'checker', 'agree'], ['Gamma', 'checker', 'agree']]);
  assert.equal(h.table.why, 'I kept the rules and left out side questions.'); assert.equal(h.table.members[1].reason, 'All rules are there.'); assert.ok(h.table.tokens > 0);
  assert.deepEqual([...new Set(seen.map(t => t.phase))], ['draft', 'check', 'done']);
  const last = calls.at(-1).text; assert.match(last, /Refunds for 30 days/); assert.doesNotMatch(last, /left out|## Why/, 'the reason is for the user and not paid for again');
});
test('a wrong summary is corrected before the next AI gets it, and rejected changes stay out', async () => {
  const s = setup();
  say.check = p => p.id === 'b' ? 'VERDICT: CHANGE\nREASON: A rule is outdated.\nCHANGE: Refunds are allowed for 14 days, not 30. | The user changed it.' : '**VERDICT:** CHANGE\n**REASON:** Style.\n- CHANGE: Use a friendlier tone. | Nicer.';
  say.decide = () => '1 ACCEPT: The user said 14 days.\n2. REJECT - Not a fact.';
  const h = (await go(s)).handoff; assert.equal(count('decide'), 1); assert.equal(calls.find(c => c.kind === 'decide').p, 'a');
  assert.deepEqual(h.table.changes.map(c => [c.by, c.accepted, c.reason]), [['Beta', true, 'The user said 14 days.'], ['Gamma', false, 'Not a fact.']]); assert.equal(h.table.changes[0].why, 'The user changed it.');
  assert.match(calls.at(-1).text, /Corrections agreed on by the AIs\nThese count more than the text above\.\n- Refunds are allowed for 14 days, not 30\./); assert.doesNotMatch(calls.at(-1).text, /friendlier/);
});
test('the checking AIs get the user\'s words and the facts, not the whole chat', async () => {
  const s = setup(); await go(s); const c = calls.find(x => x.kind === 'check');
  assert.match(c.text, /Refunds only for 14 days\./); assert.match(c.text, /Question 18/); assert.match(c.text, /file3\.js/); assert.match(c.text, /Refunds for 30 days/); assert.doesNotMatch(c.text, /Answer 5 /);
  assert.ok(c.text.length < 9000, String(c.text.length)); assert.ok(calls.find(x => x.kind === 'write').text.length > 3 * c.text.length); assert.equal(c.opts.mode, 'ask'); assert.match(c.opts.cwd, /table-b$/);
});
test('no round table for a short chat, when it is off, or without a second AI', async () => {
  let s = setup(); s.messages = s.messages.slice(0, 3); store.saveSession(s); await go(s); assert.deepEqual(calls.map(c => c.kind), ['answer']);
  s = setup({ roundTable: false }); let h = (await go(s)).handoff; assert.deepEqual(calls.map(c => c.kind), ['write', 'answer']); assert.equal(h.table, undefined); assert.doesNotMatch(calls[0].text, /## Why/);
  s = setup({}, ['a']); h = (await go(s, { providerId: 'a' })).handoff; assert.deepEqual(calls.map(c => c.kind), ['write', 'answer']);
  s = setup(); await go(s, { contextMode: 'full' }); assert.deepEqual(calls.map(c => c.kind), ['answer']);
});
test('at most two AIs check, and one without usage is not asked', async () => {
  let s = setup({}, ['a', 'b', 'c', 'd']); await go(s, { providerId: 'd' }); assert.deepEqual(calls.filter(c => c.kind === 'check').map(c => c.p), ['d', 'b']);
  s = setup(); say.answer = p => { if (p.id === 'c') throw new actual.ProviderError('limit', 'Usage limit reached'); return 'Ok'; };
  s.messages = s.messages.slice(0, 2); store.saveSession(s); await go(s, { providerId: 'c' }); assert.ok(engine.activeCooldowns().c);
  const long = setup(); engine.clearCooldowns(); say.answer = p => { if (p.id === 'c') throw new actual.ProviderError('limit', 'Usage limit reached'); return 'Ok'; }; long.messages = long.messages.slice(0, 2); store.saveSession(long); await go(long, { providerId: 'c' });
  const again = store.getSession(long.id); for (let i = 0; i < 15; i++) again.messages.push({ id: store.newId(), role: 'user', content: 'Q' }, { id: store.newId(), role: 'assistant', content: 'y'.repeat(2500), providerId: 'a' }); store.saveSession(again); calls = []; await go(again);
  assert.deepEqual(calls.filter(c => c.kind === 'check').map(c => c.p), ['b']);
});
test('an AI that fails, talks nonsense or is slow never stops the handoff', async () => {
  const s = setup(); say.check = p => { if (p.id === 'b') throw new actual.ProviderError('missing', 'Not installed'); return 'Looks great to me!'; };
  const out = await go(s); assert.deepEqual(out.handoff.table.members.slice(1).map(m => [m.state, m.reason]), [['absent', 'Is not connected.'], ['absent', 'Gave no clear answer.']]); assert.equal(out.messages.at(-1).content, 'Ok'); assert.ok(out.handoff.generated);
});
test('without a vote of the writer, corrections are kept', async () => {
  const s = setup(); say.check = () => 'VERDICT: CHANGE\nREASON: Missing.\nCHANGE: Keep it accessible. | The user asked for it.'; say.decide = () => { throw new Error('gone'); };
  const h = (await go(s)).handoff; assert.equal(h.table.changes.length, 1, 'the same change from two AIs counts once'); assert.ok(h.table.changes[0].accepted); assert.match(h.table.changes[0].reason, /Alpha didn't vote/); assert.match(h.text, /Keep it accessible/);
});
test('Skip uses the summary right away, Stop stops everything', async () => {
  const hang = (p, c, o) => new Promise((_, no) => { const end = () => no(new actual.ProviderError('cancelled', 'Stopped')); if (o.signal.aborted) end(); o.signal.addEventListener('abort', end); });
  let s = setup(); say.check = hang; let once = false; const first = s.id; let out = await go(s, {}, e => { if (e.type === 'table' && e.table.phase === 'check' && !once) { once = true; setImmediate(() => engine.skipTable(first)); } });
  assert.equal(out.messages.at(-1).content, 'Ok'); assert.deepEqual(out.handoff.table.members.slice(1).map(m => m.reason), ['Skipped.', 'Skipped.']); assert.equal(engine.skipTable(s.id), false);
  s = setup(); once = false; say.check = hang; out = await go(s, {}, e => { if (e.type === 'table' && e.table.phase === 'check' && !once) { once = true; setImmediate(() => engine.cancel(s.id)); } });
  assert.equal(count('answer'), 0); assert.equal(out.messages.at(-1).content, 'Stopped.'); assert.equal(engine.isRunning(s.id), false);
});
test('a writer that is nearly out of usage writes, but is not asked to vote', async () => {
  const s = setup(); s.messages = s.messages.slice(0, 3); store.saveSession(s); say.check = () => 'VERDICT: CHANGE\nREASON: Missing.\nCHANGE: Use euros. | Asked for.';
  say.answer = (p, c, o) => p.id !== 'a' ? 'Ok' : new Promise((_, no) => { o.signal.addEventListener('abort', () => no(new actual.ProviderError('cancelled', 'Stopped'))); o.onDelta('z'.repeat(30000)); o.onActivity({ tool: '_quota', report: { windows: [{ usedPercent: 99, label: 'Plan' }] } }); });
  const h = (await go(s, { providerId: 'a' })).handoff; assert.equal(count('decide'), 0); assert.ok(h.table.changes[0].accepted);
});
test('a refusal instead of a summary skips the round table', async () => {
  const s = setup(); say.write = () => 'I cannot do that.'; const h = (await go(s)).handoff; assert.equal(count('check'), 0); assert.equal(h.generated, false); assert.equal(h.table, undefined);
});
test('answers are read in different spellings', () => {
  assert.deepEqual(roundtable.parseCheck('Verdict: agree\nReason: Fine.'), { reason: 'Fine.', changes: [] }); assert.equal(roundtable.parseCheck('I agree'), null);
  assert.equal(roundtable.parseCheck('VERDICT: CHANGE\nREASON: x\nCHANGE: none').changes.length, 0); assert.equal(roundtable.parseCheck('VERDICT: CHANGE\nREASON: x\n' + 'CHANGE: a\nCHANGE: b\n'.repeat(5)).changes.length, 5);
  assert.deepEqual([...roundtable.parseDecision('**1. ACCEPTED**: yes\n7 ACCEPT: no such number', 2)], [[0, { accepted: true, reason: 'yes' }]]);
  assert.deepEqual(roundtable.split('## Task\nWhy not\n\n**Why:**\nShort.'), { text: '## Task\nWhy not', why: 'Short.' }); assert.equal(roundtable.split('## Task\nOnly').why, '');
});
