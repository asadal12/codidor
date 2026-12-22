'use strict';
// Chat engine: sends the shared conversation to the chosen AI and switches automatically when one runs out.
const path = require('path');
const fs = require('fs');
const store = require('./store');
const crypto = require('crypto');
const handoffs = require('./handoff');
const attachments = require('./attachments');
const roundtable = require('./roundtable');
const mcp = require('./mcp');
const plugins = require('./plugins');
const { runProvider, buildContext, buildDelta, personal, systemText, usable, ProviderError } = require('./providers');
const models = require('./models');
const agents = require('./agents');
const usage = require('./usage');
const projects = require('./projects');
const changes = require('./changes');
const memory = require('./memory');
const resume = require('./resume');
const copies = require('./copies');

/** Run one AI with its chosen model and effort. Retries without the effort flag if the tool doesn't know it. */
async function runOne(p, ctx, opts, emit) {
  let model = await models.resolveModel(p);
  let effort = p.effort || '';
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await runProvider(p, ctx, Object.assign({}, opts, { model, effort }));
      if (r && typeof r === 'object') return { text: r.text, model: r.model || model, effort, usage: r.usage, thoughts: r.thoughts, sid: r.sid };
      return { text: r, model, effort };
    } catch (e) {
      if (e.kind === 'badflag' && ctx.toolArgs && ctx.toolArgs.length && /plugin-dir|mcp-config|allowedTools|add-dir|mcp_servers/i.test(e.message)) { emit && emit({ type: 'info', text: `${p.name} is too old for plugins and MCP servers from Codidor. Update it in AI accounts. Answering without them.` }); ctx = Object.assign({}, ctx, { toolArgs: [] }); continue; }
      if (e.kind === 'badflag' && effort) { emit && emit({ type: 'info', text: `${p.name} doesn't accept effort "${effort}", using its default effort.` }); effort = ''; continue; }
      if (e.kind === 'model' && p.type === 'cli' && p.models === 'claude' && model !== 'claude-sonnet-5-5') { const next = models.claudeFallback(model); emit && emit({ type: 'info', text: `Claude rejected "${model}", trying ${/opus/.test(next) ? 'Opus' : 'Sonnet'} 5.5.` }); model = next; continue; }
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
function clearCooldowns(id) { for (const k of Object.keys(cooldowns)) if (!id || k === id) delete cooldowns[k]; }

function pickNext(cfg, tried) {
  for (const id of cfg.order) {
    const p = providerById(cfg, id);
    if (p && p.enabled && !tried.has(id) && !isCooling(id)) return p;
  }
  return null;
}

let extReady = false;
function ext() { if (!extReady) { mcp.init(store.dataDir()); plugins.init(store.dataDir(), require('./platform')); extReady = true; } }
const isClaudeCode = p => p.type === 'cli' && (p.stream === 'claude' || p.models === 'claude');
const isCodex = p => p.type === 'cli' && (p.stream === 'codex' || p.models === 'codex');
const isAgy = p => p.type === 'cli' && (p.models === 'agy' || p.sessionFrom === 'agy-cache');

/**
 * What an AI gets on top of the chat: plugins, skills and MCP servers.
 * Claude Code loads plugins itself (--plugin-dir); the others get the skills listed in the prompt.
 * Only the command-line AIs can use tools, so API providers get nothing here.
 */
function toolsFor(p, folder, mode, scratchDir, memDir) {
  const out = { system: '', args: [], notes: [] };
  if (p.type !== 'cli') return out;
  // The earlier chats of the project are outside its folder. ChatGPT may read there anyway.
  if (memDir && (isClaudeCode(p) || isAgy(p))) out.args.push('--add-dir', memDir);
  try {
    ext();
    const pluginMcp = plugins.mcpServers();
    if (isClaudeCode(p)) {
      for (const d of plugins.claudePluginDirs()) out.args.push('--plugin-dir', d);
      // Plugin servers already come with --plugin-dir.
      out.args.push(...mcp.claudeArgs(mcp.forAI('claude', folder, pluginMcp).filter(s => s.scope !== 'plugin'), scratchDir, mode));
      return out;
    }
    out.system = plugins.skillsText(folder);
    if (isCodex(p)) out.args.push(...mcp.codexArgs(mcp.forAI('codex', folder, pluginMcp)));
    if (isAgy(p)) {
      out.notes.push(...mcp.agySync(folder, pluginMcp));
      if (out.system) for (const r of plugins.skillRoots(folder)) out.args.push('--add-dir', r);
    }
  } catch (e) { out.notes.push(`Plugins or MCP servers couldn't be loaded: ${e.message}`); }
  return out;
}

const hash = x => crypto.createHash('sha1').update(String(x)).digest('hex').slice(0, 16);
const FRESH_ON = new Set(['error', 'badflag', 'model']);

/** Can this AI continue its own saved session? Only if everything it was told at the start is unchanged. */
function resumable(cfg, p, s, sys, folder) {
  return cfg.reuseSessions !== false && p.type === 'cli' && Array.isArray(p.resumeArgs) && p.resumeArgs.length &&
    s && s.sid && s.sys === hash(sys) && (s.folder || null) === (folder || null);
}

/** Messages a saved session hasn't seen yet. null = the session doesn't fit this chat any more. */
function newSince(session, lastId) {
  const i = session.messages.findIndex(m => m.id === lastId);
  if (i < 0) return null;
  return session.messages.slice(i + 1).filter(usable);
}

/**
 * Ask one AI, and switch to the next one when it can't answer.
 * seen: per-chat map of each AI's saved session. When an AI answers again, it only gets what is new.
 */
const transfers = new Map();
// Real summaries took 14 seconds for a short chat and over 20 for a long one.
const SUMMARY_MS = 60000;
function handoff(sessionId, request) {
  const fn = transfers.get(sessionId);
  if (!fn) throw new Error('No model is currently working in this chat.');
  const cfg = store.loadConfig();
  const target = cfg.providers.find(p => p.id === request.providerId && p.enabled);
  if (!target) throw new Error('Choose an enabled AI first.');
  fn({ ...request, reason: 'Manual model switch' });
  return true;
}

/**
 * From how many new characters a summary is worth it for this AI. A small context window needs one earlier.
 * "Automatic": studies on switching models found that a stronger model works better (and cheaper) from a summary than from a
 * weaker model's whole history, while a weaker model does better with the history itself. So a weaker one gets the chat for longer.
 */
const WEAKER_TOKENS = 40000;
const summaryFrom = (cfg, p, weaker) => Math.min((Number.isFinite(cfg.summaryFromTokens) ? weaker ? Math.max(cfg.summaryFromTokens, WEAKER_TOKENS) : cfg.summaryFromTokens : 6000) * 4, (Number(p && p.maxContextChars) || 300000) / 3);
const modeOf = m => ['compact', 'full', 'auto'].includes(m) ? m : null;

/**
 * Make sure the next AI doesn't have to read much more than a checkpoint. In a short chat, or shortly after the last
 * checkpoint, the messages themselves are cheaper than a summary and lose nothing.
 * ask: false = the AI can't answer anyway (no usage left, not signed in), so use the recorded notes right away.
 */
const tables = new Map();
/** The user doesn't want to wait for the round table: use the summary as it is. */
function skipTable(sessionId) { const ac = tables.get(sessionId); if (ac) ac.abort(); return !!ac; }
/** Who checks the summary: first the AI that continues, then the others in the user's order. */
function checkersFor(cfg, writer, next) {
  const can = p => p && p.enabled && p.id !== writer.id && !isCooling(p.id) && (p.type === 'cli' || p.model);
  return [...new Set([next && next.id, ...cfg.order])].map(id => providerById(cfg, id)).filter(can).slice(0, roundtable.MAX_CHECKERS);
}
/** One question outside the chat. Runs in its own folder, so it can't disturb the AI's saved session or read the project. */
async function side(session, p, signal, { system, prompt, instruction, ms }) {
  const ac = new AbortController(), stop = () => ac.abort(), timer = setTimeout(stop, ms), dir = store.scratch(`${session.id}-table-${p.id}`);
  signal.addEventListener('abort', stop, { once: true }); if (signal.aborted) stop();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const c = { system, messages: [{ role: 'user', content: prompt }], transcript: prompt, chars: prompt.length, instruction, toolArgs: isClaudeCode(p) ? ['--tools', ''] : [] };
    // Checking a page of text doesn't need long thinking.
    const r = await runOne(isClaudeCode(p) || isCodex(p) ? { ...p, effort: 'low' } : p, c, { signal: ac.signal, mode: 'ask', cwd: dir, scratchDir: dir }, null);
    return { text: r.text, tokens: count(p, r, prompt.length) };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
}
/** Tokens of a side question, as reported by the AI or estimated from the text. Also counted in the usage view. */
function count(p, r, chars) {
  usage.record({ providerId: p.id, model: r.model, inChars: chars, outChars: r.text.length, ok: true, tokens: r.usage });
  return r.usage && (r.usage.in || r.usage.out) ? (r.usage.in || 0) + (r.usage.out || 0) : Math.round((chars + r.text.length) / 4);
}

async function checkpoint(session, p, reason, signal, emit, { from, ask = true, next = null }) {
  const last = [...session.messages].reverse().find(m => m.role === 'assistant' && !m.error);
  if (!last || handoffs.pending(session) <= from) return;
  let text = handoffs.fallback(session, reason), generated = false, table, why = '', tokens = 0;
  const cfg = store.loadConfig(), checkers = ask && cfg.roundTable !== false ? checkersFor(cfg, p, next) : [];
  if (checkers.length) emit({ type: 'table', table: { phase: 'draft', changes: [], members: [{ id: p.id, name: p.name, color: p.color, role: 'writer', state: 'working' }, ...checkers.map(c => ({ id: c.id, name: c.name, color: c.color, role: 'checker', state: 'waiting' }))] } });
  else emit({ type: 'info', text: 'Saving the task, decisions and remaining work for the next AI.' });
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, SUMMARY_MS);
  try {
    if (signal.aborted) throw new Error('Stopped');
    if (!ask) throw new Error('No answer possible');
    const prompt = handoffs.summaryPrompt(session) + (checkers.length ? roundtable.WHY : '');
    const c = { system: 'You summarize recorded work for a model handoff. Do not use any tools.', messages: [{ role: 'user', content: prompt }], transcript: prompt, chars: prompt.length, instruction: handoffs.INSTRUCTION };
    if (isClaudeCode(p)) c.toolArgs = ['--tools', ''];
    const r = await runOne(p, c, { signal: ac.signal, mode: 'ask', cwd: session.folder || store.scratch(session.id), scratchDir: store.scratch(session.id) }, null);
    tokens = count(p, r, prompt.length);
    if (handoffs.isSummary(r.text)) { const s = checkers.length ? roundtable.split(r.text) : { text: r.text, why: '' }; text = s.text.slice(0, 12000); why = s.why; generated = true; }
  } catch (_) { /* A hard limit, an offline AI or a refusal still leaves a useful recorded checkpoint. */ }
  finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
  if (generated && checkers.length && !signal.aborted) {
    const own = new AbortController(), end = () => own.abort(); signal.addEventListener('abort', end, { once: true }); tables.set(session.id, own);
    try {
      ({ text, table } = await roundtable.hold({ draft: text, why, writer: p, checkers, tokens, facts: handoffs.facts(session), signal: own.signal, writerCanVote: !isCooling(p.id),
        ask: (ai, q) => side(session, ai, own.signal, q), show: t => emit({ type: 'table', table: t }) }));
    } finally { signal.removeEventListener('abort', end); tables.delete(session.id); }
  }
  session.handoff = { text, afterId: last.id, at: Date.now(), providerId: p.id, by: p.name, reason, generated, table, tokens: tokens || undefined };
  store.saveSession(session);
  emit({ type: 'handoff', checkpoint: session.handoff });
}

