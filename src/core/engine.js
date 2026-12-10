'use strict';
// Chat engine: sends the shared conversation to the chosen AI and switches automatically when one runs out.
const path = require('path');
const fs = require('fs');
const store = require('./store');
const { runProvider, buildContext, ProviderError } = require('./providers');
const models = require('./models');
const agents = require('./agents');
const usage = require('./usage');
const projects = require('./projects');

/** Run one AI with its chosen model and effort. Retries without the effort flag if the tool doesn't know it. */
async function runOne(p, ctx, opts, emit) {
  let model = await models.resolveModel(p);
  let effort = p.effort || '';
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await runProvider(p, ctx, Object.assign({}, opts, { model, effort }));
      if (r && typeof r === 'object') return { text: r.text, model: r.model || model, effort, usage: r.usage };
      return { text: r, model, effort };
    } catch (e) {
      if (e.kind === 'badflag' && effort) { emit && emit({ type: 'info', text: `${p.name} doesn't accept effort "${effort}", using its default effort.` }); effort = ''; continue; }
      if (e.kind === 'model' && p.type === 'cli' && p.models === 'claude' && model !== 'claude-sonnet-5-5') { emit && emit({ type: 'info', text: `Claude rejected "${model}", trying Sonnet 5.5.` }); model = 'claude-sonnet-5-5'; continue; }
      if (e.kind === 'model' && p.type === 'cli' && p.models === 'claude') e.message += ' Your Claude Code is probably outdated: open AI accounts and click "Update".';
      throw e;
    }
  }
}

const cooldowns = {};
const running = new Map();
const isCooling = id => (cooldowns[id] || 0) > Date.now();
const providerById = (cfg, id) => cfg.providers.find(p => p.id === id);
const shortMsg = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 220);
const KIND_TEXT = { limit: 'hit its usage limit', auth: 'is not signed in', missing: 'is not installed', model: 'can\'t use the selected model', badflag: 'rejected a setting', error: 'failed' };

function activeCooldowns() {
  const now = Date.now(); const out = {};
  for (const [id, t] of Object.entries(cooldowns)) if (t > now) out[id] = t; else delete cooldowns[id];
  return out;
}
function clearCooldowns() { for (const k of Object.keys(cooldowns)) delete cooldowns[k]; }

function pickNext(cfg, tried) {
  for (const id of cfg.order) {
    const p = providerById(cfg, id);
    if (p && p.enabled && !tried.has(id) && !isCooling(id)) return p;
  }
  return null;
}

async function runWithFailover(session, startId, { emit, signal, extraUser, ctxOpts, overrides }) {
  const cfg = store.loadConfig();
  const tried = new Set(); const notices = []; const attempts = [];
  let p = providerById(cfg, startId) || pickNext(cfg, tried);
  if (p && cfg.autoSwitch && isCooling(p.id)) {
    tried.add(p.id);
    const next = pickNext(cfg, tried);
    if (next) { const n = { text: `${p.name} is still out of usage, so ${next.name} answered instead.`, kind: 'limit' }; notices.push(n); emit({ type: 'switch', ...n, to: next.id }); p = next; }
  }
  const folder = ctxOpts.folder && fs.existsSync(ctxOpts.folder) ? ctxOpts.folder : null;
  while (p) {
    tried.add(p.id);
    if (overrides && overrides[p.id]) p = Object.assign({}, p, overrides[p.id]);
    emit({ type: 'start', providerId: p.id, name: p.name, color: p.color });
    let got = false;
    try {
      const ctx = buildContext(session, p, Object.assign({}, ctxOpts, { folder, extraUser }));
      emit({ type: 'model', model: await models.resolveModel(p), effort: p.effort || '' });
      const activity = [];
      const r = await runOne(p, ctx, {
        onActivity: a => { if (a.tool === 'model') { emit({ type: 'model', model: a.detail, effort: p.effort || '' }); return; } if (activity.length < 300) activity.push(a); emit({ type: 'activity', ...a }); },
        signal, mode: ctxOpts.mode || 'ask',
        cwd: folder || store.scratch(session.id + (ctxOpts.scratchKey ? '-' + ctxOpts.scratchKey : '')),
        scratchDir: store.scratch(session.id + (ctxOpts.scratchKey ? '-' + ctxOpts.scratchKey : '')),
        onDelta: d => { got = true; emit({ type: 'delta', text: d }); }
      }, emit);
      delete cooldowns[p.id];
      usage.record({ providerId: p.id, model: r.model, inChars: ctx.transcript.length, outChars: r.text.length, ok: true, tokens: r.usage });
      return { provider: p, text: r.text, model: r.model, effort: r.effort, notices, activity };
    } catch (e) {
      if ((signal && signal.aborted) || e.kind === 'cancelled') throw new ProviderError('cancelled', 'Stopped.');
      const kind = e.kind || 'error';
      attempts.push(`${p.name}: ${shortMsg(e.message)}`);
      if (kind === 'limit') cooldowns[p.id] = e.resetAt && e.resetAt > Date.now() ? e.resetAt : Date.now() + (Number(cfg.cooldownMinutes) || 60) * 60000;
      usage.record({ providerId: p.id, model: p.model, inChars: 0, outChars: 0, ok: false, kind, resetAt: e.resetAt });
      if (got) emit({ type: 'reset' });
      const next = cfg.autoSwitch ? pickNext(cfg, tried) : null;
      if (!next) { const err = new ProviderError(kind, attempts.join('\n')); err.providerName = p.name; throw err; }
      const n = { text: `${p.name} ${KIND_TEXT[kind] || 'failed'} → switched to ${next.name}. (${shortMsg(e.message).slice(0, 160)})`, kind, pid: p.id };
      notices.push(n); emit({ type: 'switch', ...n, to: next.id });
      p = next;
    }
  }
  throw new ProviderError('error', 'No AI is enabled. Open AI accounts or Settings and enable at least one.');
}

