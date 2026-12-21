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
let behavior, summariesFail = false, summaryText = '', calls = [];
require.cache[providerPath].exports = { ...actual, runProvider: async (p, ctx, opts) => {
  calls.push({ p: p.id, ctx, opts });
  if (ctx.system === 'You summarize recorded work for a model handoff. Do not use any tools.') {
    if (summariesFail) throw new Error('No quota left');
    if (summaryText) return { text: summaryText };
    return { text: 'Task: build a shop. Done: changed cart.js. Current: tests. Next: finish tests. Constraint: keep accessibility.' };
  }
  return behavior(p, ctx, opts);
} };
const engine = require('../src/core/engine');
const attachments = require('../src/core/attachments');
const handoffs = require('../src/core/handoff');
const roots = [];
function setup(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-test-')); roots.push(root); store.init(root); usage.init(root); engine.clearCooldowns();
  const cfg = { ...require('../src/core/defaults').defaultConfig(), providers: [
    { id: 'a', name: 'Alpha', type: 'openai', model: 'model-a', enabled: true, maxContextChars: 200000 },
    { id: 'b', name: 'Beta', type: 'openai', model: 'model-b', enabled: true, maxContextChars: 200000 }
  ], order: ['a', 'b'], defaultProvider: 'a', ...opts };
  store.saveConfig(cfg); calls = []; summariesFail = false; usage.liveFor = async () => null;
  behavior = async () => ({ text: 'Finished', model: 'model-a' });
  return store.createSession(null, 'a');
}
const start = (s, more = {}, emit = () => {}) => engine.send({ sessionId: s.id, providerId: 'a', content: 'Build a shop. Keep accessibility.', mode: 'ask', ...more }, emit);
function pending(signal) { return new Promise((resolve, reject) => { if (signal.aborted) return reject(new actual.ProviderError('cancelled', 'Stopped')); signal.addEventListener('abort', () => reject(new actual.ProviderError('cancelled', 'Stopped')), { once: true }); }); }

