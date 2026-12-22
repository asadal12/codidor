'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const models = require('../src/core/models');
const ids = l => l.map(x => x.id);

test('Opus 5.6 and Sonnet 5.6 are offered, also when Claude Code reports nothing or is older', () => {
  for (const reported of [null, [], [{ value: 'opus', resolvedModel: 'claude-opus-5-5' }, { value: 'claude-opus-5', resolvedModel: 'claude-opus-5' }]])
    assert.deepEqual(ids(models.mergeClaude(reported)).slice(0, 4), ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5']);
});

test('a newer model reported by Claude Code appears by itself, first in its group', () => {
  const l = models.mergeClaude([{ value: 'opus[1m]', resolvedModel: 'claude-opus-5-7[1m]', supportedEffortLevels: ['low', 'high'] }, { value: 'claude-haiku-4-5-20251001' }, { value: 'default' }, null]);
  assert.deepEqual(ids(l).filter(x => /opus/.test(x)), ['claude-opus-5-7', 'claude-opus-5-6']);
  assert.deepEqual([l[0].label, l[0].efforts], ['Opus 5.7', ['low', 'high']]);
  assert.equal(l.find(x => x.id === 'claude-haiku-4-5-20251001').label, 'Haiku 4.5');
});

test('short names mean the newest model; a chosen model stays; a rejected one falls back', async () => {
  const p = model => ({ id: 'claude', type: 'cli', models: 'claude', model });
  assert.equal(await models.resolveModel(p('opus')), 'claude-opus-5-6');
  assert.equal(await models.resolveModel(p('best')), 'claude-opus-5-6');
  assert.equal(await models.resolveModel(p('')), 'claude-sonnet-5-6');
  assert.equal(await models.resolveModel(p('claude-opus-5-5')), 'claude-opus-5-5');
  assert.equal(models.claudeFallback('claude-opus-5-6'), 'claude-opus-5-5');
  assert.equal(models.claudeFallback('claude-opus-5-5'), 'claude-sonnet-5-5');
  assert.equal(models.claudeFallback('claude-sonnet-5-6'), 'claude-sonnet-5-5');
});
