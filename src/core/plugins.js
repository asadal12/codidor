'use strict';
// Plugins in Claude Code's format, usable by every AI.
//
// A marketplace is a repo (or folder) with .claude-plugin/marketplace.json listing plugins.
// An installed plugin is a folder with .claude-plugin/plugin.json and any of:
//   commands/*.md  skills/<name>/SKILL.md  agents/*.md  hooks/hooks.json  .mcp.json
//
// What Codidor does with them:
//   Claude      gets each enabled plugin natively with --plugin-dir (skills, commands, agents, hooks, MCP)
//   all AIs     /commands typed in the chat are expanded by Codidor before sending
//               skills are listed in the prompt; the AI reads SKILL.md when a task matches
//               agents appear in Codidor's Agents list; MCP servers join the shared MCP list
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

let ROOT = null, STATE = null, PLAT = null;
function init(dataDir, platform) {
  ROOT = path.join(dataDir, 'plugins'); STATE = path.join(ROOT, 'plugins.json'); PLAT = platform;
  fs.mkdirSync(path.join(ROOT, 'marketplaces'), { recursive: true }); fs.mkdirSync(path.join(ROOT, 'installed'), { recursive: true });
}
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); }
function load() { const s = readJson(STATE, {}); return { marketplaces: s.marketplaces || {}, installed: s.installed || {} }; }
function save(s) { writeJson(STATE, s); }
const safe = s => String(s).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Official marketplaces offered as one-click adds. */
const SUGGESTED = [
  { repo: 'anthropics/claude-plugins-official', label: "Anthropic's official plugins" },
  { repo: 'anthropics/claude-plugins-community', label: 'Community plugins (Anthropic)' },
  { repo: 'anthropics/skills', label: "Anthropic's skills" }
];