async function runWithFailover(session, startId, { emit, signal = new AbortController().signal, extraUser, ctxOpts, overrides, seen }) {
  const cfg = store.loadConfig(), tried = new Set(), notices = [], attempts = [], freshRetry = new Set(), noted = new Set();
  let p = providerById(cfg, startId) || pickNext(cfg, tried);
  const folder = ctxOpts.folder && fs.existsSync(ctxOpts.folder) ? ctxOpts.folder : null;
  let wanted = ctxOpts.contextMode || session.contextMode, contextMode = wanted === 'full' ? 'full' : 'compact';
  const keyOf = id => ctxOpts.seenKey ? ctxOpts.seenKey(id) : id;
  while (p) {
    if (signal.aborted) throw new ProviderError('cancelled', 'Stopped.');
    tried.add(p.id);
    if (overrides && overrides[p.id]) p = { ...p, ...overrides[p.id] };
    const key = keyOf(p.id), part = { text: '', thoughts: [], sid: '', model: await models.resolveModel(p) }, activity = [];
    const scratchDir = store.scratch(session.id + (ctxOpts.scratchKey ? '-' + ctxOpts.scratchKey : ''));
    fs.mkdirSync(scratchDir, { recursive: true });
    const tx = toolsFor(p, folder, ctxOpts.mode || 'ask', scratchDir, folder && ctxOpts.memory ? memory.dirFor(folder) : null);
    for (const n of tx.notes) if (!noted.has(n)) { noted.add(n); emit({ type: 'info', text: n }); }
    const extraSystem = [ctxOpts.extraSystem, folder && ctxOpts.memory === 'write' ? memory.HOW : '', tx.system].filter(Boolean).join('\n\n');
    const sys = systemText(p, { folder, extraSystem });
    const ac = new AbortController(); let transfer = null, ctx = null, full = 0, polling = false, quotaTimer = null, saved = null;
    const known = (session.messages.filter(usable).at(-1) || {}).id;
    const stop = () => ac.abort(); signal.addEventListener('abort', stop, { once: true });
    const request = r => { if (!transfer && !signal.aborted) { transfer = r; ac.abort(); } };
    if (!ctxOpts.scratchKey) transfers.set(session.id, request);
    const threshold = Math.min(20, Math.max(1, Number(cfg.handoffRemainingPercent) || 2));
    const quota = report => {
      const w = handoffs.quotaReason(report, threshold, part.model);
      if (w && cfg.proactiveHandoff !== false) request({ reason: `${w.label || 'Plan usage'} has ${Math.max(0, 100 - w.usedPercent).toFixed(1)}% remaining`, resetAt: w.resetsAt });
      if (report && report.windows && report.windows.length) emit({ type: 'quota', windows: report.windows });
    };
    const poll = async () => {
      if (polling || ac.signal.aborted || cfg.proactiveHandoff === false) return;
      polling = true;
      try { const report = await usage.liveFor(p); if (!ac.signal.aborted) quota(report); } catch (_) {} finally { polling = false; }
    };
    const preserve = reason => {
      if (!part.text.trim() && !part.thoughts.length && !activity.length) return null;
      const msg = { id: store.newId(), role: 'assistant', stopped: true, handoff: true, content: memory.split(part.text).text.trim(), thoughts: part.thoughts.join('\n\n'), activity: [...activity], providerId: p.id, providerName: p.name, model: part.model, at: Date.now(), mode: ctxOpts.mode, stopReason: reason };
      session.messages.push(msg); store.saveSession(session); emit({ type: 'session', session }); return msg;
    };
    emit({ type: 'start', providerId: p.id, name: p.name, color: p.color });
    try {
      saved = seen && seen[key];
      const fresh = { ...ctxOpts, folder, extraSystem, remind: folder && ctxOpts.memory === 'write' ? memory.REMIND : '', memory: folder && ctxOpts.memory ? memory.index(folder, { canRead: p.type === 'cli' }) : '', sessionId: session.id, contextMode, extraUser: ctxOpts.extraUserFresh !== undefined ? ctxOpts.extraUserFresh : extraUser };
      const canResume = !freshRetry.has(p.id) && resumable(cfg, p, saved, sys, folder) && saved.model === part.model && saved.contextMode === contextMode;
      const previous = [...session.messages].reverse().find(m => m.role === 'assistant' && !m.error);
      const news = !canResume ? null : ctxOpts.newMessages ? ctxOpts.newMessages(saved) : newSince(session, saved.lastId); let long = false;
      if (previous && contextMode === 'compact' && !ctxOpts.scratchKey && !ctxOpts.noCheckpoint) {
        const outgoing = providerById(cfg, previous.providerId), from = summaryFrom(cfg, p, wanted === 'auto' && models.weaker(previous.model || (outgoing && outgoing.model), part.model));
        // An AI that continues its own session only needs a summary of what the others did, if that is long.
        long = !!news && handoffs.pending({ messages: news }) > from;
        if (!news || long) {
          const writer = outgoing && outgoing.enabled && !isCooling(outgoing.id) ? { ...outgoing, model: previous.model || outgoing.model } : p;
          await checkpoint(session, writer, 'Continuing with compact context', signal, emit, { from, next: p });
        }
      }
      if (news) ctx = { ...buildDelta(handoffs.view({ messages: news, handoff: long ? session.handoff : null }, contextMode).messages, p, { ...fresh, extraUser, turnExtra: [folder && ctxOpts.memory ? memory.news(folder, saved.at || 0, session.id) : '', ctxOpts.turnExtra].filter(Boolean).join('\n\n') }), resume: saved.sid };
      const fullSession = { ...session, summary: null };
      // Full size is an estimate of transmitted text, not the provider's billed usage.
      full = buildContext(fullSession, { ...p, maxContextChars: Number.MAX_SAFE_INTEGER }, { ...fresh, contextMode: undefined }).chars;
      if (!ctx) ctx = buildContext(handoffs.view(session, contextMode), p, fresh);
      const info = { sent: ctx.chars, full, resumed: !!ctx.resume, compact: contextMode === 'compact' && !!handoffs.base(session).handoff && !ctx.resume };
      info.light = contextMode === 'compact' && !ctx.resume && !ctx.trimmed && handoffs.base(session).at < 0;
      ctx.toolArgs = tx.args; ctx.info = info;
      emit({ type: 'model', model: part.model, effort: p.effort || '' });
      emit({ type: 'context', ...info });
      if (isCooling(p.id) && cfg.autoSwitch) request({ reason: 'This AI is waiting for its usage to reset', resetAt: cooldowns[p.id] });
      if (!ac.signal.aborted) { await poll(); quotaTimer = setInterval(poll, 30000); }
      if (ac.signal.aborted) throw new ProviderError('cancelled', 'Stopped.');
      const r = await runOne(p, ctx, {
        signal: ac.signal, mode: ctxOpts.mode || 'ask', cwd: folder || scratchDir, scratchDir,
        onActivity: a => {
          if (a.tool === '_quota') { quota(a.report); return; }
          // Per-request input/cache token counts do not measure remaining plan usage.
          if (a.tool === '_context') return;
          if (a.tool === 'model') { part.model = a.detail; emit({ type: 'model', model: a.detail, effort: p.effort || '' }); return; }
          if (a.tool === '_thought') { part.thoughts.push(a.text); return; }
          if (a.tool === '_sid') { part.sid = a.sid; return; }
          if (a.tool === '_end') { emit({ type: 'stepEnd', ok: a.ok, code: a.code }); return; }
          if (activity.length < 300) activity.push(a); emit({ type: 'activity', ...a });
        },
        onDelta: d => { part.text += d; emit({ type: 'delta', text: d }); }
      }, emit);
      if (transfer) throw new ProviderError('cancelled', 'Handoff requested.');
      delete cooldowns[p.id];
      if (seen) {
        if (r.sid && ctxOpts.lastIdAfter) seen[key] = { sid: r.sid, sys: hash(sys), folder, lastId: ctxOpts.lastIdAfter, model: part.model, contextMode, at: Date.now() };
        else delete seen[key];
      }
      usage.record({ providerId: p.id, model: r.model, inChars: ctx.chars, outChars: r.text.length, ok: true, tokens: r.usage });
      return { provider: p, text: r.text, thoughts: r.thoughts || '', model: r.model, effort: r.effort, notices, activity, ctxInfo: info };
    } catch (e) {
      if (signal.aborted || (e.kind === 'cancelled' && !transfer)) {
        const err = new ProviderError('cancelled', 'Stopped.');
        err.partial = { provider: p, text: part.text.trim(), thoughts: part.thoughts.join('\n\n'), activity, model: part.model, ctxInfo: ctx ? ctx.info : undefined,
          seen: part.sid && seen ? { key, entry: { sid: part.sid, sys: hash(sys), folder, model: part.model, contextMode, at: Date.now() } } : null };
        throw err;
      }
      const kind = e.kind || 'error';
      if (seen) {
        // Its own session still knows everything up to here. If it comes back later, it only needs what happened since.
        // If it stopped before doing anything, it may not have read the chat, so only an older session counts.
        const worked = part.text || part.thoughts.length || activity.length;
        const mine = part.sid && known && worked ? { sid: part.sid, sys: hash(sys), folder, lastId: known, model: part.model, contextMode, at: Date.now() } : saved;
        if ((transfer || kind === 'limit') && mine) seen[key] = mine; else delete seen[key];
      }
      if (!transfer && ctx && ctx.resume && FRESH_ON.has(kind) && !freshRetry.has(p.id) && !part.text && !activity.length) {
        freshRetry.add(p.id); emit({ type: 'info', text: `${p.name} could not resume. Rebuilding the selected chat context.` }); p = providerById(cfg, p.id); continue;
      }
      const kept = preserve(transfer ? transfer.reason : `${p.name}: ${e.message}`);
      if (kind === 'stop_failed') {
        const last = [...session.messages].reverse().find(m => m.role === 'assistant' && !m.error);
        if (last) session.handoff = { text: handoffs.fallback(session, e.message), afterId: last.id, at: Date.now(), providerId: p.id, reason: e.message, generated: false };
        store.saveSession(session); throw Object.assign(new ProviderError('paused', e.message), { stuck: true });
      }
      if (transfer || kind === 'limit') {
        if (!transfer || (!transfer.providerId && !transfer.context)) cooldowns[p.id] = (transfer && transfer.resetAt) || e.resetAt || Date.now() + (Number(cfg.cooldownMinutes) || 60) * 60000;
      }
      attempts.push(`${p.name}: ${transfer ? transfer.reason : shortMsg(e.message)}`);
      if (transfer && transfer.providerId) {
        wanted = modeOf(transfer.contextMode) || 'compact'; contextMode = wanted === 'full' ? 'full' : 'compact';
        session.contextMode = wanted; store.saveSession(session);
        if (overrides) overrides[transfer.providerId] = { model: transfer.model || '', effort: transfer.effort || '' };
        if (transfer.providerId === p.id) freshRetry.add(p.id); // the user wants this AI to start again with less
      }
      const next = transfer && transfer.providerId ? providerById(cfg, transfer.providerId) : cfg.autoSwitch && kind !== 'context' ? pickNext(cfg, tried) : null;
      // Also without a next AI, so the work is ready for whoever continues. The full chat needs no checkpoint: everything is in it.
      const down = wanted === 'auto' && next && models.weaker(part.model, await models.resolveModel({ ...next, ...(overrides && overrides[next.id]) }));
      if (contextMode === 'compact') await checkpoint(session, p, transfer ? transfer.reason : e.message, signal, emit, { from: summaryFrom(cfg, next || p, down), next, ask: !!transfer || !['limit', 'auth', 'missing'].includes(kind) });
      if (signal.aborted) throw new ProviderError('cancelled', 'Stopped.');
      if (!next) {
        const err = new ProviderError(transfer ? 'paused' : kind, transfer ? `Work saved. ${transfer.reason}. Choose another AI and send Continue when ready.` : attempts.join('\n'));
        err.providerName = p.name; if (transfer) err.saved = `Work saved. ${transfer.reason}.`; throw err;
      }
      if (ctxOpts.onLeg) await ctxOpts.onLeg(p, kept);
      const n = { text: `${p.name}: ${transfer ? transfer.reason : KIND_TEXT[kind] || 'failed'}. Work saved, continuing with ${next.name} using ${contextMode === 'full' ? 'the full chat' : handoffs.base(session).handoff ? 'a compact handoff' : 'the chat'}.`, kind: 'handoff', pid: p.id };
      notices.push(n); emit({ type: 'switch', ...n, to: next.id });
      p = next;
    } finally {
      clearInterval(quotaTimer); ac.abort(); signal.removeEventListener('abort', stop);
      if (!ctxOpts.scratchKey && transfers.get(session.id) === request) transfers.delete(session.id);
    }
  }
  throw new ProviderError('error', 'No AI is enabled. Open AI accounts or Settings and enable at least one.');
}


