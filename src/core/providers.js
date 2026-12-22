'use strict';
// AI adapters + the shared-context builder. Every AI gets the SAME conversation.
const fs = require('fs');
const path = require('path');
const plat = require('./platform');
const attachments = require('./attachments');
const { parseQuotaJson } = require('./usage');

class ProviderError extends Error {
  // kind: limit | auth | missing | cancelled | error
  constructor(kind, message) { super(message); this.kind = kind; }
}

const LIMIT_RE = /usage limit|rate[ _-]?limit|quota|too many requests|\b429\b|limit (?:reached|exceeded)|insufficient_quota|resource[_ ]exhausted|out of credits|credit balance|exceeded your|hit your (?:usage )?limit|reached your (?:usage )?limit|try again (?:later|in \d|at \d)|overloaded/i;
const AUTH_RE = /not (?:logged|signed) in|please (?:log|sign) ?in|run \/login|unauthori[sz]ed|\b401\b|invalid api key|login required|authentication (?:failed|required)|missing api key/i;
const MISSING_RE = /is not recognized as an internal or external command|command not found|ENOENT/i;
const MODEL_RE = /model[^\n]{0,80}(not[ _]found|not supported|not_supported|does not exist|is not available|not in your organization|invalid|unknown|not in .{0,20}catalog)|not_found_error[^\n]{0,40}model|model_not_found|invalid model/i;
const BADFLAG_RE = /unknown (option|flag|argument)|unexpected argument|unrecognized (option|argument)|no such option|invalid value for '--effort'|invalid effort/i;
const classify = t => MISSING_RE.test(t) ? 'missing' : MODEL_RE.test(t) ? 'model' : BADFLAG_RE.test(t) ? 'badflag' : LIMIT_RE.test(t) ? 'limit' : AUTH_RE.test(t) ? 'auth' : 'error';

/** Claude prints e.g. "usage limit reached|1765300000"; other tools say "resets at 4pm" or "try again in 2h". */
function withReset(err, text) {
  const m = String(text).match(/\|(\d{10})\b/) || String(text).match(/reset[s]?[^0-9]{0,20}(\d{10})\b/i);
  if (m) err.resetAt = Number(m[1]) * 1000;
  const h = !m && String(text).match(/try again in (\d+)\s*(h|hour|m|min)/i);
  if (h) err.resetAt = Date.now() + Number(h[1]) * (/^h/i.test(h[2]) ? 36e5 : 6e4);
  if (err.resetAt) err.message = err.message.replace(/\|\d{10}/, '') + ` (resets ${new Date(err.resetAt).toLocaleString()})`;
  return err;
}

