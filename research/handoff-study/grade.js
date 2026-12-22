'use strict';
// Runs the hidden checks of a task on a finished workspace.
// The code was written by an AI, so it runs in a separate Node process that may only read files:
// no writing, no starting programs, and it is stopped after 20 seconds.
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

function child() {
  const [, , taskId, workspace, marker, tasks] = process.argv;
  const { TASKS } = require(tasks);
  const cache = new Map();
  const load = rel => { if (!cache.has(rel)) cache.set(rel, require(path.join(workspace, rel))); return cache.get(rel); };
  const out = TASKS[taskId].checks(load).map(({ id, kind, run }) => {
    try { run(); return { id, kind, pass: true }; }
    catch (e) { return { id, kind, pass: false, why: String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 200) }; }
  });
  process.stdout.write(`\n${marker}${JSON.stringify(out)}\n`);
}

function grade(taskId, workspace, timeoutMs = 20000, tasks = path.join(__dirname, 'tasks.js')) {
  const { TASKS } = require(tasks);
  workspace = require('node:fs').realpathSync(workspace); // the temp folder is a link on a Mac, and the read permission needs the real path
  // The marker keeps anything the graded code prints from being read as a result.
  const marker = `@@${crypto.randomBytes(12).toString('hex')}@@`;
  const env = {}; for (const k of ['SystemRoot', 'windir', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  return new Promise(resolve => {
    const p = spawn(process.execPath, ['--permission', `--allow-fs-read=${path.resolve(workspace)}`, `--allow-fs-read=${__dirname}`, `--allow-fs-read=${path.dirname(tasks)}`, __filename, taskId, path.resolve(workspace), marker, tasks], { cwd: workspace, env, windowsHide: true });
    let out = '', err = '';
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('error', e => { err += e.message; });
    p.on('close', () => {
      clearTimeout(t);
      const i = out.lastIndexOf(marker);
      if (i >= 0) { try { return resolve(JSON.parse(out.slice(i + marker.length))); } catch (_) {} }
      const why = `The checks could not finish. ${err.replace(/\s+/g, ' ').slice(0, 300)}`;
      resolve(TASKS[taskId].checks(() => ({})).map(({ id, kind }) => ({ id, kind, pass: false, why })));
    });
  });
}

const share = (checks, kinds) => { const c = checks.filter(x => !kinds || kinds.includes(x.kind)); return c.length ? c.filter(x => x.pass).length / c.length : null; };
/** remembered = the main result: how many decisions from the chat made it into the code. */
const scores = checks => ({ all: share(checks), remembered: share(checks, ['memory', 'update']), memory: share(checks, ['memory']), update: share(checks, ['update']), api: share(checks, ['api']), earlier: share(checks, ['earlier']) });

module.exports = { grade, scores };
if (require.main === module) child();