/** Undo what an AI changed, or put it back. The next message tells the AI about it. */
let undoing = Promise.resolve();
function undo(sessionId, changeId, opts = {}) {
  const job = undoing.then(async () => {
    const session = store.getSession(sessionId); if (!session) throw new Error('Chat not found');
    const same = f => String(f || '').toLowerCase() === String(session.folder || '').toLowerCase();
    for (const id of running.keys()) { const s = id === sessionId ? session : store.getSession(id); if (s && same(s.folder)) throw new Error('An AI is still working in this folder. Wait until it has finished, or stop it.'); }
    const r = await changes.apply(session, changeId, opts);
    if (r.done.length) { session.undone = [...(session.undone || []), { id: changeId, redo: !!opts.redo, paths: r.done }]; store.saveSession(session); }
    return { ...r, session };
  });
  undoing = job.catch(() => {});
  return job;
}
/** The memory is an extra: when its files can't be read or written, the chat goes on without it. */
const quiet = (fn, or) => { try { return fn(); } catch (e) { console.error('Project memory:', e.message); return or; } };
const forget = (folder, msgId) => { if (folder) quiet(() => memory.dropMessage(folder, msgId)); };
/** Take the notes for later out of an answer and save them. */
function remember(session, r, msgId, asked) {
  const { text, found } = memory.split(r.text); if (!found.length) found.push(...memory.ownWords(asked));
  return { text: text || 'Noted.', notes: quiet(() => memory.add(session.folder, found, { sid: session.id, msg: msgId, by: r.provider.name }), []) };
}
const noRecord = new Set(); // folders where the user already knows that changes can't be recorded

