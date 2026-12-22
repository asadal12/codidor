'use strict';
const { turnText } = require('./providers');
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
const CHANGE = /^(Edit|MultiEdit|Write|Delete)$/;
/**
 * The chat without what the next AI no longer needs: the thinking behind finished answers and old steps that changed nothing.
 * Everything that was said stays word for word. The last two replies keep their steps, the last one also its thinking (shortened).
 */
function light(messages) {
  const replies = messages.filter(m => m.role === 'assistant' && !m.error), last = replies.at(-1), near = new Set(replies.slice(-2));
  return messages.map(m => {
    if (m.role !== 'assistant' || m.error || (!m.thoughts && !m.activity)) return m;
    const steps = (m.activity || []).filter(a => a.tool !== 'Think');
    // Old test and build commands are kept too: the next AI needs the exact ones.
    const keep = new Set(near.has(m) ? steps.slice(-40) : [...steps.filter(a => a.tool === 'Run').slice(-3), ...(m.content ? [] : steps.slice(-5))]);
    return { ...m, thoughts: m === last ? middle(m.thoughts, m.stopped ? 6000 : 1500) : undefined, activity: steps.filter(a => CHANGE.test(a.tool) || keep.has(a)) };
  });
}
/** The newest checkpoint or summary that belongs to this chat. `at` is the last message it covers. */
function base(session) {
  const find = x => x && x.text ? session.messages.findIndex(m => m.id === x.afterId) : -1;
  const h = find(session.handoff), s = find(session.summary);
  return h >= 0 && h >= s ? { at: h, handoff: session.handoff } : s >= 0 ? { at: s, summary: session.summary } : { at: -1 };
}
/** How many characters an AI would have to read on top of the newest checkpoint. The user's new message always has to be sent, so it doesn't count. */
function pending(session) {
  const from = base(session).at + 1, to = session.messages.findLastIndex(m => m.role === 'assistant' && !m.error);
  return light(session.messages.slice(from, to + 1)).filter(usable).reduce((n, m) => n + turnText(m).length, 0);
}
/**
 * What the summarizing model gets: every user message, because any of them can change an earlier decision. Older replies are shortened first.
 * After an earlier summary, that summary replaces the old replies, so nothing is paid for twice. The user's own old words
 * are still added: a summary of a summary could lose a decision.
 */
function source(session) {
  const b = base(session);
  if (b.at >= 0 && (b.summary || b.handoff.generated)) {
    const old = session.messages.slice(0, b.at + 1).filter(m => usable(m) && m.role === 'user'), said = userTexts(old, 12000, 2000, 600);
    return [`Earlier handoff, still valid unless something below changes it:\n${(b.handoff || b.summary).text}`,
      old.length && `What the user said before that handoff, oldest first:\n${old.map((m, i) => `- ${m.note ? `(${m.note}) ` : ''}${said[i]}`).join('\n')}`,
      talk(session.messages.slice(b.at + 1), 'What happened since then, oldest first. If the user changed something later, the later message counts.')].filter(Boolean).join('\n\n');
  }
  return [session.handoff && `Previous checkpoint:\n${session.handoff.text}`, session.summary && `Earlier summary:\n${session.summary.text}`,
    talk(session.messages, 'The conversation, oldest first. The first USER message is the original request. If the user changed something later, the later message counts.')].filter(Boolean).join('\n\n');
}
function talk(messages, intro) {
  const msgs = messages.filter(usable), recent = new Set(msgs.slice(-12)), text = new Map();
  const add = (list, budget, max) => fit(list.map(m => m.content), budget, max).forEach((t, i) => text.set(list[i], t));
  const users = msgs.filter(m => m.role === 'user'); userTexts(users, 40000, 6000, 1200).forEach((t, i) => text.set(users[i], t));
  add(msgs.filter(m => m.role !== 'user' && recent.has(m)), 27000, 4500);
  add(msgs.filter(m => m.role !== 'user' && !recent.has(m)), 12000, 1000);
  return [msgs.length && intro,
    ...msgs.map(m => `${m.role.toUpperCase()}${m.providerName ? ` (${m.providerName})` : ''}:\n${m.note ? `(${m.note})\n` : ''}${text.get(m)}\n` +
      (recent.has(m) ? (m.activity || []).filter(a => a.tool !== 'Think').slice(-60).map(a => `${a.tool}: ${a.detail}`).join('\n') : ''))].filter(Boolean).join('\n\n');
}
/**
 * The request for a summary. The chat is quoted and usually ends with a request to build something, so the order to write
 * a handoff stands before and after it. Command-line AIs also get INSTRUCTION instead of "reply to the final USER message".
 */