test('quota threshold uses real percentages, reset times and matching models', () => {
  assert.equal(handoffs.quotaReason({ windows: [{ usedPercent: 97.9 }] }), null);
  assert.ok(handoffs.quotaReason({ windows: [{ usedPercent: 98 }] }));
  assert.equal(handoffs.quotaReason({ windows: [{ usedPercent: 100, resetsAt: Date.now() - 1 }] }), null);
  assert.equal(handoffs.quotaReason({ windows: [{ usedPercent: 99, model: 'other' }] }, 2, 'selected'), null);
  assert.equal(handoffs.quotaReason({ windows: [{ usedPercent: '99' }] }), null);
});
test('live manual handoff preserves partial work, summarizes and continues without a new user turn', async () => {
  const s = setup(); let requested = false; const events = [];
  behavior = async (p, ctx, opts) => {
    if (p.id === 'a') { opts.onDelta('Cart written. Tests still running.'); opts.onActivity({ tool: 'Edit', detail: 'cart.js' }); queueMicrotask(() => { requested = engine.handoff(s.id, { providerId: 'b', contextMode: 'compact' }); }); return pending(opts.signal); }
    assert.match(ctx.transcript, /Task: build a shop/); assert.doesNotMatch(ctx.transcript, /Cart written\. Tests still running\./);
    return { text: 'Tests passed.', model: 'model-b' };
  };
  const out = await start(s, {}, e => events.push(e));
  assert.ok(requested); assert.equal(out.messages.filter(m => m.role === 'user').length, 1);
  const partial = out.messages.find(m => m.handoff); assert.match(partial.content, /Cart written/); assert.equal(partial.activity[0].detail, 'cart.js');
  assert.equal(out.messages.at(-1).providerId, 'b'); assert.ok(out.handoff.generated); assert.ok(events.some(e => e.type === 'handoff'));
  assert.ok(out.messages.at(-1).ctx.compact);
});
test('reported 98% plan usage switches before starting work', async () => {
  const s = setup(); usage.liveFor = async p => p.id === 'a' ? { windows: [{ label: '5 hour', usedPercent: 98, resetsAt: Date.now() + 60000 }] } : null;
  const out = await start(s);
  assert.equal(out.messages.at(-1).providerId, 'b'); assert.equal(calls.filter(c => c.p === 'a').length, 0); assert.ok(engine.activeCooldowns().a);
});
test('hard quota saves partial work even when summary generation fails', async () => {
  const s = setup(); summariesFail = true;
  behavior = async (p, ctx, opts) => { if (p.id === 'a') { opts.onDelta('Half done'); opts.onActivity({ tool: 'Write', detail: 'shop.js' }); throw new actual.ProviderError('limit', 'Usage limit reached'); } assert.match(ctx.transcript, /shop.js/); return { text: 'Continued safely' }; };
  const out = await start(s); assert.equal(out.handoff.generated, false); assert.match(out.handoff.text, /Overall completion percentage is unknown/); assert.ok(out.messages.find(m => m.content === 'Half done'));
});
test('no next model pauses with saved checkpoint', async () => {
  const s = setup({ order: ['a'], autoSwitch: false });
  behavior = async (p, ctx, opts) => { opts.onDelta('Saved output'); queueMicrotask(() => engine.handoff(s.id, { providerId: 'a', contextMode: 'compact' })); return pending(opts.signal); };
  // Use quota abort rather than an explicitly requested target.
  usage.liveFor = async () => ({ windows: [{ usedPercent: 99 }] });
  const out = await start(s); assert.match(out.messages.at(-1).content, /Work saved/); assert.equal(out.messages.at(-1).role, 'notice');
});
test('full chat mode keeps older turns and bypasses compact summaries', async () => {
  const s = setup(); s.messages.push({ id: store.newId(), role: 'user', content: 'EXACT_OLD_DETAIL' }, { id: store.newId(), role: 'assistant', content: 'Previous work', providerId: 'a' }); store.saveSession(s);
  behavior = async (p, ctx) => { assert.match(ctx.transcript, /EXACT_OLD_DETAIL/); return { text: 'OK' }; };
  const out = await start(s, { providerId: 'b', contextMode: 'full' }); assert.equal(calls.length, 1); assert.equal(out.messages.at(-1).ctx.compact, false);
});
test('full chat exceeding budget reports an actionable error, without silently discarding history', async () => {
  const s = setup(); const cfg = store.loadConfig(); cfg.providers[0].maxContextChars = 2000; cfg.autoSwitch = false; store.saveConfig(cfg);
  s.messages.push({ id: store.newId(), role: 'user', content: 'old'.repeat(2000) }, { id: store.newId(), role: 'assistant', content: 'done' }); store.saveSession(s);
  const out = await start(s, { contextMode: 'full' }); assert.match(out.messages.at(-1).content, /Choose Compact handoff/); assert.equal(calls.length, 0);
});
test('Stop retains output and tool steps', async () => {
  const s = setup(); behavior = async (p, ctx, opts) => { opts.onDelta('Partial'); opts.onActivity({ tool: 'Read', detail: 'x.js' }); queueMicrotask(() => engine.cancel(s.id)); return pending(opts.signal); };
  const out = await start(s); assert.ok(out.messages.at(-1).stopped); assert.equal(out.messages.at(-1).content, 'Partial'); assert.equal(out.messages.at(-1).activity.length, 1);
});
test('attachments persist as snapshots, validate references and serialize actual bytes for all APIs', async () => {
  const s = setup(); const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64');
  const files = attachments.add(s.id, [{ name: 'screen.png', bytes: png }, { name: 'spec.md', bytes: Buffer.from('Must support keyboard navigation') }, { name: 'brief.pdf', bytes: Buffer.from('%PDF-1.4 mock fixture') }]);
  assert.equal(attachments.apiParts(s.id, files, 'openai')[0].image_url.url, 'data:image/png;base64,' + png.toString('base64'));
  assert.equal(attachments.apiParts(s.id, files, 'anthropic')[1].type, 'document');
  assert.equal(attachments.apiParts(s.id, files, 'gemini')[0].inlineData.mimeType, 'image/png');
  assert.throws(() => attachments.resolve(s.id, ['../../file']));
  assert.throws(() => attachments.add(s.id, [{ name: 'big.txt', bytes: Buffer.alloc(20 * 1048576 + 1) }]));
  behavior = async (p, ctx) => { assert.match(ctx.transcript, /Must support keyboard navigation/); assert.equal(ctx.attachments.length, 3); return { text: 'Read your files' }; };
  const out = await start(s, { content: '', attachmentIds: files.map(f => f.id) });
  assert.equal(out.messages[0].attachments.length, 3); assert.ok(fs.existsSync(attachments.filePath(s.id, files[0].id)));
  store.deleteSession(s.id); assert.equal(fs.existsSync(path.join(store.dataDir(), 'attachments', s.id)), false);
});
test('compact handoff retains files from old turns', async () => {
  const s = setup(); const [file] = attachments.add(s.id, [{ name: 'rules.md', bytes: Buffer.from('Use keyboard navigation') }]);
  s.messages.push({ id: store.newId(), role: 'user', content: 'Build', attachments: [file] }, { id: store.newId(), role: 'assistant', content: 'Started', providerId: 'a' }); store.saveSession(s);
  behavior = async (p, ctx) => { assert.match(ctx.transcript, /Use keyboard navigation/); assert.equal(ctx.attachments[0].id, file.id); return { text: 'OK' }; };
  await start(s, { providerId: 'b', contextMode: 'compact' });
});
test('connection tests and agent design calls work without a chat signal', async () => {
  setup(); const out = await engine.oneShot('a', 'Design an agent'); assert.equal(out.text, 'Finished');
});
test.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });
// Additional recovery and session-reuse regressions.
test('a failed process stop pauses without starting a second model', async () => {
  const s = setup(); behavior = async (p, ctx, opts) => { opts.onDelta('Saved partial'); engine.handoff(s.id, { providerId: 'b' }); throw new actual.ProviderError('stop_failed', 'Could not confirm process stopped'); };
  const out = await start(s); assert.equal(calls.length, 1); assert.equal(out.messages.at(-1).role, 'notice'); assert.match(out.handoff.text, /Saved partial/);
});
test('same-model sessions resume, model changes start fresh with a checkpoint', async () => {
  const s = setup(); require('../src/core/plugins').skillsText = () => '';
  const cfg = store.loadConfig(); cfg.providers[0] = { ...cfg.providers[0], type: 'cli', resumeArgs: ['--resume', '{sid}'] }; store.saveConfig(cfg);
  behavior = async () => ({ text: 'First answer', sid: 'saved-session', model: 'model-a' });
  let out = await start(s); assert.equal(out.seen.a.model, 'model-a');
  behavior = async (p, ctx) => { assert.equal(ctx.resume, 'saved-session'); return { text: 'Second answer', sid: 'saved-session', model: 'model-a' }; };
  out = await start(out, { content: 'Continue' }); assert.equal(out.messages.at(-1).ctx.resumed, true);
  behavior = async (p, ctx) => { assert.equal(ctx.resume, undefined); assert.match(ctx.transcript, /Task: build a shop/); return { text: 'New model', sid: 'new-session', model: 'model-new' }; };
  out = await start(out, { model: 'model-new' }); assert.equal(out.messages.at(-1).ctx.resumed, false); assert.equal(out.seen.a.model, 'model-new');
});

