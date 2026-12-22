'use strict';
// Agents: reusable roles (instructions + preferred AI, model, effort, permission) that work with ANY AI.
// Stored as Markdown files with a small header, so they are easy to read, edit and share:
//   project agents: <project>/.codidor/agents/<slug>.md   (commit them with your code)
//   global agents:  <app data>/agents/<slug>.md
// Optionally mirrored as Claude Code subagents (.claude/agents/codidor-<slug>.md) so Claude can delegate to them itself.
const fs = require('fs');
const path = require('path');
const os = require('os');

let GLOBAL_DIR = null;
const MARK = '<!-- managed by Codidor: edit this agent in Codidor -->';
const FIELDS = ['name', 'description', 'ai', 'model', 'effort', 'mode', 'color', 'claudeSubagent'];

function init(dataDir) { GLOBAL_DIR = path.join(dataDir, 'agents'); fs.mkdirSync(GLOBAL_DIR, { recursive: true }); }
const slugify = s => String(s || 'agent').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
const dirFor = (scope, folder) => scope === 'project' ? (folder ? path.join(folder, '.codidor', 'agents') : null) : GLOBAL_DIR;

function parse(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const a = { instructions: (m ? m[2] : text).trim() };
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z]+)\s*:\s*(.*)$/);
    if (kv && FIELDS.includes(kv[1])) a[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  a.claudeSubagent = a.claudeSubagent === 'true' || a.claudeSubagent === true;
  return a;
}
function serialize(a) {
  const head = FIELDS.filter(k => a[k] !== undefined && a[k] !== '' && a[k] !== false).map(k => `${k}: ${String(a[k]).replace(/\n/g, ' ')}`);
  return `---\n${head.join('\n')}\n---\n${(a.instructions || '').trim()}\n`;
}

function readDir(dir, scope) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.md')).map(f => {
    try { const a = parse(fs.readFileSync(path.join(dir, f), 'utf8')); return Object.assign(a, { id: `${scope}:${f.slice(0, -3)}`, slug: f.slice(0, -3), scope, file: path.join(dir, f) }); }
    catch (_) { return null; }
  }).filter(Boolean);
}
let external = () => [];
/** Agents that come from somewhere else (plugins). They are read-only. */
function setExternal(fn) { external = fn; }
function list(folder) {
  let ext = []; try { ext = external(folder) || []; } catch (_) {}
  return [...readDir(dirFor('project', folder), 'project'), ...readDir(GLOBAL_DIR, 'global')]
    .sort((a, b) => (a.scope === b.scope ? 0 : a.scope === 'project' ? -1 : 1) || String(a.name).localeCompare(String(b.name)))
    .concat(ext);
}
function get(id, folder) { return list(folder).find(a => a.id === id) || null; }

function claudeAgentFile(a, folder) {
  const base = a.scope === 'project' ? path.join(folder || '', '.claude', 'agents') : path.join(os.homedir(), '.claude', 'agents');
  return path.join(base, `codidor-${a.slug}.md`);
}
function syncClaude(a, folder) {
  const f = claudeAgentFile(a, folder);
  if (!a.claudeSubagent || (a.scope === 'project' && !folder)) {
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(MARK)) fs.unlinkSync(f);
    return;
  }
  const model = ['opus', 'sonnet', 'haiku', 'fable'].includes(a.model) && (!a.ai || a.ai === 'claude') ? a.model : 'inherit';
  const desc = (a.description || a.name).replace(/\n/g, ' ');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `---\nname: codidor-${a.slug}\ndescription: ${desc}\nmodel: ${model}\n---\n${MARK}\n${(a.instructions || '').trim()}\n`, 'utf8');
}

