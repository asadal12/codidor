'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/core/store');
const usage = require('../src/core/usage');
const memory = require('../src/core/memory');
const projects = require('../src/core/projects');
const agents = require('../src/core/agents');
const providerPath = require.resolve('../src/core/providers');
const actual = require(providerPath);
let calls = [], reply = () => 'Ok';
require.cache[providerPath].exports = { ...actual, runProvider: async (p, ctx, opts) => { calls.push({ p: p.id, ctx, opts, text: ctx.transcript }); return { text: await reply(p, ctx), model: 'm', sid: p.type === 'cli' ? `sid-${p.id}` : '' }; } };
const mcp = require('../src/core/mcp'), plugins = require('../src/core/plugins');
mcp.agySync = () => []; mcp.forAI = () => []; mcp.claudeArgs = () => []; mcp.codexArgs = () => []; plugins.mcpServers = () => []; plugins.claudePluginDirs = () => []; plugins.skillsText = () => '';
const engine = require('../src/core/engine');
const roots = []; test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function setup(opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-memory-')), folder = path.join(root, 'shop'); roots.push(root); fs.mkdirSync(folder);
  store.init(root); usage.init(root); memory.init(root); projects.init(root); agents.init(root); usage.liveFor = async () => null; engine.clearCooldowns();
  const cli = (id, name) => ({ id, name, type: 'cli', command: id, args: ['{mode}'], stream: id === 'claude' ? 'claude' : 'codex', models: id, model: 'm', resumeArgs: ['--resume', '{sid}'], enabled: true, maxContextChars: 200000 });
  store.saveConfig({ ...require('../src/core/defaults').defaultConfig(), roundTable: false, providers: [cli('claude', 'Claude'), cli('codex', 'ChatGPT'), { id: 'api', name: 'Api', type: 'openai', model: 'm', enabled: true }], order: ['claude', 'codex', 'api'], defaultProvider: 'claude', ...opts });
  calls = []; reply = () => 'Ok'; return folder;
}
const say = async (session, content, providerId = 'claude', more = {}) => engine.send({ sessionId: session.id, providerId, content, mode: 'ask', ...more }, () => {});

