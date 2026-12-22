'use strict';
// Turns results/<name>/cells.jsonl into results/<name>/report.md. Several names are put together: report.js a b
const fs = require('node:fs');
const path = require('node:path');

// List prices in dollars per million tokens, December 2026. Plans don't charge per token, but this is the fairest way to add up
// tokens that cost a provider very different amounts (reading from the cache is 10 to 20 times cheaper).
const PRICE = { claude: { in: 2, written: 2.5, cached: 0.1, out: 10 }, codex: { in: 0.1, written: 0.1, cached: 0.01, out: 0.5 } };
const NAMES = { claude: 'Claude', codex: 'ChatGPT' };
const HOW = { none: 'New chat, no memory', memory: 'New chat with project memory', history: 'New chat, old chats as files only', 'old-chat': 'Old chat continued (compact)', 'none-again': 'New chat, no memory (again)' };
const mean = l => l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN;
const num = x => Number.isFinite(x) ? Math.round(x).toLocaleString('en-US') : '–';
const pct = x => Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–';
const change = x => Number.isFinite(x) ? `${x > 1 ? '+' : ''}${Math.round((x - 1) * 100)}%` : '–';

/** All requests of some calls together. null when an AI didn't report its tokens. */
function sum(calls) {
  const t = { fresh: 0, cached: 0, written: 0, out: 0, all: 0, cost: 0, steps: 0 };
  for (const c of calls) {
    if (!c.tokens) { if (c.ok) return null; continue; }
    const { in: i = 0, out = 0, cached = 0, written = 0 } = c.tokens, p = PRICE[c.ai];
    t.fresh += i - cached - written; t.cached += cached; t.written += written; t.out += out; t.all += i + out; t.steps += c.steps.length;
    t.cost += ((i - cached - written) * p.in + cached * p.cached + written * p.written + out * p.out) / 1e6;
  }
  return t;
}
const rowsOf = cells => cells.filter(c => c.scores).map(c => ({ ...c, first: sum(c.calls), done: sum([...c.calls, ...(c.repair ? c.repair.calls : [])]), needed: sum([...c.calls, ...(c.repair && !(c.scores.remembered === 1 && c.scores.api === 1) ? c.repair.calls : [])]), right: c.scores.all === 1, end: c.repair ? c.repair.scores.all : c.scores.all }));