/** Create or update. Returns the saved agent. */
function save(input, folder) {
  const scope = input.scope === 'project' ? 'project' : 'global';
  const dir = dirFor(scope, folder);
  if (!dir) throw new Error('Open a folder to save an agent to this project.');
  if (!String(input.name || '').trim()) throw new Error('Give the agent a name.');
  fs.mkdirSync(dir, { recursive: true });
  const old = input.id ? get(input.id, folder) : null;
  let slug = old && old.scope === scope ? old.slug : slugify(input.name);
  if (!old || old.scope !== scope) { let n = 2; const base = slug; while (fs.existsSync(path.join(dir, `${slug}.md`))) slug = `${base}-${n++}`; }
  const a = {}; for (const k of [...FIELDS, 'instructions']) a[k] = input[k];
  a.name = String(a.name).trim(); a.color = a.color || pickColor(a.name);
  a.description = String(a.description || '').trim() || firstSentence(a.instructions);
  fs.writeFileSync(path.join(dir, `${slug}.md`), serialize(a), 'utf8');
  if (old && (old.scope !== scope || old.slug !== slug)) remove(old.id, folder);
  const saved = get(`${scope}:${slug}`, folder);
  try { syncClaude(saved, folder); } catch (_) {}
  return saved;
}
function remove(id, folder) {
  if (String(id).startsWith('plugin:')) throw new Error('This agent comes from a plugin. Turn the plugin off in Plugins instead.');
  const a = get(id, folder); if (!a) return false;
  try { syncClaude(Object.assign({}, a, { claudeSubagent: false }), folder); } catch (_) {}
  fs.unlinkSync(a.file);
  return true;
}

const TEMPLATES = [
  { name: 'Code Reviewer', short: 'Checks code for mistakes', color: '#e11d48', mode: 'ask', effort: 'high', description: 'Reviews code for bugs, security problems, performance and readability.',
    instructions: 'You are a senior code reviewer. Review the relevant code (or the latest changes) carefully.\n\nReport, ordered by severity:\n1. Bugs and incorrect behavior (with the exact file and line)\n2. Security issues\n3. Performance problems\n4. Readability and maintainability\n\nFor each finding give a short explanation and a concrete fix. Do not rewrite code that is fine. If everything looks good, say so briefly.' },
  { name: 'Test Writer', short: 'Writes tests for your code', color: '#16a34a', mode: 'edit', description: 'Writes and updates automated tests that match the project\'s existing test style.',
    instructions: 'You write automated tests. First find the project\'s test framework and conventions and follow them exactly. Cover the main behavior, edge cases and error paths. Keep tests small, readable and independent. Put tests where the project keeps its tests. Afterwards, list the tests you added and how to run them.' },
  { name: 'Debugger', short: 'Finds and fixes a bug', color: '#f59e0b', mode: 'edit', effort: 'high', description: 'Finds the root cause of a bug and fixes it with the smallest safe change.',
    instructions: 'You are a debugging specialist. Reproduce the problem mentally from the code and any error messages, form hypotheses, and confirm the root cause before changing anything. Fix the cause, not the symptom, with the smallest safe change. Explain the cause in one or two sentences and list exactly what you changed.' },
  { name: 'Planner', short: 'Makes a plan before you build', color: '#7c3aed', mode: 'ask', effort: 'high', description: 'Turns a feature request into a clear, step-by-step implementation plan before any code is written.',
    instructions: 'You are a software architect. Do not write the implementation. Study the existing code, then produce a plan: goal, the files to change or create, the steps in order, data structures and interfaces, risks and open questions. Keep it concrete enough that another developer (or AI) can implement it step by step.' },
  { name: 'Docs Writer', short: 'Writes a README and help texts', color: '#0ea5e9', mode: 'edit', description: 'Writes clear README sections, code comments and usage docs.',
    instructions: 'You write documentation for developers. Be accurate to the actual code, concise and example-driven. Prefer short sections, runnable examples and plain language. Do not invent features that do not exist.' },
  { name: 'Security Auditor', short: 'Looks for security holes', color: '#dc2626', mode: 'ask', effort: 'high', description: 'Looks for vulnerabilities: injection, auth flaws, secrets, unsafe dependencies.',
    instructions: 'You are an application security auditor. Look for injection (SQL, command, path), broken authentication or authorization, exposed secrets, unsafe deserialization, XSS/CSRF, insecure defaults and risky dependencies. For each finding give severity, location, how it could be exploited and the fix. Do not report purely theoretical issues without a realistic path.' },
  { name: 'Refactorer', short: 'Tidies up code, same behavior', color: '#64748b', mode: 'edit', description: 'Improves structure and readability without changing behavior.',
    instructions: 'You refactor code without changing its behavior. Make small, safe steps: better names, smaller functions, less duplication, clearer structure. Keep the public interface unless asked. Summarize what you changed and why it is safe.' }
];

