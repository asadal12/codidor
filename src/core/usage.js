'use strict';
// Usage per AI: live plan limits where the tool exposes them, plus Codidor's own count of requests and tokens.
const fs = require('fs');
const path = require('path');
const plat = require('./platform');

let FILE = null, data = { events: [], limits: {} };
const KEEP_MS = 31 * 24 * 3600 * 1000;

function init(dataDir) {
  FILE = path.join(dataDir, 'usage.json');
  try { data = Object.assign({ events: [], limits: {} }, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (_) {}
}
let saveT = null;
function persist() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { const cut = Date.now() - KEEP_MS; data.events = data.events.filter(e => e.at > cut); fs.writeFileSync(FILE, JSON.stringify(data), 'utf8'); } catch (_) {} }, 500);
}

/** Record one request. inTok/outTok are estimates (≈ 4 characters per token) unless the tool reported real numbers. */
function record({ providerId, model, inChars, outChars, ok, kind, resetAt, tokens }) {
  const real = tokens && (tokens.in || tokens.out);
  data.events.push({ at: Date.now(), p: providerId, m: model || '', i: real ? tokens.in : Math.round((inChars || 0) / 4), o: real ? tokens.out : Math.round((outChars || 0) / 4), ok: !!ok, k: kind || '', r: real ? 1 : 0 });
  if (kind === 'limit') data.limits[providerId] = { at: Date.now(), resetAt: resetAt || null };
  persist();
}

function stats(providerId) {
  const now = Date.now();
  const win = ms => {
    const ev = data.events.filter(e => e.p === providerId && e.at > now - ms);
    return { requests: ev.length, ok: ev.filter(e => e.ok).length, inTok: ev.reduce((a, e) => a + e.i, 0), outTok: ev.reduce((a, e) => a + e.o, 0) };
  };
  const byModel = {};
  for (const e of data.events) if (e.p === providerId && e.at > now - 7 * 864e5) byModel[e.m || 'default'] = (byModel[e.m || 'default'] || 0) + 1;
  const days = [];
  const start = new Date(); start.setHours(0, 0, 0, 0);
  for (let d = 13; d >= 0; d--) {
    const from = start.getTime() - d * 864e5, to = from + 864e5;
    const ev = data.events.filter(e => e.p === providerId && e.at >= from && e.at < to);
    days.push({ day: from, requests: ev.length, ok: ev.filter(e => e.ok).length, failed: ev.filter(e => !e.ok).length, tokens: ev.reduce((a, e) => a + e.i + e.o, 0) });
  }
  return { h5: win(5 * 36e5), d1: win(864e5), d7: win(7 * 864e5), d30: win(30 * 864e5), byModel, days, lastLimit: data.limits[providerId] || null };
}

/** Codex: ask the signed-in account for its rate limits (5-hour and weekly windows). */
function codexLive() {
  return new Promise(resolve => {
    const file = plat.resolveCommand('codex');
    if (!file) return resolve(null);
    let child; try { child = plat.spawnTool(file, ['app-server'], { cwd: plat.HOME, env: plat.childEnv() }); } catch (_) { return resolve(null); }
    let buf = '', done = false;
    const fin = r => { if (done) return; done = true; clearTimeout(t); plat.killTree(child); resolve(r); };
    const t = setTimeout(() => fin(null), 20000);
    const send = o => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch (_) {} };
    child.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (_) { continue; }
        if (m.id === 0) { send({ method: 'initialized' }); setTimeout(() => send({ method: 'account/rateLimits/read', id: 1, params: {} }), 500); }
        if (m.id === 1) {
          if (m.error || !m.result) return fin({ error: (m.error && m.error.message) || 'No data' });
          const rl = m.result.rateLimits || m.result;
          const win = (w, fallback) => w && typeof w.usedPercent === 'number' ? {
            label: w.windowDurationMins ? (w.windowDurationMins >= 10000 ? 'This week' : w.windowDurationMins >= 1440 ? `${Math.round(w.windowDurationMins / 1440)} days` : `${Math.round(w.windowDurationMins / 60)}-hour window`) : fallback,
            usedPercent: w.usedPercent, resetsAt: w.resetsAt ? (w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt) : null
          } : null;
          const windows = [win(rl.primary, '5-hour window'), win(rl.secondary, 'This week')].filter(Boolean);
          const credits = rl.credits && (rl.credits.balance !== undefined) ? `Credits: ${rl.credits.balance}` : '';
          return fin({ windows, plan: rl.planType || m.result.planType || '', note: credits });
        }
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', () => fin(null)); child.on('close', () => fin(null));
    child.stdin.on('error', () => {});
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'codidor', title: 'Codidor', version: '0.3.0' } } });
  });
}

