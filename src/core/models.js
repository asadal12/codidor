'use strict';
// Which models and effort levels each AI offers. Asked live from the tool / API where possible.
const { spawn } = require('child_process');
const plat = require('./platform');

const cache = new Map(); // providerId -> { at, result }
const TTL = 10 * 60 * 1000;

// Exact model IDs (not aliases like "opus"): an outdated Claude Code maps aliases to retired models.
const CLAUDE = {
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest)' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2 (if your plan includes it)' },
    { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5 · 1M context' },
    { id: 'claude-sonnet-5-5[1m]', label: 'Sonnet 5.5 · 1M context' }
  ],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultModel: 'claude-sonnet-5-5',
  source: 'Claude Code'
};
const CLAUDE_ALIASES = { default: 'claude-sonnet-5-5', best: 'claude-opus-5-5', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2', 'opus[1m]': 'claude-opus-5-5[1m]', 'sonnet[1m]': 'claude-sonnet-5-5[1m]' };
const CODEX_FALLBACK = {
  models: [
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' }, { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' }, { id: 'gpt-5.5', label: 'GPT-5.5' }, { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }
  ],
  efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  defaultModel: 'gpt-5.5',
  source: 'fallback'
};
const AGY_EFFORTS = ['low', 'medium', 'high', 'max'];

/** Ask Codex (signed-in account) for its model catalog via `codex app-server` (JSON-RPC over stdio). */
function codexModels() {
  return new Promise(resolve => {
    const file = plat.resolveCommand('codex');
    if (!file) return resolve(null);
    let child; try { child = plat.spawnTool(file, ['app-server'], { cwd: plat.HOME, env: plat.childEnv() }); } catch (_) { return resolve(null); }
    let buf = '', done = false;
    const fin = r => { if (done) return; done = true; clearTimeout(t); plat.killTree(child); resolve(r); };
    const t = setTimeout(() => fin(null), 20000);
    const send = o => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch (_) {} };
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (_) { continue; }
        if (m.id === 0 && (m.result || m.error)) { send({ method: 'initialized' }); send({ method: 'model/list', id: 1, params: { limit: 100, includeHidden: false } }); }
        if (m.id === 1) {
          const data = (m.result && (m.result.data || m.result.models)) || [];
          if (!data.length) return fin(null);
          const effortName = o => typeof o === 'string' ? o : (o.reasoningEffort || o.effort || o.value || o.id);
          const models = data.filter(x => !x.hidden).map(x => ({
            id: x.model || x.id, label: x.displayName || x.model || x.id,
            efforts: (x.supportedReasoningEfforts || []).map(effortName).filter(Boolean),
            defaultEffort: x.defaultReasoningEffort || '', isDefault: !!x.isDefault, description: x.description || ''
          }));
          const def = models.find(x => x.isDefault) || models[0];
          const efforts = [...new Set(models.flatMap(x => x.efforts))];
          return fin({ models, efforts: efforts.length ? efforts : CODEX_FALLBACK.efforts, defaultModel: def && def.id, source: 'your ChatGPT account' });
        }
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', () => fin(null));
    child.on('close', () => fin(null));
    child.stdin.on('error', () => {});
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'codidor', title: 'Codidor', version: '0.3.0' } } });
  });
}

/** `agy models` prints the model slugs available to the signed-in account. */
async function agyModels() {
  const file = plat.resolveCommand('agy');
  if (!file) return null;
  const r = await plat.runCapture(file, ['models'], { timeoutMs: 25000 });
  if (r.code !== 0) return null;
  const text = (r.out || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const seen = new Set(); const models = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/([a-z][a-z0-9]*(?:[-.][a-z0-9]+)+)/i);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    const rest = line.replace(m[1], '').replace(/[│|*•\-–:()\[\]]+/g, ' ').trim();
    models.push({ id: m[1], label: rest ? `${m[1]} · ${rest.slice(0, 40)}` : m[1], isDefault: /default|current|\*/.test(line) });
  }
  return models.length ? { models, efforts: AGY_EFFORTS, source: 'your Google account' } : null;
}

async function apiModels(p) {
  const base = String(p.baseUrl || '').replace(/\/+$/, '');
  const get = async (url, headers) => {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
    try { const r = await fetch(url, { headers, signal: ac.signal }); return r.ok ? r.json() : null; } catch (_) { return null; } finally { clearTimeout(t); }
  };
  let list = null;
  if (p.type === 'openai') {
    const j = await get(`${base}/models`, p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {});
    if (j && Array.isArray(j.data)) list = j.data.map(m => ({ id: m.id, label: m.name || m.id }));
  } else if (p.type === 'anthropic') {
    if (!p.apiKey) return null;
    const j = await get(`${base || 'https://api.anthropic.com/v1'}/models?limit=100`, { 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' });
    if (j && Array.isArray(j.data)) list = j.data.map(m => ({ id: m.id, label: m.display_name || m.id }));
  } else if (p.type === 'gemini') {
    if (!p.apiKey) return null;
    const j = await get(`${base || 'https://generativelanguage.googleapis.com/v1beta'}/models?pageSize=200`, { 'x-goog-api-key': p.apiKey });
    if (j && Array.isArray(j.models)) list = j.models.filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }));
  }
  if (!list || !list.length) return null;
  list.sort((a, b) => a.id.localeCompare(b.id));
  return { models: list, efforts: [], source: 'the API' };
}

/** Models + efforts for one AI. Never throws. */
async function list(p, { refresh } = {}) {
  const c = cache.get(p.id);
  if (!refresh && c && Date.now() - c.at < TTL) return c.result;
  let r = null;
  try {
    if (p.type === 'cli' && p.models === 'claude') r = CLAUDE;
    else if (p.type === 'cli' && p.models === 'codex') r = (await codexModels()) || CODEX_FALLBACK;
    else if (p.type === 'cli' && p.models === 'agy') r = (await agyModels()) || { models: [], efforts: AGY_EFFORTS, source: 'none' };
    else if (p.type !== 'cli') r = await apiModels(p);
  } catch (_) { r = null; }
  r = r || { models: [], efforts: [], source: 'none' };
  cache.set(p.id, { at: Date.now(), result: r });
  return r;
}

/** The model to actually pass: the user's pick, else (for Codex) the account's default, so an outdated model in the tool's own config can't break it. */
async function resolveModel(p) {
  if (p.model && p.type === 'cli' && p.models === 'claude') return CLAUDE_ALIASES[p.model] || p.model;
  if (p.model) return p.model;
  if (p.type === 'cli' && p.models === 'codex') { const r = await list(p); return r.defaultModel || (r.models[0] && r.models[0].id) || CODEX_FALLBACK.defaultModel; }
  if (p.type === 'cli' && p.models === 'claude') return CLAUDE.defaultModel;
  return '';
}

module.exports = { list, resolveModel, clear: () => cache.clear(), CLAUDE_ALIASES };
