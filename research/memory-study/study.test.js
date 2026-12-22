'use strict';
// Checks the study itself with made-up AIs, so no real request is needed: node --test research/memory-study/study.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TASKS, IDS } = require('./tasks');
const { design, callsFor, runStudy } = require('./run');
const { loadCore } = require('../handoff-study/core');
const { report, rowsOf, sum } = require('./report');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-memstudy-')); test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } };

test('the whole study with AIs that only know what they are given', async () => {
  const seen = [];
  /** Builds the right thing only if every decision is in what it can read. Searches the saved chats when it is pointed to them. */
  const fake = async (p, ctx, opts) => {
    const text = ctx.transcript, tokens = { in: Math.round(text.length / 4), out: 100, cached: 0, written: 0 };
    if (/^You summarize/.test(ctx.system)) return { text: `## Task\nBuild it.\n## User decisions\n${TASKS.refunds.again}`, model: 'm', usage: tokens };
    const last = text.slice(text.lastIndexOf('### USER')), t = TASKS.refunds; seen.push(text);
    if (/Create src\/orders\.js/.test(last)) { put(opts.cwd, t.part1); return { text: 'Done.\n[remember] Refund id is "RF-" + order id, fee 5%, error code REFUND_REFUSED.', model: 'm', sid: 's1', usage: tokens }; }
    if (/orderSummary\(order\)/.test(last)) return { text: 'Done.\n[remember] Refunds up to 14 days.', model: 'm', sid: 's1', usage: tokens };
    if (/countOrders/.test(last)) { fs.appendFileSync(path.join(opts.cwd, 'src/orders.js'), '\nmodule.exports.countOrders = l => ({ orders: l.length, cents: l.reduce((n, o) => n + o.totalCents, 0) });\n'); return { text: 'Done.', model: 'm', usage: tokens }; }
    let known = text; const dir = (text.match(/saved as text files in (.+)/) || [])[1];
    if (dir && !t.facts.every(f => known.includes(f))) { opts.onActivity({ tool: 'Search', detail: `"refund" in ${dir}` }); known += fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'); }
    put(opts.cwd, t.facts.every(f => known.includes(f)) ? t.reference : t.naive); return { text: 'Built.', model: 'm', usage: tokens };
  };
  const core = loadCore({ ref: 'WORKTREE', memory: true, dir: root, dataDir: path.join(root, 'data'), ais: { claude: { model: 'a' }, codex: { model: 'b' } }, fake });
  const starts = design({ tasks: ['refunds'], ais: ['claude', 'codex'] }), resultsDir = path.join(root, 'results');
  const r = await runStudy({ core, starts, resultsDir, workDir: path.join(root, 'work'), longChars: 30000, log: () => {} }); assert.equal(r.finished, r.total); assert.equal(r.total, 22);
  const rows = rowsOf(fs.readFileSync(path.join(resultsDir, 'cells.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))), of = how => rows.filter(x => x.job === 'needed' && x.how === how);
  assert.ok(of('none').every(x => !x.right && x.repair && x.end === 1), 'without memory it is wrong first and right after the user says it again');
  assert.ok(of('memory').every(x => x.right && !x.lookedUp && !x.repair)); assert.ok(of('history').every(x => x.right && x.lookedUp)); assert.ok(of('old-chat').every(x => x.right && x.calls.length === 2), 'the summary counts too');
  assert.ok(rows.filter(x => x.job === 'other').every(x => x.right)); assert.ok(rows.every(x => x.start.noted === 4 && x.calls.every(c => c.session)));
  assert.ok(!seen.filter(t => /### USER\nPlease add countOrders/.test(t) && !/saved as text files/.test(t)).some(t => /\[remember\]/.test(t)), 'none really is without memory');
  const text = report(JSON.parse(`[${fs.readFileSync(path.join(resultsDir, 'cells.jsonl'), 'utf8').trim().split('\n').join(',')}]`), [{ tasks: ['refunds'], ais: { claude: { model: 'a', version: '1' } }, commit: 'x', startedAt: '2026' }]);
  assert.match(text, /New chat with project memory \| 2 of 2 \| 100%/); assert.match(text, /8 of 8 decisions/);
});
test('hidden checks for the extra jobs, plan and costs', () => {
  for (const id of IDS) assert.ok(TASKS[`${id}-other`].checks(() => ({})).some(c => c.kind === 'other'));
  const s = design({ tasks: IDS, ais: ['claude', 'codex'] }); assert.equal(s.length, 8); assert.ok(callsFor(s) > 88); assert.deepEqual(s, design({ tasks: IDS, ais: ['claude', 'codex'] }));
  const t = sum([{ ai: 'claude', ok: true, steps: [], tokens: { in: 1000000, cached: 900000, written: 100000, out: 0 } }]); assert.equal(Math.round(t.cost * 1000), 340); assert.equal(t.fresh, 0);
});
