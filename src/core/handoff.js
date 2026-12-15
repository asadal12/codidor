'use strict';
const usable = m => (m.role === 'user' || m.role === 'assistant') && !m.error;
const clip = (s, n) => String(s || '').slice(0, n);
function source(session) {
  const msgs = session.messages.filter(usable);
  const first = msgs.find(m => m.role === 'user');
  return [session.handoff && `Previous checkpoint:\n${session.handoff.text}`, session.summary && `Earlier summary:\n${session.summary.text}`,
    first && `Original request:\n${clip(first.content, 6000)}`,
    ...msgs.slice(-12).map(m => `${m.role.toUpperCase()} (${m.providerName || ''}):\n${clip(m.content, 4500)}\n` +
      (m.activity || []).filter(a => a.tool !== 'Think').slice(-60).map(a => `${a.tool}: ${a.detail}`).join('\n'))].filter(Boolean).join('\n\n');
}
function fallback(session, reason) {
  const msgs = session.messages.filter(usable), last = [...msgs].reverse().find(m => m.role === 'assistant');
  const users = msgs.filter(m => m.role === 'user');
  const steps = last && last.activity || [];
  const changed = [...new Set(steps.filter(a => /Edit|Write|Delete/.test(a.tool)).map(a => a.detail))];
  return [`Task: ${clip(users[0] && users[0].content, 3500)}`, `Latest request: ${clip(users.at(-1) && users.at(-1).content, 3500)}`,
    session.handoff && `Previous checkpoint:\n${session.handoff.text.slice(0, 6000)}`,
    `Progress: ${steps.length} reported steps; ${changed.length} files reported changed. Overall completion percentage is unknown.`,
    `Files: ${changed.join(', ') || 'No changes reported.'}`, `Working on: ${clip(steps.at(-1) && `${steps.at(-1).tool}: ${steps.at(-1).detail}`, 500) || 'No active step reported.'}`,
    `Latest output:\n${clip(last && last.content, 6500)}`, `Recent work:\n${steps.filter(a => a.tool !== 'Think').slice(-45).map(a => `${a.tool}: ${a.detail}`).join('\n')}`,
    `Next: continue the latest request from the saved files. Check incomplete commands and verify changes before claiming success.\nHandoff reason: ${reason}. This checkpoint was assembled from recorded output and activity because a model summary was unavailable.`].filter(Boolean).join('\n\n');
}
function view(session, mode) {
  if (mode === 'full') return { ...session, summary: null };
  const h = session.handoff;
  if (!h || !h.text) return session;
  const i = session.messages.findIndex(m => m.id === h.afterId);
  if (i < 0) return session;
  return { ...session, summary: null, messages: [
    { role: 'user', content: 'Continue the shared task using this handoff. Preserve the user constraints, avoid redoing completed work, and verify pending work.\n\n' + h.text },
    ...session.messages.slice(i + 1)
  ] };
}
function quotaReason(report, threshold = 2, model = '') {
  if (!report || !Array.isArray(report.windows)) return null;
  return report.windows.find(w => Number.isFinite(w.usedPercent) && w.usedPercent >= 100 - threshold && w.usedPercent <= 100 &&
    (!w.resetsAt || w.resetsAt > Date.now()) && (() => {
      const named = w.model || (/^gemini/i.test(w.label || '') ? String(w.label).trim() : '');
      return !named || (!!model && named.toLowerCase() === model.toLowerCase());
    })()) || null;
}
module.exports = { source, fallback, view, quotaReason };