/** Antigravity: `agy usage --json` (falls back to the plain text report). */
async function agyLive() {
  const file = plat.resolveCommand('agy');
  if (!file) return null;
  let r = await plat.runCapture(file, ['usage', '--json'], { timeoutMs: 25000 });
  if (r.code !== 0) r = await plat.runCapture(file, ['usage'], { timeoutMs: 25000 });
  if (r.code !== 0) return { error: (r.err || r.out || 'Not available').trim().split('\n').slice(-2).join(' ') };
  const text = (r.out || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim();
  let j = null; try { j = JSON.parse(text); } catch (_) {}
  if (!j) return parseQuotaText(text);
  return parseQuotaJson(j);
}

/** Plain-text report: lines like "gemini-3.5-flash   80% remaining   resets in 3h 12m". */
function parseQuotaText(text) {
  const windows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/(\d+(?:\.\d+)?)\s*%/); if (!m) continue;
    const pct = Number(m[1]);
    const used = /remain|left|available/i.test(line) ? 100 - pct : pct;
    let label = line.slice(0, m.index).replace(/[│|:•*–]+/g, ' ').replace(/\b(remaining|used|quota|left)\b/gi, '').trim() || 'Quota';
    let reset = null;
    const r = line.match(/(\d+)\s*h(?:ours?)?(?:\s*(\d+)\s*m)?|(\d+)\s*m(?:in(?:utes?)?)?/i);
    if (/reset/i.test(line) && r) reset = Date.now() + ((Number(r[1] || 0) * 60 + Number(r[2] || r[3] || 0)) * 60000);
    windows.push({ label: label.slice(0, 40), usedPercent: Math.max(0, Math.min(100, used)), resetsAt: reset });
  }
  return windows.length ? { windows } : { facts: String(text).split(/\r?\n/).filter(l => l.trim()).slice(0, 10).map(l => { const [a, ...b] = l.split(/:\s+/); return b.length ? [a.trim(), b.join(': ').trim()] : ['', l.trim()]; }) };
}