/** Send a message (or regenerate). emit(ev) streams progress. Resolves with the saved session. */
async function send({ sessionId, content, providerId, retry, mode, activeFile, selection, model, effort, agentId, team }, emit) {
  let session = store.getSession(sessionId);
  if (!session) throw new Error('Chat not found');
  if (running.has(sessionId)) throw new Error('This chat is still waiting for an answer.');
  const cfg = store.loadConfig();
  providerId = providerId || session.providerId || cfg.defaultProvider;
  if (retry) {
    while (session.messages.length && session.messages[session.messages.length - 1].role !== 'user') session.messages.pop();
    if (!session.messages.length) throw new Error('Nothing to regenerate.');
  } else {
    content = String(content || '').trim();
    if (!content) throw new Error('Empty message');
    session.messages.push({ id: store.newId(), role: 'user', content, at: Date.now(), mode, file: activeFile || undefined, agentId: agentId || undefined, team: team && team.length ? team : undefined });
    if (session.title === 'New chat') session.title = content.replace(/\s+/g, ' ').slice(0, 60);
  }
  session.providerId = providerId;
  store.saveSession(session);
  emit({ type: 'session', session });

  const ac = new AbortController(); running.set(sessionId, ac);
  const finalize = (extra, patch) => { const f = store.getSession(sessionId) || session; f.messages.push(...extra); Object.assign(f, patch || {}); return store.saveSession(f); };
  try {
    const agent = agentId ? agents.get(agentId, session.folder) : null;
    const overrides = {};
    if (model !== undefined || effort !== undefined) overrides[providerId] = { model: model || '', effort: effort || '' };
    const projText = projects.contextFor(session.folder);
    let extraSystem = [projText, agent ? roleText(agent) : ''].filter(Boolean).join('\n\n');
    const subMsgs = [];
    if (team && team.length) {
      const reports = await runTeam(session, team, { emit, signal: ac.signal, folder: session.folder, activeFile, selection, fallbackProvider: providerId, projText });
      for (const rep of reports) subMsgs.push({ id: store.newId(), role: 'subagent', content: rep.text, error: rep.error || undefined, agentName: rep.name, providerId: rep.providerId, providerName: rep.providerName, model: rep.model, at: Date.now() });
      const ok = reports.filter(r => !r.error);
      extraSystem += `\n\n## Reports from your subagents\nYou are the lead. These subagents worked on the user's latest request in parallel. Use their reports to give the final answer${mode !== 'ask' ? ' and make the needed changes' : ''}. Resolve disagreements, keep what is correct, and say briefly which subagent contributed what if it helps the user.\n\n` +
        (ok.length ? ok.map(r => `### ${r.name} (${r.providerName})\n${r.text}`).join('\n\n') : '(All subagents failed. Answer on your own.)');
      emit({ type: 'leadStart' });
    }
    const r = await runWithFailover(session, providerId, { emit, signal: ac.signal, overrides, ctxOpts: { folder: session.folder, activeFile, selection, mode, extraSystem: extraSystem.trim() } });
    const notices = r.notices.map(n => ({ id: store.newId(), role: 'notice', content: n.text, kind: n.kind, pid: n.pid, at: Date.now() }));
    const msg = { id: store.newId(), role: 'assistant', content: r.text, providerId: r.provider.id, providerName: r.provider.name, model: r.model || undefined, effort: r.effort || undefined, activity: r.activity && r.activity.length ? r.activity : undefined, mode, agentName: agent ? agent.name : undefined, agentColor: agent ? agent.color : undefined, at: Date.now() };
    const saved = finalize([...subMsgs, ...notices, msg], { providerId: r.provider.id });
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns() });
    return saved;
  } catch (e) {
    const cancelled = e.kind === 'cancelled';
    const msg = cancelled ? { id: store.newId(), role: 'notice', content: 'Stopped.', at: Date.now() }
      : { id: store.newId(), role: 'assistant', error: true, kind: e.kind, content: e.message, providerName: e.providerName || 'AI', at: Date.now() };
    const saved = finalize([msg]);
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns(), error: cancelled ? null : e.message });
    return saved;
  } finally { running.delete(sessionId); }
}

function roleText(a) {
  return `## Your role: ${a.name}\n${a.instructions || a.description || ''}`.trim();
}

