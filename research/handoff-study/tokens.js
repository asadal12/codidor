'use strict';
// How much text does Codidor send when AIs take turns? Replays the same made-up chats through two versions of the
// engine with fake AIs. No real AI is asked, so it costs nothing and shows only what Codidor sends, not the answers' quality.
//   node research/handoff-study/tokens.js <folder with the old src> [folder with the new src]
const fs = require('fs'), os = require('os'), path = require('path');
const oldRoot = path.resolve(process.argv[2] || '.'), newRoot = path.resolve(process.argv[3] || path.join(__dirname, '..', '..'));

if (process.argv[4] !== 'child') {
  const { execFileSync } = require('child_process');
  const run = (root, table = '') => JSON.parse(execFileSync(process.execPath, [__filename, root, root, 'child', table], { encoding: 'utf8', maxBuffer: 1e8 }));
  const a = run(oldRoot), b = run(newRoot), k = n => (n / 4000).toFixed(1) + 'k', sum = l => l.reduce((n, x) => n + x, 0);
  console.log('| Chat | Tokens sent before | now | Change | Summaries before | now |\n|---|---|---|---|---|---|');
  for (const n of Object.keys(b)) console.log(`| ${n} | ${k(a[n].sent)} | ${k(b[n].sent)} | ${Math.round((b[n].sent / a[n].sent - 1) * 100)}% | ${a[n].summaries} | ${b[n].summaries} |`);
  console.log(`\nAll together: ${k(sum(Object.values(a).map(x => x.sent)))} before, ${k(sum(Object.values(b).map(x => x.sent)))} now. Tokens are estimated as characters / 4.`);
  // The round table: two other AIs check every summary. Here one of them always suggests a change, so the writer always has to decide too.
  const t = run(newRoot, 'table'); console.log('\n| Chat | Without round table | With | Extra | Extra questions to AIs |\n|---|---|---|---|---|');
  for (const n of Object.keys(t)) console.log(`| ${n} | ${k(b[n].sent)} | ${k(t[n].sent)} | ${k(t[n].sent - b[n].sent)} | ${t[n].extra} |`);
  console.log(`\nAll together: ${k(sum(Object.values(b).map(x => x.sent)))} without, ${k(sum(Object.values(t).map(x => x.sent)))} with.`);
  for (const n of Object.keys(t)) b[n].lost.push(...t[n].lost);
  const lost = Object.entries(b).filter(([, x]) => x.lost.length); console.log(lost.length ? 'LOST: ' + JSON.stringify(lost) : 'Every rule of the user reached every AI that answered.');
  process.exit(lost.length ? 1 : 0);
}

const req = f => require(path.join(newRoot, 'src', 'core', f));
const providers = req('providers.js'), usage = req('usage.js'), file = require.resolve(path.join(newRoot, 'src', 'core', 'providers.js'));
let calls = [], sessions = {}, limitOnce = '';
require.cache[file].exports = { ...providers, runProvider: async (p, ctx, opts) => {
  const summary = /^You summarize/.test(ctx.system || ''), rules = [...new Set(ctx.transcript.match(/RULE_\d+/g) || [])];
  calls.push({ p: p.id, summary, chars: ctx.transcript.length });
  // A perfect summary: about 1,200 tokens and all rules it was given. So a lost rule is the fault of Codidor, not of the AI.
  if (/^You help several/.test(ctx.system || '')) { calls.at(-1).extra = true; return { text: /Decide on each one/.test(ctx.transcript) ? '1 ACCEPT: Correct.' : p.id === 'two' ? 'VERDICT: CHANGE\nREASON: Missing.\nCHANGE: Prices include tax. | The user said so.' : 'VERDICT: AGREE\nREASON: Complete.' }; }
  if (summary) return { text: '## Task\nBuild the shop.\n' + rules.join(' ') + '\n' + 's'.repeat(4800) };
  const sid = ctx.resume || p.id + calls.length; sessions[sid] = [...new Set([...(ctx.resume ? sessions[sid] || [] : []), ...rules])]; calls.at(-1).knows = sessions[sid];
  if (p.type === 'cli') opts.onActivity({ tool: '_sid', sid });
  if (limitOnce === p.id) { limitOnce = ''; opts.onActivity({ tool: 'Edit', detail: 'src/shop.js' }); opts.onDelta('Half of it is done. ' + 'h'.repeat(1500)); throw new providers.ProviderError('limit', 'Usage limit reached'); }
  for (let i = 0; i < 12; i++) opts.onActivity({ tool: i % 4 === 3 ? 'Edit' : i % 4 === 2 ? 'Run' : 'Read', detail: `src/module-${calls.length}-${i}.js` });
  return { text: `Done with step ${calls.length}. ` + 'a'.repeat(1800), thoughts: 't'.repeat(2500), sid: p.type === 'cli' ? sid : undefined, model: p.model };
} };
const store = req('store.js'), engine = req('engine.js'), data = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-tokens-'));
store.init(data); usage.init(data); req('plugins.js').skillsText = () => ''; usage.liveFor = async () => null;
const ai = (id, type) => ({ id, name: id, type, model: 'm-' + id, enabled: true, maxContextChars: 600000, resumeArgs: type === 'cli' ? ['--resume', '{sid}'] : undefined });

async function chat(type, who) {
  store.saveConfig({ ...req('defaults.js').defaultConfig(), providers: [ai('one', type), ai('two', type), ai('three', type)], order: ['one', 'two', 'three'], defaultProvider: 'one', roundTable: process.argv[5] === 'table' });
  engine.clearCooldowns(); calls = []; sessions = {}; const s = store.createSession(null, 'one'), lost = [], said = [];
  for (let i = 0; i < who.length; i++) {
    const [id, limit] = who[i].split('!'); limitOnce = limit === undefined ? '' : id; engine.clearCooldowns(); said.push('RULE_' + i);
    await engine.send({ sessionId: s.id, providerId: id, content: `Please do step ${i}. Important: RULE_${i}.`, mode: 'edit' }, () => {});
    const knows = calls.at(-1).knows || []; for (const r of said) if (!knows.includes(r)) lost.push(`${id} at ${i}: ${r}`);
  }
  return { sent: calls.reduce((n, c) => n + c.chars, 0), summaries: calls.filter(c => c.summary).length, extra: calls.filter(c => c.extra).length, lost };
}
const times = (n, ...x) => Array.from({ length: n }, () => x).flat();
(async () => {
  const out = {};
  out['Short chat, one switch'] = await chat('cli', ['one', 'one', 'two', 'two']);
  out['Long chat (20 messages), one switch'] = await chat('cli', [...times(20, 'one'), ...times(5, 'two')]);
  out['Two AIs taking turns, 20 messages'] = await chat('cli', times(10, 'one', 'two'));
  out['Switch every 10 messages, 60 messages'] = await chat('cli', times(3, ...times(10, 'one'), ...times(10, 'two')));
  out['Plan runs out, back to the first AI later'] = await chat('cli', [...times(8, 'one'), 'one!', ...times(3, 'two'), ...times(3, 'one')]);
  out['AI with an API key, 20 messages, no switch'] = await chat('openai', times(20, 'one'));
  fs.rmSync(data, { recursive: true, force: true }); process.stdout.write(JSON.stringify(out));
})();
