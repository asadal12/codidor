'use strict';
/* Plugins (Claude Code's format, for every AI) and MCP servers shared by every AI. */
const Plugins = (() => {
  let tab = 'plugins', filter = 'installed', query = '', limit = 120;
  let st = { marketplaces: [], installed: [], suggested: [] }, cat = [], servers = [], found = null, hideFound = false;
  const busy = new Set();      // plugin ids or marketplace names being worked on
  const tests = {};            // server key -> test result
  const open = new Set();      // expanded plugin cards
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const AI = [['claude', 'Claude'], ['codex', 'ChatGPT'], ['agy', 'Gemini']];
  const aiColor = id => (App.prov(id) || {}).color || 'var(--muted)';

  async function load() {
    try { [st, cat] = await Promise.all([C.plugins.state(), C.plugins.catalog()]); } catch (e) { toast(clean(e)); }
    try { servers = await C.mcp.list(App.folder || null); } catch (e) { servers = []; }
    render();
    Chat.reloadCommands(); Chat.reloadAgents();
  }

  function render() {
    const box = $('#plgBody'); if (!box) return;
    $$('#view-plugins .ptab').forEach(b => { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-selected', String(b.dataset.tab === tab)); });
    box.innerHTML = '';
    if (tab === 'mcp') renderMcp(box); else renderPlugins(box);
  }

  // ---------------- plugins ----------------
  function renderPlugins(box) {
    const inst = st.installed;
    if (!st.marketplaces.length && !inst.length) {
      box.append(el('div', { class: 'plg-empty' },
        el('p', {}, 'Plugins add commands, skills, agents and MCP servers. They use Claude Code\'s plugin format, and Codidor makes them work with ChatGPT and Gemini too.'),
        el('p', { class: 'muted small' }, 'Start by adding a marketplace, a list of plugins on GitHub:'),
        ...st.suggested.map(s => el('button', { class: 'plg-suggest', disabled: busy.has(s.repo), onclick: () => addMarket(s.repo) }, el('b', {}, busy.has(s.repo) ? 'Adding…' : s.label), el('span', { class: 'muted small' }, s.repo))),
        marketForm()));
      return;
    }
    box.append(el('div', { class: 'find-form' },
      el('div', { class: 'find-q' }, el('input', { id: 'plgQ', value: query, placeholder: 'Search plugins', spellcheck: 'false', 'aria-label': 'Search plugins',
        oninput: e => { query = e.target.value; limit = 120; renderList(); } })),
      el('div', { class: 'seg small', role: 'tablist' },
        el('button', { class: filter === 'installed' ? 'on' : '', onclick: () => { filter = 'installed'; render(); } }, `Installed (${inst.length})`),
        el('button', { class: filter === 'all' ? 'on' : '', onclick: () => { filter = 'all'; render(); } }, `Browse (${cat.filter(c => !c.error).length})`))));
    const list = el('div', { id: 'plgList' }); box.append(list);
    renderList();
    box.append(marketSection());
  }

  function renderList() {
    const list = $('#plgList'); if (!list) return; list.innerHTML = '';
    const q = query.trim().toLowerCase();
    const match = p => !q || [p.name, p.displayName, p.description, p.category, ...(p.tags || [])].join(' ').toLowerCase().includes(q);
    if (filter === 'installed') {
      const items = st.installed.filter(match);
      if (!items.length) list.append(el('p', { class: 'muted pad small' }, st.installed.length ? 'No installed plugin matches.' : 'Nothing installed yet. Open Browse to find plugins.'));
      for (const p of items) list.append(installedCard(p));
      return;
    }
    const rank = c => { if (!q) return 0; const n = (c.name + ' ' + c.displayName).toLowerCase(); return n.split(' ').includes(q) ? 0 : n.includes(q) ? 1 : 2; };
    const items = cat.filter(c => !c.error && match(c)).sort((a, b) => rank(a) - rank(b));
    if (!items.length) list.append(el('p', { class: 'muted pad small' }, 'No plugin matches.'));
    for (const c of items.slice(0, limit)) list.append(catalogCard(c));
    if (items.length > limit) list.append(el('button', { class: 'small plg-more', onclick: () => { limit += 200; renderList(); } }, `Show ${Math.min(200, items.length - limit)} more`));
  }

  function catalogCard(c) {
    const working = busy.has(c.id);
    return el('div', { class: 'plg-card' + (c.installed ? ' is-installed' : '') },
      el('div', { class: 'plg-top' }, el('b', { class: 'plg-name', title: c.id }, c.displayName), el('div', { class: 'spacer' }),
        c.installed ? el('span', { class: 'plg-badge ok' }, 'Installed')
          : el('button', { class: 'small primary', disabled: working, onclick: () => install(c) }, working ? 'Installing…' : 'Install')),
      c.description ? el('div', { class: 'plg-desc' }, c.description) : null,
      el('div', { class: 'muted small plg-meta' }, [c.category, c.author, c.version && 'v' + c.version, c.marketplace].filter(Boolean).join(' · ')));
  }

  function chips(comp) {
    const out = [];
    const n = (k, one, many) => comp[k].length ? `${comp[k].length} ${comp[k].length === 1 ? one : many}` : null;
    for (const t of [n('commands', 'command', 'commands'), n('skills', 'skill', 'skills'), n('agents', 'agent', 'agents'), comp.mcp.length ? `MCP: ${comp.mcp.join(', ')}` : null]) if (t) out.push(el('span', { class: 'plg-chip' }, t));
    if (comp.hooks) out.push(el('span', { class: 'plg-chip warn', title: 'Hooks are shell commands that run at certain moments. Only Claude Code runs them.' }, 'hooks · Claude only'));
    if (comp.userConfig && comp.userConfig.length) out.push(el('span', { class: 'plg-chip warn', title: `It asks for: ${comp.userConfig.join(', ')}. Claude Code stores these values; set them there with /plugin.` }, 'needs settings'));
    return out;
  }

  function installedCard(p) {
    const working = busy.has(p.id), isOpen = open.has(p.id), comp = p.components;
    const card = el('div', { class: 'plg-card installed' + (p.enabled ? '' : ' off') },
      el('div', { class: 'plg-top' },
        el('b', { class: 'plg-name', title: p.id }, p.pluginName || p.name), el('div', { class: 'spacer' }),
        el('label', { class: 'switch', title: p.enabled ? 'On for every AI. Click to turn off.' : 'Off. Click to turn on.' },
          el('input', { type: 'checkbox', checked: p.enabled, onchange: async e => { try { await C.plugins.enable(p.id, e.target.checked, App.folder); await load(); toast(`${p.name} is ${e.target.checked ? 'on' : 'off'}.`); } catch (er) { toast(clean(er)); } } }), el('span'))),
      p.description ? el('div', { class: 'plg-desc' }, p.description) : null,
      el('div', { class: 'plg-chips' }, ...chips(comp)),
      el('div', { class: 'muted small plg-meta' }, [p.version && 'v' + p.version, p.local ? 'from a folder' : p.marketplace].filter(Boolean).join(' · ')),
      p.error ? el('div', { class: 'bad small' }, p.error) : null);
    if (isOpen) {
      const det = el('div', { class: 'plg-detail' });
      if (comp.commands.length) det.append(el('div', { class: 'muted small' }, 'Commands (type them in the chat)'), ...comp.commands.map(c => el('div', { class: 'plg-line' }, el('code', {}, `/${p.pluginName || p.name}:${c.name}`), c.description ? el('span', { class: 'muted' }, ' ' + c.description) : null)));
      if (comp.skills.length) det.append(el('div', { class: 'muted small' }, 'Skills (every AI reads them when a task matches)'), ...comp.skills.map(s => el('div', { class: 'plg-line' }, el('b', {}, s.name), s.description ? el('span', { class: 'muted' }, ' ' + s.description.slice(0, 160)) : null)));
      if (comp.agents.length) det.append(el('div', { class: 'muted small' }, 'Agents (in the Agents view)'), ...comp.agents.map(a => el('div', { class: 'plg-line' }, el('b', {}, a.name), a.description ? el('span', { class: 'muted' }, ' ' + a.description.slice(0, 160)) : null)));
      if (comp.mcp.length) det.append(el('div', { class: 'muted small' }, 'MCP servers (see the MCP servers tab)'), el('div', { class: 'plg-line' }, comp.mcp.join(', ')));
      det.append(el('div', { class: 'row plg-actions' },
        p.local ? null : el('button', { class: 'small', disabled: working, onclick: () => run(p.id, () => C.plugins.update(p.id, App.folder), `${p.name} is up to date.`) }, working ? 'Working…' : 'Update'),
        el('button', { class: 'small', disabled: working, onclick: async () => { if (!confirm(`Uninstall ${p.name}?`)) return; run(p.id, () => C.plugins.uninstall(p.id, App.folder), `${p.name} was uninstalled.`); } }, p.local ? 'Remove' : 'Uninstall'),
        el('button', { class: 'small', onclick: () => C.fs.reveal(p.root) }, 'Show files')));
      card.append(det);
    }
    card.append(el('button', { class: 'plg-toggle', 'aria-expanded': String(isOpen), onclick: () => { if (isOpen) open.delete(p.id); else open.add(p.id); renderList(); } }, isOpen ? 'Less' : 'Details'));
    return card;
  }

  async function run(key, fn, done) {
    busy.add(key); renderList();
    try { await fn(); if (done) toast(done); } catch (e) { toast(clean(e), 7000); }
    busy.delete(key); await load();
  }
  async function install(c) {
    busy.add(c.id); renderList();
    try {
      const r = await C.plugins.install(c.id, App.folder);
      const comp = r.components; const bits = [];
      if (comp.commands.length) bits.push(`type /${r.pluginName}:${comp.commands[0].name} in the chat`);
      if (comp.skills.length) bits.push(`${comp.skills.length} skill${comp.skills.length > 1 ? 's' : ''} for every AI`);
      if (comp.mcp.length) bits.push(`MCP server ${comp.mcp.join(', ')}`);
      toast(`${c.name} installed${bits.length ? ': ' + bits.join(', ') : ''}.`, 6000);
      open.add(c.id);
    } catch (e) { toast(clean(e), 8000); }
    busy.delete(c.id); await load();
  }

  // ---------------- marketplaces ----------------
  function marketForm() {
    let input;
    const go = () => { const v = input.value.trim(); if (v) addMarket(v); };
    return el('div', { class: 'mkt-form' },
      input = el('input', { placeholder: 'owner/repo, a URL or a folder', spellcheck: 'false', 'aria-label': 'Marketplace to add', onkeydown: e => { if (e.key === 'Enter') go(); } }),
      el('button', { class: 'small', onclick: go }, 'Add'));
  }
  function marketSection() {
    const sec = el('details', { class: 'mkt-sec', open: !st.marketplaces.length ? true : undefined },
      el('summary', {}, `Marketplaces (${st.marketplaces.length})`));
    for (const m of st.marketplaces) {
      const working = busy.has(m.name);
      sec.append(el('div', { class: 'mkt-row' },
        el('div', { class: 'grow' }, el('b', {}, m.name), el('div', { class: 'muted small' }, `${m.count} plugins · ${m.source.repo || m.source.url || m.source.path}`)),
        el('button', { class: 'tbtn', title: 'Get the latest list', disabled: working, html: icon('refresh'), onclick: () => run(m.name, () => C.plugins.updateMarketplace(m.name), `${m.name} updated.`) }),
        el('button', { class: 'tbtn', title: 'Remove (uninstalls its plugins)', html: icon('trash'), onclick: () => { if (confirm(`Remove ${m.name}? Its installed plugins are uninstalled too.`)) run(m.name, () => C.plugins.removeMarketplace(m.name, App.folder), `${m.name} removed.`); } })));
    }
    const missing = st.suggested.filter(s => !st.marketplaces.some(m => m.source && m.source.repo === s.repo));
    if (missing.length) sec.append(el('div', { class: 'muted small mkt-hint' }, 'Add: '), ...missing.map(s => el('button', { class: 'small', disabled: busy.has(s.repo), onclick: () => addMarket(s.repo) }, busy.has(s.repo) ? 'Adding…' : s.label)));
    sec.append(marketForm(), el('button', { class: 'small', onclick: addLocal }, 'Add a plugin from a folder…'));
    return sec;
  }
  async function addMarket(v) {
    busy.add(v); render();
    try { const m = await C.plugins.addMarketplace(v); toast(`Added ${m.name} with ${m.count} plugins.`); filter = 'all'; }
    catch (e) { toast(clean(e), 8000); }
    busy.delete(v); await load();
  }
  async function addLocal() {
    const d = await C.openFolderDialog(); if (!d) return;
    try { const r = await C.plugins.addLocal(d, App.folder); toast(`${r.name} added.`); filter = 'installed'; open.add(r.id); } catch (e) { toast(clean(e), 7000); }
    await load();
  }

  // ---------------- MCP servers ----------------
  function summary(s) { return s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url; }
  function renderMcp(box) {
    box.append(el('p', { class: 'muted small pad-x mcp-intro' }, 'Tools the AIs can use, like GitHub, a database or a browser. Add a server once and Claude, ChatGPT and Gemini all get it.'));
    if (found && found.length && !hideFound) {
      const from = { claude: 'Claude Code', codex: 'Codex', agy: 'Gemini' };
      box.append(el('div', { class: 'detect info' },
        el('div', {}, `You already set up ${found.length} server${found.length > 1 ? 's' : ''} in ${[...new Set(found.map(f => from[f.from]))].join(' and ')}: ${found.map(f => f.name).join(', ')}. Share ${found.length > 1 ? 'them' : 'it'} with the other AIs?`),
        el('div', { class: 'row' }, el('button', { class: 'small primary', onclick: async () => { await C.mcp.import(found, App.folder); toast('Shared with every AI.'); found = []; await load(); } }, 'Share'), el('button', { class: 'small', onclick: () => { hideFound = true; render(); } }, 'Not now'))));
    }
    box.append(el('div', { class: 'row pad-x' },
      el('button', { class: 'small primary', onclick: () => editServer() }, '+ Add server'),
      el('button', { class: 'small', onclick: pasteJson }, 'Paste JSON')));
    const groups = [['global', 'All projects'], ['project', App.folder ? `This project · ${App.base(App.folder)}` : 'This project'], ['plugin', 'From plugins']];
    for (const [scope, label] of groups) {
      const items = servers.filter(s => s.scope === scope);
      if (!items.length && scope !== 'global') continue;
      box.append(el('div', { class: 'agroup' }, label.toUpperCase()));
      if (!items.length) box.append(el('p', { class: 'muted small pad-x' }, 'No servers yet.'));
      for (const s of items) box.append(serverRow(s));
    }
    box.append(el('p', { class: 'muted small pad-x' }, 'Claude Code, Codex and Antigravity use these. API keys and local models can\'t use tools yet. For Gemini, Codidor keeps its servers in Antigravity\'s MCP settings and never changes your own.'));
  }

  function serverRow(s) {
    const t = tests[s.key];
    const row = el('div', { class: 'mcp-row' + (s.enabled ? '' : ' off') },
      el('div', { class: 'mcp-top' },
        el('i', { class: 'mcp-dot ' + (t ? (t.running ? 'run' : t.ok ? 'ok' : 'bad') : ''), title: t ? (t.running ? 'Testing…' : t.ok ? 'Works' : 'Failed') : 'Not tested yet' }),
        el('b', {}, s.name), s.scope === 'plugin' ? el('span', { class: 'muted small' }, s.plugin.split('@')[0]) : null,
        el('span', { class: 'mcp-type' }, s.type === 'stdio' ? 'command' : s.type.toUpperCase()), el('div', { class: 'spacer' }),
        el('label', { class: 'switch', title: s.enabled ? 'On. Click to turn off for every AI.' : 'Off' },
          el('input', { type: 'checkbox', checked: s.enabled, onchange: e => meta(s, { enabled: e.target.checked }) }), el('span'))),
      el('div', { class: 'mcp-cmd', title: summary(s) }, summary(s)),
      el('div', { class: 'mcp-ais', role: 'group', 'aria-label': 'Which AIs can use it' }, ...AI.map(([id, name]) => el('button', { class: 'mcp-ai' + (s.ais[id] ? ' on' : ''), style: `--c:${aiColor(id)}`, 'aria-pressed': String(!!s.ais[id]),
        title: s.ais[id] ? `${name} can use it. Click to turn off for ${name}.` : `${name} can't use it. Click to turn on.`,
        onclick: () => meta(s, { ais: { [id]: !s.ais[id] } }) }, name))),
      el('div', { class: 'mcp-acts' },
        el('button', { class: 'linkbtn', title: 'Start it and list its tools', onclick: () => test(s) }, t && t.running ? 'Testing…' : 'Test'),
        s.scope === 'plugin' ? null : el('button', { class: 'linkbtn', onclick: () => editServer(s) }, 'Edit'),
        s.scope === 'plugin' ? null : el('button', { class: 'linkbtn', onclick: async () => { if (!confirm(`Remove the MCP server ${s.name}?`)) return; try { await C.mcp.remove({ scope: s.scope, folder: App.folder, name: s.name }); await load(); } catch (e) { toast(clean(e)); } } }, 'Remove')));
    if (t && !t.running) row.append(t.ok
      ? el('details', { class: 'mcp-test ok' }, el('summary', {}, `Works · ${t.tools.length} tool${t.tools.length === 1 ? '' : 's'}${t.server ? ' · ' + t.server : ''}`), ...t.tools.map(x => el('div', { class: 'plg-line' }, el('code', {}, x.name), x.description ? el('span', { class: 'muted' }, ' ' + x.description) : null)))
      : el('div', { class: 'mcp-test bad' }, el('div', {}, t.error), t.stderr ? el('pre', {}, t.stderr) : null));
    return row;
  }
  async function meta(s, patch) { try { const notes = await C.mcp.meta(s.key, patch, App.folder); (notes || []).forEach(n => toast(n, 7000)); await load(); } catch (e) { toast(clean(e)); } }
  async function test(s) {
    tests[s.key] = { running: true }; render();
    try { tests[s.key] = await C.mcp.test(s, App.folder); } catch (e) { tests[s.key] = { ok: false, error: clean(e) }; }
    render();
  }

  /** "npx -y pkg --flag 'a b'" → ['npx', '-y', 'pkg', '--flag', 'a b'] */
  function splitCmd(line) { return (String(line).match(/"[^"]*"|'[^']*'|\S+/g) || []).map(x => x.replace(/^["']|["']$/g, '')); }
  const joinCmd = arr => arr.map(a => /\s/.test(a) ? `"${a}"` : a).join(' ');
  const kvText = (o, sep) => Object.entries(o || {}).map(([k, v]) => `${k}${sep}${v}`).join('\n');
  const kvParse = (t, re) => Object.fromEntries(String(t).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => { const m = l.match(re); return m ? [m[1].trim(), m[2].trim()] : null; }).filter(Boolean));

  function editServer(s, preset) {
    const x = Object.assign({ name: '', type: 'stdio', command: '', args: [], env: {}, url: '', headers: {}, scope: 'global', ais: { claude: true, codex: true, agy: true }, autoAllow: true }, s || {}, preset || {});
    const isNew = !s;
    const f = {}; let err, testBox;
    const typeSeg = el('div', { class: 'seg small' });
    const setType = t => { x.type = t; typeSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.t === t || (t === 'sse' && b.dataset.t === 'http'))); f.stdio.classList.toggle('hidden', t !== 'stdio'); f.http.classList.toggle('hidden', t === 'stdio'); };
    typeSeg.append(el('button', { 'data-t': 'stdio', onclick: () => setType('stdio') }, 'Runs on this PC (command)'), el('button', { 'data-t': 'http', onclick: () => setType(/\/sse\/?$/.test(f.url.value) ? 'sse' : 'http') }, 'Online (URL)'));
    const read = () => {
      const o = { name: f.name.value.trim(), scope: f.scope.value, folder: App.folder, oldName: isNew ? undefined : s.name,
        meta: { ais: Object.fromEntries(AI.map(([id]) => [id, f['ai_' + id].checked])), autoAllow: f.allow.checked } };
      if (x.type === 'stdio') { const parts = splitCmd(f.cmd.value); o.config = { type: 'stdio', command: parts[0] || '', args: parts.slice(1), env: kvParse(f.env.value, /^([^=]+)=(.*)$/) }; }
      else o.config = { type: /\/sse\/?$/.test(f.url.value.trim()) ? 'sse' : 'http', url: f.url.value.trim(), headers: kvParse(f.headers.value, /^([^:]+):(.*)$/) };
      return o;
    };
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, isNew ? 'Add an MCP server' : `Edit ${s.name}`), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body' }, el('div', { class: 'prov-body' },
          el('label', {}, 'Name'), el('div', {}, f.name = el('input', { value: x.name, placeholder: 'e.g. github', spellcheck: 'false' }), el('div', { class: 'muted small' }, 'Letters, numbers, - and _. The AIs see its tools as this name.')),
          el('label', {}, 'For'), f.scope = el('select', { disabled: !isNew }, el('option', { value: 'global' }, 'All projects (saved in Codidor)'), el('option', { value: 'project', disabled: !App.folder }, App.folder ? `Only this project (.mcp.json in ${App.base(App.folder)}, works in Claude Code too)` : 'Only this project (open a folder first)')),
          el('label', {}, 'Kind'), typeSeg,
          el('label', {}, ''), el('div', {},
            f.stdio = el('div', { class: 'mcp-fields' },
              el('div', { class: 'muted small' }, 'Command that starts it'), f.cmd = el('input', { class: 'mono', value: x.command ? joinCmd([x.command, ...x.args]) : '', placeholder: 'npx -y @modelcontextprotocol/server-github', spellcheck: 'false' }),
              el('div', { class: 'muted small' }, 'Environment variables, one per line'), f.env = el('textarea', { class: 'mono', rows: 3, placeholder: 'GITHUB_PERSONAL_ACCESS_TOKEN=ghp_…', spellcheck: 'false' }, kvText(x.env, '='))),
            f.http = el('div', { class: 'mcp-fields hidden' },
              el('div', { class: 'muted small' }, 'Address'), f.url = el('input', { class: 'mono', value: x.url, placeholder: 'https://mcp.example.com/mcp', spellcheck: 'false' }),
              el('div', { class: 'muted small' }, 'Headers, one per line'), f.headers = el('textarea', { class: 'mono', rows: 3, placeholder: 'Authorization: Bearer …', spellcheck: 'false' }, kvText(x.headers, ': ')))),
          el('label', {}, 'Which AIs'), el('div', { class: 'row' }, ...AI.map(([id, name]) => el('label', { class: 'row small' }, f['ai_' + id] = el('input', { type: 'checkbox', checked: !!x.ais[id] }), name))),
          el('label', {}, ''), el('label', { class: 'row small' }, f.allow = el('input', { type: 'checkbox', checked: x.autoAllow !== false }), 'Let the AIs use its tools without asking each time (needed, because Codidor can\'t show their permission prompts)'),
          el('label', {}, ''), testBox = el('div', { class: 'small' }))),
        el('div', { class: 'sheet-foot' }, err = el('span', { class: 'bad small' }), el('div', { class: 'spacer' }),
          el('button', { onclick: async () => {
            const o = read(); testBox.textContent = 'Starting it…'; testBox.className = 'small muted';
            const r = await C.mcp.test(Object.assign({ name: o.name || 'test' }, o.config), App.folder).catch(e => ({ ok: false, error: clean(e) }));
            testBox.className = 'small ' + (r.ok ? 'ok' : 'bad');
            testBox.textContent = r.ok ? `Works: ${r.tools.length} tools (${r.tools.slice(0, 8).map(t => t.name).join(', ')}${r.tools.length > 8 ? ', …' : ''})` : r.error + (r.stderr ? `\n${r.stderr}` : '');
          } }, 'Test'),
          el('button', { onclick: closeModal }, 'Cancel'),
          el('button', { class: 'primary', onclick: async () => {
            try { const notes = await C.mcp.save(read()); closeModal(); toast(isNew ? 'Server added. Every AI you ticked gets it with the next message.' : 'Saved.'); (notes || []).forEach(n => toast(n, 7000)); await load(); }
            catch (e) { err.textContent = clean(e); }
          } }, isNew ? 'Add server' : 'Save')));
    }, { wide: true });
    f.scope.value = x.scope === 'project' ? 'project' : 'global';
    setType(x.type);
    setTimeout(() => (isNew && !x.name ? f.name : f.cmd).focus(), 30);
  }

  function pasteJson() {
    let ta, err, scope;
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'Paste MCP servers'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body' },
          el('p', { class: 'muted small' }, 'Most MCP servers show a JSON block in their README for Claude Desktop, Cursor or VS Code. Paste it here.'),
          ta = el('textarea', { class: 'mono full', rows: 12, spellcheck: 'false', placeholder: '{\n  "mcpServers": {\n    "github": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-github"]\n    }\n  }\n}' }),
          el('label', { class: 'row small' }, 'Add to', scope = el('select', {}, el('option', { value: 'global' }, 'All projects'), el('option', { value: 'project', disabled: !App.folder }, 'Only this project')))),
        el('div', { class: 'sheet-foot' }, err = el('span', { class: 'bad small' }), el('div', { class: 'spacer' }), el('button', { onclick: closeModal }, 'Cancel'),
          el('button', { class: 'primary', onclick: async () => {
            try {
              const items = await C.mcp.parse(ta.value);
              if (items.length === 1) { closeModal(); return editServer(null, Object.assign({ name: items[0].name, scope: scope.value }, items[0].config, { type: items[0].config.type || 'stdio' })); }
              for (const it of items) await C.mcp.save({ scope: scope.value, folder: App.folder, name: it.name, config: it.config });
              closeModal(); toast(`Added ${items.length} servers: ${items.map(i => i.name).join(', ')}.`); await load();
            } catch (e) { err.textContent = clean(e); }
          } }, 'Continue')));
    }, { wide: true });
    setTimeout(() => ta.focus(), 30);
  }

  // ---------------- wiring ----------------
  $$('#view-plugins .ptab').forEach(b => b.addEventListener('click', async () => {
    tab = b.dataset.tab; render();
    if (tab === 'mcp' && found === null) { found = await C.mcp.scan().catch(() => []); render(); }
  }));
  $('#btnPlgRefresh').onclick = () => load();
  C.plugins.onChanged(() => { if (App.view === 'plugins') load(); else { Chat.reloadCommands(); Chat.reloadAgents(); } });

  function show(which) {
    document.body.classList.remove('side-hidden'); setView('plugins');
    if (which) { tab = which; if (which === 'mcp' && found === null) C.mcp.scan().then(r => { found = r; render(); }).catch(() => {}); }
    load();
  }
  return { load, render, show };
})();