test('Gemini text quotas only trigger for the selected model', () => {
  const report = { windows: [{ label: 'gemini-3.5-flash', usedPercent: 99 }, { label: 'gemini-3.5-pro', usedPercent: 20 }] };
  assert.equal(handoffs.quotaReason(report, 2, 'gemini-3.5-pro'), null);
  assert.equal(handoffs.quotaReason(report, 2, ''), null);
  assert.ok(handoffs.quotaReason(report, 2, 'gemini-3.5-flash'));
});
// False handoff regressions: prompt size is independent of subscription capacity.
test('a configured context estimate cannot switch a healthy model', async () => {
  const s = setup(), cfg = store.loadConfig(); cfg.providers[0].maxContextChars = 1000; store.saveConfig(cfg);
  usage.liveFor = async () => ({ windows: [{ label: 'Plan', usedPercent: 10 }] });
  const out = await start(s, { content: 'Keep working on the current task. '.repeat(60) });
  assert.ok(calls[0].ctx.chars > 1000); assert.equal(calls.length, 1);
  assert.equal(out.messages.at(-1).providerId, 'a'); assert.equal(out.handoff, undefined);
});
test('long streamed output cannot trigger a context-estimate handoff', async () => {
  const s = setup(), cfg = store.loadConfig(); cfg.providers[0].maxContextChars = 5000; store.saveConfig(cfg);
  behavior = async (p, ctx, opts) => { const text = 'Still working with available quota. '.repeat(400); opts.onDelta(text); assert.equal(opts.signal.aborted, false); return { text }; };
  const out = await start(s); assert.equal(calls.length, 1); assert.equal(out.messages.at(-1).providerId, 'a');
});
test('request and cache token counts cannot be mistaken for remaining plan usage', async () => {
  const s = setup(); behavior = async (p, ctx, opts) => { opts.onActivity({ tool: '_context', tokens: 10000000 }); assert.equal(opts.signal.aborted, false); return { text: 'Finished on the selected model' }; };
  const out = await start(s); assert.equal(calls.length, 1); assert.equal(out.messages.at(-1).providerId, 'a'); assert.equal(out.handoff, undefined);
});
test('quota parsers preserve explicit percent and fraction units', () => {
  const used = n => usage.parseQuotaJson({ usedPercent: n }).windows[0].usedPercent;
  assert.equal(used(1), 1); assert.equal(used(0.98), 0.98);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ usedPercent: 1 })), null);
  assert.equal(usage.parseQuotaJson({ usedFraction: 0.98 }).windows[0].usedPercent, 98);
  assert.equal(usage.parseQuotaJson({ remainingFraction: 1 }).windows[0].usedPercent, 0);
  assert.equal(usage.parseQuotaJson({ remainingPercent: 1 }).windows[0].usedPercent, 99);
  assert.equal(usage.parseQuotaJson({ remainingPercent: '99%' }).windows[0].usedPercent, 1);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ utilization: 1 })), null);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ usage: 1 })), null);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ usedPercent: 97.96 })), null);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ usedFraction: 2 })), null);
  assert.equal(handoffs.quotaReason(usage.parseQuotaJson({ usedPercent: -1 })), null);
  assert.ok(handoffs.quotaReason(usage.parseQuotaJson({ usedPercent: 98 })));
});