/** Subagents: each runs on its own AI (in parallel, read-only) and writes a report for the lead. */
async function runTeam(session, team, { emit, signal, folder, activeFile, selection, fallbackProvider, projText }) {
  const cfg = store.loadConfig();
  const list = team.map(id => agents.get(id, folder)).filter(Boolean).slice(0, 6);
  emit({ type: 'team', members: list.map(a => ({ key: a.id, name: a.name, color: a.color })) });
  return Promise.all(list.map(async a => {
    const pid = (a.ai && cfg.providers.some(p => p.id === a.ai && p.enabled)) ? a.ai : fallbackProvider;
    const ov = { [pid]: {} };
    if (a.model) ov[pid].model = a.model;
    if (a.effort) ov[pid].effort = a.effort;
    const sub = ev => {
      if (ev.type === 'start') emit({ type: 'sub', key: a.id, state: 'working', provider: ev.name, color: ev.color });
      if (ev.type === 'switch') emit({ type: 'sub', key: a.id, state: 'switch', text: ev.text });
    };
    const extraSystem = `${projText ? projText + '\n\n' : ''}${roleText(a)}\n\nYou are working as a SUBAGENT for a lead assistant, in parallel with other subagents. Handle the user's latest request from the point of view of your role and write a concise, concrete report for the lead: findings, proposed changes (with file names and code where useful), risks. Do NOT modify any files or run commands; the lead will make the changes.`;
    try {
      const r = await runWithFailover(session, pid, { emit: sub, signal, overrides: ov, ctxOpts: { folder, activeFile, selection, mode: 'ask', extraSystem, scratchKey: a.slug } });
      emit({ type: 'sub', key: a.id, state: 'done', provider: r.provider.name, text: r.text });
      return { name: a.name, text: r.text, providerId: r.provider.id, providerName: r.provider.name, model: r.model };
    } catch (e) {
      if (e.kind === 'cancelled') throw e;
      emit({ type: 'sub', key: a.id, state: 'error', text: e.message });
      return { name: a.name, text: e.message, error: true, providerName: 'AI' };
    }
  }));
}

function cancel(sessionId) { const ac = running.get(sessionId); if (ac) ac.abort(); }

async function compact(sessionId) {
  const session = store.getSession(sessionId);
  if (!session) throw new Error('Chat not found');
  if (running.has(sessionId)) throw new Error('Wait for the current answer first.');
  const real = session.messages.filter(m => (m.role === 'user' || m.role === 'assistant') && !m.error);
  if (real.length < 2) throw new Error('Not enough conversation to compact yet.');
  const ac = new AbortController(); running.set(sessionId, ac);
  try {
    const ask = 'Write a compact but complete summary of our whole conversation so far, so another assistant can continue without losing anything important: goal, key facts and decisions, files and code involved, open questions, and what was being worked on last. Output only the summary. Do not change any files.';
    const r = await runWithFailover(session, session.providerId, { emit: () => {}, signal: ac.signal, extraUser: ask, ctxOpts: { folder: session.folder, mode: 'ask', extraSystem: projects.contextFor(session.folder) } });
    const f = store.getSession(sessionId);
    f.summary = { text: r.text, afterId: real[real.length - 1].id, by: r.provider.name, at: Date.now() };
    f.messages.push({ id: store.newId(), role: 'notice', content: `Context compacted by ${r.provider.name}. Older messages are now sent as a summary.`, at: Date.now() });
    return { session: store.saveSession(f), cooldowns: activeCooldowns() };
  } finally { running.delete(sessionId); }
}

async function test(providerId) {
  const cfg = store.loadConfig();
  const p = providerById(cfg, providerId); if (!p) throw new Error('Unknown AI');
  const fake = { id: 'test', messages: [{ id: 'x', role: 'user', content: 'This is a connection test. Reply with exactly: OK' }] };
  const t0 = Date.now(); const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 120000);
  try {
    const r = await runOne(Object.assign({}, p, { timeoutSec: 120 }), buildContext(fake, p, {}),
      { signal: ac.signal, mode: 'ask', cwd: store.scratch('_test'), scratchDir: store.scratch('_test') });
    return { ok: true, text: r.text.slice(0, 300), model: r.model, ms: Date.now() - t0 };
  } catch (e) { return { ok: false, kind: e.kind, error: e.message, ms: Date.now() - t0 }; }
  finally { clearTimeout(timer); }
}

/** One prompt outside any chat (used to design agents from a document). */
async function oneShot(providerId, prompt, { model, effort, folder } = {}) {
  const fake = { id: 'gen' + Date.now().toString(36), messages: [{ id: 'q', role: 'user', content: prompt }] };
  const ov = {}; if (model !== undefined || effort !== undefined) ov[providerId] = { model: model || '', effort: effort || '' };
  const r = await runWithFailover(fake, providerId, { emit: () => {}, overrides: ov, ctxOpts: { folder: folder || null, mode: 'ask' } });
  return { text: r.text, provider: r.provider.name };
}

module.exports = { oneShot, send, cancel, compact, test, activeCooldowns, clearCooldowns, isRunning: id => running.has(id) };