// ---------- import from .md ----------
const COLORS = ['#e11d48', '#16a34a', '#f59e0b', '#7c3aed', '#0ea5e9', '#dc2626', '#64748b', '#db2777', '#0d9488', '#ca8a04'];
const pickColor = name => COLORS[[...String(name)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const titleCase = s => String(s).replace(/^codidor-/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase());

/** Turn any Markdown text into an agent: Codidor format, Claude Code subagent format, or plain Markdown. */
function fromMarkdown(text, fileName) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const hasHead = /^---\r?\n[\s\S]*?\r?\n---/.test(text);
  if (hasHead) {
    const a = parse(text);
    a.instructions = a.instructions.replace(MARK, '').trim();
    if (!a.name) a.name = titleCase(String(fileName || 'Agent').replace(/\.md$/i, ''));
    else if (/^[a-z0-9-]+$/.test(a.name)) a.name = titleCase(a.name);      // Claude style "code-reviewer"
    if (a.model === 'inherit') a.model = '';
    if (a.model && !a.ai && ['opus', 'sonnet', 'haiku', 'fable'].includes(a.model)) a.ai = 'claude';
    if (!a.color) a.color = pickColor(a.name);
    a.claudeSubagent = false;
    return a;
  }
  // Plain Markdown: name = first heading (or file name), description = first sentence, instructions = everything.
  const h = text.match(/^\s*#{1,3}\s+(.+)$/m);
  const name = (h ? h[1] : String(fileName || 'Agent').replace(/\.md$/i, '')).replace(/[*_`]/g, '').trim().slice(0, 60);
  const body = h ? text.replace(h[0], '').trim() : text.trim();
  const firstPara = (body.split(/\n\s*\n/).find(p => p.trim() && !/^\s*[#>|`-]/.test(p)) || '').replace(/\s+/g, ' ').replace(/[*_`]/g, '').trim();
  const description = (firstPara.match(/^.{10,200}?[.!?](\s|$)/) || [firstPara.slice(0, 160)])[0].trim();
  return { name: titleCase(name) === name.toLowerCase() ? titleCase(name) : name, description, instructions: body, color: pickColor(name), claudeSubagent: false };
}

// ---------- team documents: several agents in one file ----------
const AI_ALIASES = [[/^(claude|anthropic|claude code)/i, 'claude'], [/^(chatgpt|codex|openai|gpt)/i, 'codex'], [/^(gemini|agy|antigravity|google)/i, 'agy']];
const normAi = v => { v = String(v || '').trim(); if (!v || /^(any|auto|-|none)$/i.test(v)) return ''; for (const [re, id] of AI_ALIASES) if (re.test(v)) return id; return v.toLowerCase(); };
const normMode = v => { v = String(v || '').toLowerCase(); return /full|run|command|bash/.test(v) ? 'full' : /edit|write|change/.test(v) ? 'edit' : /ask|read|review|answer|chat|only/.test(v) ? 'ask' : ''; };
const FIELD_RE = /^\s*[-*]?\s*\**(ai|model|effort|permission|mode|when to use|description|use when|color|colour|claude subagent)\**\s*[:：]\s*(.+?)\s*$/i;

/** Split "## Agent: Name" sections (or "## Name" sections that carry AI:/Permission:/When to use: lines) into agents. */
function splitTeam(text) {
  text = String(text || '').replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const lines = text.split(/\r?\n/);
  const heads = [];
  lines.forEach((l, i) => { const m = l.match(/^(#{1,3})\s+(.+?)\s*$/); if (m) heads.push({ i, level: m[1].length, title: m[2] }); });
  // Agent sections: headings "Agent: X" / "Agent X" at any level, or headings whose section has field lines.
  const sectionEnd = h => { const next = heads.find(x => x.i > h.i && x.level <= h.level); return next ? next.i : lines.length; };
  let cands = heads.filter(h => /^(agent|role|subagent)\s*[:：\-–]\s*/i.test(h.title.replace(/[*_`]/g, '')));
  if (cands.length < 2) cands = heads.filter(h => h.level >= 2 && lines.slice(h.i + 1, sectionEnd(h)).filter(l => FIELD_RE.test(l)).length >= 1);
  if (cands.length < 2) return null;
  const intro = lines.slice(0, cands[0].i).join('\n').trim();
  const context = intro.replace(/^#\s+.*$/m, '').trim();
  return cands.map(h => {
    const body = lines.slice(h.i + 1, sectionEnd(h));
    const a = { name: h.title.replace(/[*_`]/g, '').replace(/^(agent|role|subagent)\s*[:：\-–]\s*/i, '').trim().slice(0, 60) };
    const rest = [];
    for (const l of body) {
      const m = l.match(FIELD_RE);
      if (m && !rest.some(x => x.trim())) {         // field lines at the top of the section
        const k = m[1].toLowerCase(), v = m[2].replace(/[*_`]/g, '').trim();
        if (k === 'ai') a.ai = normAi(v);
        else if (k === 'model') a.model = /^(default|any|-)$/i.test(v) ? '' : v;
        else if (k === 'effort') a.effort = /^(default|-)$/i.test(v) ? '' : v.toLowerCase();
        else if (k === 'permission' || k === 'mode') a.mode = normMode(v);
        else if (k === 'color' || k === 'colour') a.color = v;
        else if (k === 'claude subagent') a.claudeSubagent = /^(yes|true|1)/i.test(v);
        else a.description = v;
        continue;
      }
      rest.push(l);
    }
    let instr = rest.join('\n').replace(/^\s*#{2,6}\s*instructions\s*$/im, '').trim();
    if (context) instr = `${instr}\n\n## Project context\n${context}`.trim();
    a.instructions = instr;
    if (!a.description) a.description = (instr.split('\n').find(l => l.trim() && !/^[#>|`-]/.test(l.trim())) || '').replace(/[*_`]/g, '').slice(0, 160);
    if (!a.color) a.color = pickColor(a.name);
    return a;
  }).filter(a => a.name);
}

/** Import one file: a team document becomes several agents, anything else one agent. Returns an array. */
function importMarkdown(text, fileName, scope, folder) {
  const team = /^---\r?\n[\s\S]*?\r?\n---/.test(String(text).replace(/^\uFEFF/, '')) && !/^\s*#{1,3}\s+agent\s*:/im.test(text) ? null : splitTeam(text);
  const items = team || [fromMarkdown(text, fileName)];
  if (!team && !items[0].instructions && !items[0].description) throw new Error(`${fileName || 'The file'} is empty.`);
  return items.map(a => {
    const existing = list(folder).find(x => x.scope === scope && String(x.name).toLowerCase() === String(a.name).toLowerCase());
    return save(Object.assign(a, { scope, id: existing ? existing.id : undefined }), folder);
  });
}

/** Claude Code subagents that exist on disk but are not yet Codidor agents (so ChatGPT and Gemini can't use them yet). */
function detectClaude(folder) {
  const mine = list(folder);
  const known = new Set(mine.map(a => String(a.name).toLowerCase()));
  const out = [];
  const scan = (dir, scope) => {
    if (!dir || !fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.md')) continue;
      const file = path.join(dir, f);
      let text; try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
      if (text.includes(MARK)) continue;                                    // one Codidor itself wrote
      const a = fromMarkdown(text, f);
      if (known.has(String(a.name).toLowerCase())) continue;
      out.push({ file, scope, name: a.name, description: a.description });
    }
  };
  if (folder) scan(path.join(folder, '.claude', 'agents'), 'project');
  scan(path.join(os.homedir(), '.claude', 'agents'), 'global');
  return out;
}
function importClaude(files, folder) {
  const done = [];
  for (const { file, scope } of files) {
    const text = fs.readFileSync(file, 'utf8');
    done.push(...importMarkdown(text, path.basename(file), scope === 'project' && folder ? 'project' : 'global', folder));
  }
  return done;
}

/** Prompt that asks an AI to design agents from a document; the answer must be JSON. */
function designPrompt(docText, docName, providers) {
  return `Read the document below${docName ? ` ("${docName}")` : ''} and design a set of AI agents (roles) from it for a coding assistant app.
If the document already describes agents, roles, team members or responsibilities, create exactly those. Otherwise propose the 2-6 most useful agents for the work it describes.

Return ONLY a JSON array, no other text. Each item:
{"name": "short role name", "description": "one sentence: what it does and when to use it",
 "instructions": "detailed working instructions in Markdown (how it should think, what to focus on, what to avoid, output format)",
 "ai": one of ${JSON.stringify(providers)} or "" for any,
 "model": "" unless the document names one, "effort": "" | "low" | "medium" | "high" | "max",
 "mode": "ask" (only answers/reviews) | "edit" (changes files) | "full" (also runs commands)}

Keep everything the document says about each role. Write instructions in the document's language.

=== DOCUMENT START ===
${String(docText).slice(0, 120000)}
=== DOCUMENT END ===`;
}
function parseDesign(text) {
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/); if (fence) t = fence[1];
  const s = t.indexOf('['), e = t.lastIndexOf(']');
  if (s < 0 || e < s) throw new Error('The AI did not return a list of agents. Try again or pick another AI.');
  let arr; try { arr = JSON.parse(t.slice(s, e + 1)); } catch (err) { throw new Error('Could not read the AI\'s answer as a list of agents. Try again.'); }
  return arr.filter(x => x && x.name).slice(0, 12).map(x => ({
    name: String(x.name).slice(0, 60), description: String(x.description || ''), instructions: String(x.instructions || ''),
    ai: String(x.ai || ''), model: String(x.model || ''), effort: String(x.effort || ''), mode: ['ask', 'edit', 'full'].includes(x.mode) ? x.mode : '',
    color: pickColor(x.name)
  }));
}

// ---------- one sentence becomes an agent ----------
const firstSentence = t => { const s = String(t || '').replace(/^\s*#+.*$/gm, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim(); return ((s.match(/^.{5,140}?[.!?](?=\s|$)/) || [])[0] || s.slice(0, 140)).trim(); };
/** Without an AI: the user's own words are the instructions. */
function fromWish(wish) {
  wish = String(wish || '').trim();
  const words = wish.replace(/\s+/g, ' ').replace(/^(please\s+)?((i\s+(want|need|would like)|make|create|give me)\s+)?((an?|the)\s+)?((ai\s+)?agent\s+)?((that|who|which|to|for)\s+)?/i, '').split(/[.,;:!?\n]/)[0].split(' ').filter(Boolean).slice(0, 4).join(' ').slice(0, 40);
  const name = words ? words[0].toUpperCase() + words.slice(1) : 'My agent';
  return { name, description: firstSentence(wish), instructions: wish, ai: '', model: '', effort: '', mode: '', color: pickColor(name) };
}
const draftPrompt = wish => `A user wants an AI agent for a coding app: an AI with one fixed job. Turn the wish into that agent. Do not do the job itself, do not read files and do not use tools.

<wish>
${String(wish).slice(0, 8000)}
</wish>

Return ONLY a JSON array with exactly one item, no other text:
[{"name": "two or three plain words", "description": "one short sentence: what it does for the user",
 "instructions": "how the agent should work: what to do, what to avoid, how to show the result. At most 150 words",
 "mode": "ask" (only answers) | "edit" (changes files) | "full" (also runs commands)}]

Keep everything the user asked for and do not invent extra rules. Choose the lowest "mode" that is enough. Use simple words, in the language of the wish.`;
/** ask(prompt) resolves with { text, provider }. Never fails: if the AI can't help, the user's own words are used. */
async function draft(wish, ask) {
  const own = fromWish(wish); if (!own.instructions) throw new Error('Write what the agent should do.');
  if (!ask) return { agent: own };
  try {
    const r = await ask(draftPrompt(wish)), a = parseDesign(r.text)[0]; if (!a) throw new Error('No agent in the answer.');
    return { agent: { ...own, name: a.name, description: a.description || own.description, instructions: a.instructions.trim() || own.instructions, mode: a.mode, color: a.color }, by: r.provider };
  } catch (e) { return { agent: own, error: String(e && e.message || e) }; }
}

module.exports = { fromWish, draft, setExternal, splitTeam, init, list, get, save, remove, parse, TEMPLATES, fromMarkdown, importMarkdown, detectClaude, importClaude, designPrompt, parseDesign, globalDir: () => GLOBAL_DIR };