// Long chats: what the user said between the first message and the last few must reach the next model.
const longChat = (filler = 'Unrelated answer. ') => {
  const messages = [{ role: 'user', content: 'Build a shop. Refunds are allowed for 30 days.' }, { role: 'assistant', content: 'Orders are done.' },
    { role: 'user', content: 'Change of plan: refunds only for 14 days.' }, { role: 'assistant', content: 'Noted, OLD_REPLY.' }];
  for (let i = 0; i < 40; i++) messages.push({ role: 'user', content: 'Side question ' + i }, { role: 'assistant', content: filler.repeat(50), activity: [{ tool: 'Read', detail: 'file' + i }] });
  return { messages: messages.map((m, i) => ({ id: 'm' + i, ...m })) };
};
test('a handoff summary is made from every user message, oldest first', () => {
  const text = handoffs.source(longChat());
  assert.ok(text.indexOf('30 days') >= 0 && text.indexOf('30 days') < text.indexOf('only for 14 days'));
  for (let i = 0; i < 40; i++) assert.ok(text.includes('Side question ' + i + '\n'), 'message ' + i);
  assert.match(text, /OLD_REPLY/); assert.match(text, /Read: file39/);
});
test('the recorded handoff also keeps what the user said in between', () => {
  const text = handoffs.fallback(longChat(), 'Limit');
  assert.match(text, /30 days/); assert.match(text, /only for 14 days/); assert.match(text, /Latest request: Side question 39/);
});
test('long pasted text is shortened in the middle, short instructions stay whole', () => {
  const s = longChat(); for (let i = 4; i < s.messages.length; i += 2) s.messages[i].content = 'Look at this, START' + i + ' ' + 'x'.repeat(20000) + ' and END' + i;
  for (const text of [handoffs.source(s), handoffs.fallback(s, 'Limit')]) {
    assert.match(text, /only for 14 days/); assert.match(text, /START40/); assert.match(text, /END40/); assert.match(text, /characters left out/);
    assert.ok(text.length < 120000, String(text.length));
  }
});
test('a changed decision survives a handoff in a long chat, with and without a model summary', async () => {
  for (const fail of [false, true]) {
    const s = setup(); s.messages = longChat().messages.map(m => m.role === 'assistant' ? { ...m, providerId: 'a', providerName: 'Alpha' } : m); store.saveSession(s); summariesFail = fail;
    behavior = async (p, ctx) => { if (fail) assert.match(ctx.transcript, /only for 14 days/); return { text: 'Built' }; };
    const out = await start(s, { providerId: 'b', content: 'Now build the refunds.', contextMode: 'compact' });
    assert.equal(out.messages.at(-1).content, 'Built'); assert.equal(out.handoff.generated, !fail);
    assert.match(calls.find(c => /^You summarize/.test(c.ctx.system)).ctx.transcript, /only for 14 days/);
  }
});