/** Pull the human-readable part out of noisy CLI error output (JSON error bodies, echoed prompts). */
function cleanError(text) {
  const msgs = [...String(text).matchAll(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(m => m[1].replace(/\\"/g, '"'));
  if (msgs.length) return [...new Set(msgs)].join(' · ').slice(0, 500);
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  const errs = lines.filter(l => /error|fail|denied|limit|not found|unauthor|invalid|not logged|sign in/i.test(l) && !l.startsWith('###'));
  return (errs.length ? errs.slice(-4) : lines.slice(-4)).join('\n').slice(0, 600);
}

const MODE_TEXT = {
  ask: 'MODE: ASK. Do not create, edit or delete any files and do not run commands. Read files if useful, then answer.',
  edit: 'MODE: EDIT. You may read, create and edit files inside the project folder to do what the user asks. Make the changes yourself. Only say that files cannot be changed if you tried in this turn and it failed. Do not run shell commands unless needed and allowed. After changing files, briefly list what you changed.',
  full: 'MODE: FULL ACCESS. You may edit files and run commands in the project folder (build, test, install) to complete the task. After finishing, briefly list what you did.'
};

// The start of every prompt stays the same from turn to turn, so the AI companies can reuse their cache.
// Things that change each turn (mode, open file, selection) go at the very end.
function preamble({ folder, canAct }) {
  let s = `You are one of several AI assistants (for example Claude, ChatGPT and Gemini) taking turns in ONE shared conversation with the same user inside Codidor, a code editor. The user switches between assistants, e.g. when one runs out of usage. Earlier assistant turns may have been written by a different model: treat them as your own previous turns, including their thought process and the work they did, and continue seamlessly with the same context, decisions and code. Do not repeat work that was already done and do not comment on the switch. Reply in Markdown. Never claim that you ran agents, tools, tests or commands, or changed files, unless you actually did it in this turn; if you can't do something, say so plainly.`;
  if (folder) s += `\n\nThe user's project folder is: ${folder}` + (canAct ? ' (this is your current working directory).' : '.');
  return s;
}
function nowText({ activeFile, selection, mode, canAct, turnExtra, remind }) {
  const out = [];
  if (turnExtra) out.push(turnExtra);
  if (canAct) out.push(MODE_TEXT[mode] || MODE_TEXT.ask);
  if (activeFile) out.push(`The file currently open in the editor: ${activeFile}`);
  if (selection) out.push(`The user has selected this code in that file:\n\`\`\`\n${selection.slice(0, 20000)}\n\`\`\``);
  if (remind) out.push(remind);
  return out.join('\n');
}

// What an assistant did, in a few words per step, so the next AI knows without redoing it.
function workLine(activity) {
  if (!activity || !activity.length) return '';
  const VERB = { Read: 'read', Edit: 'edited', MultiEdit: 'edited', Write: 'wrote', Delete: 'deleted', Run: 'ran', Search: 'searched', Find: 'found', Web: 'web', Subagent: 'subagent', Plan: 'plan', Skill: 'skill', MCP: 'tool' };
  const seen = new Set(); const parts = [];
  for (const a of activity) {
    if (!VERB[a.tool] || !a.detail) continue;
    const t = `${VERB[a.tool]} ${a.detail}`; if (seen.has(t)) continue; seen.add(t); parts.push(t);
  }
  return parts.join('; ');
}
/** One turn as the other AIs see it: the answer plus the thought process and the work behind it. */
function turnText(m) {
  if (m.role === 'user') return m.note ? `(Codidor) ${m.note}\n\n${m.content}` : m.content;
  if (m.stopped) {
    let t = '[The user stopped this reply before it was finished. Everything below is what was done and written up to that point.]\n';
    if (m.thoughts) t += `<thought_process>\n${m.thoughts}\n</thought_process>\n`;
    const w = workLine(m.activity); if (w) t += `<work_done>${w}</work_done>\n`;
    return t + (m.content || '(no answer text yet)');
  }
  if (m.role === 'subagent') return `[Report from subagent ${m.agentName}${m.round > 1 ? `, round ${m.round}` : ''}]\n${m.content}`;
  let t = '';
  if (m.thoughts) t += `<thought_process>\n${m.thoughts}\n</thought_process>\n`;
  const w = workLine(m.activity); if (w) t += `<work_done>${w}</work_done>\n`;
  return t + m.content;
}
const header = m => m.role === 'user' ? 'USER' : m.role === 'subagent' ? 'SUBAGENT' : 'ASSISTANT' + (m.providerName ? ` (${m.providerName})` : '') + (m.stopped ? ' [stopped by the user]' : '');

/** Messages that belong in the shared context. A stopped reply counts too, even without text. */
const usable = m => (m.role === 'user' || m.role === 'assistant') && !m.error && (m.content || (m.stopped && ((m.activity && m.activity.length) || m.thoughts)));

function contextMessages(session) {
  let msgs = session.messages.filter(usable);
  let summary = null;
  if (session.summary && session.summary.text) {
    const idx = msgs.findIndex(m => m.id === session.summary.afterId);
    if (idx >= 0) { msgs = msgs.slice(idx + 1); summary = session.summary.text; }
  }
  return { msgs, summary };
}

/** What the user set for every AI: own instructions and the language of the answers. */
function personal(cfg) {
  const own = String(cfg.instructions || '').trim(), lang = String(cfg.language || '').trim(), out = [];
  if (own) out.push(`## Instructions from the user for every chat\n${own}`);
  if (lang) out.push(`Write your answers to the user in this language: ${lang}. Keep code, file names and commands as they are.`);
  return out.join('\n\n');
}

/** The stable part of the prompt. Its hash tells us whether an AI's saved session still matches. */
function systemText(provider, opts) {
  let system = preamble({ folder: opts.folder, canAct: provider.type === 'cli' && !!opts.folder });
  if (opts.extraSystem) system += `\n\n${opts.extraSystem}`;
  return system;
}

/** Build the whole shared context for an AI that joins the chat (or has no session to continue). */
function buildContext(session, provider, opts = {}) {
  const budget = Number(provider.maxContextChars) || 300000;
  let { msgs, summary } = contextMessages(session);
  const withFiles = m => ({ ...m, content: [m.content, ...(m.attachments || []).map(a => attachments.note(opts.sessionId || session.id, a, provider.type === 'cli'))].filter(Boolean).join('\n\n') });
  msgs = msgs.map(withFiles);
  if (opts.extraUser) msgs = msgs.concat([{ role: 'user', content: opts.extraUser }]);
  const merged = [];
  for (const m of msgs) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    const last = merged[merged.length - 1];
    const text = turnText(m);
    if (last && last.role === role) { last.content += '\n\n' + text; last.parts.push({ h: header(m), text }); last.attachments.push(...(m.attachments || [])); }
    else merged.push({ role, content: text, parts: [{ h: header(m), text }], attachments: [...(m.attachments || [])] });
  }
  let system = systemText(provider, opts);
  if (summary) system += `\n\nSummary of the earlier part of this conversation:\n${summary}`;
  if (opts.memory) system += `\n\n${opts.memory}`;
  const now = nowText({ ...opts, canAct: provider.type === 'cli' && !!opts.folder });
  let used = system.length + now.length, start = merged.length;
  for (let i = merged.length - 1; i >= 0; i--) {
    const len = merged[i].content.length + 40;
    if (used + len > budget && i < merged.length - 1) break;
    used += len; start = i;
  }
  let kept = merged.slice(start);
  const trimmed = start > 0;
  while (kept.length > 1 && kept[0].role !== 'user') kept = kept.slice(1);
  if (trimmed && opts.contextMode === 'full') throw new ProviderError('context', 'The full chat exceeds this AI context budget. Choose Compact handoff or increase the context budget in Settings.');
  if (trimmed) system += '\n\n(Older messages were left out to fit your context window.)';
  const messages = kept.map(({ role, content, attachments: files }) => ({ role, content, attachments: files }));
  if (now && messages.length && messages[messages.length - 1].role === 'user') messages[messages.length - 1].content += `\n\n---\n${now}`;
  const transcript = ['<system>', system, '</system>', '',
    ...kept.flatMap(m => m.parts.map(p => `### ${p.h}\n${p.text}\n`)),
    now ? `### NOW\n${now}\n` : '',
    '### (Write the next ASSISTANT reply now.)'].join('\n');
  return { system, messages, transcript, trimmed, chars: transcript.length, sessionId: opts.sessionId || session.id, attachments: kept.flatMap(m => m.attachments || []) };
}

/** For an AI that continues its own session: only what is new since its last reply. Nothing is lost,
 *  because everything older is already in that AI's session. */
function buildDelta(newMsgs, provider, opts = {}) {
  const now = nowText({ ...opts, canAct: provider.type === 'cli' && !!opts.folder });
  const own = m => m.stopped && m.providerId === provider.id;
  const others = newMsgs.filter(m => m.checkpoint || (m.role !== 'user' && !own(m)));
  const lines = [];
  if (others.length) lines.push('(Codidor) Other assistants worked in this shared conversation since your last reply. Here is everything new, in order:', '');
  else if (newMsgs.some(own)) lines.push('(Codidor) The user stopped your last reply before it was finished. Here is what you had done so far, and what the user said after:', '');
  for (const m of newMsgs) lines.push(`### ${header(m)}`, turnText(m), ...(m.attachments || []).map(a => attachments.note(opts.sessionId, a, provider.type === 'cli')), '');
  if (opts.extraUser) lines.push('### USER', opts.extraUser, '');
  if (now) lines.push('### NOW', now, '');
  lines.push(others.length || opts.extraUser || newMsgs.some(own) ? 'Reply to the latest USER message.' : '');
  const transcript = lines.join('\n').trim();
  return { system: '', messages: [{ role: 'user', content: transcript, attachments: newMsgs.flatMap(m => m.attachments || []) }], transcript, resumed: true, chars: transcript.length, sessionId: opts.sessionId, attachments: newMsgs.flatMap(m => m.attachments || []) };
}

// ---------- CLI (subscription) providers ----------
/** Antigravity remembers the last conversation per folder in its cache file. Read it to continue later. */
function agyConversation(cwd) {
  try {
    const f = path.join(require('os').homedir(), '.gemini', 'antigravity-cli', 'cache', 'last_conversations.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const norm = x => path.resolve(String(x)).replace(/[\\/]+$/, '').toLowerCase();
    const want = norm(cwd);
    for (const [k, v] of Object.entries(j)) {
      if (norm(k) !== want) continue;
      const id = typeof v === 'string' ? v : v && (v.conversation_id || v.conversationId || v.id);
      if (id) return String(id);
    }
  } catch (_) {}
  return '';
}
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const INSTRUCTION_STDIN = 'The shared conversation is included here, from standard input. Do what its final USER message asks and reply only to that message.';
const MAX_ARG = 24000;

/**
 * On Windows, Codex refuses every command and stays read-only until a sandbox type is chosen, even with
 * --sandbox workspace-write. "unelevated" needs no administrator and still blocks writing outside the project.
 * A type the user chose in their own Codex settings always wins.
 */
function codexSandbox(modeArgs, cwd, env = {}, win = plat.IS_WIN) {
  if (!win || !modeArgs.includes('--sandbox') || modeArgs.some(a => /windows\.sandbox/.test(a))) return [];
  const home = env.CODEX_HOME || process.env.CODEX_HOME || path.join(require('os').homedir(), '.codex');
  for (const f of [path.join(home, 'config.toml'), ...(cwd ? [path.join(cwd, '.codex', 'config.toml')] : [])]) {
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    let section = '';
    for (const line of text.split(/\r?\n/)) {
      const head = line.match(/^\s*\[\s*([^\[\]]+?)\s*\]/); if (head) { section = head[1] + '.'; continue; }
      const key = line.match(/^\s*([\w.]+)\s*=(.*)/); if (!key) continue;
      const name = section + key[1];
      if (name === 'windows.sandbox' || (name === 'windows' && /\bsandbox\s*=/.test(key[2])) || (name === 'features.prefer_mxc' && /true/.test(key[2]))) return [];
    }
  }
  return ['-c', 'windows.sandbox="unelevated"'];
}

function runCli(p, ctx, { onDelta, onActivity, signal, cwd, scratchDir, mode, model, effort }) {
  const resume = ctx.resume || '';
  return new Promise((resolve, reject) => {
    const file = plat.resolveCommand(p.command);
    if (!file) return reject(new ProviderError('missing', `${p.name} is not installed yet. Open "AI accounts" and click Connect.`));
    fs.mkdirSync(scratchDir, { recursive: true });
    let pm = (resume && p.resumePromptMode) || p.promptMode || 'stdin';
    if (pm === 'arg' && (ctx.transcript.length > MAX_ARG || /\.(cmd|bat)$/i.test(file))) pm = 'file';
    let instruction = ctx.instruction || INSTRUCTION_STDIN, extra = [];
    if (pm === 'arg') instruction = ctx.transcript;
    if (pm === 'file') {
      const f = path.join(scratchDir, 'CONVERSATION.md');
      fs.writeFileSync(f, ctx.transcript, 'utf8');
      instruction = ctx.instruction ? `Read the file ${f} . ${ctx.instruction.replace('on standard input', 'in it')}` : `Read the file ${f} . It contains our shared conversation and your instructions. Reply only to the final USER message in it.`;
      if (p.id === 'agy' || /agy/i.test(p.command)) extra = ['--add-dir', scratchDir];
    }
    const fill = (arr, key, val) => (val ? (arr || []).map(a => String(a).split(`{${key}}`).join(val)) : []);
    const streamKind = p.stream === 'claude' || p.stream === 'codex' ? p.stream : null;
    const ownMode = (p.modeArgs && p.modeArgs[mode]) || [];
    const modeArgs = streamKind === 'codex' ? [...ownMode, ...codexSandbox(ownMode, cwd, p.env)] : ownMode;
    const images = ctx.sessionId ? attachments.materialize(ctx.sessionId, ctx.attachments).filter(a => a.kind === 'image') : [];
    if (images.length && streamKind === 'claude') { pm = 'stdin'; instruction = ''; }
    // toolArgs can end with an option that takes a list (--tools, --mcp-config). It would swallow the instruction,
    // so other options have to come after it.
    const extraFlags = [...fill(p.modelArgs, 'model', model), ...fill(p.effortArgs, 'effort', effort), ...(ctx.toolArgs || []),
      ...(streamKind === 'claude' ? ['--output-format', 'stream-json', '--verbose'] : streamKind === 'codex' ? ['--json'] : []),
      ...(images.length && streamKind === 'claude' ? ['--input-format', 'stream-json'] : []),
      ...fill(p.resumeArgs, 'sid', resume),
      ...(streamKind === 'codex' ? images.flatMap(a => ['--image', a.path]) : [])];
    const agyBefore = p.sessionFrom === 'agy-cache' ? agyConversation(cwd) : null;
    const args = [];
    let placed = false;
    for (const a of p.args || []) {
      if (a === '{mode}') { args.push(...modeArgs, ...extraFlags); placed = true; }
      else if (a !== '{instruction}' || instruction) args.push(String(a).split('{instruction}').join(instruction));
    }
    if (!placed) args.push(...extraFlags);
    args.push(...extra);

    let child;
    try { child = plat.spawnTool(file, args, { cwd, env: plat.childEnv(Object.assign({ NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' }, p.env || {})) }); }
    catch (e) { return reject(new ProviderError('missing', e.message)); }

    let out = '', err = '', done = false, timer = null;
    const finish = fn => { if (done) return; done = true; clearTimeout(timer); signal && signal.removeEventListener('abort', onAbort); fn(); };
    const onAbort = () => {
      clearTimeout(timer);
      const stopped = () => finish(() => reject(new ProviderError('cancelled', 'Stopped.')));
      child.once('close', stopped);
      plat.killTree(child);
      timer = setTimeout(() => finish(() => reject(new ProviderError('stop_failed', 'Could not confirm the AI process stopped. Work is saved. Stop that process before continuing with another model.'))), 10000);
    };
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort); }
    // Stop only when the AI shows no sign of life for this long. Long builds and big tasks are fine.
    const secs = Number(p.timeoutSec) || 1800;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { plat.killTree(child); finish(() => reject(new ProviderError('error', `${p.name} showed no progress for ${Math.round(secs / 60)} minutes, so Codidor stopped it.`))); }, secs * 1000); };
    arm();

    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    // Structured output (Claude Code stream-json / Codex --json): show each step live, keep the final answer.
    const S = { buf: '', final: null, text: '', err: null, usage: null, model: null, thoughts: [], sid: '' };
    const think = t => { t = String(t || '').trim(); if (!t) return; S.thoughts.push(t); act('Think', t.split('\n').find(l => l.trim()).replace(/[*_#]/g, '').trim()); onActivity && onActivity({ tool: '_thought', text: t }); };
    const gotSid = id => { if (id && id !== S.sid) { S.sid = id; onActivity && onActivity({ tool: '_sid', sid: id }); } };
    const rel = f => { f = String(f || ''); return cwd && f.toLowerCase().startsWith(String(cwd).toLowerCase()) ? f.slice(cwd.length).replace(/^[\\/]/, '') : f; };
    const act = (tool, detail) => { onActivity && onActivity({ tool, detail: String(detail || '').replace(/\s+/g, ' ').slice(0, 200) }); };
    const claudeTool = (n, i) => {
      i = i || {};
      if (/^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(n)) return act(n, rel(i.file_path || i.notebook_path));
      if (n === 'Bash' || n === 'PowerShell') return act('Run', i.command);
      if (n === 'Grep') return act('Search', `"${i.pattern}"${i.path ? ' in ' + rel(i.path) : ''}`);
      if (n === 'Glob') return act('Find', i.pattern);
      if (n === 'WebFetch') return act('Web', i.url);
      if (n === 'WebSearch') return act('Web', i.query);
      if (n === 'Task' || n === 'Agent') return act('Subagent', `${i.subagent_type || 'agent'}: ${i.description || ''}`);
      if (n === 'TodoWrite') return act('Plan', (i.todos || []).map(t => t.content).slice(0, 3).join(' · '));
      if (n === 'Skill') return act('Skill', i.skill || i.name);
      return act(n.replace(/^mcp__/, 'MCP '), JSON.stringify(i).slice(0, 120));
    };
    const handle = ev => {
      if (done) return;
      if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
        const info = ev.rate_limit_info;
        const report = parseQuotaJson({ ...info, label: info.rateLimitType || 'Plan usage' });
        if (report.windows && report.windows.length) onActivity && onActivity({ tool: '_quota', report });
      }
      if (streamKind === 'claude') {
        if (ev.session_id) gotSid(ev.session_id);
        if (ev.type === 'system' && ev.subtype === 'init') { S.model = ev.model || S.model; onActivity && onActivity({ tool: 'model', detail: S.model }); }
        else if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content) && ev.message.content.some(c => c.type === 'tool_result')) {
          const bad = ev.message.content.some(c => c.type === 'tool_result' && c.is_error);
          onActivity && onActivity({ tool: '_end', ok: !bad });
        }
        else if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
          for (const c of ev.message.content) {
            if (c.type === 'text' && c.text) { S.text += (S.text ? '\n\n' : '') + c.text; onDelta && onDelta((S.textShown ? '\n\n' : '') + c.text); S.textShown = true; }
            if (c.type === 'tool_use') claudeTool(c.name, c.input);
            if (c.type === 'thinking' && c.thinking) think(c.thinking);
          }
          if (ev.message.usage) onActivity && onActivity({ tool: '_context', tokens: (ev.message.usage.input_tokens || 0) + (ev.message.usage.cache_read_input_tokens || 0) + (ev.message.usage.cache_creation_input_tokens || 0) + (ev.message.usage.output_tokens || 0) });
        } else if (ev.type === 'result') {
          S.final = typeof ev.result === 'string' ? ev.result : S.text;
          if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) S.err = ev.result || ev.subtype;
          if (ev.usage) S.usage = { in: (ev.usage.input_tokens || 0) + (ev.usage.cache_read_input_tokens || 0) + (ev.usage.cache_creation_input_tokens || 0), out: ev.usage.output_tokens || 0, cached: ev.usage.cache_read_input_tokens || 0, written: ev.usage.cache_creation_input_tokens || 0 };
          if (ev.modelUsage) { const ks = Object.keys(ev.modelUsage); if (ks.length) S.model = ks.sort((a, b) => (ev.modelUsage[b].outputTokens || 0) - (ev.modelUsage[a].outputTokens || 0))[0]; }
        }
      } else {
        const it = ev.item || {};
        if (ev.type === 'thread.started' && ev.thread_id) gotSid(ev.thread_id);
        if (ev.type === 'item.started' && it.type === 'command_execution') act('Run', it.command);
        else if (ev.type === 'item.completed' && it.type === 'command_execution') onActivity && onActivity({ tool: '_end', ok: it.exit_code === undefined || it.exit_code === 0, code: it.exit_code });
        else if (ev.type === 'item.completed' && it.type === 'file_change') for (const ch of it.changes || []) act(ch.kind === 'add' ? 'Write' : ch.kind === 'delete' ? 'Delete' : 'Edit', rel(ch.path));
        else if (ev.type === 'item.completed' && it.type === 'agent_message' && it.text) { S.text = it.text; onDelta && onDelta((S.textShown ? '\n\n' : '') + it.text); S.textShown = true; }
        else if (ev.type === 'item.started' && it.type === 'web_search') act('Web', it.query);
        else if (ev.type === 'item.started' && it.type === 'mcp_tool_call') act('MCP', `${it.server}.${it.tool}`);
        else if (ev.type === 'item.completed' && it.type === 'reasoning' && it.text) think(it.text);
        else if (ev.type === 'turn.completed' && ev.usage) S.usage = { in: (ev.usage.input_tokens || 0), out: ev.usage.output_tokens || 0, cached: ev.usage.cached_input_tokens || 0 };
        else if (ev.type === 'turn.failed') S.err = (ev.error && ev.error.message) || 'Turn failed';
        else if (ev.type === 'error') S.err = ev.message || 'Error';
      }
    };
    child.stdout.on('data', d => {
      if (done) return;
      arm();
      d = d.replace(ANSI_RE, '');
      if (!streamKind) { out += d; onDelta && onDelta(d); return; }
      S.buf += d; let i;
      while ((i = S.buf.indexOf('\n')) >= 0) {
        const line = S.buf.slice(0, i).trim(); S.buf = S.buf.slice(i + 1);
        if (!line) continue;
        let ev = null; if (line[0] === '{') { try { ev = JSON.parse(line); } catch (_) {} }
        if (done) break;
        if (ev) handle(ev); else { out += line + '\n'; }
      }
    });
    child.stderr.on('data', d => { arm(); err += d.replace(ANSI_RE, ''); if (err.length > 20000) err = err.slice(-20000); });
    child.on('error', e => finish(() => reject(new ProviderError(e.code === 'ENOENT' ? 'missing' : 'error', `${p.name}: ${e.message}`))));
    child.on('close', code => { if (signal && signal.aborted) return finish(() => reject(new ProviderError('cancelled', 'Stopped.'))); finish(() => {
      if (streamKind && S.buf.trim()) { try { handle(JSON.parse(S.buf.trim())); } catch (_) { out += S.buf; } }
      if (streamKind && (S.final !== null || S.text || S.err)) {
        if (S.err) {
          const t = String(S.err);
          const kind = classify(t);
          const e = kind === 'limit' ? withReset(new ProviderError(kind, cleanError(t) || t), t)
            : new ProviderError(kind, kind === 'model' ? `The model "${model || 'default'}" isn't available for your account. Pick another model under the chat box. (${cleanError(t) || t})` : (cleanError(t) || t));
          return reject(e);
        }
        const finalText = String(S.final !== null && S.final !== '' ? S.final : S.text).trim();
        if (!finalText) return reject(new ProviderError('error', cleanError(err) || 'The AI finished without an answer.'));
        return resolve({ text: finalText, usage: S.usage, model: S.model, thoughts: S.thoughts.join('\n\n'), sid: S.sid });
      }
      const text = out.trim();
      if (code === 0 && text) {
        if (text.length < 400 && /^(?:error[: ]+)?(?:you(?:'ve| have) (?:hit|reached|exceeded) (?:your |the )?(?:usage |rate |token |request )?limit|(?:usage |rate |token |request )limit (?:has been )?(?:reached|exceeded)|quota (?:has been )?(?:exceeded|exhausted)|insufficient_quota|resource[_ ]exhausted|too many requests)/i.test(text)) return reject(withReset(new ProviderError('limit', text), text));
        if (text.length < 300 && AUTH_RE.test(text)) return reject(new ProviderError('auth', text));
        let sid = '';
        const m = `${text}\n${err}`.match(/--(?:conversation|resume)[= ]([A-Za-z0-9_-]{8,})/);
        if (m) sid = m[1];
        else if (p.sessionFrom === 'agy-cache') { const now = agyConversation(cwd); if (now && (resume || now !== agyBefore)) sid = now; }
        return resolve({ text, sid: sid || resume || '' });
      }
      const all = `${text}\n${err}`;
      const kind = classify(all);
      let msg = cleanError(err.trim() ? err : text) || `exited with code ${code}`;
      if (kind === 'model') msg = `The model "${model || 'default'}" isn't available for your account. Pick another model under the chat box. (${msg})`;
      reject(kind === 'limit' ? withReset(new ProviderError(kind, msg), all) : new ProviderError(kind, msg));
    }); });
    child.stdin.on('error', () => {});
    if (images.length && streamKind === 'claude') {
      const content = [{ type: 'text', text: ctx.transcript }, ...images.map(a => ({ type: 'image', source: { type: 'base64', media_type: a.mime, data: fs.readFileSync(a.path).toString('base64') } }))];
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n', 'utf8');
    } else if (pm === 'stdin') child.stdin.end(ctx.transcript, 'utf8'); else child.stdin.end();
  });
}

// ---------- API providers ----------
async function* sseLines(res) {
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trim();
}
async function httpError(res) {
  let body = ''; try { body = await res.text(); } catch (_) {}
  let msg = body; try { const j = JSON.parse(body); msg = (j.error && (j.error.message || j.error)) || j.message || body; } catch (_) {}
  if (typeof msg !== 'string') msg = JSON.stringify(msg);
  msg = `HTTP ${res.status}: ${msg}`.slice(0, 600);
  return new ProviderError(res.status === 429 || LIMIT_RE.test(msg) ? 'limit' : (res.status === 401 || res.status === 403) ? 'auth' : MODEL_RE.test(msg) || res.status === 404 ? 'model' : 'error', msg);
}
async function doFetch(url, opts, signal) {
  try { return await fetch(url, Object.assign({ signal }, opts)); }
  catch (e) {
    if (signal && signal.aborted) throw new ProviderError('cancelled', 'Stopped.');
    throw new ProviderError('error', `Could not reach ${new URL(url).host}: ${e.cause ? e.cause.message : e.message}`);
  }
}
const needModel = p => { if (!p.model) throw new ProviderError('error', `Set a model for "${p.name}" in Settings.`); };
const trimSlash = s => String(s || '').replace(/\/+$/, '');

function apiMessages(ctx, type) {
  return ctx.messages.map(m => {
    const parts = ctx.sessionId ? attachments.apiParts(ctx.sessionId, m.attachments || [], type) : [];
    return { role: m.role, content: parts.length ? [{ type: 'text', text: m.content }, ...parts] : m.content };
  });
}

async function runOpenAI(p, ctx, { onDelta, signal, model }) {
  p = Object.assign({}, p, { model: model || p.model }); needModel(p);
  const headers = { 'Content-Type': 'application/json' };
  if (p.apiKey) headers.Authorization = `Bearer ${p.apiKey}`;
  if (/openrouter\.ai/.test(p.baseUrl)) { headers['HTTP-Referer'] = 'https://codidor.app'; headers['X-Title'] = 'Codidor'; }
  const res = await doFetch(`${trimSlash(p.baseUrl)}/chat/completions`, { method: 'POST', headers,
    body: JSON.stringify({ model: p.model, stream: true, messages: [{ role: 'system', content: ctx.system }, ...apiMessages(ctx, 'openai')] }) }, signal);
  if (!res.ok) throw await httpError(res);
  let text = '';
  for await (const data of sseLines(res)) {
    if (data === '[DONE]') break;
    let j; try { j = JSON.parse(data); } catch (_) { continue; }
    if (j.error) throw new ProviderError(classify(JSON.stringify(j.error)), j.error.message || JSON.stringify(j.error));
    const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
    if (d) { text += d; onDelta && onDelta(d); }
  }
  if (!text.trim()) throw new ProviderError('error', 'Empty response.');
  return text;
}
async function runAnthropic(p, ctx, { onDelta, signal, model }) {
  p = Object.assign({}, p, { model: model || p.model }); needModel(p); if (!p.apiKey) throw new ProviderError('auth', 'No API key set.');
  const res = await doFetch(`${trimSlash(p.baseUrl) || 'https://api.anthropic.com/v1'}/messages`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': p.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: p.model, max_tokens: Number(p.maxTokens) || 8192, stream: true, system: ctx.system, messages: apiMessages(ctx, 'anthropic') }) }, signal);
  if (!res.ok) throw await httpError(res);
  let text = '';
  for await (const data of sseLines(res)) {
    let j; try { j = JSON.parse(data); } catch (_) { continue; }
    if (j.type === 'error') throw new ProviderError(classify(JSON.stringify(j.error)), (j.error && j.error.message) || 'API error');
    if (j.type === 'content_block_delta' && j.delta && j.delta.type === 'text_delta') { text += j.delta.text; onDelta && onDelta(j.delta.text); }
  }
  if (!text.trim()) throw new ProviderError('error', 'Empty response.');
  return text;
}
async function runGemini(p, ctx, { onDelta, signal, model }) {
  p = Object.assign({}, p, { model: model || p.model }); needModel(p); if (!p.apiKey) throw new ProviderError('auth', 'No API key set.');
  const base = trimSlash(p.baseUrl) || 'https://generativelanguage.googleapis.com/v1beta';
  const res = await doFetch(`${base}/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': p.apiKey },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: ctx.system }] },
      contents: ctx.messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }, ...(ctx.sessionId ? attachments.apiParts(ctx.sessionId, m.attachments || [], 'gemini') : [])] })) }) }, signal);
  if (!res.ok) throw await httpError(res);
  let text = '';
  for await (const data of sseLines(res)) {
    let j; try { j = JSON.parse(data); } catch (_) { continue; }
    if (j.error) throw new ProviderError(classify(JSON.stringify(j.error)), j.error.message || 'API error');
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    for (const part of parts) if (part.text && !part.thought) { text += part.text; onDelta && onDelta(part.text); }
  }
  if (!text.trim()) throw new ProviderError('error', 'Empty response.');
  return text;
}

function runProvider(p, ctx, opts) {
  switch (p.type) {
    case 'cli': return runCli(p, ctx, opts);
    case 'openai': return runOpenAI(p, ctx, opts);
    case 'anthropic': return runAnthropic(p, ctx, opts);
    case 'gemini': return runGemini(p, ctx, opts);
    default: return Promise.reject(new ProviderError('error', `Unknown provider type "${p.type}".`));
  }
}

module.exports = { personal, turnText, codexSandbox, runProvider, buildContext, buildDelta, systemText, contextMessages, usable, ProviderError };
