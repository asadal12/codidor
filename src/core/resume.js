'use strict';
// No AI has usage left: the chat waits and continues by itself when the first one is back.
// The plan is saved in the chat (session.resume), so it survives a restart. Codidor has to be open at that time.
const fs = require('fs');

const TRIES = 8;                     // failed attempts in a row before it gives up
const LATE = 12 * 3600 * 1000;       // the PC was off for longer: ask instead of surprising the user
const GRACE = 45 * 1000;             // clocks differ a little
const MAX_AHEAD = 8 * 24 * 3600 * 1000;
const SAFE = new Set(['ask', 'edit', 'full']);

/**
 * When and with which AI a chat can go on. null = waiting doesn't help.
 * cooling: { aiId: time when it can be used again }
 */
function plan({ cfg, args, cooling, now = Date.now() }) {
  if (cfg.autoContinue === false) return null;
  const usable = id => { const p = cfg.providers.find(x => x.id === id); return p && p.enabled && cooling[id] > now && cooling[id] - now < MAX_AHEAD; };
  const ids = (cfg.autoSwitch ? [args.providerId, ...cfg.order] : [args.providerId]).filter((id, i, a) => id && a.indexOf(id) === i && usable(id));
  if (!ids.length) return null;
  const tries = (args.auto || 0) + 1; if (tries > TRIES) return null;
  const id = ids.reduce((a, b) => cooling[b] < cooling[a] ? b : a);
  return { at: Math.max(cooling[id], now + 60000), providerId: id, tries, mode: SAFE.has(args.mode) ? args.mode : 'ask', agentId: args.agentId || undefined, team: args.team && args.team.length ? args.team : undefined,
    ...(id === args.providerId ? { model: args.model, effort: args.effort } : {}) };
}

/** What to send: the unanswered message again, or "continue" when an AI already did a part of it. */
function request(session) {
  const r = session.resume, from = session.messages.map(m => m.role).lastIndexOf('user');
  const started = session.messages.slice(from + 1).some(m => m.role === 'assistant' && !m.error);
  return { sessionId: session.id, providerId: r.providerId, mode: r.mode, agentId: r.agentId, team: r.team, model: r.model, effort: r.effort, auto: r.tries,
    ...(started || from < 0 ? { content: 'Continue where you stopped.' } : { retry: true }) };
}

let timer = null;
/** Looks every few seconds, so it also works after the PC was asleep. */
function start({ store, engine, emit, everyMs = 15000 }) {
  const waiting = new Map();
  for (const s of store.listSessions()) if (s.resume) waiting.set(s.id, s.resume.at);
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const tick = (now = Date.now()) => {
    for (const [id, at] of [...waiting]) {
      if (at + GRACE > now || engine.isRunning(id)) continue;
      const s = store.getSession(id);
      if (!s || !s.resume || s.resume.missed) { waiting.delete(id); continue; }
      if (s.resume.at !== at) { waiting.set(id, s.resume.at); continue; }
      const late = now - at > LATE || (s.folder && !fs.existsSync(s.folder)) || store.loadConfig().autoContinue === false;
      if (late) { waiting.delete(id); s.resume.missed = true; store.saveSession(s); emit(id, { type: 'waiting', resume: s.resume }); continue; }
      // Two AIs in the same folder would get in each other's way, so these wait for each other.
      if (s.folder && engine.runningIds().some(r => { const o = store.getSession(r); return o && same(o.folder, s.folder); })) continue;
      waiting.delete(id);
      engine.send(request(s), ev => { note(id, ev); emit(id, ev); }).catch(e => console.error('Continue:', e.message));
    }
  };
  /** Every chat event passes here, so a new plan is known at once. */
  function note(id, ev) {
    if (ev.type !== 'done' || !ev.session) return;
    if (ev.session.resume && !ev.session.resume.missed) waiting.set(id, ev.session.resume.at); else waiting.delete(id);
  }
  clearInterval(timer); timer = setInterval(tick, everyMs); if (timer.unref) timer.unref();
  return { tick, note, waiting, stop: () => clearInterval(timer) };
}

module.exports = { plan, request, start };
