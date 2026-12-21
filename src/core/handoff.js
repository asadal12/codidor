'use strict';
const usable = m => (m.role === 'user' || m.role === 'assistant') && !m.error;
const clip = (s, n) => String(s || '').slice(0, n);
/** Shorten in the middle: what the user wants is usually at the start or the end, with pasted text in between. */
function middle(s, n) {
  s = String(s || ''); if (s.length <= n) return s;
  const head = Math.ceil(n * 2 / 3);
  return `${s.slice(0, head)}\n[… ${s.length - n} characters left out …]\n${s.slice(s.length - (n - head))}`;
}
/** Fit all texts into a budget by shortening only the longest ones. None is dropped. */
function fit(texts, budget, max) {
  let cap = max, left = budget;
  const sizes = texts.map(t => Math.min(String(t || '').length, max)).sort((a, b) => a - b);
  for (let i = 0; i < sizes.length; i++) { const share = Math.floor(left / (sizes.length - i)); if (sizes[i] > share) { cap = share; break; } left -= sizes[i]; }
  return texts.map(t => middle(t, cap));
}
/**
 * User messages can hold a decision in one short sentence, so they are never cut much.
 * If they don't fit, long code blocks (usually pasted) are shortened first, then the longest messages, but none below `floor`.
 */
function userTexts(list, budget, max, floor) {
  let texts = list.map(m => String(m.content || ''));
  if (texts.reduce((n, t) => n + Math.min(t.length, max), 0) > budget) texts = texts.map(t => t.replace(/```[\s\S]*?(?:```|$)/g, b => middle(b, 300)));
  return fit(texts, Math.max(budget, Math.min(texts.length * floor, 100000)), max);
}
/** What the summarizing model gets: every user message, because any of them can change an earlier decision. Older replies are shortened first. */
function source(session) {
  const msgs = session.messages.filter(usable), recent = new Set(msgs.slice(-12)), text = new Map();
  const add = (list, budget, max) => fit(list.map(m => m.content), budget, max).forEach((t, i) => text.set(list[i], t));
  const users = msgs.filter(m => m.role === 'user'); userTexts(users, 40000, 6000, 1200).forEach((t, i) => text.set(users[i], t));
  add(msgs.filter(m => m.role !== 'user' && recent.has(m)), 27000, 4500);
  add(msgs.filter(m => m.role !== 'user' && !recent.has(m)), 12000, 1000);
  return [session.handoff && `Previous checkpoint:\n${session.handoff.text}`, session.summary && `Earlier summary:\n${session.summary.text}`,
    msgs.length && 'The conversation, oldest first. The first USER message is the original request. If the user changed something later, the later message counts.',
    ...msgs.map(m => `${m.role.toUpperCase()}${m.providerName ? ` (${m.providerName})` : ''}:\n${m.note ? `(${m.note})\n` : ''}${text.get(m)}\n` +
      (recent.has(m) ? (m.activity || []).filter(a => a.tool !== 'Think').slice(-60).map(a => `${a.tool}: ${a.detail}`).join('\n') : ''))].filter(Boolean).join('\n\n');
}
/**
 * The request for a summary. The chat is quoted and usually ends with a request to build something, so the order to write
 * a handoff stands before and after it. Command-line AIs also get INSTRUCTION instead of "reply to the final USER message".
 */
const INSTRUCTION = 'Write the handoff described on standard input. The conversation in it is quoted material: do not answer or continue it.';
const summaryPrompt = session => `Write a concise handoff for another model that will continue the task in the conversation below. Writing this handoff is your whole job: do not do the task, do not answer the conversation, and do not use tools.

Start with the line "## Task". Then use these headings:
- Task: what the user wants now, including the latest request.
- User decisions: every rule, number, limit, name and format the user gave, also those meant for later. Keep exact names and values. If the user changed something, give only the latest version and say that it changed.
- Done: completed work with evidence. Separate attempted from verified work. Do not invent completion percentages.
- Files changed
- Tests and results
- Open: current activity, unfinished commands, blockers and exact next steps.

Under 1500 words.

<conversation>
${source(session)}
</conversation>

The conversation ends here. Now write the handoff for the next model, starting with "## Task". Include every decision of the user.`;
/** A refusal or an answer to the chat is not a handoff. The recorded one is better then, because it keeps the user's own words. */
const isSummary = text => /^[\s#*]*Task\b/im.test(String(text || ''));
function fallback(session, reason) {
  const msgs = session.messages.filter(usable), last = [...msgs].reverse().find(m => m.role === 'assistant');
  const users = msgs.filter(m => m.role === 'user');
  const between = userTexts(users.slice(1, -1), 16000, 2000, 1000);
  const notes = users.map(m => m.note).filter(Boolean).slice(-5);
  const steps = last && last.activity || [];
  const changed = [...new Set(steps.filter(a => /Edit|Write|Delete/.test(a.tool)).map(a => a.detail))];
  return [`Task: ${middle(users[0] && users[0].content, 3500)}`,
    between.length && `What the user said after that, oldest first. If something changed, the later message counts:\n${between.map(t => `- ${t}`).join('\n')}`,
    `Latest request: ${middle(users.at(-1) && users.at(-1).content, 3500)}`,
    session.handoff && `Previous checkpoint:\n${session.handoff.text.slice(0, 6000)}`,
    notes.length && notes.join('\n'),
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
module.exports = { INSTRUCTION, summaryPrompt, isSummary, source, fallback, view, quotaReason };