/** Average ratio a/b over pairs (geometric mean) with a 95% range. Whole tasks are resampled: rows of one task are not independent. */
function ratio(pairs, draws = 2000) {
  const logs = pairs.filter(p => p.a > 0 && p.b > 0).map(p => ({ block: p.block, v: Math.log(p.a / p.b) })), by = new Map();
  for (const l of logs) by.set(l.block, [...(by.get(l.block) || []), l.v]);
  const blocks = [...by.values()], out = { ratio: Math.exp(mean(logs.map(l => l.v))), pairs: logs.length, blocks: blocks.length, low: NaN, high: NaN }; if (blocks.length < 4) return out;
  let a = 12345; const rnd = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const sims = Array.from({ length: draws }, () => mean(blocks.flatMap(() => blocks[Math.floor(rnd() * blocks.length)]))).sort((x, y) => x - y);
  out.low = Math.exp(sims[Math.floor(draws * 0.025)]); out.high = Math.exp(sims[Math.floor(draws * 0.975)]); return out;
}
function compare(rows, job, a, b, what, receiver) {
  const at = new Map(rows.map(r => [r.id, r])), pairs = [];
  for (const r of rows) { if (r.job !== job || r.how !== a || (receiver && r.receiver !== receiver)) continue; const o = at.get(r.id.slice(0, -a.length) + b); if (o && what(r) && what(o)) pairs.push({ block: `${r.task}-${r.rep}-${r.sender}`, a: what(r), b: what(o) }); }
  return ratio(pairs);
}
function report(cells, manifests) {
  const rows = rowsOf(cells), ais = [...new Set(rows.map(r => r.receiver))], out = ['# Results of the memory study', ''];
  for (const m of manifests) out.push(`Run: tasks ${m.tasks.join(', ')}; ${Object.entries(m.ais).map(([k, v]) => `${NAMES[k]} ${v.model || 'account default'} (${v.version})`).join('; ')}; engine ${m.commit}; ${String(m.startedAt).slice(0, 10)}.`);
  const starts = [...new Map(rows.map(r => [`${r.task}-${r.rep}-${r.sender}`, r])).values()];
  out.push('', `Notes written in chat 1: ${starts.reduce((n, s) => n + s.start.noted, 0)} of ${starts.reduce((n, s) => n + s.start.facts, 0)} decisions (${starts.length} chats).`, '');
  for (const ai of ais) {
    out.push(`## ${NAMES[ai] || ai}, job that needs the earlier decisions`, '', '| | Right at once | Decisions kept | Right in the end | Steps | Not cached | Cached | Written | Cost at once | Tokens until right | Cost until right |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const how of ['none', 'history', 'old-chat', 'memory']) {
      const l = rows.filter(r => r.receiver === ai && r.job === 'needed' && r.how === how); if (!l.length) continue; const f = l.map(r => r.first).filter(Boolean), d = l.map(r => r.done).filter(Boolean);
      out.push(`| ${HOW[how]} | ${l.filter(r => r.right).length} of ${l.length} | ${pct(mean(l.map(r => r.scores.remembered)))} | ${l.filter(r => r.end === 1).length} of ${l.length} | ${mean(f.map(x => x.steps)).toFixed(1)} | ${num(mean(f.map(x => x.fresh + x.written)))} | ${num(mean(f.map(x => x.cached)))} | ${num(mean(f.map(x => x.out)))} | $${mean(f.map(x => x.cost)).toFixed(4)} | ${num(mean(d.map(x => x.all)))} | $${mean(d.map(x => x.cost)).toFixed(4)} |`);
    }
    out.push('', `## ${NAMES[ai] || ai}, job that needs nothing from before`, '', '| | Right | Steps | Not cached | Cached | Written | Tokens | Cost |', '|---|---|---|---|---|---|---|---|');
    for (const how of ['none', 'none-again', 'memory']) {
      const l = rows.filter(r => r.receiver === ai && r.job === 'other' && r.how === how); if (!l.length) continue; const f = l.map(r => r.first).filter(Boolean);
      out.push(`| ${HOW[how]} | ${l.filter(r => r.right).length} of ${l.length} | ${mean(f.map(x => x.steps)).toFixed(1)} | ${num(mean(f.map(x => x.fresh + x.written)))} | ${num(mean(f.map(x => x.cached)))} | ${num(mean(f.map(x => x.out)))} | ${num(mean(f.map(x => x.all)))} | $${mean(f.map(x => x.cost)).toFixed(4)} |`);
    }
    out.push('');
  }
  out.push('## Compared in pairs', '', 'Same project, same first chat, same AI. Negative means the memory needs less. The range is a 95% bootstrap range over whole first chats; with this few it is only a rough guide.', '', '| Memory compared with | AI | Tokens until right | Cost until right | Range (cost) | Pairs |', '|---|---|---|---|---|---|');
  const line = (label, job, a, b, ai) => { const t = compare(rows, job, a, b, r => r.done && r.done.all, ai), c = compare(rows, job, a, b, r => r.done && r.done.cost, ai); if (c.pairs) out.push(`| ${label} | ${ai ? NAMES[ai] : 'both'} | ${change(t.ratio)} | ${change(c.ratio)} | ${Number.isFinite(c.low) ? `${change(c.low)} to ${change(c.high)}` : 'too few'} | ${c.pairs} |`); };
  for (const [label, how] of [['new chat, no memory', 'none'], ['old chats as files only', 'history'], ['old chat continued', 'old-chat']]) for (const ai of [...ais, null]) line(label, 'needed', 'memory', how, ai);
  for (const ai of [...ais, null]) line('no memory, when it is not needed', 'other', 'memory', 'none', ai);
  for (const ai of [...ais, null]) line('(noise: the same thing twice)', 'other', 'none-again', 'none', ai);
  out.push('', 'The same, but a second try only counts when something asked for in chat 2 was wrong, not when the AI of chat 1 had already made a mistake. Added after seeing the results.', '', '| Memory compared with | Tokens | Cost | Range (cost) |', '|---|---|---|---|');
  for (const [label, how] of [['new chat, no memory', 'none'], ['old chats as files only', 'history'], ['old chat continued', 'old-chat']]) { const t = compare(rows, 'needed', 'memory', how, r => r.needed && r.needed.all), c = compare(rows, 'needed', 'memory', how, r => r.needed && r.needed.cost); out.push(`| ${label} | ${change(t.ratio)} | ${change(c.ratio)} | ${Number.isFinite(c.low) ? `${change(c.low)} to ${change(c.high)}` : 'too few'} |`); }
  out.push('', `Looked something up in the earlier chats: with notes ${rows.filter(r => r.how === 'memory' && r.lookedUp).length} of ${rows.filter(r => r.how === 'memory').length}, without notes ${rows.filter(r => r.how === 'history' && r.lookedUp).length} of ${rows.filter(r => r.how === 'history').length}.`, '');
  return out.join('\n');
}
module.exports = { report, sum, ratio, rowsOf, compare };
if (require.main === module) {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ['pilot'], dir = n => path.join(__dirname, 'results', n);
  const cells = names.flatMap(n => fs.readFileSync(path.join(dir(n), 'cells.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
  const text = report(cells, names.map(n => JSON.parse(fs.readFileSync(path.join(dir(n), 'manifest.json'), 'utf8'))));
  fs.writeFileSync(path.join(dir(names[0]), 'report.md'), text); console.log(text);
}
