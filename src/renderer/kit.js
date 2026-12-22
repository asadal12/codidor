'use strict';
/* Popovers, command palette (files + commands), title-bar menus and keyboard shortcuts. */
const Kit = (() => {
  // ---------- popover ----------
  let popAnchor = null;
  function popover(anchor, build, { place = 'bottom' } = {}) {
    const pop = $('#popover');
    if (popAnchor === anchor && !pop.classList.contains('hidden')) { closePopover(); return; }
    pop.innerHTML = ''; build(pop); pop.classList.remove('hidden'); popAnchor = anchor;
    const r = anchor.getBoundingClientRect(); const pr = pop.getBoundingClientRect();
    let left = Math.min(Math.max(8, r.left), innerWidth - pr.width - 8);
    let top = place === 'top' ? r.top - pr.height - 8 : r.bottom + 6;
    if (top < 44) top = r.bottom + 6;
    if (top + pr.height > innerHeight - 8) top = Math.max(44, innerHeight - pr.height - 8);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
  }
  function closePopover() { $('#popover').classList.add('hidden'); popAnchor = null; }
  document.addEventListener('mousedown', e => { if (!e.target.closest('#popover') && popAnchor && !popAnchor.contains(e.target)) closePopover(); }, true);

  // ---------- commands ----------
  const side = v => () => { document.body.classList.remove('side-hidden'); setView(v); };
  const cmds = () => {
    const list = [
      { id: 'newproject', t: 'New project…', i: 'project', run: () => Projects.openEditor() },
      { id: 'projects', t: 'Show projects', i: 'project', run: side('projects') },
      { id: 'editproject', t: 'Edit this project…', i: 'project', run: () => { const p = Projects.current(); if (p) Projects.openEditor(p); else if (App.folder) Projects.openEditor({ name: App.base(App.folder), folder: App.folder }); else toast('Open a project first.'); } },
      { id: 'memory', t: 'What your AIs remember…', i: 'spark', run: () => Memory.open() },
    { id: 'open', t: 'Open folder…', k: 'Ctrl O', i: 'folderOpen', run: () => Explorer.openFolder() },
      { id: 'newfile', t: 'New file…', k: 'Ctrl N', i: 'filePlus', run: () => Editor.newUntitled() },
      { id: 'save', t: 'Save', k: 'Ctrl S', i: 'check', run: () => Editor.save() },
      { id: 'saveall', t: 'Save all', k: 'Ctrl Alt S', i: 'check', run: () => Editor.saveAll() },
      { id: 'close', t: 'Close tab', k: 'Ctrl W', i: 'x', run: () => Editor.close() },
      { id: 'files', t: 'Go to file…', k: 'Ctrl P', i: 'search', run: () => open('') },
      { id: 'side', t: 'Show or hide side bar', k: 'Ctrl B', i: 'files', run: () => toggleSide() },
      { id: 'explorer', t: 'Show files', k: 'Ctrl Shift E', i: 'files', run: side('explorer') },
      { id: 'chats', t: 'Show chat history', i: 'history', run: side('chats') },
      { id: 'agents', t: 'Show agents', k: 'Ctrl Shift A', i: 'agents', run: side('agents') },
      { id: 'usage', t: 'Show usage', k: 'Ctrl Shift U', i: 'gauge', run: side('usage') },
      { id: 'accounts', t: 'Connect or update AIs', i: 'plug', run: side('accounts') },
      { id: 'chat', t: 'Show or hide the chat', k: 'Ctrl Alt B', i: 'panelRight', run: () => toggleChat() },
      { id: 'search', t: 'Search in project', k: 'Ctrl Shift F', i: 'search', run: () => Search.show(Editor.selection()) },
      { id: 'chatsearch', t: 'Search chats', k: 'Ctrl Shift H', i: 'history', run: () => { document.body.classList.remove('side-hidden'); setView('chats'); $('#chatSearch').focus(); $('#chatSearch').select(); } },
      { id: 'plugins', t: 'Plugins', k: 'Ctrl Shift X', i: 'puzzle', run: () => Plugins.show('plugins') },
      { id: 'mcp', t: 'Connectors (MCP servers)', i: 'plug', run: () => Plugins.show('mcp') },
      { id: 'chatfind', t: 'Find in this chat', k: 'Ctrl F', i: 'search', run: () => Chat.find() },
      { id: 'term', t: 'Show or hide terminal', k: 'Ctrl J', i: 'terminal', run: () => Term.toggle() },
      { id: 'newterm', t: 'New terminal', i: 'terminal', run: () => Term.create() },
      { id: 'newchat', t: 'New chat', i: 'plus', run: () => Chat.newChat() },
      { id: 'changes', t: 'See or undo the last changes…', i: 'undo', run: () => Chat.reviewLast() },
      { id: 'task', t: 'New task in its own copy', i: 'split', run: () => Work.newTask() },
      { id: 'commit', t: 'Commit, send or pull request…', k: 'Ctrl Shift G', i: 'commit', run: () => Work.commit() },
      { id: 'pull', t: 'Get the newest changes from GitHub', i: 'arrowDown', run: () => Work.pull() },
      { id: 'compact', t: 'Compact this chat', i: 'compress', run: () => $('#btnCompact').click() },
      { id: 'pickai', t: 'Choose AI, model and effort…', i: 'spark', run: () => { toggleChat(true); setTimeout(() => Chat.aiPopover(), 50); } },
      { id: 'mode-ask', t: 'Permission: Ask (answers only)', i: 'info', run: () => setMode('ask') },
      { id: 'mode-edit', t: 'Permission: Edit files', i: 'edit', run: () => setMode('edit') },
      { id: 'mode-full', t: 'Permission: Full access', i: 'terminal', run: () => setMode('full') },
      { id: 'auto', t: `Auto-switch: turn ${App.config && App.config.autoSwitch ? 'off' : 'on'}`, i: 'switch', run: () => { const c = $('#autoSwitch'); c.checked = !c.checked; c.dispatchEvent(new Event('change')); } },
      { id: 'newagent', t: 'New agent…', i: 'agents', run: () => Agents.create() },
      { id: 'agentdoc', t: 'Create agents from a document…', i: 'wand', run: () => Agents.fromDocument() },
      { id: 'phone', t: 'Use on your phone…', i: 'phone', run: () => Phone.open() },
    { id: 'settings', t: 'Settings', k: 'Ctrl ,', i: 'gear', run: () => Settings.open() },
      { id: 'theme-system', t: 'Theme: follow Windows', i: 'sun', run: () => setTheme('system') },
      { id: 'theme-dark', t: 'Theme: dark', i: 'moon', run: () => setTheme('dark') },
      { id: 'theme-light', t: 'Theme: light', i: 'sun', run: () => setTheme('light') },
      { id: 'zoomin', t: 'Zoom in', k: 'Ctrl +', i: 'plus', run: () => C.win.action('zoomIn') },
      { id: 'zoomout', t: 'Zoom out', k: 'Ctrl -', i: 'compress', run: () => C.win.action('zoomOut') },
      { id: 'zoomreset', t: 'Reset zoom', k: 'Ctrl 0', i: 'refresh', run: () => C.win.action('zoomReset') },
      { id: 'full', t: 'Full screen', k: 'F11', i: 'files', run: () => C.win.action('fullscreen') },
      { id: 'help', t: 'How Codidor works', i: 'info', run: () => Settings.help() },
      { id: 'data', t: 'Open Codidor data folder', i: 'folderOpen', run: () => C.win.action('dataFolder') },
      { id: 'devtools', t: 'Developer tools', k: 'Ctrl Shift I', i: 'command', run: () => C.win.action('devtools') },
      { id: 'reload', t: 'Reload window', k: 'Ctrl Shift R', i: 'refresh', run: () => C.win.action('reload') }
    ];
    for (const pr of App.projects || []) list.push({ id: 'proj-' + pr.id, t: `Open project: ${pr.name}`, i: 'project', dot: pr.color, run: () => Projects.open(pr) });
    if (App.config) for (const p of App.config.order.map(App.prov).filter(p => p && p.enabled))
      list.push({ id: 'ai-' + p.id, t: `Use ${p.name}`, i: 'spark', dot: p.color, run: () => { toggleChat(true); const s = $('#provider'); s.value = p.id; s.dispatchEvent(new Event('change')); } });
    return list;
  };
  const byId = id => cmds().find(c => c.id === id);
  const run = id => { const c = byId(id); if (c) c.run(); };
  function setMode(m) { if ($('#mode').disabled && m !== 'ask') return toast('Open a folder and pick a subscription AI to let it change files.'); $('#mode').value = m; $('#mode').dataset.touched = '1'; Chat.renderChips(); }
  function toggleSide() { document.body.classList.toggle('side-hidden'); Editor.layout(); }

  // ---------- palette ----------
  let mode = 'files', items = [], kb = 0, files = null, filesFor = null;
  async function loadFiles() {
    if (!App.folder) return [];
    if (filesFor === App.folder && files) return files;
    filesFor = App.folder; files = await C.fs.walk(App.folder).catch(() => []);
    return files;
  }
  C.fs.onChanged(() => { files = null; });
  function score(q, s) {
    // subsequence match; rewards consecutive letters and matches at word starts
    q = q.toLowerCase(); const t = s.toLowerCase();
    let i = 0, sc = 0, last = -2; const hits = [];
    for (let j = 0; j < t.length && i < q.length; j++) {
      if (t[j] === q[i]) { sc += (j === last + 1 ? 5 : 1) + (j === 0 || /[\\/._\- ]/.test(t[j - 1]) ? 4 : 0); last = j; hits.push(j); i++; }
    }
    return i === q.length ? { sc: sc - t.length * 0.02, hits } : null;
  }
  const hl = (s, hits) => { const set = new Set(hits); return [...s].map((c, i) => set.has(i) ? `<mark>${esc(c)}</mark>` : esc(c)).join(''); };
  async function render() {
    const q = $('#palInput').value;
    mode = q.startsWith('>') ? 'cmd' : 'files';
    const query = mode === 'cmd' ? q.slice(1).trim() : q.trim();
    const list = $('#palList'); list.innerHTML = '';
    if (mode === 'cmd') {
      items = cmds().map(c => ({ c, m: query ? score(query, c.t) : { sc: 0, hits: [] } })).filter(x => x.m).sort((a, b) => b.m.sc - a.m.sc).slice(0, 60)
        .map(({ c, m }) => ({ run: c.run, node: el('div', { class: 'pal-item' }, c.dot ? el('span', { class: 'dot', style: `background:${c.dot}` }) : el('span', { html: icon(c.i) }), el('span', { class: 'grow', html: hl(c.t, m.hits) }), c.k ? el('kbd', {}, c.k) : null) }));
    } else {
      if (!App.folder) { list.append(el('div', { class: 'pal-empty' }, 'Open a folder to search its files. Type > for commands.')); items = []; return; }
      const all = await loadFiles();
      const rel = p => App.rel(p).replace(/\\/g, '/');
      const recent = (App.state.recentFiles || []).filter(f => f.toLowerCase().startsWith(App.folder.toLowerCase()));
      let res;
      if (!query) res = [...new Set([...recent, ...all])].slice(0, 40).map(p => ({ p, m: { sc: 0, hits: [] } }));
      else res = all.map(p => { const r = rel(p); const name = App.base(p); const mn = score(query, name); const mp = score(query, r); const m = mn ? { sc: mn.sc + 10, hits: mn.hits.map(h => h + r.length - name.length) } : mp; return m && { p, m }; }).filter(Boolean).sort((a, b) => b.m.sc - a.m.sc).slice(0, 60);
      items = res.map(({ p, m }) => {
        const r = rel(p); const name = App.base(p); const dir = r.slice(0, r.length - name.length).replace(/\/$/, '');
        const nameHits = m.hits.filter(h => h >= r.length - name.length).map(h => h - (r.length - name.length));
        return { run: () => { Editor.open(p); Explorer.reveal(p); }, node: el('div', { class: 'pal-item' }, el('span', { html: icon('file') }), el('span', { class: 'grow', html: hl(name, nameHits) }), el('span', { class: 'd' }, dir)) };
      });
    }
    if (!items.length) list.append(el('div', { class: 'pal-empty' }, mode === 'cmd' ? 'No command matches.' : 'No file matches. Type > for commands.'));
    items.forEach((it, i) => { it.node.onmouseenter = () => setKb(i); it.node.onclick = () => choose(i); list.append(it.node); });
    setKb(0);
  }
  function setKb(i) { kb = Math.max(0, Math.min(items.length - 1, i)); items.forEach((it, j) => it.node.classList.toggle('kb', j === kb)); const n = items[kb] && items[kb].node; if (n) n.scrollIntoView({ block: 'nearest' }); }
  function choose(i) { const it = items[i]; close(); if (it) setTimeout(it.run, 0); }
  function open(prefix = '') {
    $('#palette').classList.remove('hidden');
    const inp = $('#palInput'); inp.value = prefix; inp.placeholder = 'Type a file name, or > for commands'; inp.focus();
    render();
  }
  function close() { $('#palette').classList.add('hidden'); }
  $('#palInput').addEventListener('input', render);
  $('#palInput').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setKb(kb + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setKb(kb - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(kb); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  $('#palette').addEventListener('mousedown', e => { if (e.target.id === 'palette') close(); });
  $('#paletteBtn').onclick = () => open('');

  // ---------- title-bar menus ----------
  const MENUS = {
    file: ['newproject', 'editproject', 'memory', 'open', 'newfile', '-', 'save', 'saveall', 'close', '-', 'commit', 'pull', '-', 'files', '-', 'settings', '-', { t: 'Quit', run: () => C.win.action('quit') }],
    view: ['side', 'explorer', 'search', 'chats', 'agents', 'plugins', 'mcp', 'usage', '-', 'chat', 'term', 'chatfind', 'chatsearch', '-', 'theme-system', 'theme-dark', 'theme-light', '-', 'zoomin', 'zoomout', 'zoomreset', 'full'],
    ai: ['pickai', 'newchat', 'task', 'compact', 'changes', '-', 'mode-ask', 'mode-edit', 'mode-full', 'auto', '-', 'newagent', 'agentdoc', '-', 'accounts', 'usage'],
    help: ['help', { t: 'All commands…', k: 'Ctrl Shift P', run: () => open('>') }, '-', 'data', 'devtools', 'reload']
  };
  $$('#menuBar button').forEach(b => b.addEventListener('click', () => {
    const r = b.getBoundingClientRect();
    $$('#menuBar button').forEach(x => x.classList.toggle('open', x === b));
    const m = $('#ctxMenu'); m.innerHTML = '';
    for (const it of MENUS[b.dataset.menu]) {
      if (it === '-') { m.append(el('div', { class: 'sep' })); continue; }
      const c = typeof it === 'string' ? byId(it) : it; if (!c) continue;
      m.append(el('div', { class: 'mi', onclick: () => { hideMenu(); $$('#menuBar button').forEach(x => x.classList.remove('open')); c.run(); } }, el('span', {}, c.t), c.k ? el('kbd', {}, c.k) : null));
    }
    m.classList.remove('hidden'); m.style.left = r.left + 'px'; m.style.top = (r.bottom + 4) + 'px';
  }));
  document.addEventListener('mousedown', e => { if (!e.target.closest('#ctxMenu') && !e.target.closest('#menuBar')) $$('#menuBar button').forEach(x => x.classList.remove('open')); });

  // ---------- keyboard shortcuts (capture phase, so they also work inside the editor) ----------
  const KEYS = {
    'ctrl+p': () => open(''), 'ctrl+shift+p': () => open('>'), 'f1': () => open('>'),
    'ctrl+o': () => run('open'), 'ctrl+n': () => run('newfile'), 'ctrl+alt+s': () => run('saveall'), 'ctrl+w': () => run('close'),
    'ctrl+b': () => run('side'), 'ctrl+shift+e': () => run('explorer'), 'ctrl+shift+a': () => run('agents'), 'ctrl+shift+u': () => run('usage'),
    'ctrl+shift+g': () => run('commit'),
    'ctrl+l': () => { toggleChat(true); Chat.focusWithSelection(); },
    'ctrl+alt+b': () => toggleChat(), 'ctrl+shift+f': () => Search.show(Editor.selection()), 'ctrl+shift+h': () => run('chatsearch'), 'ctrl+shift+x': () => run('plugins'),
    'ctrl+f': e => { if (document.activeElement && document.activeElement.closest('#chat')) { Chat.find(); return true; } return false; }, 'ctrl+j': () => run('term'), 'ctrl+`': () => run('term'),
    'ctrl+,': () => run('settings'), 'ctrl+shift+i': () => run('devtools'), 'ctrl+shift+r': () => run('reload'), 'f11': () => run('full'),
    'ctrl+=': () => run('zoomin'), 'ctrl++': () => run('zoomin'), 'ctrl+-': () => run('zoomout'), 'ctrl+0': () => run('zoomreset')
  };
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closePopover(); if (!$('#palette').classList.contains('hidden')) close(); }
    const k = [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase()].filter(Boolean).join('+');
    const f = KEYS[k];
    // A handler that returns false lets the key through (e.g. Ctrl+F stays the editor's own find).
    if (f && $('#modal').classList.contains('hidden')) { if (f(e) === false) return; e.preventDefault(); e.stopPropagation(); }
  }, true);

  // ---------- theme ----------
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const pref = App.state.theme || 'system';
    const dark = pref === 'dark' || (pref === 'system' && mq.matches);
    document.body.classList.toggle('dark', dark); document.body.classList.toggle('light', !dark);
    Editor.setTheme(dark); Term.retheme(); C.win.overlay(dark);
  }
  function setTheme(t) { App.state.theme = t; C.state.set({ theme: t }); applyTheme(); }
  // ---------- small preferences (Settings) ----------
  const prefs = () => ({ chatSize: 'normal', sendKey: 'enter', codeSize: 13.5, wrap: false, minimap: true, ...(App.state.prefs || {}) });
  function applyPrefs() { const p = prefs(); document.body.dataset.chatSize = p.chatSize; Editor.setPrefs(p); Term.setSize(p.codeSize - 1); Chat.syncKeys(); }
  /** Does this key send the message? Enter, or Ctrl+Enter if the user wants that. */
  const sends = e => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (prefs().sendKey === 'enter' || e.ctrlKey || e.metaKey);
  const shortcuts = () => cmds().filter(c => c.k);
  mq.addEventListener('change', applyTheme);
  if (C.platform === 'darwin') document.body.classList.add('mac');

  return { prefs, applyPrefs, sends, shortcuts, popover, closePopover, openPalette: open, applyTheme, setTheme, run };
})();
$('#welPalette') && ($('#welPalette').onclick = e => { e.preventDefault(); Kit.openPalette('>'); });