/** Send a message (or regenerate). emit(ev) streams progress. Resolves with the saved session. */
async function send({ sessionId, content, providerId, retry, mode, activeFile, selection, model, effort, agentId, team, attachmentIds, contextMode, auto }, emit) {
  await undoing;
  let session = store.getSession(sessionId);
  if (!session) throw new Error('Chat not found');
  if (running.has(sessionId)) throw new Error('This chat is still waiting for an answer.');
  const cfg = store.loadConfig();
  delete session.resume; // whoever writes now decides how it goes on
  providerId = providerId || session.providerId || cfg.defaultProvider;
  const replaced = []; // the answer goes, but what it changed is still in the files
  if (retry) {
    while (session.messages.length && session.messages[session.messages.length - 1].role !== 'user') { const m = session.messages.pop(); forget(session.folder, m.id); if (m.changes) replaced.unshift({ id: store.newId(), role: 'notice', content: `${m.providerName || 'The AI'} changed these files in the answer you replaced. The changes are still there.`, changes: m.changes, at: Date.now() }); }
    if (!session.messages.length) throw new Error('Nothing to regenerate.');
  } else {
    content = String(content || '').trim();
    const files = attachments.resolve(sessionId, attachmentIds || []);
    if (!content && !files.length) throw new Error('Empty message');
    if (!content) content = 'Please examine the attached files.';
    // "/name args": a command from a plugin or from Claude Code's commands folders. Every AI gets the expanded prompt.
    let command;
    if (content.startsWith('/')) {
      try { ext(); const x = plugins.expand(content, session.folder); if (x) { command = content; content = x.prompt; } } catch (e) { throw new Error(`The command couldn't be read: ${e.message}`); }
    }
    session.messages.push({ id: store.newId(), role: 'user', content, command, attachments: files.length ? files : undefined, at: Date.now(), mode, file: activeFile || undefined, agentId: agentId || undefined, team: team && team.length ? team : undefined, auto: auto ? true : undefined });
    if (session.title === 'New chat') session.title = (command || content).replace(/\s+/g, ' ').slice(0, 60);
  }
  if (session.undone && session.undone.length) {
    const u = session.messages[session.messages.length - 1], note = changes.noteFor(session.undone);
    if (note) u.note = [u.note, note].filter(Boolean).join('\n');
    session.undone = [];
  }
  session.contextMode = modeOf(contextMode) || session.contextMode || modeOf(cfg.handoffContext) || 'auto';
  if (session.task && activeFile) activeFile = copies.inCopy(session, activeFile);
  session.providerId = providerId;
  session.seen = session.seen || {};
  store.saveSession(session);
  emit({ type: 'session', session });
  const userMsg = session.messages[session.messages.length - 1];

  const ac = new AbortController(); running.set(sessionId, ac);
  let teamBoard = [], record = null;
  const changed = async () => { try { return record && await record.next(); } catch (e) { emit({ type: 'info', text: `The changes of this answer couldn't be recorded: ${e.message}` }); return null; } };
  const onLeg = async (p, kept) => {
    const set = await changed(); if (!set) return;
    if (kept) kept.changes = set; else session.messages.push({ id: store.newId(), role: 'notice', content: `${p.name} changed these files before it stopped.`, changes: set, at: Date.now() });
    store.saveSession(session); emit({ type: 'session', session });
  };
  const finalize = (extra, patch) => { const f = store.getSession(sessionId); if (!f) return session; /* deleted meanwhile */ f.messages.push(...replaced, ...extra); Object.assign(f, patch || {}, { seen: session.seen }); return store.saveSession(f); };
  try {
    const agent = agentId ? agents.get(agentId, session.folder) : null;
    const overrides = {};
    if (model !== undefined || effort !== undefined) overrides[providerId] = { model: model || '', effort: effort || '' };
    const projText = [personal(cfg), projects.contextFor(session.folder)].filter(Boolean).join('\n\n');
    const extraSystem = [projText, session.task ? copies.note(session) : '', agent ? roleText(agent) : ''].filter(Boolean).join('\n\n');
    const subMsgs = []; let turnExtra = ''; teamBoard = [];
    const mem = quiet(() => { const on = memory.enabled(cfg, session.folder) && fs.existsSync(session.folder); if (on) memory.backfill(session.folder, store); return on; }, false);
    if (team && team.length) {
      const board = await runTeam(session, team, { emit, signal: ac.signal, folder: session.folder, activeFile, selection, fallbackProvider: providerId, projText, userMsgId: userMsg.id, board: teamBoard, mem });
      teamBoard = [];
      for (const n of board) subMsgs.push({ id: store.newId(), role: 'subagent', content: n.text, error: n.error || undefined, agentName: n.name, round: n.round, providerId: n.providerId, providerName: n.providerName, model: n.model, at: Date.now() });
      const ok = board.filter(n => !n.error);
      const rounds = Math.max(1, ...board.map(n => n.round));
      turnExtra = `## Team results\nYou are the lead. Subagents worked on the latest USER request${rounds > 1 ? ` and discussed it with each other over ${rounds} rounds` : ' in parallel'}. Use their notes to give the final answer${mode !== 'ask' ? ' and make the needed changes' : ''}. Resolve disagreements, keep what is correct, and say briefly which subagent contributed what if it helps the user.\n\n` +
        (ok.length ? ok.map(n => `### ${n.name} (${n.providerName})${rounds > 1 ? `, round ${n.round}` : ''}\n${n.text}`).join('\n\n') : '(All subagents failed. Answer on your own.)');
      emit({ type: 'leadStart' });
    }
    if (mode && mode !== 'ask' && session.folder && fs.existsSync(session.folder)) {
      try { record = await changes.begin(session.folder, { signal: ac.signal }); }
      catch (e) { if (!ac.signal.aborted && !noRecord.has(session.folder)) { noRecord.add(session.folder); emit({ type: 'info', text: `Codidor can't record changes here, so undo isn't available in this folder: ${e.message}` }); } }
    }
    const replyId = store.newId();
    const r = await runWithFailover(session, providerId, { emit, signal: ac.signal, overrides, seen: session.seen,
      ctxOpts: { contextMode: session.contextMode, folder: session.folder, activeFile, selection, mode, extraSystem: extraSystem.trim(), turnExtra, lastIdAfter: replyId, onLeg, memory: mem ? 'write' : '' } });
    const set = await changed();
    const notices = r.notices.map(n => ({ id: store.newId(), role: 'notice', content: n.text, kind: n.kind, pid: n.pid, at: Date.now() }));
    const kept = mem ? remember(session, r, replyId, userMsg.command ? '' : userMsg.content) : { text: r.text, notes: [] };
    const msg = { id: replyId, role: 'assistant', content: kept.text, remembered: kept.notes.length ? kept.notes : undefined, thoughts: r.thoughts || undefined, providerId: r.provider.id, providerName: r.provider.name, model: r.model || undefined, effort: r.effort || undefined, activity: r.activity && r.activity.length ? r.activity : undefined, ctx: r.ctxInfo, mode, agentName: agent ? agent.name : undefined, agentColor: agent ? agent.color : undefined, changes: set || undefined, at: Date.now() };
    const saved = finalize([...subMsgs, ...notices, msg], { providerId: r.provider.id });
    if (mem) quiet(() => memory.saveChat(saved));
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns() });
    return saved;
  } catch (e) {
    const cancelled = e.kind === 'cancelled';
    const out = [], next = cancelled || e.stuck || e.kind === 'context' ? null : resume.plan({ cfg: store.loadConfig(), cooling: activeCooldowns(), args: { providerId, mode, model, effort, agentId, team, auto } });
    if (cancelled) {
      for (const n of teamBoard) out.push({ id: store.newId(), role: 'subagent', content: n.text, error: n.error || undefined, agentName: n.name, round: n.round, providerId: n.providerId, providerName: n.providerName, model: n.model, at: Date.now() });
      const pt = e.partial;
      if (pt && (pt.text || pt.thoughts || pt.activity.length)) {
        out.push({ id: store.newId(), role: 'assistant', stopped: true, content: memory.split(pt.text).text, thoughts: pt.thoughts || undefined, providerId: pt.provider.id, providerName: pt.provider.name, model: pt.model || undefined, effort: pt.provider.effort || undefined, activity: pt.activity.length ? pt.activity : undefined, ctx: pt.ctxInfo, mode, at: Date.now() });
        if (pt.seen) session.seen[pt.seen.key] = Object.assign(pt.seen.entry, { lastId: userMsg.id });
      } else out.push({ id: store.newId(), role: 'notice', content: 'Stopped.', at: Date.now() });
    } else if (e.kind === 'paused') out.push({ id: store.newId(), role: 'notice', kind: 'handoff', content: (next && e.saved) || e.message, at: Date.now() });
    else out.push({ id: store.newId(), role: 'assistant', error: true, kind: e.kind, content: e.message, providerName: e.providerName || 'AI', at: Date.now() });
    const set = await changed(); if (set) out[out.length - 1].changes = set;
    const saved = finalize(out, { resume: next || undefined });
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns(), error: cancelled || e.kind === 'paused' ? null : e.message });
    return saved;
  } finally { if (record) record.end(); running.delete(sessionId); }
}

