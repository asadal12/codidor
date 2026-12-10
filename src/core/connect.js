'use strict';
// "Connect" without a terminal: installs the official tool in the background, then starts its sign-in,
// which opens the browser. Codidor watches until the account is signed in.
const { spawn } = require('child_process');
const plat = require('./platform');
const accounts = require('./accounts');

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>]/g;
const URL_RE = /https:\/\/[^\s"'<>`)\]]+/g;
const CODE_PROMPT_RE = /paste (the |your )?(code|token)|enter (the |your )?(code|authorization code)|authentication code|code here/i;
const jobs = new Map(); // account id -> job

function connect(id, { pty, emit }) {
  cancel(id);
  const job = { id, cancelled: false, procs: [], timers: [] };
  jobs.set(id, job);
  const say = ev => { if (!job.cancelled) emit(Object.assign({ id }, ev)); };
  run(job, pty, say).catch(e => say({ type: 'error', text: e.message }));
  return true;
}

async function run(job, pty, say) {
  let st = await accounts.steps(job.id);
  if (st.install) {
    say({ type: 'step', step: 'install', text: `Installing ${st.name} (official installer)…` });
    const ok = await install(job, st);
    if (job.cancelled) return;
    st = await accounts.steps(job.id);
    if (!ok || !st.login) return say({ type: 'error', text: `${st.name} could not be installed. Open "Details" to see why, or try again.` });
    say({ type: 'log', text: `\n✓ ${st.name} installed: ${st.login.file}\n` });
  }
  say({ type: 'step', step: 'login', text: `Opening ${st.name} sign-in in your browser…`, hint: st.loginHint });
  await login(job, pty, st, say);
}

/** Run the installer hidden. Finishes as soon as the tool is found, even if the installer is still asking something. */
function install(job, st) {
  return new Promise(resolve => {
    const say = t => emitLog(job, t);
    let child;
    try { child = spawn(st.install.file, st.install.args, { windowsHide: true, env: plat.childEnv(), stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { say(e.message); return resolve(false); }
    job.procs.push(child);
    let done = false, foundAt = 0;
    const fin = ok => { if (done) return; done = true; clearInterval(poll); clearTimeout(limit); plat.killTree(child); resolve(ok); };
    child.stdout.on('data', d => say(String(d)));
    child.stderr.on('data', d => say(String(d)));
    child.on('error', e => { say(e.message); fin(false); });
    child.on('close', async () => { await plat.refreshPath(); fin(!!plat.resolveCommand(accounts.ACCOUNTS[job.id].command)); });
    child.stdin.on('error', () => {}); child.stdin.end();
    const poll = setInterval(async () => {
      if (job.cancelled) return fin(false);
      await plat.refreshPath();
      if (plat.resolveCommand(accounts.ACCOUNTS[job.id].command)) { if (!foundAt) foundAt = Date.now(); else if (Date.now() - foundAt > 6000) fin(true); }
    }, 3000);
    const limit = setTimeout(() => fin(false), 10 * 60 * 1000);
  });
}

let emitter = null;
function emitLog(job, text) { if (emitter && !job.cancelled) emitter({ id: job.id, type: 'log', text: String(text).replace(ANSI_RE, '') }); }

function login(job, pty, st, say) {
  return new Promise(resolve => {
    let tried = 0, output = '', seenUrls = new Set(), askedCode = false, finished = false, startedAt = Date.now();
    const finish = (type, text) => {
      if (finished) return; finished = true;
      job.timers.forEach(clearInterval); job.timers.forEach(clearTimeout);
      for (const p of job.procs) { try { p.kill(); } catch (_) {} }
      say({ type, text }); resolve();
    };
    const start = args => {
      tried++;
      let proc;
      try {
        proc = pty.spawn(st.login.file, args, { name: 'xterm-256color', cols: 2000, rows: 40, cwd: plat.HOME, env: plat.childEnv({ CODIDOR_LOGIN: '1' }), useConpty: true });
      } catch (e) { return finish('error', `Could not start sign-in: ${e.message}`); }
      job.procs.push(proc); job.pty = proc; startedAt = Date.now();
      proc.onData(raw => {
        const d = raw.replace(ANSI_RE, '');
        output += d; if (output.length > 50000) output = output.slice(-50000);
        say({ type: 'log', text: d });
        for (const m of output.matchAll(URL_RE)) {
          const u = m[0].replace(/[.,;]+$/, '');
          if (!seenUrls.has(u) && /oauth|auth|login|signin|sign-in|authorize|accounts\.|device|code/i.test(u)) { seenUrls.add(u); say({ type: 'url', url: u }); }
        }
        if (!askedCode && CODE_PROMPT_RE.test(d)) { askedCode = true; say({ type: 'needsCode' }); }
      });
      proc.onExit(async ({ exitCode }) => {
        if (finished || job.cancelled) return;
        const quick = Date.now() - startedAt < 6000;
        if (exitCode !== 0 && quick && tried === 1 && st.login.fallbackArgs) return start(st.login.fallbackArgs);
        const s = await accounts.statusOne(job.id);
        if (s && s.signedIn) finish('done', `${st.name} is connected.`);
        else finish('error', exitCode === 0 ? `Sign-in closed before ${st.name} was connected. Try again.` : `Sign-in stopped (code ${exitCode}). Open "Details" to see why.`);
      });
    };
    start(st.login.args);
    // Watch for the sign-in to complete.
    const poll = setInterval(async () => {
      if (finished || job.cancelled) return;
      const s = await accounts.statusOne(job.id).catch(() => null);
      if (s && s.signedIn && Date.now() - startedAt > 4000) finish('done', `${st.name} is connected.`);
    }, job.id === 'agy' ? 6000 : 3000);
    job.timers.push(poll);
    job.timers.push(setTimeout(() => finish('error', 'Sign-in timed out after 15 minutes.'), 15 * 60 * 1000));
  });
}

function input(id, text) { const j = jobs.get(id); if (j && j.pty) j.pty.write(text); }
function cancel(id) {
  const j = jobs.get(id); if (!j) return;
  j.cancelled = true;
  j.timers.forEach(clearInterval); j.timers.forEach(clearTimeout);
  for (const p of j.procs) { try { if (p.kill.length === 0 || p.pid) plat.killTree(p); } catch (_) {} try { p.kill(); } catch (_) {} }
  jobs.delete(id);
}

/** Update the official tool in the background (installer finishes on its own). */
function update(id, { emit }) {
  cancel(id);
  const job = { id, cancelled: false, procs: [], timers: [] };
  jobs.set(id, job);
  const say = ev => { if (!job.cancelled) emit(Object.assign({ id }, ev)); };
  (async () => {
    const cmd = accounts.updateCommand(id);
    if (!cmd) return say({ type: 'error', text: 'No updater for this AI.' });
    const before = await accounts.statusOne(id);
    say({ type: 'step', step: 'update', text: `Updating ${accounts.ACCOUNTS[id].name}${before && before.version ? ' from ' + before.version : ''}…` });
    const code = await new Promise(resolve => {
      let child;
      try { child = spawn(cmd.file, cmd.args, { windowsHide: true, env: plat.childEnv(), stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { say({ type: 'log', text: e.message }); return resolve(-1); }
      job.procs.push(child);
      child.stdout.on('data', d => say({ type: 'log', text: String(d).replace(ANSI_RE, '') }));
      child.stderr.on('data', d => say({ type: 'log', text: String(d).replace(ANSI_RE, '') }));
      child.on('error', e => { say({ type: 'log', text: e.message }); resolve(-1); });
      child.on('close', c => resolve(c));
      child.stdin.on('error', () => {}); child.stdin.end();
      job.timers.push(setTimeout(() => { plat.killTree(child); resolve(-2); }, 10 * 60 * 1000));
    });
    if (job.cancelled) return;
    await plat.refreshPath();
    const after = await accounts.statusOne(id);
    jobs.delete(id);
    if (after && after.installed && (!after.outdated || (before && after.version !== before.version)))
      say({ type: 'done', text: `${accounts.ACCOUNTS[id].name} is up to date (${after.version || 'latest'}).` });
    else say({ type: 'error', text: `Update finished with code ${code}, but the version is still ${after && after.version}. Open "Details".` + (after && after.copies && after.copies.length > 1 ? ` Several copies are installed: ${after.copies.join(', ')}. Codidor uses ${after.path}.` : '') });
  })().catch(e => say({ type: 'error', text: e.message }));
  return true;
}

module.exports = { connect, update, input, cancel, setEmitter: fn => { emitter = fn; } };