test('a decision in a normal message is never cut, even between many long pasted ones', () => {
  const rule = 'Please add a summary function that returns a readable line for each order. ' + 'It should stay short and simple. '.repeat(8) + 'One change: the limit is 14 days after payment, not 30. ' + 'Everything else stays the same. '.repeat(8);
  for (const paste of ['Explain this:\n```js\n' + 'const a = 1;\n'.repeat(400) + '```', 'Explain this: ' + 'a b c '.repeat(900)]) {
    const messages = [{ role: 'user', content: 'Build a shop.' }, { role: 'assistant', content: 'Done.' }, { role: 'user', content: rule }];
    for (let i = 0; i < 40; i++) messages.push({ role: 'assistant', content: 'Answer ' + i }, { role: 'user', content: paste });
    const s = { messages: messages.map((m, i) => ({ id: 'm' + i, ...m })) };
    assert.ok(handoffs.source(s).includes(rule)); assert.ok(handoffs.fallback(s, 'Limit').includes(rule));
    assert.ok(handoffs.fallback(s, 'Limit').length < 60000);
  }
});
test('the instruction is never read as a value of an option that takes a list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-args-')); roots.push(dir);
  const tool = path.join(dir, 'tool.js'); fs.writeFileSync(tool, "console.log(JSON.stringify({ type: 'result', result: JSON.stringify(process.argv.slice(2)) }))");
  const claude = { ...require('../src/core/defaults').defaultConfig().providers.find(p => p.id === 'claude'), command: process.execPath };
  claude.args = [tool, ...claude.args];
  for (const toolArgs of [['--tools', ''], ['--mcp-config', 'x.json'], ['--mcp-config', 'x.json', '--allowedTools', 'mcp__x__*']]) for (const model of ['', 'some-model']) {
    const r = await actual.runProvider(claude, { transcript: 'Hello', messages: [], toolArgs }, { mode: 'edit', model, effort: '', cwd: dir, scratchDir: dir });
    const args = JSON.parse(r.text), at = args.indexOf(toolArgs.at(-2));
    assert.match(args.at(-1), /^Continue the shared conversation/);
    assert.equal(args[at + 1], toolArgs.at(-1)); assert.match(args[at + 2], /^--/, args.join(' '));
  }
});
test('ChatGPT gets a sandbox type on Windows, unless the user chose one', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-codex-')), env = { CODEX_HOME: home }, edit = ['--sandbox', 'workspace-write'];
  const f = (args = edit, win = true) => actual.codexSandbox(args, null, env, win), config = s => fs.writeFileSync(path.join(home, 'config.toml'), s);
  try {
    const added = ['-c', 'windows.sandbox="unelevated"'];
    assert.deepEqual(f(), added); assert.deepEqual(f(['--sandbox', 'read-only']), added);
    assert.deepEqual(f(edit, false), []); assert.deepEqual(f(['--dangerously-bypass-approvals-and-sandbox']), []); assert.deepEqual(f([...edit, '-c', 'windows.sandbox="mxc"']), []);
    for (const s of ['[windows]\r\nsandbox = "elevated"\r\n', 'windows.sandbox = "mxc"', 'windows = { sandbox = "elevated" }', '[features]\nprefer_mxc = true']) { config(s); assert.deepEqual(f(), [], s); }
    for (const s of ['[windows]\n# sandbox = "elevated"\n', '[other]\nsandbox = "x"\n', 'model = "m"\n']) { config(s); assert.deepEqual(f(), added, s); }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
test('a refusal is never used as the handoff, the recorded notes are', async () => {
  // Real answer of ChatGPT to the old request, which lost every decision.
  summaryText = 'I can’t continue the implementation because the final request arrived as quoted conversation text, and it also conflicts with the instruction to reply only with a handoff and not use tools. No implementation or verification was performed.';
  try {
    const s = setup(); s.messages = longChat().messages.slice(0, 4); store.saveSession(s); behavior = async () => ({ text: 'Built' });
    const out = await start(s, { providerId: 'b', content: 'Now build the refunds.', contextMode: 'compact' });
    assert.equal(out.handoff.generated, false); assert.match(calls.at(-1).ctx.transcript, /only for 14 days/); assert.doesNotMatch(calls.at(-1).ctx.transcript, /can’t continue/);
  } finally { summaryText = ''; }
  for (const ok of ['## Task\nBuild', '# Handoff\n\n**Task:** Build', 'Task: build']) assert.ok(handoffs.isSummary(ok), ok);
  for (const no of ['', null, 'I cannot do this task.', 'Created src/refunds.js.']) assert.ok(!handoffs.isSummary(no), String(no));
});
test('the request for a summary never tells the AI to answer the chat', async () => {
  const s = setup(); s.messages = longChat().messages.slice(0, 4); store.saveSession(s); await start(s, { providerId: 'b', contextMode: 'compact' });
  const c = calls.find(x => /^You summarize/.test(x.ctx.system)).ctx;
  assert.ok(c.transcript.lastIndexOf('write the handoff') > c.transcript.lastIndexOf('</conversation>')); assert.ok(c.transcript.indexOf('do not do the task') < c.transcript.indexOf('<conversation>'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-args-')); roots.push(dir);
  const tool = path.join(dir, 'tool.js'); fs.writeFileSync(tool, 'console.log(process.argv.slice(2).join(" "))');
  for (const promptMode of ['stdin', 'file']) {
    const r = await actual.runProvider({ id: 'x', name: 'X', type: 'cli', command: process.execPath, args: [tool, '{instruction}'], promptMode }, c, { mode: 'ask', cwd: dir, scratchDir: dir });
    assert.match(r.text, /Write the handoff described/); assert.doesNotMatch(r.text, /Reply only|Continue the shared/); assert.equal(/standard input/.test(r.text), promptMode === 'stdin');
  }
});