function roleText(a) {
  return `## Your role: ${a.name}\n${a.instructions || a.description || ''}`.trim();
}

const DONE_RE = /^\W*done\W*$/i;

/**
 * Subagents: each runs on its own AI, read-only. Round 1: everyone writes a report in parallel.
 * Later rounds: everyone gets the other agents' NEW notes and can answer, correct or ask (@Name),
 * or reply DONE. Stops when all are done. Agents continue their own session, so nobody reads a note twice.
 */
async function runTeam(session, team, { emit, signal, folder, activeFile, selection, fallbackProvider, projText, userMsgId, board = [], mem = false }) {
  const cfg = store.loadConfig();
  const list = team.map(id => agents.get(id, folder)).filter(Boolean).slice(0, 6);
  const maxRounds = list.length > 1 ? Math.max(1, Math.min(5, Number(cfg.teamRounds) || 1)) : 1;
  emit({ type: 'team', members: list.map(a => ({ key: a.id, name: a.name, color: a.color })), rounds: maxRounds });
  const done = new Set();
  const names = list.map(a => `@${a.name.replace(/\s+/g, '')} (${a.name}: ${(a.description || '').slice(0, 80)})`).join(', ');
  const noteText = n => `### ${n.name} (${n.providerName}), round ${n.round}\n${n.text}`;

  const runAgent = async (a, round) => {
    const pid = (a.ai && cfg.providers.some(p => p.id === a.ai && p.enabled)) ? a.ai : fallbackProvider;
    const ov = { [pid]: {} };
    if (a.model) ov[pid].model = a.model;
    if (a.effort) ov[pid].effort = a.effort;
    const sub = ev => {
      if (ev.type === 'start') emit({ type: 'sub', key: a.id, state: 'working', round, provider: ev.name, color: ev.color });
      if (ev.type === 'switch') emit({ type: 'sub', key: a.id, state: 'switch', text: ev.text });
    };
    const handle = '@' + a.name.replace(/\s+/g, '');
    const extraSystem = `${projText ? projText + '\n\n' : ''}${roleText(a)}\n\nYou are working as a SUBAGENT for a lead assistant. The team: ${names}. Handle the user's latest request from the point of view of your role and write a concise, concrete report for the lead: findings, proposed changes (with file names and code where useful), risks. In later rounds you see the other subagents' notes and can reply to them; address one with their @Name. Your own name is ${handle}. Do NOT modify any files or run commands; the lead will make the changes.`;
    let extraUser;
    let ctxOpts = { folder, activeFile, selection, mode: 'ask', extraSystem, scratchKey: a.slug, memory: mem ? 'read' : '', lastIdAfter: userMsgId, seenKey: id => `agent:${a.slug}:${id}` };
    if (round > 1) {
      const others = board.filter(n => n.key !== a.id && !n.error);
      const fresh = others.filter(n => n.round === round - 1);
      const mentioned = fresh.some(n => n.text.toLowerCase().includes(handle.toLowerCase()));
      const ask = `Round ${round} of the team discussion.${mentioned ? ` Someone addressed you (${handle}): answer them.` : ''} Read the notes and reply with a short note for the team if you see a mistake, have a question, can answer one, or can build on their work. Address a subagent with their @Name. Don't repeat your earlier report. If you have nothing important to add, reply with exactly: DONE`;
      ctxOpts = Object.assign(ctxOpts, {
        newMessages: () => [], // nothing new in the chat itself during a team run
        extraUserFresh: `All notes from the team so far:\n\n${board.filter(n => !n.error).map(n => n.key === a.id ? noteText(n).replace('###', '### (you)') : noteText(n)).join('\n\n')}\n\n${ask}`
      });
      extraUser = `New notes from the other subagents:\n\n${fresh.map(noteText).join('\n\n')}\n\n${ask}`;
    }
    try {
      const r = await runWithFailover(session, pid, { emit: sub, signal, overrides: ov, seen: session.seen, extraUser, ctxOpts });
      const isDone = round > 1 && DONE_RE.test(r.text.trim());
      emit({ type: 'sub', key: a.id, state: isDone ? 'quiet' : 'done', round, provider: r.provider.name, text: r.text });
      return isDone ? null : { key: a.id, name: a.name, round, text: r.text, providerId: r.provider.id, providerName: r.provider.name, model: r.model };
    } catch (e) {
      if (e.kind === 'cancelled') {
        // Keep what this subagent wrote so far as its note.
        const pt = e.partial;
        if (pt && pt.text) board.push({ key: a.id, name: a.name, round, text: pt.text + '\n\n(stopped by the user)', providerId: pt.provider.id, providerName: pt.provider.name, model: pt.model });
        const c = new ProviderError('cancelled', 'Stopped.'); throw c;
      }
      emit({ type: 'sub', key: a.id, state: 'error', text: e.message });
      done.add(a.id);
      return round === 1 ? { key: a.id, name: a.name, round, text: e.message, error: true, providerName: 'AI' } : null;
    }
  };

  for (let round = 1; round <= maxRounds; round++) {
    if (round > 1 && !board.some(n => n.round === round - 1 && !n.error)) break;
    const active = list.filter(a => !done.has(a.id));
    if (!active.length) break;
    // In later rounds only agents that have something new to read take part.
    const takers = round === 1 ? active : active.filter(a => board.some(n => n.round === round - 1 && n.key !== a.id && !n.error));
    if (!takers.length) break;
    emit({ type: 'round', round, of: maxRounds });
    // Wait for everyone, so a Stop keeps the notes of agents that already finished.
    const res = await Promise.allSettled(takers.map(a => runAgent(a, round)));
    // An agent that said DONE can still be woken up by a new note in the next round. Failed agents stay out.
    for (const r of res) if (r.status === 'fulfilled' && r.value) board.push(r.value);
    const stop = res.find(r => r.status === 'rejected');
    if (stop) throw stop.reason;
  }
  return board;
}