// ---------- downloading ----------
async function download(url, file) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Codidor' }, redirect: 'follow' });
  if (!res.ok) throw new Error(res.status === 404 ? `Not found: ${url}` : `Download failed (${res.status}) from ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}
async function fromGithub(repo, ref, dest) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" isn't a GitHub repository like owner/name.`);
  const tmp = path.join(os.tmpdir(), `codidor-${Date.now()}-${Math.random().toString(36).slice(2)}.tar.gz`);
  try {
    await download(`https://codeload.github.com/${repo}/tar.gz/${encodeURIComponent(ref || 'HEAD')}`, tmp);
    fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true });
    await require('tar').x({ file: tmp, cwd: dest, strip: 1 });
  } finally { fs.rmSync(tmp, { force: true }); }
}
function git(args, cwd) {
  return new Promise((resolve, reject) => {
    let err = '';
    let c; try { c = spawn(PLAT ? PLAT.resolveCommand('git') || 'git' : 'git', args, { cwd, windowsHide: true, env: PLAT ? PLAT.childEnv({ GIT_TERMINAL_PROMPT: '0' }) : process.env }); }
    catch (e) { return reject(new Error('This needs Git. Install it from git-scm.com, then try again.')); }
    c.stderr.on('data', d => { err += d; });
    c.on('error', () => reject(new Error('This needs Git. Install it from git-scm.com, then try again.')));
    c.on('close', code => code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `git failed (${code})`)));
  });
}
const githubOf = url => { const m = String(url).match(/^(?:https?:\/\/|git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?:#(.+))?$/i); return m ? { repo: m[1], ref: m[2] } : null; };
async function fromGit(url, ref, dest) {
  const gh = githubOf(url);
  if (gh) return fromGithub(gh.repo, ref || gh.ref, dest);
  fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dest), { recursive: true });
  await git(['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), url, dest]);
}
async function fromZip(url, dest) {
  const tmp = path.join(os.tmpdir(), `codidor-${Date.now()}.zip`);
  try {
    await download(url, tmp);
    fs.rmSync(dest, { recursive: true, force: true });
    new (require('adm-zip'))(tmp).extractAllTo(dest, true);
    const kids = fs.readdirSync(dest);
    if (kids.length === 1 && fs.statSync(path.join(dest, kids[0])).isDirectory()) { // root one level down
      const inner = path.join(dest, kids[0]), tmpd = dest + '.x';
      fs.renameSync(inner, tmpd); fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(tmpd, dest);
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

// ---------- marketplaces ----------
/** "owner/repo", "owner/repo@ref", a git or GitHub URL, a URL to marketplace.json, or a local folder/file. */
function parseSource(input) {
  let s = String(input || '').trim().replace(/^["']|["']$/g, '');
  if (!s) throw new Error('Enter a GitHub repository like owner/name, a URL, or a folder.');
  if (s.startsWith('~')) s = path.join(os.homedir(), s.slice(1));
  if (path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('.')) {
    const p = path.resolve(s);
    if (!fs.existsSync(p)) throw new Error(`There is no folder or file at ${p}.`);
    return fs.statSync(p).isDirectory() ? { source: 'directory', path: p } : { source: 'file', path: p };
  }
  const gh = githubOf(s); if (gh) return { source: 'github', repo: gh.repo, ref: gh.ref };
  if (/^https?:\/\//i.test(s)) return /\.json(\?|$)/i.test(s) ? { source: 'url', url: s } : { source: 'git', url: s.replace(/#.*/, ''), ref: (s.match(/#(.+)$/) || [])[1] };
  if (/^git@/.test(s)) return { source: 'git', url: s };
  const m = s.match(/^([\w.-]+\/[\w.-]+)(?:[@#](.+))?$/);
  if (m) return { source: 'github', repo: m[1], ref: m[2] };
  throw new Error(`Codidor doesn't understand "${s}". Use owner/name for GitHub, a full URL, or a folder path.`);
}

/** Fetch the marketplace and return { root, manifest }. Folders are used in place. */
async function fetchMarketplace(src, dest) {
  if (src.source === 'directory') return { root: src.path };
  if (src.source === 'file') return { root: path.resolve(path.dirname(src.path), '..'), file: src.path };
  if (src.source === 'url') {
    fs.mkdirSync(path.join(dest, '.claude-plugin'), { recursive: true });
    await download(src.url, path.join(dest, '.claude-plugin', 'marketplace.json'));
    return { root: dest, remoteOnly: true };
  }
  if (src.source === 'github') await fromGithub(src.repo, src.ref, dest);
  else await fromGit(src.url, src.ref, dest);
  return { root: dest };
}
function readMarketplace(rec) {
  const f = rec.file || path.join(rec.root, '.claude-plugin', 'marketplace.json');
  const j = readJson(f, null);
  if (!j || !Array.isArray(j.plugins)) throw new Error("That doesn't look like a plugin marketplace: .claude-plugin/marketplace.json is missing or has no plugins.");
  return j;
}

async function addMarketplace(input) {
  const src = parseSource(input);
  const st = load();
  const tmp = path.join(ROOT, 'marketplaces', `.new-${Date.now()}`);
  const got = await fetchMarketplace(src, tmp);
  let j;
  try { j = readMarketplace(got); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  const name = NAME_RE.test(j.name || '') ? j.name : safe(src.repo || path.basename(got.root));
  let root = got.root;
  if (root === tmp) { root = path.join(ROOT, 'marketplaces', safe(name)); fs.rmSync(root, { recursive: true, force: true }); fs.renameSync(tmp, root); }
  st.marketplaces[name] = { name, source: src, root, file: got.file, remoteOnly: !!got.remoteOnly, description: j.description || (j.metadata && j.metadata.description) || '', owner: j.owner && j.owner.name, count: j.plugins.length, addedAt: (st.marketplaces[name] || {}).addedAt || Date.now(), updatedAt: Date.now() };
  save(st);
  return st.marketplaces[name];
}
async function updateMarketplace(name) {
  const st = load(); const m = st.marketplaces[name]; if (!m) throw new Error('Marketplace not found.');
  if (m.source.source === 'directory' || m.source.source === 'file') { m.updatedAt = Date.now(); m.count = readMarketplace(m).plugins.length; save(st); return m; }
  const tmp = path.join(ROOT, 'marketplaces', `.upd-${Date.now()}`);
  const got = await fetchMarketplace(m.source, tmp);
  const j = readMarketplace(got);
  fs.rmSync(m.root, { recursive: true, force: true }); fs.renameSync(tmp, m.root);
  m.updatedAt = Date.now(); m.count = j.plugins.length; m.description = j.description || m.description; save(st);
  return m;
}
function removeMarketplace(name) {
  const st = load(); const m = st.marketplaces[name]; if (!m) return true;
  for (const [id, p] of Object.entries(st.installed)) if (p.marketplace === name) { fs.rmSync(p.root, { recursive: true, force: true }); delete st.installed[id]; }
  if (m.root.startsWith(path.join(ROOT, 'marketplaces'))) fs.rmSync(m.root, { recursive: true, force: true });
  delete st.marketplaces[name]; save(st); return true;
}

/** Everything the marketplaces offer, with install state. */
function catalog() {
  const st = load(); const out = [];
  for (const m of Object.values(st.marketplaces)) {
    let j; try { j = readMarketplace(m); } catch (e) { out.push({ marketplace: m.name, error: e.message }); continue; }
    for (const e of j.plugins) {
      if (!e || !e.name) continue;
      const id = `${e.name}@${m.name}`;
      let desc = e.description || '';
      if (!desc && typeof e.source === 'string') { const pj = readJson(path.join(resolveRel(m, j, e.source), '.claude-plugin', 'plugin.json'), {}); desc = pj.description || ''; }
      const inst = st.installed[id];
      out.push({ id, name: e.name, displayName: e.displayName || e.name, marketplace: m.name, description: desc, category: e.category || '', tags: e.tags || e.keywords || [],
        version: e.version || '', author: e.author && (e.author.name || e.author), homepage: e.homepage || '', sourceType: typeof e.source === 'string' ? 'local' : (e.source && e.source.source) || '?',
        installed: !!inst, enabled: !!(inst && inst.enabled), installedVersion: inst && inst.version });
    }
  }
  return out;
}
function resolveRel(m, j, src) {
  const pr = (j.metadata && j.metadata.pluginRoot) || '';
  const rel = /^\.{1,2}(\/|$)/.test(src) || src.includes('/') ? src : path.join(pr || '.', src);
  const p = path.resolve(m.root, rel);
  if (!p.startsWith(path.resolve(m.root))) throw new Error('The plugin path points outside the marketplace.');
  return p;
}

// ---------- install ----------
async function install(id) {
  const [name, mname] = String(id).split('@');
  const st = load(); const m = st.marketplaces[mname]; if (!m) throw new Error(`Marketplace ${mname} isn't added.`);
  const j = readMarketplace(m);
  const e = j.plugins.find(p => p.name === name); if (!e) throw new Error(`${name} isn't in ${mname} any more. Update the marketplace.`);
  const dest = path.join(ROOT, 'installed', safe(mname), safe(name));
  const tmp = dest + `.new-${Date.now()}`;
  const s = e.source;
  if (typeof s === 'string') {
    if (m.remoteOnly) throw new Error('This marketplace was added from a single file, so its plugins with folder paths can\'t be downloaded.');
    fs.cpSync(resolveRel(m, j, s), tmp, { recursive: true, filter: f => !/[\\/]\.git([\\/]|$)/.test(f) });
  } else if (s && s.source === 'github') await fromGithub(s.repo, s.sha || s.ref, tmp);
  else if (s && s.source === 'url') await fromGit(s.url, s.sha || s.ref, tmp);
  else if (s && s.source === 'git-subdir') {
    const whole = tmp + '-repo';
    const gh = githubOf(s.url) || (/^[\w.-]+\/[\w.-]+$/.test(s.url) ? { repo: s.url } : null);
    if (gh) await fromGithub(gh.repo, s.sha || s.ref, whole); else await fromGit(s.url, s.ref, whole);
    const sub = path.resolve(whole, s.path || '.'); if (!sub.startsWith(path.resolve(whole))) throw new Error('Bad plugin path.');
    fs.renameSync(sub, tmp); fs.rmSync(whole, { recursive: true, force: true });
  } else if (s && s.source === 'archive') await fromZip(s.url, tmp);
  else throw new Error(`Codidor can't install plugins from "${(s && s.source) || 'this kind of'}" sources yet. Install it in Claude Code instead.`);
  fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(tmp, dest);
  const manifest = readJson(path.join(dest, '.claude-plugin', 'plugin.json'), null);
  st.installed[id] = { id, name, marketplace: mname, root: dest, enabled: true, installedAt: Date.now(),
    version: (manifest && manifest.version) || e.version || '', description: (manifest && manifest.description) || e.description || '',
    entry: manifest ? null : e };
  save(st);
  return describe(st.installed[id]);
}
async function update(id) { const st = load(); const p = st.installed[id]; if (!p) throw new Error('Not installed.'); const was = p.enabled; await install(id); setEnabled(id, was); return true; }
function uninstall(id) { const st = load(); const p = st.installed[id]; if (p) { fs.rmSync(p.root, { recursive: true, force: true }); delete st.installed[id]; save(st); } return true; }
function setEnabled(id, on) { const st = load(); if (st.installed[id]) { st.installed[id].enabled = !!on; save(st); } return true; }

/** Add a plugin straight from a folder (for plugins you write yourself). */
function addLocal(dir) {
  const p = path.resolve(dir);
  if (!fs.existsSync(p)) throw new Error(`There is no folder at ${p}.`);
  const manifest = readJson(path.join(p, '.claude-plugin', 'plugin.json'), {});
  const name = NAME_RE.test(manifest.name || '') ? manifest.name : safe(path.basename(p));
  const st = load(); const id = `${name}@local`;
  st.installed[id] = { id, name, marketplace: 'local', root: p, local: true, enabled: true, installedAt: Date.now(), version: manifest.version || '', description: manifest.description || '' };
  save(st); return describe(st.installed[id]);
}

// ---------- reading a plugin ----------
function front(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/); if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, ''); }
  return { meta, body: (m ? m[2] : String(text)).trim() };
}
const paths = v => (v === undefined || v === null ? null : (Array.isArray(v) ? v : [v]));
function mdFiles(dir, deep = 1) {
  const out = []; if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.isFile() && d.name.toLowerCase().endsWith('.md')) out.push(path.join(dir, d.name));
    else if (d.isDirectory() && deep > 0) out.push(...mdFiles(path.join(dir, d.name), deep - 1));
  }
  return out;
}
function skillDirs(dir) {
  const out = []; if (!fs.existsSync(dir)) return out;
  if (fs.existsSync(path.join(dir, 'SKILL.md'))) return [dir];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) if (d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md'))) out.push(path.join(dir, d.name));
  return out;
}

/** Commands, skills, agents, MCP servers and hooks of one installed plugin. */
function components(rec) {
  const root = rec.root;
  const man = Object.assign({}, rec.entry || {}, readJson(path.join(root, '.claude-plugin', 'plugin.json'), {}));
  const pname = man.name || rec.name;
  const at = p => path.resolve(root, p);
  const res = { name: pname, commands: [], skills: [], agents: [], mcp: [], hooks: false, userConfig: Object.keys(man.userConfig || {}) };
  // commands
  const cmdSpec = man.commands;
  const addCmd = (file, name, extra = {}) => { try { const { meta } = front(fs.readFileSync(file, 'utf8')); res.commands.push(Object.assign({ name, file, description: meta.description || '', argumentHint: meta['argument-hint'] || '' }, extra)); } catch (_) {} };
  if (cmdSpec && typeof cmdSpec === 'object' && !Array.isArray(cmdSpec)) {
    for (const [n, c] of Object.entries(cmdSpec)) {
      if (c.source) addCmd(at(c.source), n, { description: c.description, argumentHint: c.argumentHint });
      else if (c.content) res.commands.push({ name: n, content: c.content, description: c.description || '', argumentHint: c.argumentHint || '' });
    }
  } else for (const p of paths(cmdSpec) || ['./commands']) {
    const f = at(p);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) addCmd(f, path.basename(f, '.md'));
    else for (const file of mdFiles(f)) addCmd(file, path.relative(f, file).replace(/\.md$/i, '').split(/[\\/]/).join(':'));
  }
  // skills
  const sdirs = [...skillDirs(at('./skills')), ...((paths(man.skills) || []).flatMap(p => skillDirs(at(p))))];
  if (!sdirs.length && fs.existsSync(path.join(root, 'SKILL.md'))) sdirs.push(root);
  for (const d of [...new Set(sdirs)]) { try { const { meta } = front(fs.readFileSync(path.join(d, 'SKILL.md'), 'utf8')); res.skills.push({ name: meta.name || path.basename(d), description: meta.description || '', file: path.join(d, 'SKILL.md'), dir: d }); } catch (_) {} }
  // agents
  const afiles = paths(man.agents) ? paths(man.agents).map(at) : mdFiles(at('./agents'), 2);
  for (const f of afiles) { try { const { meta, body } = front(fs.readFileSync(f, 'utf8')); res.agents.push({ name: meta.name || path.basename(f, '.md'), description: meta.description || '', model: meta.model || '', instructions: body, file: f }); } catch (_) {} }
  // MCP servers
  const addMcp = obj => { for (const [n, c] of Object.entries((obj && (obj.mcpServers || obj)) || {})) if (c && typeof c === 'object' && (c.command || c.url || c.serverUrl)) { res.mcp = res.mcp.filter(x => x.name !== n); res.mcp.push({ name: n, config: c }); } };
  addMcp(readJson(path.join(root, '.mcp.json'), null));
  for (const v of paths(man.mcpServers) || []) { if (typeof v === 'string') { if (/\.json$/i.test(v)) addMcp(readJson(at(v), null)); } else addMcp(v); }
  // hooks (Claude Code only)
  res.hooks = fs.existsSync(path.join(root, 'hooks', 'hooks.json')) || !!man.hooks;
  return res;
}
function describe(rec) {
  let c; try { c = components(rec); } catch (e) { c = { name: rec.name, commands: [], skills: [], agents: [], mcp: [], hooks: false, userConfig: [], error: e.message }; }
  return Object.assign({}, rec, { components: { commands: c.commands.map(x => ({ name: x.name, description: x.description })), skills: c.skills.map(x => ({ name: x.name, description: x.description })), agents: c.agents.map(x => ({ name: x.name, description: x.description })), mcp: c.mcp.map(x => x.name), hooks: c.hooks, userConfig: c.userConfig }, pluginName: c.name, error: c.error });
}
function installed() { return Object.values(load().installed).map(describe).sort((a, b) => a.name.localeCompare(b.name)); }
function enabledRecs() { return Object.values(load().installed).filter(p => p.enabled && fs.existsSync(p.root)); }

// ---------- what the rest of Codidor uses ----------
/** Folders to hand to Claude Code with --plugin-dir. */
function claudePluginDirs() { return enabledRecs().map(p => p.root); }
/** MCP servers from enabled plugins, for the shared MCP list. */
function mcpServers() { const out = []; for (const p of enabledRecs()) { try { for (const s of components(p).mcp) out.push({ pluginId: p.id, name: s.name, config: s.config, root: p.root }); } catch (_) {} } return out; }
/** Agents from enabled plugins, shown read-only in the Agents list. */
function agents() {
  const out = [];
  for (const p of enabledRecs()) { try { const c = components(p); for (const a of c.agents) out.push({ id: `plugin:${p.id}:${a.name}`, slug: safe(`${c.name}-${a.name}`), scope: 'plugin', plugin: c.name, readOnly: true, name: `${a.name}`, description: a.description, instructions: a.instructions.split('${CLAUDE_PLUGIN_ROOT}').join(p.root), ai: '', model: ['opus', 'sonnet', 'haiku', 'fable'].includes(a.model) ? a.model : '', mode: 'ask', color: '#8a7ff0', file: a.file }); } catch (_) {} }
  return out;
}

/** All skills: from plugins, and the ones Claude Code keeps in ~/.claude/skills and <project>/.claude/skills. */
function skills(folder) {
  const out = [];
  for (const p of enabledRecs()) { try { const c = components(p); for (const s of c.skills) out.push(Object.assign({ source: 'plugin', plugin: c.name }, s)); } catch (_) {} }
  const dirs = [[path.join(os.homedir(), '.claude', 'skills'), 'user']];
  if (folder) dirs.push([path.join(folder, '.claude', 'skills'), 'project']);
  for (const [d, src] of dirs) for (const sd of skillDirs(d)) { if (sd === d) continue; try { const { meta } = front(fs.readFileSync(path.join(sd, 'SKILL.md'), 'utf8')); out.push({ source: src, name: meta.name || path.basename(sd), description: meta.description || '', file: path.join(sd, 'SKILL.md'), dir: sd }); } catch (_) {} }
  return out;
}
/** The part of the prompt that tells an AI about the skills. Claude gets them natively, so it doesn't need this. */
function skillsText(folder) {
  const list = skills(folder).slice(0, 60);
  if (!list.length) return '';
  return '## Skills\nSkills are instructions for specific kinds of tasks. When the user\'s request matches a skill\'s description, first read that SKILL.md file and follow it. Files it mentions are in the same folder.\n' +
    list.map(s => `- ${s.plugin ? s.plugin + ':' : ''}${s.name}: ${String(s.description).replace(/\s+/g, ' ').slice(0, 220)} (${s.file})`).join('\n');
}
/** Folders an AI must be allowed to read to open the skills. */
function skillRoots(folder) { const r = new Set(); for (const s of skills(folder)) if (!folder || !s.dir.toLowerCase().startsWith(folder.toLowerCase())) r.add(path.dirname(s.dir)); return [...r]; }

// ---------- slash commands ----------
/** Commands for the chat box: plugin commands and skills, plus Claude Code's own ~/.claude/commands and <project>/.claude/commands. */
function commands(folder) {
  const out = [];
  for (const p of enabledRecs()) {
    let c; try { c = components(p); } catch (_) { continue; }
    for (const x of c.commands) out.push({ name: `${c.name}:${x.name}`, short: x.name, description: x.description, argumentHint: x.argumentHint, source: 'plugin', plugin: c.name, file: x.file, content: x.content, root: p.root });
    for (const s of c.skills) out.push({ name: `${c.name}:${s.name}`, short: s.name, description: s.description, source: 'skill', plugin: c.name, skillFile: s.file });
  }
  const dirs = [[path.join(os.homedir(), '.claude', 'commands'), 'user']];
  if (folder) dirs.push([path.join(folder, '.claude', 'commands'), 'project']);
  for (const [d, src] of dirs) for (const f of mdFiles(d)) {
    try { const { meta } = front(fs.readFileSync(f, 'utf8')); out.push({ name: path.relative(d, f).replace(/\.md$/i, '').split(/[\\/]/).join(':'), description: meta.description || '', argumentHint: meta['argument-hint'] || '', source: src, file: f }); } catch (_) {}
  }
  // A short name works when only one command has it.
  const counts = {}; for (const c of out) if (c.short) counts[c.short] = (counts[c.short] || 0) + 1;
  for (const c of out) if (c.short && counts[c.short] === 1 && !out.some(o => o.name === c.short)) c.alias = c.short;
  return out;
}
/** Turn "/name args" into the prompt the AI gets. Returns null when it isn't a known command. */
function expand(text, folder) {
  const m = String(text).match(/^\/([\w.:-]+)(?:\s+([\s\S]*))?$/); if (!m) return null;
  const c = commands(folder).find(x => x.name === m[1] || x.alias === m[1]); if (!c) return null;
  const args = (m[2] || '').trim();
  if (c.source === 'skill') return { name: c.name, prompt: `Use the skill "${c.name}". First read ${c.skillFile} and follow it.${args ? `\n\nTask: ${args}` : ''}` };
  const raw = c.content || front(fs.readFileSync(c.file, 'utf8')).body;
  const takesArgs = /\$ARGUMENTS|\$\d/.test(raw);
  let body = raw;
  const pos = args.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  body = body.split('$ARGUMENTS').join(args).replace(/\$(\d)/g, (_, n) => (pos[n - 1] || '').replace(/^["']|["']$/g, ''));
  if (c.root) body = body.split('${CLAUDE_PLUGIN_ROOT}').join(c.root);
  // Claude Code runs !`command` lines before sending. Codidor asks the AI to run them instead.
  body = body.replace(/!`([^`]+)`/g, (_, cmd) => `(run \`${cmd}\` and use its output)`);
  if (args && !takesArgs) body += `\n\n${args}`;
  return { name: c.name, prompt: body.trim() };
}

module.exports = { init, SUGGESTED, parseSource, addMarketplace, updateMarketplace, removeMarketplace, marketplaces: () => Object.values(load().marketplaces), catalog, install, update, uninstall, setEnabled, addLocal, installed, components, claudePluginDirs, mcpServers, agents, skills, skillsText, skillRoots, commands, expand, front };