const INSTRUCTION = 'Write the handoff described on standard input. The conversation in it is quoted material: do not answer or continue it.';
const summaryPrompt = (session, b = base(session)) => `Write a concise handoff for another model that will continue the task in the conversation below. Writing this handoff is your whole job: do not do the task, do not answer the conversation, and do not use tools.

Start with the line "## Task". Then use these headings:
- Task: what the user wants now, including the latest request.
- User decisions: every rule, number, limit, name and format the user gave, also those meant for later. Keep exact names and values. If the user changed something, give only the latest version and say that it changed.
- Done: completed work with evidence. Separate attempted from verified work. Do not invent completion percentages.
- Files changed
- Tests and results
- Open: current activity, unfinished commands, blockers and exact next steps.
${b.at >= 0 ? '\nThe conversation starts with an earlier handoff. Update it: carry over everything that still counts, above all the user decisions.\n' : ''}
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
    session.handoff && `Previous checkpoint:\n${session.handoff.text.slice(0, 12000)}`,
    notes.length && notes.join('\n'),
    `Progress: ${steps.length} reported steps; ${changed.length} files reported changed. Overall completion percentage is unknown.`,
    `Files: ${changed.join(', ') || 'No changes reported.'}`, `Working on: ${clip(steps.at(-1) && `${steps.at(-1).tool}: ${steps.at(-1).detail}`, 500) || 'No active step reported.'}`,
    `Latest output:\n${clip(last && last.content, 6500)}`, `Recent work:\n${steps.filter(a => a.tool !== 'Think').slice(-45).map(a => `${a.tool}: ${a.detail}`).join('\n')}`,
    `Next: continue the latest request from the saved files. Check incomplete commands and verify changes before claiming success.\nHandoff reason: ${reason}. This checkpoint was assembled from recorded output and activity because a model summary was unavailable.`].filter(Boolean).join('\n\n');
}
/** What the other AIs get to check a summary: the user's own words and what was recorded. Much shorter than the chat. */
function facts(session) {
  const msgs = session.messages.filter(usable), users = msgs.filter(m => m.role === 'user'), said = userTexts(users, 12000, 2000, 600);
  const last = [...msgs].reverse().find(m => m.role === 'assistant'), steps = msgs.flatMap(m => m.activity || []), uniq = l => [...new Set(l.map(a => clip(a.detail, 160)))];
  const changed = uniq(steps.filter(a => CHANGE.test(a.tool))), ran = uniq(steps.filter(a => a.tool === 'Run')).slice(-8);
  return [`What the user said, oldest first. If something changed, the later message counts:\n${users.map((m, i) => `- ${m.note ? `(${m.note}) ` : ''}${said[i]}`).join('\n')}`,
    `Files changed by the AIs: ${changed.slice(-60).join(', ') || 'none recorded'}`, ran.length && `Last commands:\n${ran.map(r => `- ${r}`).join('\n')}`,
    last && `The last reply:\n${middle(last.content, 2000)}`].filter(Boolean).join('\n\n');
}
function view(session, mode) {
  if (mode === 'full') return { ...session, summary: null };
  const b = base(session), covered = session.messages.slice(0, b.at + 1), rest = light(session.messages.slice(b.at + 1));
  if (!b.handoff) return { ...session, messages: [...covered, ...rest] };
  // The user often refers to the last reply ("do the second option"), so it is not left to the summary alone. The recorded notes contain it already.
  const last = b.handoff.generated && covered.at(-1), reply = last && String(last.content || '').trim();
  return { ...session, summary: null, messages: [
    { role: 'user', checkpoint: true, attachments: covered.flatMap(m => m.attachments || []), content: 'Continue the shared task using this handoff. Preserve the user constraints, avoid redoing completed work, and verify pending work.\n\n' + b.handoff.text +
      (reply ? `\n\nThe last reply before this handoff${last.providerName ? `, by ${last.providerName}` : ''}:\n${middle(reply, 3000)}` : '') },
    ...rest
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
module.exports = { facts, light, base, pending, INSTRUCTION, summaryPrompt, isSummary, source, fallback, view, quotaReason };
