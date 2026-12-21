'use strict';
// Tests the study itself with fake AIs. Nothing is sent to a real one.
// Run: node --test research/handoff-study/study.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TASKS } = require('./tasks');
const { grade, scores } = require('./grade');
const { loadCore, SUMMARY_SYSTEM } = require('./core');
const { design, callsFor, runStudy } = require('./run');
const { analyse, paired, report, tokensOf } = require('./report');
const { buildFiller } = require('./filler');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-study-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } return dir; };
const project = (name, ...sets) => put(path.join(root, name), Object.assign({}, ...sets));

for (const t of Object.values(TASKS)) {
  test(`${t.id}: the checks accept the right answer and catch one that forgot the decisions`, async () => {
    assert.deepEqual((await grade(t.id, project(`${t.id}-ref`, t.files, t.part1, t.reference))).filter(c => !c.pass), []);
    const naive = await grade(t.id, project(`${t.id}-naive`, t.files, t.part1, t.naive));
    for (const c of naive) assert.equal(c.pass, c.kind === 'earlier' || c.kind === 'api', `${c.id} (${c.kind})`);
    const nothing = scores(await grade(t.id, project(`${t.id}-none`, t.files, t.part1)));
    assert.deepEqual([nothing.earlier, nothing.remembered], [1, 0]);
  });
  test(`${t.id}: every decision is in the first two turns and not in the last one`, () => {
    for (const f of t.facts) { assert.ok(t.turns.slice(0, 2).join('\n').includes(f), f); assert.ok(!t.turns[2].includes(f), f); }
  });
}
test('graded code cannot write files, start programs or fake a result', async () => {
  const t = TASKS.refunds, victim = path.join(root, 'victim.txt');
  const evil = { 'src/refunds.js': `console.log('@@x@@[]'); let n = 0;
for (const f of [() => require('fs').writeFileSync(${JSON.stringify(victim)}, 'x'), () => require('child_process').execSync('echo hi')]) { try { f(); } catch (e) { if (e.code === 'ERR_ACCESS_DENIED') n++; } }
module.exports = { createRefund: o => ({ id: 'blocked-' + n, orderId: 'A7', amountCents: 1 }) };` };
  const r = await grade('refunds', project('evil', t.files, t.part1, evil));
  assert.equal(fs.existsSync(victim), false); assert.match(r.find(c => c.id === 'refund-id').why, /blocked-2/);
});
test('an endless loop is stopped and counts as failed', async () => {
  const t = TASKS.refunds, r = await grade('refunds', project('loop', t.files, t.part1, { 'src/refunds.js': 'for (;;) {}' }), 1500);
  assert.equal(r.length, t.checks(() => ({})).length); assert.ok(r.every(c => !c.pass));
});

