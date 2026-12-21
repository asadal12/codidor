'use strict';
// Turns results/<name>/cells.jsonl into results/<name>/report.md.
const fs = require('node:fs');
const path = require('node:path');

const NAMES = { claude: 'Claude', codex: 'ChatGPT', agy: 'Gemini' };
const nameOf = id => NAMES[id] || id;
const mean = l => l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN;
const pct = x => Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–';
const pts = x => Number.isFinite(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(0)}` : '–';
const block = c => `${c.task}-${c.rep}`;

/**
 * Mean of paired differences with a 95% range. Whole blocks (task + repeat) are resampled, not single rows,
 * because rows from the same started chats are not independent.
 */
function paired(rows, draws = 4000) {
  const by = new Map(); for (const r of rows) by.set(r.block, [...(by.get(r.block) || []), r.diff]);
  const blocks = [...by.values()], out = { diff: mean(rows.map(r => r.diff)), pairs: rows.length, blocks: blocks.length, low: NaN, high: NaN };
  if (blocks.length < 4) return out; // too few blocks for a range that means anything
  let a = 12345; const rnd = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const sims = []; for (let i = 0; i < draws; i++) { const pick = []; for (let j = 0; j < blocks.length; j++) pick.push(...blocks[Math.floor(rnd() * blocks.length)]); sims.push(mean(pick)); }
  sims.sort((x, y) => x - y); out.low = sims[Math.floor(draws * 0.025)]; out.high = sims[Math.floor(draws * 0.975)];
  return out;
}

const LEN = { short: 'short chat', long: 'long chat' };
const CTX = { full: 'full chat', compact: 'compact handoff', files: 'only the files', 'same-session': 'own session, no handoff' };

function analyse(cells) {
  const used = cells.filter(c => c.scores), get = new Map(used.map(c => [c.id, c]));
  const at = (c, receiver, context, length = c.length) => get.get(`${c.task}-${c.rep}-${c.sender}-${receiver}-${context}-${length}`);
  const same = c => get.get(`${c.task}-${c.rep}-${c.receiver}-${c.receiver}-${c.context}-${c.length}`);
  const diffs = (pick, other) => used.filter(pick).map(c => ({ c, o: other(c) })).filter(x => x.o).map(({ c, o }) => ({ block: block(c), diff: c.scores.remembered - o.scores.remembered }));
  const cross = c => c.sender !== c.receiver, effects = [];
  const add = (id, text, pick, other) => { const p = paired(diffs(pick, other)); if (p.pairs) effects.push({ id, text, ...p }); };
  for (const len of ['short', 'long']) {
    for (const ctx of ['full', 'compact']) add(`company-${ctx}-${len}`, `Other company's AI instead of the same one (${CTX[ctx]}, ${LEN[len]})`, c => cross(c) && c.context === ctx && c.length === len, same);
    add(`compact-${len}`, `Compact handoff instead of the full chat, between companies (${LEN[len]})`, c => cross(c) && c.context === 'compact' && c.length === len, c => at(c, c.receiver, 'full'));
  }
  for (const ctx of ['full', 'compact']) add(`long-${ctx}`, `Long instead of short chat, between companies (${CTX[ctx]})`, c => cross(c) && c.context === ctx && c.length === 'long', c => at(c, c.receiver, ctx, 'short'));
  add('files', 'Only the files instead of the full chat, between companies (short chat)', c => cross(c) && c.context === 'files', c => at(c, c.receiver, 'full'));
  add('restart', 'Same AI in a new session with the full chat, instead of its own session (short chat)', c => !cross(c) && c.context === 'full' && c.length === 'short', c => at(c, c.receiver, 'same-session'));
  return { used, effects };
}

