'use strict';
/* Plugins (Claude Code's format, for every AI) and connectors (MCP servers) shared by every AI. */
const Plugins = (() => {
  let tab = 'plugins', filter = 'installed', query = '', category = '', limit = 60;
  let st = { marketplaces: [], installed: [], suggested: [] }, cat = [], servers = [], ready = [], found = null;
  let sheet = null;            // draws the open details window again after a change
  const busy = new Set();      // plugin ids or source names being worked on
  const checks = {};           // connector key -> result of the last check in this session
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const AI = [['claude', 'Claude'], ['codex', 'ChatGPT'], ['agy', 'Gemini']];
  const many = (n, one, more) => `${n} ${n === 1 ? one : more || one + 's'}`;
  const andList = l => l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;

  // ---------------- small parts ----------------
  const SPECIAL = { ai: 'AI', api: 'API', aws: 'AWS', css: 'CSS', github: 'GitHub', gitlab: 'GitLab', html: 'HTML', lsp: 'LSP', mcp: 'MCP', pdf: 'PDF', php: 'PHP', pr: 'PR', sdk: 'SDK', sql: 'SQL', ui: 'UI', ux: 'UX', typescript: 'TypeScript', javascript: 'JavaScript' };
  /** "frontend-design" -> "Frontend design" */
  function nice(name) {
    if (/[A-Z ]/.test(name)) return name;
    const w = String(name).split(/[-_]+/).filter(Boolean).map(x => SPECIAL[x] || x).join(' ');
    return w ? w[0].toUpperCase() + w.slice(1) : name;
  }
  const niceServer = n => (ready.find(c => c.name === n) || {}).title || nice(n);
  const COLORS = ['#c2410c', '#15803d', '#1d4ed8', '#7e22ce', '#be185d', '#0f766e', '#a16207', '#475569'];
  const tile = name => el('span', { class: 'pl-tile', 'aria-hidden': 'true', style: `background:${COLORS[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % COLORS.length]}` }, (name.match(/[a-z0-9]/i) || ['?'])[0].toUpperCase());
  const toggle = (on, label, run) => el('label', { class: 'switch', title: on ? 'On' : 'Off' }, el('input', { type: 'checkbox', checked: on, 'aria-label': label, onchange: e => run(e.target.checked) }), el('span'));
  const row = (name, text, onclick, right, cls = '') => el('div', { class: 'pl-row ' + cls }, el('button', { class: 'pl-main', onclick }, tile(name), el('span', { class: 'pl-text' }, el('b', {}, name), el('span', { class: 'pl-desc' }, text))), right);
  const head = title => el('div', { class: 'sheet-head' }, el('h2', {}, title), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close', 'aria-label': 'Close', html: icon('x'), onclick: closeModal }));
  /** A window that shows something. It is drawn again when the data changes. */
  function details(draw) {
    sheet = draw;
    openModal(s => { const d = draw(); if (!d) return; s.append(head(d.title), el('div', { class: 'sheet-body pl-sheet' }, ...d.body.filter(Boolean)), el('div', { class: 'sheet-foot' }, ...(d.foot || []).filter(Boolean), el('div', { class: 'spacer' }), el('button', { class: 'primary', onclick: closeModal }, 'Done'))); });
  }
  const redraw = () => { if (sheet && $('#sheet .pl-sheet')) { if (sheet()) details(sheet); else closeModal(); } };

  async function load() {
    try { [st, cat] = await Promise.all([C.plugins.state(), C.plugins.catalog()]); } catch (e) { toast(clean(e)); }
    try { servers = await C.mcp.list(App.folder || null); } catch (e) { servers = []; }
    if (!ready.length) ready = await C.mcp.ready().catch(() => []);
    render(); redraw();
    Chat.reloadCommands(); Chat.reloadAgents();
  }
  function render() {
    const box = $('#plgBody'); if (!box) return;
    $$('#view-plugins .ptab').forEach(b => { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-selected', String(b.dataset.tab === tab)); });
    box.innerHTML = '';
    if (tab === 'mcp') renderConnectors(box); else renderPlugins(box);
  }

  // ---------------- plugins ----------------
  function renderPlugins(box) {
    box.append(el('p', { class: 'muted pl-intro' }, 'Plugins teach your AIs something new, like good design or better code reviews. They work with every AI.'));
    if (!st.marketplaces.length && !st.installed.length) {
      const s = st.suggested[0], working = s && busy.has(s.repo);
      box.append(el('div', { class: 'pl-start' }, s ? el('button', { class: 'primary pl-big', disabled: working, onclick: () => addSource(s.repo) }, working ? 'Getting the list…' : 'Show plugins') : null,
        el('p', { class: 'muted small' }, 'This downloads the free plugin list from Anthropic\'s GitHub page.'), el('button', { class: 'linkbtn', onclick: showSources }, 'Use another source')));
      return;
    }
    const pick = f => () => { filter = f; render(); };
    box.append(el('div', { class: 'pl-tools' },
      el('div', { class: 'pl-seg', role: 'group', 'aria-label': 'Which plugins' }, el('button', { class: filter === 'installed' ? 'on' : '', 'aria-pressed': String(filter === 'installed'), onclick: pick('installed') }, 'My plugins'), el('button', { class: filter === 'all' ? 'on' : '', 'aria-pressed': String(filter === 'all'), onclick: pick('all') }, 'Discover')),
      filter === 'all' || st.installed.length > 6 ? el('input', { id: 'plgQ', class: 'full', value: query, placeholder: 'Search', spellcheck: 'false', 'aria-label': 'Search plugins', oninput: e => { query = e.target.value; limit = 60; renderList(); } }) : null,
      filter === 'all' ? categories() : null));
    box.append(el('div', { id: 'plgList' })); renderList();
  }
  function categories() {
    const n = {}; for (const c of cat) if (c.category) n[c.category] = (n[c.category] || 0) + 1;
    const top = Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 6).map(x => x[0]); if (top.length < 2) return null;
    if (category && !top.includes(category)) category = '';
    return el('div', { class: 'pl-cats' }, ...['', ...top].map(c => el('button', { class: c === category ? 'on' : '', 'aria-pressed': String(c === category), onclick: () => { category = c; limit = 60; render(); } }, c ? nice(c) : 'All')));
  }
  function renderList() {
    const list = $('#plgList'); if (!list) return; list.innerHTML = '';
    // Names are shown with spaces but stored with dashes, so both ways of typing them must find them.
    const plain = t => String(t || '').toLowerCase().replace(/[-_\s]+/g, ' ').trim(), q = filter === 'all' || st.installed.length > 6 ? plain(query) : '';
    const match = p => { if (!q) return true; const t = plain([p.name, p.displayName, p.description, p.category, p.author, ...(p.tags || [])].join(' ')); return q.split(' ').every(w => t.includes(w)); };
    if (filter === 'installed') {
      const items = st.installed.filter(match);
      if (!items.length) list.append(el('div', { class: 'pl-none' }, el('p', { class: 'muted' }, st.installed.length ? 'Nothing found.' : 'You have no plugins yet.'), st.installed.length ? null : el('button', { class: 'primary pl-big', onclick: () => { filter = 'all'; render(); } }, 'Discover plugins')));
      for (const p of items) list.append(row(nice(p.name), p.error ? 'Something is wrong with this plugin' : p.description || 'No description', () => showPlugin(p.id), toggle(p.enabled, `Use ${nice(p.name)}`, on => turn(p, on)), p.enabled ? '' : 'off'));
      return;
    }
    const rank = c => { if (!q) return /^anthropic/i.test(c.author || '') ? 0 : 1; const n = plain(c.name + ' ' + c.displayName); return plain(c.name) === q ? 0 : ` ${n} `.includes(` ${q} `) ? 1 : n.includes(q) ? 2 : 3; };
    const items = cat.filter(c => !c.error && (!category || c.category === category) && match(c)).sort((a, b) => rank(a) - rank(b));
    if (!items.length) list.append(el('p', { class: 'muted pl-none' }, 'Nothing found.'));
    for (const c of items.slice(0, limit)) list.append(row(nice(c.displayName), c.description || 'No description', () => showPlugin(c.id), c.installed ? el('span', { class: 'pl-have', title: 'You have this plugin', html: icon('check') }) : addButton(c)));
    if (items.length > limit) list.append(el('button', { class: 'pl-more', onclick: () => { limit += 100; renderList(); } }, 'Show more'));
  }
  const addButton = c => el('button', { class: 'small pl-add', disabled: busy.has(c.id), 'aria-label': `Add ${nice(c.displayName)}`, onclick: () => install(c) }, busy.has(c.id) ? 'Adding…' : 'Add');
  async function turn(p, on) { try { await C.plugins.enable(p.id, on, App.folder); } catch (e) { toast(clean(e)); } await load(); }

  function showPlugin(id) {
    details(() => {
      const p = st.installed.find(x => x.id === id), c = cat.find(x => x.id === id); if (!p && !c) return null;
      const name = nice(p ? p.name : c.displayName), working = busy.has(id), comp = p && p.components;
      const source = p ? (p.local ? 'a folder on this PC' : p.marketplace) : c.marketplace;
      const body = [el('p', { class: 'pl-about' }, (p || c).description || 'No description.')];
      if (!p) body.push(el('div', { class: 'row' }, el('button', { class: 'primary pl-big', disabled: working, onclick: () => install(c) }, working ? 'Adding…' : 'Add plugin')));
      else {
        body.push(el('label', { class: 'pl-line' }, el('span', { class: 'grow' }, el('b', {}, 'Use this plugin'), el('small', {}, p.enabled ? 'Every AI can use it' : 'It is off')), toggle(p.enabled, 'Use this plugin', on => turn(p, on))));
        if (p.error) body.push(el('p', { class: 'bad' }, p.error));
        if (p.enabled && comp.commands.length) body.push(el('h3', {}, 'Start it from the chat'), ...comp.commands.map(x => el('button', { class: 'pl-use', onclick: () => useCommand(`/${p.pluginName || p.name}:${x.name}`) }, el('span', { class: 'grow' }, el('b', {}, nice(x.name)), x.description ? el('small', {}, x.description) : null), el('span', { class: 'pl-go' }, 'Use'))));
        const auto = [...comp.skills.map(x => [nice(x.name), x.description])];
        if (auto.length) body.push(el('h3', {}, 'The AIs use these by themselves when they fit'), ...auto.map(([t, d]) => el('div', { class: 'pl-item' }, el('b', {}, t), d ? el('small', {}, d) : null)));
        if (comp.agents.length) body.push(el('h3', {}, 'New agents, in your agents list'), ...comp.agents.map(x => el('div', { class: 'pl-item' }, el('b', {}, nice(x.name)), x.description ? el('small', {}, x.description) : null)));
        if (comp.mcp.length) body.push(el('h3', {}, 'New connectors'), ...comp.mcp.map(x => el('div', { class: 'pl-item' }, el('b', {}, niceServer(x)))));
        if (comp.hooks) body.push(el('p', { class: 'pl-note' }, 'This plugin also runs its own commands at certain moments. That only works with Claude.'));
        if (comp.userConfig && comp.userConfig.length) body.push(el('p', { class: 'pl-note' }, `It needs settings (${comp.userConfig.join(', ')}). You can only enter them in Claude Code, with /plugin.`));
      }
      body.push(el('p', { class: 'muted small' }, [`From ${source}`, (p || c).version && `Version ${(p || c).version}`, c && c.author && `By ${c.author}`].filter(Boolean).join(' · ')));
      return { title: name, body, foot: p ? [
        el('button', { disabled: working, onclick: () => { if (confirm(`Remove ${name}?`)) work(id, () => C.plugins.uninstall(id, App.folder), `${name} is removed.`); } }, 'Remove'),
        p.local ? null : el('button', { disabled: working, onclick: () => work(id, () => C.plugins.update(id, App.folder), `${name} is up to date.`) }, working ? 'Working…' : 'Update'),
        el('button', { onclick: () => C.fs.reveal(p.root) }, 'Show files')] : [] };
    });
  }
  function useCommand(cmd) { closeModal(); toggleChat(true); const i = $('#input'); i.value = cmd + ' '; i.dispatchEvent(new Event('input')); i.focus(); }

  async function work(key, fn, done) {
    busy.add(key); renderList(); redraw();
    try { await fn(); if (done) toast(done); } catch (e) { toast(clean(e), 7000); }
    busy.delete(key); await load();
  }
  async function install(c) {
    let ok = false; const inDetails = !!$('#sheet .pl-sheet');
    await work(c.id, async () => { await C.plugins.install(c.id, App.folder); ok = true; });
    if (ok && ($('#modal').classList.contains('hidden') || (inDetails && $('#sheet .pl-sheet')))) showPlugin(c.id);
  }

  // ---------------- where plugins come from ----------------
  function showSources() {
    details(() => {
      const missing = st.suggested.filter(s => !st.marketplaces.some(m => m.source && m.source.repo === s.repo)); let input;
      const go = () => { const v = input.value.trim(); if (v) addSource(v); };
      return { title: 'Plugin sources', body: [
        el('p', { class: 'muted' }, 'A source is a list of plugins. Only add sources you trust: plugins can tell your AIs what to do and run programs.'),
        ...st.marketplaces.map(m => el('div', { class: 'pl-line' }, el('span', { class: 'grow' }, el('b', {}, nice(m.name)), el('small', {}, `${many(m.count, 'plugin')} · ${m.source.repo || m.source.url || m.source.path}`)),
          el('button', { class: 'small', disabled: busy.has(m.name), onclick: () => work(m.name, () => C.plugins.updateMarketplace(m.name), 'The list is up to date.') }, busy.has(m.name) ? 'Working…' : 'Update'),
          el('button', { class: 'small', disabled: busy.has(m.name), onclick: () => { if (confirm(`Remove ${nice(m.name)}? Plugins you added from it are removed too.`)) work(m.name, () => C.plugins.removeMarketplace(m.name, App.folder), `${nice(m.name)} is removed.`); } }, 'Remove'))),
        ...missing.map(s => el('div', { class: 'pl-line' }, el('span', { class: 'grow' }, el('b', {}, s.label), el('small', {}, s.repo)), el('button', { class: 'small', disabled: busy.has(s.repo), onclick: () => addSource(s.repo) }, busy.has(s.repo) ? 'Adding…' : 'Add'))),
        el('h3', {}, 'Add another one'),
        el('div', { class: 'row' }, input = el('input', { class: 'full', placeholder: 'GitHub name (owner/project), web address or folder', spellcheck: 'false', 'aria-label': 'Source to add', onkeydown: e => { if (e.key === 'Enter') go(); } }), el('button', { onclick: go }, 'Add'))] };
    });
  }
  async function addSource(v) {
    busy.add(v); render(); redraw();
    try { const m = await C.plugins.addMarketplace(v); toast(`${many(m.count, 'new plugin')} to discover.`); filter = 'all'; tab = 'plugins'; } catch (e) { toast(clean(e), 8000); }
    busy.delete(v); await load();
  }
  async function addFolder() {
    const d = await C.openFolderDialog(); if (!d) return; let r = null;
    try { r = await C.plugins.addLocal(d, App.folder); filter = 'installed'; tab = 'plugins'; } catch (e) { toast(clean(e), 7000); }
    await load(); if (r) showPlugin(r.id);
  }

  // ---------------- connectors ----------------
  const lastCheck = s => checks[s.key] || (App.state.mcpChecks || {})[s.key];
  function statusOf(s) {
    const t = lastCheck(s);
    if (!s.enabled) return ['off', 'Off']; if (!t) return ['', 'Not checked yet']; if (t.running) return ['run', 'Checking…'];
    return t.ok ? ['ok', `Ready · ${many(t.count, 'tool')}`] : ['bad', 'Not working'];
  }
  function renderConnectors(box) {
    box.append(el('p', { class: 'muted pl-intro' }, 'Connectors let your AIs use other things, like GitHub or a browser. Add one once and every AI can use it.'),
      el('div', { class: 'ag-new' }, el('button', { class: 'primary', onclick: addConnector }, el('span', { html: icon('plus') }), ' Add connector')));
    const skip = App.state.mcpSkip || [], offer = (found || []).filter(f => !skip.includes(f.name));
    if (offer.length) {
      const from = { claude: 'Claude', codex: 'ChatGPT', agy: 'Gemini' };
      box.append(el('div', { class: 'detect info' }, el('div', {}, `You already use ${andList(offer.map(f => niceServer(f.name)))} with ${andList([...new Set(offer.map(f => from[f.from]))])}. Use ${offer.length > 1 ? 'them' : 'it'} with every AI?`),
        el('div', { class: 'row' }, el('button', { class: 'small primary', onclick: async () => { try { await C.mcp.import(offer, App.folder); found = []; } catch (e) { toast(clean(e)); } await load(); } }, 'Yes'), el('button', { class: 'small', onclick: () => { App.state.mcpSkip = [...skip, ...offer.map(f => f.name)]; C.state.set({ mcpSkip: App.state.mcpSkip }); render(); } }, 'No, thanks'))));
    }
    if (!servers.length) box.append(el('p', { class: 'muted pl-none' }, 'You have no connectors yet.'));
    for (const s of servers) {
      const [cls, text] = statusOf(s), name = niceServer(s.name), only = AI.filter(([id]) => s.ais[id]);
      const extra = [s.scope === 'plugin' ? `From ${nice(s.plugin.split('@')[0])}` : s.scope === 'project' ? 'Only this project' : '', only.length === 3 ? '' : only.length ? `Only ${andList(only.map(x => x[1]))}` : 'No AI may use it'].filter(Boolean);
      const r = row(name, '', () => showConnector(s.key), toggle(s.enabled, `Use ${name}`, on => meta(s, { enabled: on })), s.enabled ? '' : 'off');
      r.querySelector('.pl-desc').append(el('i', { class: 'pl-dot ' + cls }), [text, ...extra].join(' · ')); box.append(r);
    }
  }
  function showConnector(key) {
    details(() => {
      const s = servers.find(x => x.key === key); if (!s) return null;
      const t = lastCheck(s), name = niceServer(s.name), [cls, text] = statusOf(s), own = s.scope !== 'plugin';
      const state = el('div', { class: 'pl-line pl-state ' + cls }, el('i', { class: 'pl-dot ' + cls }), el('span', { class: 'grow' }, el('b', {}, text), t && t.error ? el('small', {}, t.error) : null), el('button', { class: 'small', disabled: !!(t && t.running), onclick: () => check(s) }, t && !t.running ? 'Check again' : 'Check'));
      return { title: name, body: [state,
        t && t.stderr ? el('details', { class: 'pl-tech' }, el('summary', {}, 'Technical details'), el('pre', {}, t.stderr)) : null,
        t && t.tools && t.tools.length ? el('details', { class: 'pl-tech' }, el('summary', {}, `What it can do (${t.tools.length})`), ...t.tools.map(x => el('div', { class: 'pl-item' }, el('b', {}, nice(x.name)), x.description ? el('small', {}, x.description) : null))) : null,
        el('h3', {}, 'Who may use it?'), ...AI.map(([id, n]) => el('label', { class: 'pl-line' }, el('i', { class: 'dot', style: `background:${(App.prov(id) || {}).color || 'var(--muted)'}` }), el('span', { class: 'grow' }, n), toggle(!!s.ais[id], `${n} may use ${name}`, on => meta(s, { ais: { [id]: on } })))),
        el('p', { class: 'muted small' }, 'AIs that you connected with an API key, and local AIs, can\'t use connectors yet.'),
        own ? null : el('p', { class: 'muted small' }, `It came with the plugin ${nice(s.plugin.split('@')[0])}.`)],
      foot: own ? [el('button', { onclick: async () => { if (!confirm(`Remove ${name}?`)) return; try { await C.mcp.remove({ scope: s.scope, folder: App.folder, name: s.name }); forget(s.key); } catch (e) { toast(clean(e)); } await load(); } }, 'Remove'), el('button', { onclick: () => editConnector(s) }, 'Change')] : [] };
    });
  }
  async function meta(s, patch) { try { (await C.mcp.meta(s.key, patch, App.folder) || []).forEach(n => toast(n, 7000)); } catch (e) { toast(clean(e)); } await load(); }
  function remember(key, v) { App.state.mcpChecks = { ...(App.state.mcpChecks || {}), [key]: v }; C.state.set({ mcpChecks: App.state.mcpChecks }); }
  function forget(key) { delete checks[key]; const m = { ...(App.state.mcpChecks || {}) }; delete m[key]; App.state.mcpChecks = m; C.state.set({ mcpChecks: m }); }
  async function check(s) {
    checks[s.key] = { running: true }; const again = () => { if (tab === 'mcp') render(); redraw(); }; again();
    let t; try { t = await C.mcp.test(s, App.folder); } catch (e) { t = { ok: false, error: clean(e) }; }
    checks[s.key] = { ...t, count: (t.tools || []).length }; remember(s.key, { ok: t.ok, count: (t.tools || []).length, error: t.error }); again();
  }
  /** Save, show it, and find out right away whether it works. */
  async function saveConnector(x) {
    const notes = await C.mcp.save(x); closeModal(); tab = 'mcp'; await load(); (notes || []).forEach(n => toast(n, 7000));
    const s = servers.find(y => y.name === x.name && y.scope === x.scope); if (!s) return;
    forget(s.key); showConnector(s.key); check(s);
  }

  function addConnector() {
    let box, go, err; const have = n => servers.some(s => s.name === n && s.scope !== 'plugin');
    const next = async () => {
      try {
        const items = await C.mcp.read(box.value);
        if (items.length === 1) return editConnector(null, { ...items[0].config, name: items[0].name });
        for (const it of items) await C.mcp.save({ scope: 'global', folder: App.folder, name: it.name, config: it.config });
        closeModal(); await load(); toast(`${items.length} connectors added: ${items.map(i => niceServer(i.name)).join(', ')}.`); for (const it of items) { const s = servers.find(y => y.name === it.name && y.scope === 'global'); if (s) check(s); }
      } catch (e) { err.textContent = clean(e); await load(); }
    };
    openModal(s => s.append(head('Add connector'), el('div', { class: 'sheet-body ag-make' },
      el('div', { class: 'ag-ready' }, ...ready.map(c => el('button', { disabled: have(c.name), onclick: () => c.needs ? ask(c) : quick(c) }, tile(c.title), el('span', {}, el('b', {}, c.title), el('small', {}, have(c.name) ? 'You have this one' : c.text))))),
      el('label', { class: 'ag-or', for: 'mcpPaste' }, 'Or add any other one'),
      box = el('textarea', { id: 'mcpPaste', rows: 3, spellcheck: 'false', placeholder: 'Paste what its website shows: an address, a command or a block of code', oninput: () => { go.disabled = !box.value.trim(); err.textContent = ''; } }),
      el('div', { class: 'row' }, err = el('span', { class: 'bad small grow', role: 'alert' }), el('button', { onclick: () => editConnector() }, 'Fill in by hand'), go = el('button', { class: 'primary', disabled: true, onclick: next }, 'Continue')),
      el('p', { class: 'muted small ag-note' }, 'Only add connectors you trust. Many of them are programs that run on your PC. Connectors are also called MCP servers.'))));
  }
  const failed = e => toast(clean(e), 7000);
  const quick = c => saveConnector({ scope: 'global', folder: App.folder, name: c.name, config: c.config }).catch(failed);
  /** A ready connector that needs one thing from the user: a key or a folder. */
  function ask(c) {
    const n = c.needs; let input, err;
    const save = async () => {
      const v = input.value.trim(); if (!v) { err.textContent = n.kind === 'folder' ? 'Choose a folder.' : 'Paste the key first.'; return; }
      const config = JSON.parse(JSON.stringify(c.config));
      if (n.kind === 'folder') config.args.push(v); else config.headers = { [n.key]: n.format.replace('{}', v) };
      try { await saveConnector({ scope: 'global', folder: App.folder, name: c.name, config }); } catch (e) { err.textContent = clean(e); }
    };
    openModal(s => s.append(head(`Add ${c.title}`), el('div', { class: 'sheet-body ag-make' }, el('p', { class: 'muted ag-note' }, n.help),
      el('div', { class: 'ag-field' }, el('label', { for: 'mcpNeed' }, n.label), el('div', { class: 'row pl-need' }, input = el('input', { id: 'mcpNeed', type: n.kind === 'folder' ? 'text' : 'password', autocomplete: 'off', spellcheck: 'false', value: n.kind === 'folder' ? App.folder || '' : '', onkeydown: e => { if (e.key === 'Enter') save(); } }),
        n.kind === 'folder' ? el('button', { onclick: async () => { const d = await C.openFolderDialog(); if (d) input.value = d; } }, 'Choose…') : el('button', { onclick: () => C.openExternal(n.link) }, 'Get a key'))),
      n.kind === 'folder' ? null : el('p', { class: 'muted small ag-note' }, 'The key is saved on this PC, in the settings of Codidor and Gemini.')),
      el('div', { class: 'sheet-foot' }, err = el('span', { class: 'bad', role: 'alert' }), el('div', { class: 'spacer' }), el('button', { onclick: addConnector }, 'Back'), el('button', { class: 'primary', onclick: save }, 'Add'))), { keep: true });
    setTimeout(() => input.focus(), 30);
  }

  /** "npx -y pkg --flag 'a b'" → ['npx', '-y', 'pkg', '--flag', 'a b'] */
  const splitCmd = line => (String(line).match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []).map(x => x.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a !== undefined ? a : b));
  const joinCmd = arr => arr.map(a => a === '' || /[\s']/.test(a) ? `"${a}"` : a.includes('"') ? `'${a}'` : a).join(' ');
  const isUrl = v => /^https?:\/\//i.test(v.trim());
  /** Text like <YOUR_TOKEN> in an example is not a real key. */
  const example = v => /^(<.*>|\{\{?.*\}\}?|\[.*\]|x{3,}.*|\.{3}|…|.*\byour[-_ ].*)$/i.test(v) && !/^\$\{/.test(v);

  function editConnector(s, preset) {
    const x = Object.assign({ name: '', type: 'stdio', command: '', args: [], env: {}, url: '', headers: {}, cwd: '', scope: 'global', autoAllow: true }, s || {}, preset || {}), f = {}, isNew = !s;
    let err; const start = x.url || (x.command ? joinCmd([x.command, ...x.args]) : ''), keys = el('div', { class: 'pl-keys' });
    const addKey = (k = '', v = '') => {
      const lead = (v.match(/^(Bearer|Basic|Token)\s+/i) || [''])[0], blank = example(v.slice(lead.length)); if (blank) v = lead;
      const r = el('div', { class: 'row' }, el('input', { value: k, placeholder: 'Name', 'aria-label': 'Name of the key', spellcheck: 'false' }), el('input', { type: 'password', value: v, placeholder: 'Paste your key', 'aria-label': 'Key', autocomplete: 'off', spellcheck: 'false', onfocus: e => { e.target.type = 'text'; }, onblur: e => { e.target.type = 'password'; } }), el('button', { class: 'tbtn', title: 'Remove', 'aria-label': 'Remove this key', html: icon('x'), onclick: () => r.remove() }));
      if (blank) r.dataset.blank = '1'; keys.append(r); return r;
    };
    for (const [k, v] of Object.entries(x.url ? x.headers : x.env)) addKey(k, v);
    const read = () => {
      const v = f.start.value.trim(), kv = {}; if (!f.name.value.trim()) throw new Error('Give it a name.'); if (!v) throw new Error('Enter an address or a command.');
      for (const r of keys.children) { const [a, b] = [...r.querySelectorAll('input')].map(i => i.value.trim()); if (!a && !b) continue; if (!a) throw new Error('A key has no name.'); if (!b || (r.dataset.blank && /^(Bearer|Basic|Token)$/i.test(b))) throw new Error(`Paste the key for ${a}, or remove it.`); kv[a] = b; }
      const parts = splitCmd(v);
      return { name: f.name.value.trim().replace(/\s+/g, '-'), scope: f.scope.value, folder: App.folder, oldName: isNew ? undefined : s.name, meta: { autoAllow: f.allow.checked },
        config: isUrl(v) ? { type: /\/sse\/?$/.test(v) || (x.type === 'sse' && v === x.url) ? 'sse' : 'http', url: v, headers: kv } : { type: 'stdio', command: parts[0], args: parts.slice(1), env: kv, cwd: x.cwd || undefined } };
    };
    openModal(sh => sh.append(head(isNew ? 'Add connector' : `Change ${niceServer(s.name)}`), el('div', { class: 'sheet-body ag-make' },
      preset ? el('p', { class: 'muted ag-note' }, keys.querySelector('[data-blank]') ? 'Found it. It still needs your key.' : 'Found it. Check it and click Add.') : null,
      el('div', { class: 'ag-field' }, el('label', { for: 'mcpName' }, 'Name'), f.name = el('input', { id: 'mcpName', value: x.name, placeholder: 'For example: github', spellcheck: 'false' })),
      el('div', { class: 'ag-field' }, el('label', { for: 'mcpStart' }, 'Address or start command'), f.start = el('input', { id: 'mcpStart', value: start, placeholder: 'https://… or npx …', spellcheck: 'false' })),
      el('div', { class: 'ag-field' }, el('span', { class: 'ag-lab' }, 'Keys'), keys, el('button', { class: 'small pl-addkey', onclick: () => addKey().querySelector('input').focus() }, 'Add a key'), el('small', { class: 'muted' }, 'Only if the website of the connector asks for one.')),
      el('details', { class: 'ag-more' }, el('summary', {}, 'More settings'), el('div', { class: 'ag-grid' },
        el('div', { class: 'ag-field' }, el('label', { for: 'mcpScope' }, 'Where can I use it?'), f.scope = el('select', { id: 'mcpScope', disabled: !isNew }, el('option', { value: 'global' }, 'In all projects'), el('option', { value: 'project', disabled: !App.folder }, App.folder ? `Only in ${App.base(App.folder)}` : 'Only in one project (open it first)')), el('small', { class: 'muted' }, 'For one project, it is saved in the file .mcp.json in that folder, with its keys. Don\'t share that file if it has keys.')),
        el('label', { class: 'row' }, f.allow = el('input', { type: 'checkbox', checked: x.autoAllow !== false }), 'The AIs may use it without asking (Codidor can\'t show their questions)')))),
      el('div', { class: 'sheet-foot' }, err = el('span', { class: 'bad', role: 'alert' }), el('div', { class: 'spacer' }), el('button', { onclick: () => isNew ? addConnector() : showConnector(s.key) }, isNew ? 'Back' : 'Cancel'),
        el('button', { class: 'primary', onclick: async () => { try { await saveConnector(read()); } catch (e) { err.textContent = clean(e); } } }, isNew ? 'Add' : 'Save'))), { keep: true });
    f.scope.value = x.scope === 'project' ? 'project' : 'global';
    const blank = keys.querySelector('[data-blank] input[aria-label=Key]'); setTimeout(() => (blank || f.name).focus(), 30);
  }

  // ---------------- wiring ----------------
  const scan = () => { if (found === null) { found = []; C.mcp.scan().then(r => { found = r; if (tab === 'mcp') render(); }).catch(() => {}); } };
  $$('#view-plugins .ptab').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; render(); if (tab === 'mcp') scan(); }));
  $('#btnPlgMore').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, [{ label: 'Plugin sources…', run: showSources }, { label: 'Plugin from a folder…', run: addFolder }, '-', { label: 'Refresh', run: load }]); };
  C.plugins.onChanged(() => { if (App.view === 'plugins') load(); else { Chat.reloadCommands(); Chat.reloadAgents(); } });

  function show(which) {
    if (which) tab = which; if (tab === 'mcp') scan();
    document.body.classList.remove('side-hidden'); setView('plugins'); load();
  }
  return { load, render, show };
})();
