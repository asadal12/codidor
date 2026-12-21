'use strict';
// Runs the handoff study. Without --yes it only shows what it would do. See README.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { TASKS } = require('./tasks');
const { grade, scores } = require('./grade');
const { loadCore } = require('./core');
const { buildFiller } = require('./filler');

const CONTEXTS = ['full', 'compact', 'files'];
const LENGTHS = ['short', 'long'];
const LONG_CHARS = 80000; // about 20,000 tokens of other conversation
// Problems with an account or a tool, not with a handoff. Nothing is recorded, so the run can be continued later.
const SETUP_KINDS = new Set(['limit', 'auth', 'missing', 'model', 'badflag']);
class Unavailable extends Error { constructor(ai, why) { super(`${ai}: ${why}`); this.ai = ai; } }
class BudgetReached extends Error {}

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); };
const copyDir = (a, b) => { fs.rmSync(b, { recursive: true, force: true }); fs.cpSync(a, b, { recursive: true }); };

/** Repeatable shuffle, so the order is random but the same for the same seed. */
function shuffler(seed) {
  let a = [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return list => { const l = [...list]; for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; };
}

/**
 * Short and long endings share the same start, so they can be compared directly.
 * Only for short chats: "files" (it gets no chat, so the length changes nothing) and "same-session" (an AI's own session can be
 * continued only once, and it would not really have had the other conversation in it).
 */
function design({ tasks, ais, contexts, lengths = LENGTHS, reps, seed }) {
  const shuffle = shuffler(seed), starts = [];
  for (let rep = 1; rep <= reps; rep++) for (const task of shuffle(tasks)) for (const sender of shuffle(ais)) {
    const id = `${task}-${rep}-${sender}`;
    const cells = [{ receiver: sender, context: 'same-session', length: 'short' }, ...lengths.flatMap(length => ais.flatMap(receiver => contexts.filter(c => length === 'short' || c !== 'files').map(context => ({ receiver, context, length }))))];
    starts.push({ id, task, rep, sender, cells: shuffle(cells).map(c => ({ ...c, id: `${id}-${c.receiver}-${c.context}-${c.length}` })) });
  }
  return starts;
}
/** Most AI requests this can take: two turns per start, one per cell, and one summary per compact handoff. */
const callsFor = starts => starts.reduce((n, s) => n + 2 + s.cells.length + s.cells.filter(c => c.context === 'compact').length, 0);

function sourceFiles(dir) {
  const out = {}; let size = 0;
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const full = path.join(f.parentPath, f.name), rel = path.relative(dir, full).replace(/\\/g, '/');
    if (/(^|\/)(node_modules|\.git)\//.test(rel)) continue;
    const text = fs.readFileSync(full, 'utf8'); size += text.length; if (size > 200000) break;
    out[rel] = text;
  }
  return out;
}

/** The same chat, but in another folder. Mentions of the old folder are changed too, so nobody works in the wrong place. */
function moveSession(session, from, to, id) {
  let s = JSON.stringify(session);
  for (const f of [x => x, x => x.replace(/\\/g, '/')]) s = s.split(JSON.stringify(f(from)).slice(1, -1)).join(JSON.stringify(f(to)).slice(1, -1));
  return Object.assign(JSON.parse(s), { id, folder: to, seen: {} });
}

async function runStudy({ core, starts, resultsDir, workDir, longChars = LONG_CHARS, maxCalls = Infinity, log = console.log }) {
  const { store, engine, calls } = core;
  const cellFile = path.join(resultsDir, 'cells.jsonl');
  fs.mkdirSync(resultsDir, { recursive: true });
  const done = new Set(fs.existsSync(cellFile) ? fs.readFileSync(cellFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
  const down = new Map(); let used = 0;
  const other = starts.some(s => s.cells.some(c => c.length === 'long')) ? buildFiller({ root: core.root, chars: longChars, avoid: Object.values(TASKS).flatMap(t => t.facts) }) : [];

  async function turn(session, ai, content, contextMode) {
    if (used >= maxCalls) throw new BudgetReached();
    const p = core.providers.find(x => x.id === ai), first = calls.length;
    const saved = await engine.send({ sessionId: session.id, providerId: ai, content, mode: 'edit', model: p.model, effort: p.effort, contextMode }, () => {});
    const made = calls.slice(first); used += made.length;
    const bad = made.find(c => !c.ok && SETUP_KINDS.has(c.errorKind));
    if (bad) throw new Unavailable(bad.ai, `${bad.errorKind}: ${bad.error}`);
    const last = saved.messages.at(-1);
    return { session: saved, made, ok: last.role === 'assistant' && !last.error && !last.stopped, last };
  }

  async function begin(s) {
    const dir = path.join(workDir, 'starts', s.id), file = path.join(dir, 'start.json');
    if (fs.existsSync(file)) return { dir, ...readJson(file) };
    fs.rmSync(dir, { recursive: true, force: true });
    const ws = path.join(dir, 'project'), t = TASKS[s.task];
    for (const [f, text] of Object.entries(t.files)) { fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true }); fs.writeFileSync(path.join(ws, f), text); }
    let session = store.createSession(ws, s.sender); const made = []; let ok = true;
    for (const text of t.turns.slice(0, 2)) { const r = await turn(session, s.sender, text, 'full'); session = r.session; ok = ok && r.ok; made.push(...r.made); }
    copyDir(ws, path.join(dir, 'snapshot'));
    // Did the first AI write the decisions into the files although it was told not to? Then "files" is not a clean baseline.
    const text = Object.values(sourceFiles(ws)).join('\n');
    const start = { ws, session, ok, calls: made, before: scores((await grade(s.task, ws)).filter(c => c.kind === 'earlier')).earlier, leaked: t.facts.filter(f => text.includes(f)) };
    writeJson(file, start);
    return { dir, ...start };
  }

  async function cell(s, start, c) {
    const last = TASKS[s.task].turns[2]; let ws, session;
    if (c.context === 'same-session') {
      // Continues inside the AI's own saved session. That can only be done once, so an interrupted try is not repeated.
      const mark = path.join(start.dir, 'same-session-started');
      if (fs.existsSync(mark)) return { status: 'interrupted' };
      fs.writeFileSync(mark, new Date().toISOString());
      ws = start.ws; session = store.saveSession(start.session);
    } else {
      ws = path.join(workDir, 'cells', c.id, 'project');
      copyDir(path.join(start.dir, 'snapshot'), ws);
      session = c.context === 'files' ? store.createSession(ws, c.receiver) : store.saveSession(moveSession(start.session, start.ws, ws, store.newId()));
    }
    if (c.length === 'long') {
      const p = core.providers.find(x => x.id === s.sender);
      for (const m of other) session.messages.push({ id: store.newId(), at: Date.now(), mode: 'ask', ...m, ...(m.role === 'assistant' ? { providerId: p.id, providerName: p.name } : {}) });
      store.saveSession(session);
    }
    const r = await turn(session, c.receiver, last, c.context === 'compact' ? 'compact' : 'full');
    if (c.context === 'same-session' && !r.made.some(x => x.resumed)) return { status: 'not-resumed' };
    const checks = await grade(s.task, ws), h = c.context === 'compact' ? r.session.handoff : null, facts = TASKS[s.task].facts;
    const asked = r.made.find(x => x.summary), has = text => facts.filter(f => text.includes(f)).length;
    return { status: r.ok ? 'ok' : 'failed', error: r.ok ? undefined : String(r.last.content).slice(0, 500), checks, scores: scores(checks),
      handoff: h ? { byModel: !!h.generated, chars: h.text.length, facts: facts.length, factsGiven: asked ? has(asked.prompt) : undefined, factsKept: has(h.text), text: h.text } : undefined,
      calls: r.made.map(({ prompt, ...x }) => x), reply: r.ok ? r.last.content : '', files: sourceFiles(ws) };
  }

  const total = starts.reduce((n, s) => n + s.cells.length, 0);
  try {
    for (const s of starts) {
      const todo = s.cells.filter(c => !done.has(c.id) && !down.has(c.receiver));
      if (!todo.length || down.has(s.sender)) continue;
      let start;
      try { log(`${s.id}: first two turns with ${s.sender}`); start = await begin(s); }
      catch (e) { if (!(e instanceof Unavailable)) throw e; down.set(e.ai, e.message); log(`  stopped using ${e.message}`); continue; }
      for (const c of todo) {
        if (down.has(c.receiver) || (c.context === 'compact' && down.has(s.sender))) continue;
        let r;
        try { r = await cell(s, start, c); }
        catch (e) {
          if (c.context === 'same-session') fs.rmSync(path.join(start.dir, 'same-session-started'), { force: true });
          if (!(e instanceof Unavailable)) throw e;
          down.set(e.ai, e.message); log(`  stopped using ${e.message}`); continue;
        }
        fs.appendFileSync(cellFile, JSON.stringify({ id: c.id, task: s.task, rep: s.rep, sender: s.sender, receiver: c.receiver, context: c.context, length: c.length, at: new Date().toISOString(), start: { ok: start.ok, before: start.before, leaked: start.leaked }, ...r }) + '\n');
        done.add(c.id);
        log(`  [${done.size}/${total}] ${s.sender} -> ${c.receiver}, ${c.context}, ${c.length} chat: ${r.scores ? `remembered ${Math.round(r.scores.remembered * 100)}%, all checks ${Math.round(r.scores.all * 100)}%` : r.status}`);
      }
    }
  } catch (e) { if (!(e instanceof BudgetReached)) throw e; log(`Reached the limit of ${maxCalls} AI requests. Run the same command again to continue.`); }
  return { finished: done.size, total, used, down: Object.fromEntries(down) };
}

async function main() {
  const { values: o } = parseArgs({ options: {
    name: { type: 'string', default: 'pilot' }, tasks: { type: 'string', default: Object.keys(TASKS).join(',') }, ais: { type: 'string', default: 'claude,codex,agy' },
    contexts: { type: 'string', default: CONTEXTS.join(',') }, reps: { type: 'string', default: '1' }, seed: { type: 'string', default: '1' }, ref: { type: 'string', default: 'HEAD' },
    lengths: { type: 'string', default: LENGTHS.join(',') }, 'long-chars': { type: 'string', default: String(LONG_CHARS) },
    model: { type: 'string', multiple: true, default: [] }, effort: { type: 'string', multiple: true, default: [] }, 'max-calls': { type: 'string' }, yes: { type: 'boolean', default: false } } });
  if (!/^[\w-]{1,40}$/.test(o.name)) throw new Error('--name may only have letters, numbers, - and _.');
  const list = (v, known, what) => { const l = [...new Set(v.split(',').map(x => x.trim()).filter(Boolean))]; const bad = l.find(x => !known.includes(x)); if (bad || !l.length) throw new Error(`Unknown ${what} "${bad || ''}". Choose from: ${known.join(', ')}`); return l; };
  const aiIds = list(o.ais, ['claude', 'codex', 'agy'], 'AI');
  const pairs = v => Object.fromEntries(v.map(x => { const i = x.indexOf('='); if (i < 1) throw new Error(`Write it as ai=value, not "${x}".`); return [x.slice(0, i), x.slice(i + 1)]; }));
  const model = pairs(o.model), effort = pairs(o.effort);
  const plan = { tasks: list(o.tasks, Object.keys(TASKS), 'task'), ais: aiIds, contexts: list(o.contexts, CONTEXTS, 'context'), lengths: list(o.lengths, LENGTHS, 'length'), longChars: Number(o['long-chars']), reps: Math.max(1, Math.floor(Number(o.reps)) || 1), seed: o.seed };
  if (!(plan.longChars > 0)) throw new Error('--long-chars needs a number above 0.');
  const starts = design(plan), resultsDir = path.join(__dirname, 'results', o.name), workDir = path.join(os.tmpdir(), 'codidor-handoff-study', o.name);
  const maxCalls = o['max-calls'] ? Number(o['max-calls']) : Infinity;
  if (!(maxCalls > 0)) throw new Error('--max-calls needs a number above 0.');

  console.log(`Tasks: ${plan.tasks.join(', ')} | AIs: ${aiIds.join(', ')} | handoffs: ${plan.contexts.join(', ')} | chats: ${plan.lengths.join(', ')} | repeats: ${plan.reps}`);
  console.log(`${starts.length} started chats, ${starts.reduce((n, s) => n + s.cells.length, 0)} measured endings, up to ${callsFor(starts)} AI requests${maxCalls < Infinity ? `, stopping after about ${maxCalls}` : ''}.`);
  if (!o.yes) { console.log('Nothing was sent. These requests use your normal plans. Add --yes to start.'); return; }

  const core = loadCore({ ref: o.ref, dir: workDir, dataDir: path.join(workDir, 'data'), ais: Object.fromEntries(aiIds.map(id => [id, { model: model[id], effort: effort[id] }])) });
  await core.platform.refreshPath();
  const manifestFile = path.join(resultsDir, 'manifest.json');
  const ais = {};
  for (const p of core.providers) {
    const file = core.platform.resolveCommand(p.command); if (!file) throw new Error(`${p.name} is not installed.`);
    ais[p.id] = { model: await core.models.resolveModel(p), effort: p.effort || 'default', version: (await core.platform.runCapture(file, ['--version'])).out.trim() };
  }
  // Keep the exact models, so a new default can't slip in when the run is continued on another day.
  const cfg = core.store.loadConfig(); for (const p of cfg.providers) p.model = ais[p.id].model; core.store.saveConfig(cfg); core.providers = cfg.providers;
  const now = { ...plan, commit: core.commit, ais, node: process.version, system: `${os.type()} ${os.release()}` };
  if (fs.existsSync(manifestFile)) {
    const old = readJson(manifestFile), key = m => JSON.stringify([m.tasks, m.ais && Object.entries(m.ais), m.contexts, m.lengths, m.longChars, m.reps, m.seed, m.commit]);
    if (key(old) !== key(now)) throw new Error(`"${o.name}" was started with other settings, models, tool versions or another commit. Mixing them would spoil the result. Use another --name.`);
  } else writeJson(manifestFile, { ...now, startedAt: new Date().toISOString() });
  for (const [id, a] of Object.entries(ais)) console.log(`${id}: ${a.model || 'account default (not reported, choose one with --model)'} | effort ${a.effort} | ${a.version}`);

  const r = await runStudy({ core, starts, resultsDir, workDir, longChars: plan.longChars, maxCalls });
  console.log(`${r.finished} of ${r.total} endings measured, ${r.used} AI requests in this run.`);
  for (const why of Object.values(r.down)) console.log(`Not available: ${why}. Run the same command again later to continue.`);
  console.log(`Next: node research/handoff-study/report.js ${o.name}`);
}

module.exports = { design, callsFor, runStudy, moveSession, CONTEXTS, LENGTHS };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