function cancel(sessionId) { const ac = running.get(sessionId); if (ac) ac.abort(); }

async function compact(sessionId) {
  const session = store.getSession(sessionId);
  if (!session) throw new Error('Chat not found');
  if (running.has(sessionId)) throw new Error('Wait for the current answer first.');
  const real = session.messages.filter(m => (m.role === 'user' || m.role === 'assistant') && !m.error);
  if (real.length < 2) throw new Error('Not enough conversation to compact yet.');
  const ac = new AbortController(); running.set(sessionId, ac);
  let teamBoard = [];
  try {
    const ask = 'Write a compact but complete summary of our whole conversation so far, so another assistant can continue without losing anything important: goal, key facts and decisions, files and code involved, open questions, and what was being worked on last. Output only the summary. Do not change any files.';
    const r = await runWithFailover(session, session.providerId, { emit: () => {}, signal: ac.signal, extraUser: ask, ctxOpts: { noCheckpoint: true, folder: session.folder, mode: 'ask', extraSystem: projects.contextFor(session.folder) } });
    const f = store.getSession(sessionId);
    f.summary = { text: r.text, afterId: real[real.length - 1].id, by: r.provider.name, at: Date.now() };
    f.seen = {}; // the AIs start from the summary next time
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

module.exports = { skipTable, handoff, undo, oneShot, send, cancel, compact, test, activeCooldowns, clearCooldowns, isRunning: id => running.has(id), runningIds: () => [...running.keys()] };