/** Tokens the AI's own tool reported. null when it reports none: better no number than a guess. */
function tokensOf(calls) {
  const l = calls.filter(x => x.ok);
  return l.length && l.every(x => x.tokens && (x.tokens.in || x.tokens.out)) ? { in: l.reduce((n, x) => n + x.tokens.in, 0), out: l.reduce((n, x) => n + x.tokens.out, 0) } : null;
}
const num = x => Number.isFinite(x) ? Math.round(x).toLocaleString('en-US') : '–';
function tokenCell(rows) {
  const t = rows.map(tokensOf).filter(Boolean);
  if (!rows.length) return '–';
  if (!t.length) return 'not reported';
  return `${num(mean(t.map(x => x.in)))} / ${num(mean(t.map(x => x.out)))}${t.length < rows.length ? ` (${t.length} of ${rows.length})` : ''}`;
}

function report(cells, manifest = {}) {
  const { used, effects } = analyse(cells), L = [];
  const ais = [...new Set(used.flatMap(c => [c.sender, c.receiver]))];
  const some = f => used.filter(f), rem = l => mean(l.map(c => c.scores.remembered));
  const kinds = ['short', 'long'].flatMap(length => ['same-session', 'full', 'compact', 'files'].map(context => ({ length, context, name: `${CTX[context]}, ${LEN[length]}`, rows: some(c => c.context === context && c.length === length) }))).filter(k => k.rows.length);
  L.push('# Handoff study: results', '');
  L.push(`${used.length} measured endings from ${new Set(used.map(block)).size} task runs.${manifest.commit ? ` Codidor commit ${manifest.commit.slice(0, 10)}.` : ''}`, '');
  if (manifest.ais) { for (const [id, a] of Object.entries(manifest.ais)) L.push(`- ${nameOf(id)}: ${a.model || 'account default'}, effort ${a.effort}, tool ${a.version}`); L.push(''); }
  L.push('**Remembered** is the share of decisions from the earlier chat that the finished code follows.', '');
  // Nothing was handed over there, so an AI that fails in its own session has another problem (no file access, for example).
  for (const a of ais) {
    const own = some(c => c.sender === a && c.context === 'same-session');
    if (own.length && rem(own) < 0.5) L.push(`> **Don't use the ${nameOf(a)} numbers yet.** It scored only ${pct(rem(own))} in its own session, without any handoff. Read its answers first ("reply" in cells.jsonl): maybe it couldn't open or write the files.`, '');
  }
  L.push('## Effects', '', 'In percentage points. Below zero means more was forgotten. The range is a 95% interval and is left out below 4 task runs.', '', '| Comparison | Difference | 95% range | Pairs |', '|---|---|---|---|');
  for (const e of effects) L.push(`| ${e.text} | ${pts(e.diff)} | ${Number.isFinite(e.low) ? `${pts(e.low)} to ${pts(e.high)}` : '–'} | ${e.pairs} |`);
  for (const k of kinds.filter(x => x.context !== 'same-session')) {
    L.push('', `## Remembered: ${k.name}`, '', `| First AI ↓ / next AI → | ${ais.map(nameOf).join(' | ')} |`, `|---|${ais.map(() => '---').join('|')}|`);
    for (const s of ais) L.push(`| ${nameOf(s)} | ${ais.map(r => pct(rem(k.rows.filter(c => c.sender === s && c.receiver === r)))).join(' | ')} |`);
  }
  const own = kinds.find(k => k.context === 'same-session');
  if (own) L.push('', '## Without a handoff (own session)', '', ...ais.map(a => `- ${nameOf(a)}: ${pct(rem(own.rows.filter(c => c.sender === a)))}`));
  L.push('', '## By kind of check', '', '| Ending | Decided once | Changed later | Said in the last message | Earlier work still fine |', '|---|---|---|---|---|');
  for (const k of kinds) L.push(`| ${k.name} | ${['memory', 'update', 'api', 'earlier'].map(x => pct(mean(k.rows.map(c => c.scores[x])))).join(' | ')} |`);

  const answers = c => c.calls.filter(x => !x.summary);
  L.push('', '## Tokens of the next AI', '', 'Read / written, average per ending, as reported by each AI\'s own tool. "Read" adds up every step the AI took, and text it read again from its cache counts again. So this is the work done, not how full the context window was, and not what the plan was charged. The companies count differently: compare inside one column.', '',
    `| Ending | ${ais.map(nameOf).join(' | ')} |`, `|---|${ais.map(() => '---').join('|')}|`);
  for (const k of kinds) L.push(`| ${k.name} | ${ais.map(a => tokenCell(k.rows.filter(c => c.receiver === a).map(answers))).join(' | ')} |`);
  const wrote = kinds.filter(k => k.context === 'compact');
  if (wrote.length) {
    L.push('', '## Tokens for writing the summary', '', 'Used by the first AI, on top of the numbers above.', '', `| Chat | ${ais.map(nameOf).join(' | ')} |`, `|---|${ais.map(() => '---').join('|')}|`);
    for (const k of wrote) L.push(`| ${LEN[k.length]} | ${ais.map(a => tokenCell(k.rows.filter(c => c.sender === a).map(c => c.calls.filter(x => x.summary && x.ok)).filter(l => l.length))).join(' | ')} |`);
  }
  L.push('', '## Text sent and time', '', 'Includes the summary request of a compact handoff. Characters are what Codidor sent.', '', '| Ending | Characters sent | Seconds |', '|---|---|---|');
  for (const k of kinds) L.push(`| ${k.name} | ${num(mean(k.rows.map(c => c.calls.reduce((n, x) => n + (x.promptChars || 0), 0))))} | ${num(mean(k.rows.map(c => c.calls.reduce((n, x) => n + (x.ms || 0), 0) / 1000)))} |`);

  if (wrote.length) {
    L.push('', '## Where compact handoffs lose decisions', '', 'Key phrases of the decisions, found word for word. A rough sign only, because a summary can say the same in other words. "Given" is what Codidor passed to the AI that writes the summary. What is missing there can\'t be in the summary.', '', '| Chat | Given to the summarizing AI | In the finished handoff | Written by an AI |', '|---|---|---|---|');
    for (const k of wrote) { const h = k.rows.map(c => c.handoff).filter(Boolean), g = h.filter(x => x.factsGiven !== undefined); L.push(`| ${LEN[k.length]} | ${pct(mean(g.map(x => x.factsGiven / x.facts)))} | ${pct(mean(h.map(x => x.factsKept / x.facts)))} | ${h.filter(x => x.byModel).length} of ${h.length} |`); }
    L.push('', 'Handoffs not written by an AI use Codidor\'s recorded activity instead, for example because the summary took too long.');
  }
  L.push('', '## Check before trusting this', '');
  const lost = cells.filter(c => !c.scores), failed = used.filter(c => c.status === 'failed'), start = c => `${block(c)}-${c.sender}`;
  const leaked = new Set(used.filter(c => c.start && c.start.leaked.length).map(start)), broken = new Set(used.filter(c => c.start && c.start.before < 1).map(start));
  L.push(`- Endings without a result: ${lost.length}. Endings where the AI reported an error (still graded): ${failed.length}.`, `- Started chats where part 1 was already faulty before the handoff: ${broken.size}.`, `- Started chats where a decision was written into the files against the instructions: ${leaked.size}. "Only the files" looks better than it should there.`);
  if (new Set(used.map(block)).size < 20) L.push('- This is a small pilot. Use it to find problems and plan the real study, not to claim an effect.');
  return L.join('\n') + '\n';
}

module.exports = { analyse, paired, report, tokensOf };
if (require.main === module) {
  const dir = path.join(__dirname, 'results', path.basename(process.argv[2] || 'pilot')), file = path.join(dir, 'cells.jsonl');
  if (!fs.existsSync(file)) { console.error(`No results in ${dir}`); process.exit(1); }
  const text = report(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)), JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')));
  fs.writeFileSync(path.join(dir, 'report.md'), text); console.log(text);
}
