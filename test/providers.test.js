'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/core/store');
const a = require('../src/core/attachments');
const { buildContext, buildDelta, personal, runProvider } = require('../src/core/providers');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-wire-')); store.init(root);
const s = store.createSession(null, 'fixture');
const [photo] = a.add(s.id, [{ name: 'screenshot.png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64') }]);
s.messages.push({ id: store.newId(), role: 'user', content: 'Describe this', attachments: [photo] });
for (const stream of ['claude', 'codex']) test(`real ${stream} process receives a photo and emits structured usage`, async () => {
  const p = { id: 'fixture', name: stream, type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), '{mode}', '{instruction}'], promptMode: 'stdin', stream };
  const ctx = buildContext(s, p, {}), events = [];
  const result = await runProvider(p, ctx, { signal: new AbortController().signal, mode: 'ask', cwd: root, scratchDir: path.join(root, 'scratch'), onActivity: e => events.push(e) });
  assert.equal(result.text, 'Image received');
  if (stream === 'claude') { assert.equal(events.find(e => e.tool === '_quota').report.windows[0].usedPercent, 98); assert.equal(events.find(e => e.tool === '_context').tokens, 123); }
});
for (const type of ['openai', 'anthropic', 'gemini']) test(`${type} HTTP payload contains image bytes and no attachment metadata`, async () => {
  const p = { id: 'fixture', name: type, type, model: 'fixture', baseUrl: 'http://localhost/unused', apiKey: 'fixture' };
  const ctx = buildContext(s, p, {}); const original = global.fetch; let body;
  global.fetch = async (url, opts) => { body = JSON.parse(opts.body); const ev = type === 'openai' ? { choices: [{ delta: { content: 'OK' } }] } : type === 'anthropic' ? { type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } } : { candidates: [{ content: { parts: [{ text: 'OK' }] } }] }; return new Response('data: ' + JSON.stringify(ev) + '\n\n'); };
  try { await runProvider(p, ctx, { signal: new AbortController().signal }); } finally { global.fetch = original; }
  const text = JSON.stringify(body); assert.ok(text.includes('iVBOR')); assert.ok(!text.includes('"attachments"'));
});
test('resumed delta carries attachment references and text', () => {
  const ctx = buildDelta(s.messages, { type: 'cli', id: 'fixture' }, { sessionId: s.id }); assert.equal(ctx.attachments[0].id, photo.id); assert.match(ctx.transcript, /Local file:/);
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('CLI cancellation waits for the spawned process to close', async () => {
  const p = { id: 'fixture', name: 'fixture', type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), '--slow', '{mode}', '{instruction}'], promptMode: 'stdin', stream: 'claude' };
  const ac = new AbortController(); let activity = false;
  const ctx = buildContext({ id: s.id, messages: [{ role: 'user', content: 'Slow fixture' }] }, p, {});
  const plat = require('../src/core/platform'), kill = plat.killTree;
  // The host sandbox disallows taskkill. Exercise the close-wait contract using Node's child handle.
  plat.killTree = child => child.kill();
  try {
    await assert.rejects(runProvider(p, ctx, { signal: ac.signal, mode: 'ask', cwd: root, scratchDir: path.join(root, 'slow'), onActivity: e => { if (e.tool === 'Read') { activity = true; ac.abort(); } } }), e => e.kind === 'cancelled');
  } finally { plat.killTree = kill; }
  assert.ok(activity);
});
for (const stream of ['claude', 'codex']) test(`${stream} successful quota-related answers are not limit errors`, async () => {
  const p = { id: 'fixture', name: stream, type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), '--quota-answer', '{mode}', '{instruction}'], promptMode: 'stdin', stream };
  const result = await runProvider(p, buildContext(s, p, {}), { signal: new AbortController().signal, mode: 'ask', cwd: root, scratchDir: path.join(root, 'answer') });
  assert.match(result.text, /quota is healthy/);
});
test('plain successful text mentioning usage limits is not a quota failure', async () => {
  const p = { id: 'fixture', name: 'plain', type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), '--plain-answer'], promptMode: 'stdin' };
  const result = await runProvider(p, buildContext(s, p, {}), { signal: new AbortController().signal, mode: 'ask', cwd: root, scratchDir: path.join(root, 'plain') });
  assert.match(result.text, /quota is healthy/);
});
test('an ambiguous utilization number cannot emit a quota trigger', async () => {
  const p = { id: 'fixture', name: 'claude', type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), '--ambiguous-quota', '{mode}', '{instruction}'], promptMode: 'stdin', stream: 'claude' };
  const events = [];
  await runProvider(p, buildContext(s, p, {}), { signal: new AbortController().signal, mode: 'ask', cwd: root, scratchDir: path.join(root, 'ambiguous'), onActivity: e => events.push(e) });
  assert.equal(events.some(e => e.tool === '_quota'), false);
});
for (const kind of ['plain', 'structured']) test(`${kind} actual usage-limit errors still trigger failover`, async () => {
  const p = { id: 'fixture', name: kind, type: 'cli', command: process.execPath, args: [path.join(__dirname, 'cli-fixture.js'), kind === 'plain' ? '--plain-limit' : '--limit-error', '{mode}', '{instruction}'], promptMode: 'stdin', stream: kind === 'plain' ? undefined : 'claude' };
  await assert.rejects(runProvider(p, buildContext(s, p, {}), { signal: new AbortController().signal, mode: 'ask', cwd: root, scratchDir: path.join(root, kind) }), e => e.kind === 'limit');
});

test('instructions and language from the settings reach the AI, and nothing is added when they are empty', () => {
  assert.equal(personal({}), ''); assert.equal(personal({ language: '', instructions: '  ' }), '');
  const t = personal({ language: 'Deutsch', instructions: 'Keep it short.' }); assert.match(t, /Keep it short\./); assert.match(t, /language: Deutsch/);
});
