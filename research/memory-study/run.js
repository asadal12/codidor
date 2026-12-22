'use strict';
// Runs the memory study with the real AIs. Without --yes it only shows what it would do. See README.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { TASKS, IDS, OLD_NOTES } = require('./tasks');
const { loadCore } = require('../handoff-study/core');
const { grade, scores } = require('../handoff-study/grade');
const { buildFiller } = require('../handoff-study/filler');
const { moveSession } = require('../handoff-study/run');

// How the AI in the new chat can know what was decided:
//   none      not at all: a new chat without memory
//   memory    the project memory: short notes, and the earlier chats as files
//   history   only the earlier chats as files, no notes
//   old-chat  no new chat: the old one is continued with Codidor's compact handoff, its cheapest way so far
const NEEDED = ['none', 'memory', 'history', 'old-chat'];
// A job that needs nothing from before shows what the memory costs when it is useless. none-again is the same as none: the noise.
const OTHER = ['none', 'none-again', 'memory'];
const LONG_CHARS = 80000;
const SETUP_KINDS = new Set(['limit', 'auth', 'missing', 'model', 'badflag']);
class Unavailable extends Error { constructor(ai, why) { super(`${ai}: ${why}`); this.ai = ai; } }

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); };
const copyDir = (a, b) => { fs.rmSync(b, { recursive: true, force: true }); fs.cpSync(a, b, { recursive: true }); };
function shuffler(seed) {
  let a = [...String(seed)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return list => { const l = [...list]; for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; };
}

/** Every start is used by both AIs. The extra job is done once per task and AI, from the start of the other AI. */
function design({ tasks, ais, reps = 1, seed = '1' }) {
  const shuffle = shuffler(seed), starts = [];
  for (let rep = 1; rep <= reps; rep++) for (const task of shuffle(tasks)) for (const sender of shuffle(ais)) {
    const id = `${task}-${rep}-${sender}`, cells = [];
    for (const receiver of ais) {
      for (const how of NEEDED) cells.push({ receiver, job: 'needed', how });
      if (receiver !== sender || ais.length === 1) for (const how of OTHER) cells.push({ receiver, job: 'other', how });
    }
    starts.push({ id, task, rep, sender, cells: shuffle(cells).map(c => ({ ...c, id: `${id}-${c.receiver}-${c.job}-${c.how}` })) });
  }
  return starts;
}
/** Most requests this can take: a failed "needed" cell gets one more message from the user. */
const callsFor = starts => starts.reduce((n, s) => n + 2 + s.cells.reduce((k, c) => k + 1 + (c.job === 'needed' ? 1 : 0) + (c.how === 'old-chat' ? 1 : 0), 0), 0);

async function runStudy({ core, starts, resultsDir, workDir, longChars = LONG_CHARS, log = console.log }) {
  const { store, engine, memory, calls } = core, cellFile = path.join(resultsDir, 'cells.jsonl'), tasksFile = path.join(__dirname, 'tasks.js');
  fs.mkdirSync(resultsDir, { recursive: true });
  const done = new Set(fs.existsSync(cellFile) ? fs.readFileSync(cellFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []), down = new Map();
  const other = buildFiller({ root: core.root, chars: longChars, avoid: IDS.flatMap(t => TASKS[t].facts) });

  async function turn(session, ai, content) {
    const p = core.providers.find(x => x.id === ai), first = calls.length;
    const saved = await engine.send({ sessionId: session.id, providerId: ai, content, mode: 'edit', model: p.model, effort: p.effort, contextMode: 'compact' }, () => {});
    // Both AIs work at the same time, so the requests are told apart by their chat.
    const made = calls.slice(first).filter(c => c.session.startsWith(session.id)).map(({ prompt, ...c }) => c);
    const bad = made.find(c => !c.ok && SETUP_KINDS.has(c.errorKind)); if (bad) throw new Unavailable(bad.ai, `${bad.errorKind}: ${bad.error}`);
    const last = saved.messages.at(-1);
    return { session: saved, made, ok: last.role === 'assistant' && !last.error && !last.stopped, last };
  }

  async function begin(s) {
    const dir = path.join(workDir, 'starts', s.id), file = path.join(dir, 'start.json'); if (fs.existsSync(file)) return { dir, ...readJson(file) };
    fs.rmSync(dir, { recursive: true, force: true });
    const ws = path.join(dir, 'project'), t = TASKS[s.task];
    for (const [f, text] of Object.entries(t.files)) { fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true }); fs.writeFileSync(path.join(ws, f), text); }
    fs.rmSync(memory.dirFor(ws), { recursive: true, force: true });
    let session = store.createSession(ws, s.sender), ok = true; const made = [];
    for (const text of t.turns.slice(0, 2)) { const r = await turn(session, s.sender, text); session = r.session; ok = ok && r.ok; made.push(...r.made); }
    copyDir(ws, path.join(dir, 'snapshot'));
    const notes = memory.get(ws).notes.map(n => n.text), files = fs.readdirSync(ws, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !/node_modules|\.git/.test(f.parentPath)).map(f => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')).join('\n');
    const start = { ws, session, ok, calls: made, notes, noted: t.facts.filter(f => notes.join('\n').toLowerCase().includes(f.toLowerCase())).length, facts: t.facts.length, leaked: t.facts.filter(f => files.includes(f)) };
    writeJson(file, start); return { dir, ...start };
  }

  async function cell(s, start, c) {
    const t = TASKS[s.task], ws = path.join(workDir, 'cells', c.id, 'project'); copyDir(path.join(start.dir, 'snapshot'), ws);
    const old = moveSession(start.session, start.ws, ws, store.newId()), p = core.providers.find(x => x.id === s.sender);
    for (const m of other) old.messages.push({ id: store.newId(), at: Date.now(), mode: 'ask', ...m, ...(m.role === 'assistant' ? { providerId: p.id, providerName: p.name } : {}) });
    fs.rmSync(memory.dirFor(ws), { recursive: true, force: true });
    if (c.how === 'memory' || c.how === 'history') {
      memory.saveChat(old);
      if (c.how === 'memory') for (const l of [OLD_NOTES, start.notes]) memory.add(ws, l.map(text => ({ n: null, text })), { sid: 'old' });
    } else memory.edit(ws, { off: true });
    const session = c.how === 'old-chat' ? store.saveSession(old) : store.createSession(ws, c.receiver), id = c.job === 'needed' ? s.task : `${s.task}-other`;
    const r = await turn(session, c.receiver, c.job === 'needed' ? t.turns[2] : t.other), checks = await grade(id, ws, 20000, tasksFile), sc = scores(checks);
    const out = { status: r.ok ? 'ok' : 'failed', checks, scores: sc, calls: r.made, reply: String(r.last.content).slice(0, 1500), lookedUp: r.made.some(x => x.steps.some(y => y.includes(path.basename(memory.dirFor(ws))))) };
    // What happens in real life when the AI didn't know: the user says it all again.
    if (c.job === 'needed' && sc.all < 1) {
      const f = await turn(r.session, c.receiver, `That is not quite what we decided. Here it is again: ${t.again}. Please check src and correct it.`), again = await grade(id, ws, 20000, tasksFile);
      out.repair = { ok: f.ok, checks: again, scores: scores(again), calls: f.made };
    }
    return out;
  }

  const total = starts.reduce((n, s) => n + s.cells.length, 0);
  /** One line per AI company, both at the same time. Requests to the same company never overlap, so they can't share a cache by accident. */
  const lane = async (ai, jobs) => { for (const job of jobs) { if (down.has(ai)) return; try { await job(); } catch (e) { if (!(e instanceof Unavailable)) throw e; down.set(e.ai, e.message); log(`  stopped using ${e.message}`); } } };
  const ais = [...new Set(starts.flatMap(s => s.cells.map(c => c.receiver)))], ready = new Map();
  await Promise.all(ais.map(ai => lane(ai, starts.filter(s => s.sender === ai && s.cells.some(c => !done.has(c.id))).map(s => async () => { const st = await begin(s); ready.set(s.id, st); log(`${s.id}: chat 1 done, ${st.noted} of ${st.facts} decisions noted`); }))));
  await Promise.all(ais.map(ai => lane(ai, starts.flatMap(s => s.cells.filter(c => c.receiver === ai && !done.has(c.id)).map(c => async () => {
    const start = ready.get(s.id); if (!start) return;
    const r = await cell(s, start, c);
    fs.appendFileSync(cellFile, JSON.stringify({ id: c.id, task: s.task, rep: s.rep, sender: s.sender, receiver: c.receiver, job: c.job, how: c.how, at: new Date().toISOString(), start: { ok: start.ok, notes: start.notes, noted: start.noted, facts: start.facts, leaked: start.leaked, calls: start.calls }, ...r }) + '\n');
    done.add(c.id); log(`  [${done.size}/${total}] ${c.id}: ${Math.round(r.scores.all * 100)}%${r.repair ? `, after saying it again ${Math.round(r.repair.scores.all * 100)}%` : ''}${r.lookedUp ? ', looked it up' : ''}`);
  })))));
  return { finished: done.size, total, down: Object.fromEntries(down) };
}

async function main() {
  const { values: o } = parseArgs({ options: { name: { type: 'string', default: 'pilot' }, tasks: { type: 'string', default: IDS.join(',') }, ais: { type: 'string', default: 'claude,codex' }, reps: { type: 'string', default: '1' }, seed: { type: 'string', default: '1' }, ref: { type: 'string', default: 'HEAD' }, model: { type: 'string', multiple: true, default: [] }, yes: { type: 'boolean', default: false } } });
  if (!/^[\w-]{1,40}$/.test(o.name)) throw new Error('--name may only have letters, numbers, - and _.');
  const list = (v, known) => { const l = [...new Set(v.split(','))], bad = l.find(x => !known.includes(x)); if (bad !== undefined) throw new Error(`Unknown: "${bad}". Choose from ${known.join(', ')}`); return l; };
  const plan = { tasks: list(o.tasks, IDS), ais: list(o.ais, ['claude', 'codex']), reps: Math.max(1, Number(o.reps) || 1), seed: o.seed }, model = Object.fromEntries(o.model.map(x => x.split('=')));
  const starts = design(plan), resultsDir = path.join(__dirname, 'results', o.name), workDir = path.join(os.tmpdir(), 'codidor-memory-study', o.name);
  console.log(`${starts.length} first chats, ${starts.reduce((n, s) => n + s.cells.length, 0)} measured second chats, at most ${callsFor(starts)} AI requests.`);
  if (!o.yes) { console.log('Nothing was sent. These requests use your normal plans. Add --yes to start.'); return; }
  const core = loadCore({ ref: o.ref, memory: true, dir: workDir, dataDir: path.join(workDir, 'data'), ais: Object.fromEntries(plan.ais.map(id => [id, { model: model[id] }])) });
  await core.platform.refreshPath(); const ais = {};
  for (const p of core.providers) { const file = core.platform.resolveCommand(p.command); if (!file) throw new Error(`${p.name} is not installed.`); ais[p.id] = { model: await core.models.resolveModel(p), version: (await core.platform.runCapture(file, ['--version'])).out.trim() }; }
  const cfg = core.store.loadConfig(); for (const p of cfg.providers) p.model = ais[p.id].model; core.store.saveConfig(cfg); core.providers = cfg.providers;
  const manifestFile = path.join(resultsDir, 'manifest.json'), now = { ...plan, commit: core.commit, ais, node: process.version, system: `${os.type()} ${os.release()}` };
  if (fs.existsSync(manifestFile)) { const { startedAt, ...old } = readJson(manifestFile); if (JSON.stringify(old) !== JSON.stringify(now)) throw new Error(`"${o.name}" was started with other settings, models, versions or code. Use another --name.`); }
  else writeJson(manifestFile, { ...now, startedAt: new Date().toISOString() });
  for (const [id, a] of Object.entries(ais)) console.log(`${id}: ${a.model || 'account default'} | ${a.version}`);
  const r = await runStudy({ core, starts, resultsDir, workDir });
  console.log(`${r.finished} of ${r.total} measured.`); for (const why of Object.values(r.down)) console.log(`Not available: ${why}. Run the same command again later to continue.`);
  console.log(`Next: node research/memory-study/report.js ${o.name}`);
}
module.exports = { design, callsFor, runStudy, NEEDED, OTHER };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
