'use strict';
// Loads Codidor's own engine for the study, so what is measured is the handoff the app really does.
// It is taken from a commit, not from the working folder: edits made while a study runs can't change it.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
const SUMMARY_SYSTEM = 'You summarize recorded work for a model handoff. Do not use any tools.';

/** WORKTREE: the files as they are now, copied once and named after their content. For trying out a change before it is committed. */
function snapshot(dir) {
  const from = path.join(REPO, 'src', 'core'), files = fs.readdirSync(from).filter(f => f.endsWith('.js')).sort();
  const id = require('node:crypto').createHash('sha1').update(files.map(f => f + fs.readFileSync(path.join(from, f), 'utf8')).join('\0')).digest('hex').slice(0, 12), root = path.join(dir, `core-files-${id}`);
  fs.mkdirSync(root, { recursive: true }); for (const f of files) fs.copyFileSync(path.join(from, f), path.join(root, f));
  return { commit: `files-${id}`, root };
}

function extract(ref, dir) {
  if (ref === 'WORKTREE') return snapshot(dir);
  const commit = git('rev-parse', `${ref}^{commit}`).trim();
  const root = path.join(dir, `core-${commit.slice(0, 12)}`);
  if (!fs.existsSync(path.join(root, 'complete'))) {
    fs.mkdirSync(root, { recursive: true });
    for (const f of git('ls-tree', '-r', '--name-only', commit, 'src/core').trim().split('\n')) fs.writeFileSync(path.join(root, path.basename(f)), git('show', `${commit}:${f}`));
    fs.writeFileSync(path.join(root, 'complete'), commit);
  }
  return { commit, root };
}

/** fake: optional replacement for the AIs, (provider, ctx, opts) => result. Used by the tests. */
function loadCore({ ref = 'HEAD', dir, dataDir, ais, fake, memory = false }) {
  const { commit, root } = extract(ref, dir);
  const req = name => require(path.join(root, name));
  // Start clean, so the changes below never pile up when the engine is loaded twice.
  for (const f of fs.readdirSync(root)) delete require.cache[path.join(root, f)];

  // Isolation. Without this the engine would write Codidor's MCP servers into the user's real Antigravity settings
  // (mcp.agySync), and the user's own skills and plugins would end up in the prompts.
  const mcp = req('mcp.js'), plugins = req('plugins.js'), usage = req('usage.js');
  mcp.agySync = () => []; mcp.forAI = () => []; mcp.claudeArgs = () => []; mcp.codexArgs = () => [];
  plugins.mcpServers = () => []; plugins.claudePluginDirs = () => []; plugins.skillsText = () => ''; plugins.skillRoots = () => [];
  usage.liveFor = async () => null;

  // Every request to an AI goes through here and is written down. engine.js reads runProvider when it is loaded,
  // so this has to happen before that.
  const calls = [];
  const providers = req('providers.js');
  const real = providers.runProvider;
  providers.runProvider = async (p, ctx, opts) => {
    const c = { ai: p.id, model: opts.model || '', summary: ctx.system === SUMMARY_SYSTEM, resumed: !!ctx.resume, promptChars: ctx.chars, at: Date.now(), session: path.basename(String(opts.scratchDir || '')), steps: [] };
    const live = opts.onActivity;
    opts = { ...opts, onActivity: a => { if (!a.tool.startsWith('_') && a.tool !== 'model' && a.tool !== 'Think') c.steps.push(`${a.tool} ${a.detail}`); if (live) live(a); } };
    if (c.summary) c.prompt = ctx.transcript; // to see what the summarizing AI was given; not kept in the results
    calls.push(c);
    try {
      const r = await (fake || real)(p, ctx, opts);
      Object.assign(c, { ok: true, ms: Date.now() - c.at, model: (r && r.model) || c.model, replyChars: String((r && r.text) || r || '').length, tokens: (r && r.usage) || null });
      return r;
    } catch (e) { Object.assign(c, { ok: false, ms: Date.now() - c.at, errorKind: e.kind || 'error', error: String(e.message).slice(0, 300) }); throw e; }
  };

  const store = req('store.js'), engine = req('engine.js'), models = req('models.js');
  store.init(dataDir); usage.init(dataDir); req('agents.js').init(dataDir); req('projects.js').init(dataDir);
  const mem = memory ? req('memory.js') : null; if (mem) mem.init(dataDir); // without init it is off
  const cfg = req('defaults.js').defaultConfig();
  Object.assign(cfg, { autoSwitch: false, proactiveHandoff: false, reuseSessions: true, summaryFromTokens: 0, roundTable: false });
  cfg.providers = cfg.providers.filter(p => ais[p.id]).map(p => ({ ...p, model: ais[p.id].model || '', effort: ais[p.id].effort || '', timeoutSec: 900,
    env: p.id === 'claude' ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : {} }));
  cfg.order = cfg.providers.map(p => p.id); cfg.defaultProvider = cfg.order[0];
  store.saveConfig(cfg);
  return { commit, root, memory: mem, store, engine, models, calls, platform: req('platform.js'), providers: cfg.providers };
}

module.exports = { loadCore, SUMMARY_SYSTEM };