test('a decision from one chat reaches another AI in a new chat, and the user never sees the raw line', async () => {
  const folder = setup(); reply = () => 'Done, orders exist now.\n\n[remember] Refunds: up to 14 days after payment, error code "REFUND_REFUSED".';
  const a = await say(store.createSession(folder, 'claude'), 'Build orders. Refunds later: 14 days.');
  assert.equal(a.messages.at(-1).content, 'Done, orders exist now.'); assert.deepEqual(a.messages.at(-1).remembered, ['Refunds: up to 14 days after payment, error code "REFUND_REFUSED".']);
  assert.doesNotMatch(calls[0].text, /Notes from earlier work/, 'the first chat has nothing to read');
  reply = () => 'Ok'; await say(store.createSession(folder, 'codex'), 'Now build the refunds.', 'codex');
  assert.match(calls.at(-1).text, /1\. Refunds: up to 14 days after payment, error code "REFUND_REFUSED"\./); assert.match(calls.at(-1).text, /Earlier chats are saved as text files in /);
  await say(store.createSession(folder, 'api'), 'Now build the refunds.', 'api');
  assert.match(calls.at(-1).text, /1\. Refunds/); assert.doesNotMatch(calls.at(-1).text, /Earlier chats are saved/, 'an AI without tools is not sent to files');
});
test('new notes do not make a running session start over; only what changed elsewhere is added', async () => {
  const folder = setup(); let s = await say(store.createSession(folder, 'claude'), 'Hello');
  reply = () => 'Fine.\n[remember] Use tabs.'; s = await say(s, 'Always use tabs.'); assert.ok(calls.at(-1).ctx.resume);
  reply = () => 'Ok'; s = await say(s, 'Next'); assert.ok(calls.at(-1).ctx.resume); assert.doesNotMatch(calls.at(-1).text, /notes changed|Use tabs/, 'its own note is not sent back');
  await new Promise(r => setTimeout(r, 5));
  reply = () => 'Ok\n[remember] The API runs on port 4100.'; await say(store.createSession(folder, 'codex'), 'Port 4100', 'codex');
  memory.edit(folder, { n: 1, remove: true }); reply = () => 'Ok'; s = await say(s, 'Go on');
  assert.ok(calls.at(-1).ctx.resume); assert.match(calls.at(-1).text, /2\. The API runs on port 4100\.\nNo longer valid: Use tabs\./);
  s = await say(s, 'And again'); assert.doesNotMatch(calls.at(-1).text, /4100/, 'said once');
});
test('a correction replaces the note, a regenerated answer takes its notes back', async () => {
  const folder = setup(); memory.edit(folder, { text: 'Limit is 30 days.' }); memory.edit(folder, { text: 'Use CSV.' });
  reply = () => 'Changed.\n- **[remember 1]** Limit is 14 days.'; let s = await say(store.createSession(folder, 'claude'), '14 days, not 30');
  assert.deepEqual(memory.get(folder).notes.map(n => n.text), ['Use CSV.', 'Limit is 14 days.']);
  reply = () => 'Hm.'; s = await engine.send({ sessionId: s.id, providerId: 'claude', retry: true, mode: 'ask' }, () => {});
  assert.ok(memory.get(folder).notes.some(n => n.text === 'Limit is 30 days.')); assert.ok(!memory.get(folder).notes.some(n => /14/.test(n.text)));
  memory.add(folder, [{ n: null, text: 'use csv.' }, { n: 99, text: 'Unknown number' }]); assert.deepEqual(memory.get(folder).notes.map(n => n.text).sort(), ['Limit is 30 days.', 'Unknown number', 'Use CSV.']);
});
test('the notes stay small, the newest ones win', () => {
  const folder = setup(); for (let i = 1; i <= 60; i++) memory.edit(folder, { text: `Rule ${i}: ${'x'.repeat(90)}` });
  const t = memory.index(folder, { canRead: true }); assert.ok(t.length < 2700, `${t.length}`); assert.match(t, /60\. Rule 60/); assert.doesNotMatch(t, /\n1\. Rule 1:/); assert.match(t, /\d+ older notes are in /);
});
test('earlier chats can be searched: decisions word for word, long code left out, deleted with the chat', async () => {
  const folder = setup(), old = store.createSession(folder, 'claude'); old.title = 'Plan / invoices';
  old.messages.push({ id: 'u1', role: 'user', content: 'Invoices are due after 21 days.\n```js\n' + 'code();\n'.repeat(200) + '```', at: Date.now() }, { id: 'a1', role: 'assistant', content: 'Ok', providerName: 'Claude', thoughts: 'SECRET THOUGHT', activity: [{ tool: 'Edit', detail: 'src/a.js' }, { tool: 'Run', detail: 'npm test' }], at: Date.now() }); store.saveSession(old);
  await say(store.createSession(folder, 'codex'), 'Hi', 'codex'); const dir = memory.chatsDir(folder), files = fs.readdirSync(dir); assert.equal(files.length, 2, 'chats from before the memory are there too');
  const text = fs.readFileSync(path.join(dir, files.find(f => f.includes('plan-invoices'))), 'utf8');
  assert.match(text, /Invoices are due after 21 days\./); assert.match(text, /Changed files: src\/a\.js\nCommands: npm test/); assert.doesNotMatch(text, /SECRET THOUGHT/); assert.ok(text.length < 900);
  memory.forgetChat(folder, old.id); assert.equal(fs.readdirSync(dir).length, 1);
});
test('passwords and keys are never written down', async () => {
  const folder = setup(); reply = () => 'Ok\n[remember] The API key is sk-proj-abcdefghijklmnop1234567890 and password: hunter22x';
  await say(store.createSession(folder, 'claude'), 'My token=ghp_abcdefghijklmnopqrstuvwxyz123456 and postgres://me:pa55word@host/db');
  const all = [JSON.stringify(memory.get(folder)), ...fs.readdirSync(memory.chatsDir(folder)).map(f => fs.readFileSync(path.join(memory.chatsDir(folder), f), 'utf8'))].join('\n');
  for (const s of ['sk-proj', 'hunter22x', 'ghp_', 'pa55word']) assert.ok(!all.includes(s), s); assert.match(all, /\[hidden\]/);
  assert.equal(memory.redact('Keys ending with "secret" or "token" are shown as "***". The token is optional.'), 'Keys ending with "secret" or "token" are shown as "***". The token is optional.');
});
test('off means off: per project and for everything', async () => {
  const folder = setup(); memory.edit(folder, { text: 'Use tabs.' }); memory.edit(folder, { off: true }); reply = () => 'Ok\n[remember] X'; await say(store.createSession(folder, 'claude'), 'Hi');
  assert.doesNotMatch(calls.at(-1).text, /\[remember\]|Use tabs/); assert.equal(memory.get(folder).notes.length, 1); assert.equal(memory.get(folder).chats, 0);
  const other = setup({ memory: false }); await say(store.createSession(other, 'claude'), 'Hi'); assert.doesNotMatch(calls.at(-1).text, /Project memory/);
  await say(store.createSession(null, 'claude'), 'Hi'); assert.doesNotMatch(calls.at(-1).text, /Project memory/);
});
test('when the AI writes nothing down, a clear decision is kept in the user\'s words', async () => {
  const folder = setup(); await say(store.createSession(folder, 'claude'), 'Build orders.\n\nWe decided that refunds end after 14 days.\n\nWhy does it never work, as we decided?');
  assert.deepEqual(memory.get(folder).notes.map(n => n.text), ['The user said: We decided that refunds end after 14 days.']);
  assert.deepEqual(memory.ownWords('It never works. Always the same.'), []); assert.equal(memory.ownWords('Ab jetzt gilt: Rechnungen nach 21 Tagen.').length, 1); assert.equal(memory.ownWords('Wir haben uns gestern für Blau entschieden.').length, 1);
  reply = () => 'Ok\n[remember] Refunds end after 10 days.'; await say(store.createSession(folder, 'claude'), 'We decided on 10 days now.'); assert.equal(memory.get(folder).notes.at(-1).text, 'Refunds end after 10 days.'); assert.equal(memory.get(folder).notes.length, 2, 'never both');
});
test('a guessed number never wipes out another rule', () => {
  const folder = setup(), a = { sid: 'chat', msg: '1' }, notes = () => memory.get(folder).notes.map(n => n.text);
  memory.add(folder, ['Booking rules for later: two bookings in the same room need a break of at least 15 minutes between them.', 'A booking may last 4 hours at most. Longer ones are refused with an Error.'].map(text => ({ n: null, text })), a);
  memory.add(folder, [{ n: 2, text: 'Booking rules for later: two bookings in the same room need a break of at least 10 minutes (changed from 15).' }], { ...a, msg: '2' });
  assert.deepEqual(notes(), ['A booking may last 4 hours at most. Longer ones are refused with an Error.', 'Booking rules for later: two bookings in the same room need a break of at least 10 minutes (changed from 15).']);
});
test('a rule said again with another value replaces the old one, but only in the same chat', async () => {
  const folder = setup(), rule = d => `Ok\n[remember] Refunds are allowed up to ${d} days after payment; keep a 5% fee rounded down; the id starts with "RF-".`;
  reply = () => rule(30); let s = await say(store.createSession(folder, 'claude'), 'Plan'); reply = () => rule(14); s = await say(s, '14, not 30');
  assert.equal(memory.get(folder).notes.length, 1); assert.match(memory.get(folder).notes[0].text, /14 days/);
  reply = () => rule(10); await say(store.createSession(folder, 'claude'), 'Plan'); assert.equal(memory.get(folder).notes.length, 2);
  memory.add(folder, [{ n: null, text: 'Button A is red.' }], { sid: 'x', msg: '1' }); memory.add(folder, [{ n: null, text: 'Button B is red.' }], { sid: 'x', msg: '2' }); assert.equal(memory.get(folder).notes.length, 4);
});
test('only real notes are taken out of an answer', () => {
  const t = 'Write it like this:\n```\n[remember] an example\n```\nI remember that.'; assert.deepEqual(memory.split(t), { text: t, found: [] });
  assert.deepEqual(memory.split('A\n\n* `[remember] Port is 80`\n\nB').found, [{ n: null, text: 'Port is 80' }]);
});
test('Claude may read the earlier chats, and they move along with the project', async () => {
  const folder = setup(); await say(store.createSession(folder, 'claude'), 'Hi'); assert.deepEqual(calls[0].ctx.toolArgs.slice(0, 2), ['--add-dir', memory.dirFor(folder)]);
  memory.edit(folder, { text: 'Use tabs.' }); const to = folder + '2'; fs.mkdirSync(to); memory.move(folder, to); assert.equal(memory.get(to).notes[0].text, 'Use tabs.'); assert.equal(memory.get(folder).notes.length, 0);
});
