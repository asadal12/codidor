'use strict';
// Chat engine: sends the shared conversation to the chosen AI and switches automatically when one runs out.
const path = require('path');
const fs = require('fs');
const store = require('./store');
const crypto = require('crypto');
const mcp = require('./mcp');
const plugins = require('./plugins');
const { runProvider, buildContext, buildDelta, systemText, usable, ProviderError } = require('./providers');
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
      if (r && typeof r === 'object') return { text: r.text, model: r.model || model, effort, usage: r.usage, thoughts: r.thoughts, sid: r.sid };
      return { text: r, model, effort };
    } catch (e) {
      if (e.kind === 'badflag' && ctx.toolArgs && ctx.toolArgs.length && /plugin-dir|mcp-config|allowedTools|add-dir|mcp_servers/i.test(e.message)) { emit && emit({ type: 'info', text: `${p.name} is too old for plugins and MCP servers from Codidor. Update it in AI accounts. Answering without them.` }); ctx = Object.assign({}, ctx, { toolArgs: [] }); continue; }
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
function toolsFor(p, folder, mode, scratchDir) {
  const out = { system: '', args: [], notes: [] };
  if (p.type !== 'cli') return out;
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
async function runWithFailover(session, startId, { emit, signal, extraUser, ctxOpts, overrides, seen }) {
  const cfg = store.loadConfig();
  const tried = new Set(); const notices = []; const attempts = []; const freshRetry = new Set(); const noted = new Set();
  let p = providerById(cfg, startId) || pickNext(cfg, tried);
  if (p && cfg.autoSwitch && isCooling(p.id)) {
    tried.add(p.id);
    const next = pickNext(cfg, tried);
    if (next) { const n = { text: `${p.name} is still out of usage, so ${next.name} answered instead.`, kind: 'limit' }; notices.push(n); emit({ type: 'switch', ...n, to: next.id }); p = next; }
  }
  const folder = ctxOpts.folder && fs.existsSync(ctxOpts.folder) ? ctxOpts.folder : null;
  const keyOf = id => (ctxOpts.seenKey ? ctxOpts.seenKey(id) : id);
  while (p) {
    tried.add(p.id);
    if (overrides && overrides[p.id]) p = Object.assign({}, p, overrides[p.id]);
    emit({ type: 'start', providerId: p.id, name: p.name, color: p.color });
    let got = false, ctx = null;
    const key = keyOf(p.id);
    // Everything this AI has produced so far, so a Stop keeps it instead of throwing it away.
    const part = { text: '', thoughts: [], sid: '', model: '' };
    const activity = [];
    const scratchDir = store.scratch(session.id + (ctxOpts.scratchKey ? '-' + ctxOpts.scratchKey : ''));
    // Plugins, skills and MCP servers for this AI.
    const tx = toolsFor(p, folder, ctxOpts.mode || 'ask', scratchDir);
    for (const n of tx.notes) if (!noted.has(n)) { noted.add(n); emit({ type: 'info', text: n }); }
    const extraSystem = [ctxOpts.extraSystem, tx.system].filter(Boolean).join('\n\n');
    const sys = systemText(p, { folder, extraSystem });
    try {
      const saved = seen && seen[key];
      const fresh = Object.assign({}, ctxOpts, { folder, extraSystem, extraUser: ctxOpts.extraUserFresh !== undefined ? ctxOpts.extraUserFresh : extraUser });
      if (seen && !freshRetry.has(p.id) && resumable(cfg, p, saved, sys, folder)) {
        const news = ctxOpts.newMessages ? ctxOpts.newMessages(saved) : newSince(session, saved.lastId);
        if (news) ctx = Object.assign(buildDelta(news, p, Object.assign({}, ctxOpts, { folder, extraSystem, extraUser })), { resume: saved.sid });
      }
      if (!ctx) ctx = buildContext(session, p, fresh);
      ctx.toolArgs = tx.args;
      const full = ctx.resume ? buildContext(session, p, fresh).chars : ctx.chars;
      part.model = await models.resolveModel(p);
      emit({ type: 'model', model: part.model, effort: p.effort || '' });
      emit({ type: 'context', sent: ctx.chars, full, resumed: !!ctx.resume });
      const r = await runOne(p, ctx, {
        onActivity: a => {
          if (a.tool === 'model') { part.model = a.detail; emit({ type: 'model', model: a.detail, effort: p.effort || '' }); return; }
          if (a.tool === '_thought') { part.thoughts.push(a.text); return; }
          if (a.tool === '_sid') { part.sid = a.sid; return; }
          if (a.tool === '_end') { emit({ type: 'stepEnd', ok: a.ok, code: a.code }); return; }
          if (activity.length < 300) activity.push(a); emit({ type: 'activity', ...a });
        },
        signal, mode: ctxOpts.mode || 'ask',
        cwd: folder || scratchDir,
        scratchDir,
        onDelta: d => { got = true; part.text += d; emit({ type: 'delta', text: d }); }
      }, emit);
      delete cooldowns[p.id];
      if (seen) {
        if (r.sid && ctxOpts.lastIdAfter) seen[key] = { sid: r.sid, sys: hash(sys), folder, lastId: ctxOpts.lastIdAfter, at: Date.now() };
        else delete seen[key];
      }
      usage.record({ providerId: p.id, model: r.model, inChars: ctx.transcript.length, outChars: r.text.length, ok: true, tokens: r.usage });
      return { provider: p, text: r.text, thoughts: r.thoughts || '', model: r.model, effort: r.effort, notices, activity, ctxInfo: { sent: ctx.chars, full, resumed: !!ctx.resume } };
    } catch (e) {
      if ((signal && signal.aborted) || e.kind === 'cancelled') {
        const err = new ProviderError('cancelled', 'Stopped.');
        err.partial = { provider: p, text: part.text.trim(), thoughts: part.thoughts.join('\n\n'), activity, model: part.model,
          ctxInfo: ctx ? { sent: ctx.chars, resumed: !!ctx.resume } : undefined,
          // The AI's own session already holds the work, so the next message can continue it.
          seen: part.sid && seen ? { key, entry: { sid: part.sid, sys: hash(sys), folder, at: Date.now() } } : null };
        throw err;
      }
      const kind = e.kind || 'error';
      if (seen) delete seen[key];
      if (ctx && ctx.resume && FRESH_ON.has(kind) && !freshRetry.has(p.id)) {
        // Its saved session couldn't be continued (expired or deleted): send the whole chat instead.
        freshRetry.add(p.id); if (got) emit({ type: 'reset' });
        emit({ type: 'info', text: `${p.name} couldn't continue its session, so it gets the whole chat this time.` });
        p = providerById(cfg, p.id); continue;
      }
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
    // "/name args": a command from a plugin or from Claude Code's commands folders. Every AI gets the expanded prompt.
    let command;
    if (content.startsWith('/')) {
      try { ext(); const x = plugins.expand(content, session.folder); if (x) { command = content; content = x.prompt; } } catch (e) { throw new Error(`The command couldn't be read: ${e.message}`); }
    }
    session.messages.push({ id: store.newId(), role: 'user', content, command, at: Date.now(), mode, file: activeFile || undefined, agentId: agentId || undefined, team: team && team.length ? team : undefined });
    if (session.title === 'New chat') session.title = (command || content).replace(/\s+/g, ' ').slice(0, 60);
  }
  session.providerId = providerId;
  session.seen = session.seen || {};
  store.saveSession(session);
  emit({ type: 'session', session });
  const userMsg = session.messages[session.messages.length - 1];

  const ac = new AbortController(); running.set(sessionId, ac);
  let teamBoard = [];
  const finalize = (extra, patch) => { const f = store.getSession(sessionId) || session; f.messages.push(...extra); Object.assign(f, patch || {}, { seen: session.seen }); return store.saveSession(f); };
  try {
    const agent = agentId ? agents.get(agentId, session.folder) : null;
    const overrides = {};
    if (model !== undefined || effort !== undefined) overrides[providerId] = { model: model || '', effort: effort || '' };
    const projText = projects.contextFor(session.folder);
    const extraSystem = [projText, agent ? roleText(agent) : ''].filter(Boolean).join('\n\n');
    const subMsgs = []; let turnExtra = ''; teamBoard = [];
    if (team && team.length) {
      const board = await runTeam(session, team, { emit, signal: ac.signal, folder: session.folder, activeFile, selection, fallbackProvider: providerId, projText, userMsgId: userMsg.id, board: teamBoard });
      teamBoard = [];
      for (const n of board) subMsgs.push({ id: store.newId(), role: 'subagent', content: n.text, error: n.error || undefined, agentName: n.name, round: n.round, providerId: n.providerId, providerName: n.providerName, model: n.model, at: Date.now() });
      const ok = board.filter(n => !n.error);
      const rounds = Math.max(1, ...board.map(n => n.round));
      turnExtra = `## Team results\nYou are the lead. Subagents worked on the latest USER request${rounds > 1 ? ` and discussed it with each other over ${rounds} rounds` : ' in parallel'}. Use their notes to give the final answer${mode !== 'ask' ? ' and make the needed changes' : ''}. Resolve disagreements, keep what is correct, and say briefly which subagent contributed what if it helps the user.\n\n` +
        (ok.length ? ok.map(n => `### ${n.name} (${n.providerName})${rounds > 1 ? `, round ${n.round}` : ''}\n${n.text}`).join('\n\n') : '(All subagents failed. Answer on your own.)');
      emit({ type: 'leadStart' });
    }
    const replyId = store.newId();
    const r = await runWithFailover(session, providerId, { emit, signal: ac.signal, overrides, seen: session.seen,
      ctxOpts: { folder: session.folder, activeFile, selection, mode, extraSystem: extraSystem.trim(), turnExtra, lastIdAfter: replyId } });
    const notices = r.notices.map(n => ({ id: store.newId(), role: 'notice', content: n.text, kind: n.kind, pid: n.pid, at: Date.now() }));
    const msg = { id: replyId, role: 'assistant', content: r.text, thoughts: r.thoughts || undefined, providerId: r.provider.id, providerName: r.provider.name, model: r.model || undefined, effort: r.effort || undefined, activity: r.activity && r.activity.length ? r.activity : undefined, ctx: r.ctxInfo, mode, agentName: agent ? agent.name : undefined, agentColor: agent ? agent.color : undefined, at: Date.now() };
    const saved = finalize([...subMsgs, ...notices, msg], { providerId: r.provider.id });
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns() });
    return saved;
  } catch (e) {
    const cancelled = e.kind === 'cancelled';
    const out = [];
    if (cancelled) {
      for (const n of teamBoard) out.push({ id: store.newId(), role: 'subagent', content: n.text, error: n.error || undefined, agentName: n.name, round: n.round, providerId: n.providerId, providerName: n.providerName, model: n.model, at: Date.now() });
      const pt = e.partial;
      if (pt && (pt.text || pt.thoughts || pt.activity.length)) {
        out.push({ id: store.newId(), role: 'assistant', stopped: true, content: pt.text, thoughts: pt.thoughts || undefined, providerId: pt.provider.id, providerName: pt.provider.name, model: pt.model || undefined, effort: pt.provider.effort || undefined, activity: pt.activity.length ? pt.activity : undefined, ctx: pt.ctxInfo, mode, at: Date.now() });
        if (pt.seen) session.seen[pt.seen.key] = Object.assign(pt.seen.entry, { lastId: userMsg.id });
      } else out.push({ id: store.newId(), role: 'notice', content: 'Stopped.', at: Date.now() });
    } else out.push({ id: store.newId(), role: 'assistant', error: true, kind: e.kind, content: e.message, providerName: e.providerName || 'AI', at: Date.now() });
    const saved = finalize(out);
    emit({ type: 'done', session: saved, cooldowns: activeCooldowns(), error: cancelled ? null : e.message });
    return saved;
  } finally { running.delete(sessionId); }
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
async function runTeam(session, team, { emit, signal, folder, activeFile, selection, fallbackProvider, projText, userMsgId, board = [] }) {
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
    let ctxOpts = { folder, activeFile, selection, mode: 'ask', extraSystem, scratchKey: a.slug, lastIdAfter: userMsgId, seenKey: id => `agent:${a.slug}:${id}` };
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
    const r = await runWithFailover(session, session.providerId, { emit: () => {}, signal: ac.signal, extraUser: ask, ctxOpts: { folder: session.folder, mode: 'ask', extraSystem: projects.contextFor(session.folder) } });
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

module.exports = { oneShot, send, cancel, compact, test, activeCooldowns, clearCooldowns, isRunning: id => running.has(id) };