/** Read quota buckets out of any JSON shape: snake_case or camelCase, fractions or percents, used or remaining. */
function parseQuotaJson(j) {
  const norm = k => String(k).toLowerCase().replace(/[^a-z]/g, '');
  const USED = ['usedpercent', 'usedpercentage', 'percentused', 'usedpct', 'usedfraction', 'utilization', 'usage', 'usagepercent'];
  const LEFT = ['remainingfraction', 'remainingpercent', 'percentremaining', 'remainingpct', 'remaining', 'quotaremaining', 'fractionremaining', 'left'];
  const RESET_AT = ['resettime', 'resetat', 'resetsat', 'reset', 'resetsattime', 'nextreset'];
  const RESET_IN = ['resetinseconds', 'resetsinseconds', 'secondsuntilreset', 'resetin'];
  const NAME = ['displayname', 'modelname', 'model', 'modelid', 'name', 'label', 'window', 'tier', 'id'];
  const asPct = (v, key) => {
    const explicitPercent = typeof v === 'string' && /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*%\s*$/.test(v);
    if (typeof v !== 'number' && !(typeof v === 'string' && /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*%?\s*$/.test(v))) return null;
    const n = typeof v === 'number' ? v : Number(v.replace('%', '').trim());
    if (!Number.isFinite(n) || n < 0) return null;
    if (explicitPercent || /percent|pct/.test(key)) return n <= 100 ? n : null;
    if (/fraction/.test(key)) return n <= 1 ? n * 100 : null;
    // Bare utilization/usage/remaining values have no reliable unit.
    return null;
  };
  const windows = [];
  const pretty = s => String(s).replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const walk = (o, keyName) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(x => walk(x, keyName));
    const ent = Object.entries(o); const by = {}; for (const [k, v] of ent) by[norm(k)] = v;
    let used = null;
    for (const k of USED) if (by[k] !== undefined && typeof by[k] !== 'object') { used = asPct(by[k], k); if (used !== null) break; }
    if (used === null) for (const k of LEFT) if (by[k] !== undefined && typeof by[k] !== 'object') { const l = asPct(by[k], k); if (l !== null) { used = 100 - l; break; } }
    if (used === null && Number.isFinite(by.used) && by.used >= 0 && Number.isFinite(by.limit) && by.limit > 0) used = by.used / by.limit * 100;
    if (used !== null) {
      let reset = null;
      for (const k of RESET_AT) if (by[k] && typeof by[k] !== 'object') { const t = typeof by[k] === 'number' ? (by[k] < 1e12 ? by[k] * 1000 : by[k]) : Date.parse(by[k]); if (isFinite(t)) { reset = t; break; } }
      if (!reset) for (const k of RESET_IN) if (typeof by[k] === 'number') { reset = Date.now() + by[k] * 1000; break; }
      let name = null; for (const k of NAME) if (typeof by[k] === 'string' && by[k]) { name = by[k]; break; }
      windows.push({ model: by.model || by.modelid || by.modelname || (keyName && /^gemini[\w.-]*$/i.test(keyName) ? keyName : undefined), label: name || (keyName ? pretty(keyName) : 'Quota'), usedPercent: Math.max(0, Math.min(100, used)), resetsAt: reset });
    }
    for (const [k, v] of ent) if (v && typeof v === 'object') walk(v, typeof o.model === 'string' ? o.model : k);
  };
  walk(j);
  const seen = new Set();
  const uniq = windows.filter(w => { const key = w.label + '|' + w.usedPercent; if (seen.has(key)) return false; seen.add(key); return true; });
  if (uniq.length) return { windows: uniq.slice(0, 8) };
  // No quota numbers found: show the readable scalar fields instead of raw JSON.
  const facts = [];
  const flat = (o, pre) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object') { if (facts.length < 12) flat(v, pre ? pre + ' ' + k : k); } else if (facts.length < 12) facts.push([pretty(pre ? pre + ' ' + k : k), String(v)]); } };
  flat(j, '');
  return facts.length ? { facts } : { note: 'Gemini did not report any quota numbers.' };
}

const PAGES = { claude: 'https://claude.ai/settings/usage', codex: 'https://chatgpt.com/codex/settings/usage' };

async function get(cfg) {
  const out = {};
  await Promise.all(cfg.providers.filter(p => p.enabled || data.events.some(e => e.p === p.id)).map(async p => {
    let live = null;
    try {
      if (p.type === 'cli' && p.models === 'codex') live = await codexLive();
      else if (p.type === 'cli' && p.models === 'agy') live = await agyLive();
      else if (p.type === 'cli' && p.models === 'claude') live = { note: 'Claude Code does not share live plan limits with other apps yet. Below is what Codidor counted. For exact numbers open the usage page.' };
    } catch (e) { live = { error: e.message }; }
    out[p.id] = { name: p.name, color: p.color, type: p.type, live, stats: stats(p.id), page: PAGES[p.account] || null };
  }));
  return out;
}

async function liveFor(p) {
  if (p.type !== 'cli') return null;
  if (p.models === 'codex') return codexLive();
  if (p.models === 'agy') return agyLive();
  return null;
}

module.exports = { liveFor, init, record, stats, get, parseQuotaJson, parseQuotaText };
