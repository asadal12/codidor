'use strict';
// Which models and effort levels each AI offers. Asked live from the tool / API where possible.
const os = require('os');
const plat = require('./platform');

const cache = new Map(); // providerId -> { at, result }
const TTL = 10 * 60 * 1000;

// Exact model IDs (not aliases like "opus"): an outdated Claude Code maps aliases to older models.
// This list is always offered. Newer models are added by asking Claude Code itself (claudeModels).
const CLAUDE = {
  models: [
    { id: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest)' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2 (if your plan includes it)' }
  ],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultModel: 'claude-sonnet-5-6',
  source: 'Claude Code'
};
const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];
const parseClaude = id => { const x = String(id || '').match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/); return x && { family: x[1], v: +x[2] * 100 + +(x[3] || 0) }; };
let known = CLAUDE.models;

/** Built-in models plus what Claude Code reports: sorted, the two newest of each kind. */
function mergeClaude(reported) {
  const all = CLAUDE.models.slice();
  for (const x of reported || []) {
    const id = String((x && (x.resolvedModel || x.value)) || '').replace(/\[1m\]$/, ''), p = parseClaude(id);
    if (!p) continue;
    const efforts = Array.isArray(x.supportedEffortLevels) ? x.supportedEffortLevels.filter(e => typeof e === 'string') : [];
    const at = all.findIndex(y => y.id === id);
    if (at >= 0) { if (efforts.length) all[at] = { ...all[at], efforts }; continue; }
    const name = `${p.family[0].toUpperCase() + p.family.slice(1)} ${Math.floor(p.v / 100)}${p.v % 100 ? '.' + p.v % 100 : ''}`;
    all.push({ id, label: name, ...(efforts.length ? { efforts } : {}) });
  }
  const rank = f => { const i = FAMILIES.indexOf(f); return i < 0 ? FAMILIES.length : i; }, seen = {};
  return all.map(x => ({ x, p: parseClaude(x.id) }))
    .sort((a, b) => rank(a.p.family) - rank(b.p.family) || a.p.family.localeCompare(b.p.family) || b.p.v - a.p.v)
    .filter(({ p }) => (seen[p.family] = (seen[p.family] || 0) + 1) <= 2).map(({ x }) => x);
}

/** Ask Claude Code which models it knows. No message is sent, so this uses no tokens. */
function claudeModels() {
  return new Promise(resolve => {
    const file = plat.resolveCommand('claude');
    if (!file) return resolve(null);
    let child; try { child = plat.spawnTool(file, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config'], { cwd: os.tmpdir(), env: plat.childEnv() }); } catch (_) { return resolve(null); }
    let buf = '', done = false;
    const fin = r => { if (done) return; done = true; clearTimeout(t); plat.killTree(child); resolve(r); };
    const t = setTimeout(() => fin(null), 15000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (_) { continue; }
        if (!m || m.type !== 'control_response') continue;
        const list = m.response && m.response.response && m.response.response.models;
        return fin(Array.isArray(list) ? list : null);
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', () => fin(null));
    child.on('close', () => fin(null));
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }) + '\n');
  });
}

/** "opus" → the exact ID of the newest Opus. Returns null when it isn't a short name. */
function claudeAlias(name) {
  if (name === 'default') return CLAUDE.defaultModel;
  const family = name === 'best' ? 'opus' : String(name || '').replace(/\[1m\]$/, '');
  const hit = FAMILIES.includes(family) && known.find(x => parseClaude(x.id).family === family);
  return hit ? hit.id : null;
}
/** What to try when Claude rejects a model: Opus 5.5 for the newer Opus, else Sonnet 5.5. */
const claudeFallback = id => /^claude-opus-5-([6-9]|\d\d)$/.test(id) ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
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
    if (p.type === 'cli' && p.models === 'claude') { known = mergeClaude(await claudeModels()); r = { ...CLAUDE, models: known }; }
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
  if (p.model && p.type === 'cli' && p.models === 'claude') return claudeAlias(p.model) || p.model;
  if (p.model) return p.model;
  if (p.type === 'cli' && p.models === 'codex') { const r = await list(p); return r.defaultModel || (r.models[0] && r.models[0].id) || CODEX_FALLBACK.defaultModel; }
  if (p.type === 'cli' && p.models === 'claude') return CLAUDE.defaultModel;
  return '';
}

/**
 * Roughly how capable a model is: 3 = large, 2 = medium, 1 = small, 0 = unknown. Only used to decide how much of the chat
 * the next AI should get, so a wrong guess costs a few tokens, never the work.
 */
function strength(id) {
  const m = String(id || '').toLowerCase();
  if (!m) return 0;
  if (/haiku|(^|[-_.])(mini|nano|lite|luna|small|tiny|reserve)([-_.]|$)/.test(m)) return 1;
  if (/sonnet|(^|[-_.])(flash|terra|medium)([-_.]|$)/.test(m)) return 2;
  if (/opus|fable|mythos|(^|[-_.])(pro|sol|ultra|large)([-_.]|$)|^gpt-\d+(\.\d+)?(-codex)?$/.test(m)) return 3;
  return 0;
}
/** true = the next model is clearly weaker than the one before. */
const weaker = (from, to) => { const a = strength(from), b = strength(to); return !!(a && b && b < a); };

module.exports = { strength, weaker, list, resolveModel, clear: () => cache.clear(), mergeClaude, claudeAlias, claudeFallback };