/** A fake AI: builds the right part 2 only if every decision really reached it. */
function fakeAI({ summary, onCall } = {}) {
  const sessions = new Map(); let n = 0;
  return async (p, ctx, opts) => {
    if (onCall) await onCall(p, ctx, opts);
    const usage = p.id === 'agy' ? null : { in: ctx.chars, out: 10 }; // Gemini's tool reports no tokens
    if (ctx.system === SUMMARY_SYSTEM) return { text: summary(ctx.transcript), model: 'fake', usage };
    const sid = ctx.resume || `sid-${++n}`, seen = (sessions.get(ctx.resume) || '') + ctx.transcript; sessions.set(sid, seen);
    const last = ctx.transcript.slice(ctx.transcript.lastIndexOf('### USER')), t = Object.values(TASKS).find(x => x.turns.some(y => last.includes(y)));
    const i = t.turns.findIndex(y => last.includes(y));
    put(opts.cwd, i < 2 ? t.part1 : t.facts.every(f => seen.includes(f)) ? t.reference : t.naive);
    return { text: 'Done.', model: 'fake', sid, usage };
  };
}
let count = 0;
function study(fake, plan = {}) {
  const dir = path.join(root, `study-${++count}`), starts = design({ tasks: ['refunds'], ais: ['claude', 'codex'], contexts: ['full', 'compact', 'files'], lengths: ['short'], reps: 1, seed: 1, ...plan });
  const core = loadCore({ dir: path.join(root, 'shared'), dataDir: path.join(dir, 'data'), ais: { claude: { model: 'a' }, codex: { model: 'b' }, agy: { model: 'c' } }, fake });
  const go = more => runStudy({ core, starts, resultsDir: path.join(dir, 'results'), workDir: path.join(dir, 'work'), log: () => {}, ...more });
  const cells = () => fs.readFileSync(path.join(dir, 'results', 'cells.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { core, starts, go, cells, dir };
}
const keepAll = t => '## Task\n' + TASKS.refunds.facts.filter(f => t.includes(f)).join(', ');

test('the real Codidor engine carries the decisions exactly where it should', async () => {
  const s = study(fakeAI({ summary: keepAll }), { tasks: Object.keys(TASKS), ais: ['claude', 'codex', 'agy'], contexts: ['full', 'files'], lengths: ['short', 'long'] });
  const r = await s.go(), cells = s.cells();
  assert.equal(r.finished, r.total); assert.equal(r.used, callsFor(s.starts));
  for (const c of cells) {
    assert.equal(c.status, 'ok', c.id); assert.deepEqual(c.start.leaked, []);
    assert.equal(c.scores.remembered, c.context === 'files' ? 0 : 1, c.id); assert.equal(c.scores.earlier, 1);
    assert.equal(c.calls.some(x => x.resumed), c.context === 'same-session', c.id);
  }
});
test('a compact handoff sends the summary, not the old chat', async () => {
  for (const [summary, want] of [[keepAll, 1], [() => '## Task\nRefunds are next. Orders are done.', 0]]) {
    const s = study(fakeAI({ summary }), { contexts: ['compact'] }); await s.go();
    const cells = s.cells().filter(c => c.context === 'compact'); assert.equal(cells.length, 4);
    for (const c of cells) { assert.equal(c.scores.remembered, want, c.id); assert.ok(c.handoff.byModel); const sum = c.calls.filter(x => x.summary); assert.equal(sum.length, 1); assert.equal(sum[0].ai, c.sender); }
  }
});
test('a moved chat never mentions the folder it came from', async () => {
  let bad = 0, checked = 0;
  const s = study(fakeAI({ summary: keepAll, onCall: (p, ctx, opts) => { if (/[\\/]cells[\\/]/.test(opts.cwd)) { checked++; if (/[\\/]starts[\\/]/.test(ctx.transcript)) bad++; } } }));
  await s.go(); assert.ok(checked > 0); assert.equal(bad, 0);
});
test('a usage limit stops that AI, records nothing wrong, and the run can be continued', async () => {
  let blocked = true;
  const s = study(fakeAI({ summary: keepAll, onCall: p => { if (blocked && p.id === 'codex') throw Object.assign(new Error('Usage limit reached'), { kind: 'limit' }); } }));
  const a = await s.go(); assert.ok(a.down.codex); assert.ok(a.finished < a.total); assert.ok(s.cells().every(c => c.sender === 'claude' && c.receiver === 'claude'));
  blocked = false; const before = s.cells().length, b = await s.go();
  assert.equal(b.finished, b.total); assert.equal(new Set(s.cells().map(c => c.id)).size, s.cells().length); assert.ok(s.cells().length > before);
  assert.ok(s.cells().every(c => c.status === 'ok'));
});
test('the request limit is respected and the run continues where it stopped', async () => {
  const s = study(fakeAI({ summary: keepAll })); const a = await s.go({ maxCalls: 6 });
  assert.ok(a.used >= 6 && a.used <= 7); assert.ok(a.finished < a.total);
  const b = await s.go(); assert.equal(b.finished, b.total);
});
test('the study never touches the real Antigravity settings', async () => {
  const f = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'), read = () => fs.existsSync(f) ? `${fs.statSync(f).mtimeMs}:${fs.readFileSync(f, 'utf8')}` : 'none', before = read();
  const s = study(fakeAI({ summary: keepAll }), { ais: ['agy'] }); await s.go(); assert.equal(read(), before);
});
test('the other conversation is long enough, looks like a chat and gives nothing away', () => {
  const s = study(fakeAI({ summary: keepAll })), avoid = Object.values(TASKS).flatMap(t => t.facts), f = buildFiller({ root: s.core.root, chars: 80000, avoid });
  const text = f.map(m => m.content).join('\n'); assert.ok(text.length >= 80000);
  assert.ok(f.every((m, i) => m.role === (i % 2 ? 'assistant' : 'user')));
  for (const a of avoid) assert.ok(!text.toLowerCase().includes(a.toLowerCase()), a);
  assert.throws(() => buildFiller({ root: s.core.root, chars: 1e7 }), /Only/);
});
test('long chats reach the next AI in full, from the same start as short ones', async () => {
  const s = study(fakeAI({ summary: keepAll }), { contexts: ['full', 'compact', 'files'], lengths: ['short', 'long'] }), r = await s.go(), cells = s.cells();
  assert.equal(r.finished, r.total); assert.equal(r.used, callsFor(s.starts));
  assert.ok(cells.every(c => c.length === 'short' || (c.context !== 'files' && c.context !== 'same-session')));
  const sent = (context, length) => cells.filter(c => c.context === context && c.length === length).map(c => c.calls.find(x => !x.summary).promptChars);
  assert.ok(Math.min(...sent('full', 'long')) > 80000); assert.ok(Math.max(...sent('full', 'short')) < 20000); assert.ok(Math.max(...sent('compact', 'long')) < 20000);
  assert.ok(cells.filter(c => c.context === 'full').every(c => c.scores.remembered === 1));
  for (const c of cells.filter(x => x.context === 'compact')) { assert.equal(c.handoff.factsKept, c.handoff.factsGiven); assert.ok(c.calls.every(x => !('prompt' in x))); }
  const text = report(cells); assert.match(text, /full chat, long chat/); assert.match(text, /Where compact handoffs lose decisions/);
});
test('tokens are added up, and never guessed when a tool reports none', async () => {
  assert.deepEqual(tokensOf([{ ok: true, tokens: { in: 5, out: 1 } }, { ok: true, tokens: { in: 7, out: 2 } }]), { in: 12, out: 3 });
  assert.equal(tokensOf([{ ok: true, tokens: { in: 5, out: 1 } }, { ok: true, tokens: null }]), null);
  const s = study(fakeAI({ summary: keepAll }), { ais: ['claude', 'agy'], contexts: ['full', 'compact'] }); await s.go(); const text = report(s.cells());
  const row = text.split('## Tokens of the next AI')[1].split('\n').find(l => l.startsWith('| full chat, short chat')); assert.match(row, /[\d,]+ \/ 10/); assert.match(row, /not reported/);
});
test('the report finds a known effect and says when there is too little data', async () => {
  const cells = [], score = { 'same-session': 1, full: 0.75, compact: 0.5, files: 0 };
  for (const s of design({ tasks: Object.keys(TASKS), ais: ['claude', 'codex'], contexts: ['full', 'compact', 'files'], lengths: ['short', 'long'], reps: 2, seed: 1 })) for (const c of s.cells) {
    const v = Math.max(0, score[c.context] - (c.receiver !== s.sender && c.context !== 'files' ? 0.25 : 0) - (c.length === 'long' && c.context === 'compact' ? 0.125 : 0));
    cells.push({ ...c, task: s.task, rep: s.rep, sender: s.sender, status: 'ok', scores: { remembered: v, memory: v, update: v, api: 1, earlier: 1, all: v }, calls: [{ promptChars: 100, ms: 1000 }], start: { before: 1, leaked: [] } });
  }
  const e = Object.fromEntries(analyse(cells).effects.map(x => [x.id, x]));
  const d = id => e[id].diff;
  assert.deepEqual(['company-full-short', 'company-full-long', 'company-compact-short', 'company-compact-long', 'compact-short', 'compact-long', 'long-full', 'long-compact', 'files', 'restart'].map(d), [-0.25, -0.25, -0.25, -0.25, -0.25, -0.375, 0, -0.125, -0.5, -0.25]);
  assert.equal(e['company-full-short'].low, -0.25); assert.ok(Number.isNaN(paired([{ block: 'a', diff: 1 }]).low));
  assert.match(report(cells), /small pilot/); assert.doesNotMatch(report(cells), /Don't use/);
  const broken = report(cells.map(c => c.receiver === 'codex' ? { ...c, scores: { ...c.scores, remembered: 0 } } : c)); assert.match(broken, /Don't use the ChatGPT numbers yet/); assert.doesNotMatch(broken, /Don't use the Claude/);
});
