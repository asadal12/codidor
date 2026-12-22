'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agents = require('../src/core/agents');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-agents-')); agents.init(root); test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const WISH = 'I want an agent that checks my texts for spelling mistakes. Show me what you changed.';

test('one sentence becomes an agent, written by the AI', async () => {
  let asked = '';
  const r = await agents.draft(WISH, async p => { asked = p; return { provider: 'Claude', text: 'Here it is:\n```json\n[{"name":"Spell Checker","description":"Fixes spelling.","instructions":"Correct spelling only. List every change.","mode":"edit","ai":"codex","model":"x"}]\n```' }; });
  assert.match(asked, /checks my texts for spelling mistakes/); assert.equal(r.by, 'Claude');
  assert.deepEqual([r.agent.name, r.agent.description, r.agent.mode], ['Spell Checker', 'Fixes spelling.', 'edit']); assert.deepEqual([r.agent.ai, r.agent.model], ['', ''], 'the AI does not choose another AI or model');
});
test('without an AI, or if it fails, the own words are used', async () => {
  for (const ask of [null, async () => { throw new Error('Usage limit reached'); }, async () => ({ text: 'Sorry, no.' }), async () => ({ text: '[]' })]) {
    const r = await agents.draft(WISH, ask); assert.equal(r.agent.instructions, WISH); assert.equal(r.agent.name, 'Checks my texts for'); assert.equal(!!r.error, !!ask); assert.equal(r.by, undefined); assert.equal(r.agent.mode, '');
  }
  await assert.rejects(agents.draft('  ', null), /Write what/); assert.equal(agents.fromWish('Agent').name, 'Agent'); assert.equal(agents.fromWish('Übersetze meine Texte ins Englische').name, 'Übersetze meine Texte ins');
});
test('a name and a task are enough to save an agent', () => {
  const a = agents.save({ name: ' Spell Checker ', instructions: '# Job\nFix spelling. Never change the meaning.' });
  assert.deepEqual([a.name, a.description, a.scope, a.claudeSubagent], ['Spell Checker', 'Fix spelling.', 'global', false]); assert.match(a.color, /^#[0-9a-f]{6}$/);
  const b = agents.save({ ...a, instructions: 'Fix grammar.', mode: 'ask' }); assert.equal(b.id, a.id); assert.equal(b.color, a.color); assert.equal(b.mode, 'ask'); assert.equal(agents.list(null).length, 1);
});
test('every ready agent has a short text, which is not saved in the file', () => {
  for (const t of agents.TEMPLATES) { assert.ok(t.short && t.short.length < 40, t.name); const a = agents.save({ ...t, scope: 'global' }); assert.equal(a.description, t.description); assert.doesNotMatch(fs.readFileSync(a.file, 'utf8'), /^short:/m); }
});
