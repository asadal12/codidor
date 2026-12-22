'use strict';
/* Agents panel: create roles that work with any AI, use them alone or as a team of subagents. */
const Agents = (() => {
  let templates = [];
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // ---------- the list ----------
  function render() {
    const box = $('#agentList'); if (!box) return;
    box.innerHTML = '';
    if (!App.agents.length) box.append(el('p', { class: 'muted ag-none' }, 'You have no agents yet. Click New agent and say what it should do.'));
    const group = a => a.scope === 'project' ? `Only in ${App.folder ? App.base(App.folder) : 'this project'}` : a.scope === 'plugin' ? `From the plugin ${a.plugin}` : 'My agents';
    const several = new Set(App.agents.map(group)).size > 1; let last = null;
    for (const a of App.agents) {
      const g = group(a), prov = a.ai && App.prov(a.ai);
      if (several && g !== last) box.append(el('div', { class: 'agroup' }, g)); last = g;
      box.append(el('div', { class: 'ag-row', 'data-id': a.id },
        el('button', { class: 'ag-use', onclick: () => Chat.useAgent($('#agent').value === a.id ? '' : a.id) }, el('i', { style: `background:${a.color || '#888'}` }),
          el('span', { class: 'ag-text' }, el('b', {}, a.name), el('span', { class: 'ag-desc' }, a.description || ''), prov ? el('span', { class: 'ag-desc' }, `Always uses ${prov.name}`) : null), el('span', { class: 'ag-on', html: icon('check') })),
        el('button', { class: 'tbtn', title: 'More', 'aria-label': `More for ${a.name}`, html: icon('more'), onclick: e => rowMenu(e.currentTarget, a) })));
    }
    mark();
  }
  /** Shows which agent the chat is using. */
  function mark() {
    const cur = $('#agent').value;
    for (const r of $$('#agentList .ag-row')) { const on = r.dataset.id === cur; r.classList.toggle('on', on); const b = r.querySelector('.ag-use'); b.setAttribute('aria-pressed', on); b.title = on ? 'In use. Click to stop using it' : 'Use in the chat'; }
  }
  const under = (b, items) => { const r = b.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, items); };
  function rowMenu(btn, a) {
    under(btn, [
      a.readOnly ? { label: 'Make my own copy', run: () => { const { id, readOnly, file, ...t } = a; openEditor({ ...t, scope: 'global' }); } } : { label: 'Change', run: () => openEditor(a) },
      { label: 'Add to a team', run: () => Chat.useAgent(a.id, true) },
      ...(a.readOnly ? [] : ['-', { label: 'Delete', run: async () => { if (!confirm(`Delete the agent "${a.name}"?`)) return; try { await C.agents.remove(a.id, App.folder); await Chat.reloadAgents(); } catch (e) { toast(clean(e)); } } }])]);
  }

  // ---------- new agent: one question ----------
  let wish = '', asking = 0;
  const head = (title, note) => el('div', { class: 'sheet-head' }, el('h2', {}, title), note ? el('span', { class: 'muted small' }, note) : null, el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close', 'aria-label': 'Close', html: icon('x'), onclick: () => { asking++; closeModal(); } }));
  async function start(a) { await Chat.reloadAgents(); Chat.useAgent(a.id); }
  function create() {
    let box, go; const p = App.prov($('#provider').value);
    openModal(sh => sh.append(head('New agent'),
      el('div', { class: 'sheet-body ag-make' },
        el('label', { for: 'agentWish' }, 'What should it do?'),
        box = el('textarea', { id: 'agentWish', rows: 3, placeholder: 'For example: Check my texts for spelling mistakes and show me what you changed', oninput: e => { wish = e.target.value; go.disabled = !wish.trim(); }, onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (wish.trim()) write(); } } }),
        el('div', { class: 'row' }, el('span', { class: 'muted small' }, p ? `${p.name} writes the rest. You can check it before saving.` : 'Connect an AI and it writes the rest for you.'), el('div', { class: 'spacer' }), go = el('button', { class: 'primary', onclick: write }, 'Create')),
        el('div', { class: 'ag-or' }, 'Or take a ready one'),
        el('div', { class: 'ag-ready' }, ...templates.map(t => el('button', { onclick: () => ready(t) }, el('i', { style: `background:${t.color}` }), el('span', {}, el('b', {}, t.name), el('small', {}, t.short)))))
      )));
    box.value = wish; go.disabled = !wish.trim(); setTimeout(() => box.focus(), 30);
  }
  async function ready(t) {
    try {
      const have = App.agents.find(a => a.name === t.name && !a.readOnly), a = have || await C.agents.save({ ...t, scope: 'global' }, App.folder);
      closeModal(); await start(a);
    } catch (e) { toast(clean(e)); }
  }
  async function write() {
    const mine = ++asking, text = wish.trim(), p = App.prov($('#provider').value), model = $('#model').value;
    const own = async () => { asking++; done(await C.agents.draft({ text })); };
    const done = r => { wish = ''; openEditor(r.agent, r.by ? `${r.by} wrote this from your words. Change what you like.` : r.error ? `${p.name} couldn't help right now, so these are your own words. That works too.` : 'These are your own words. Change what you like.'); };
    if (!p) return own();
    openModal(sh => sh.append(head('New agent'), el('div', { class: 'sheet-body ag-wait', role: 'status' }, el('i', { style: `background:${p.color}` }), el('b', {}, `${p.name} is writing your agent…`), el('span', { class: 'muted' }, 'This takes a few seconds.'), el('button', { class: 'small', onclick: own }, "Don't wait, use my own words"))), { keep: true });
    try { const r = await C.agents.draft({ text, providerId: p.id, model: model.startsWith('__') ? '' : model }); if (mine === asking) done(r); }
    catch (e) { if (mine === asking) { create(); toast(clean(e)); } }
  }

  // ---------- check or change an agent ----------
  const MODES = [['', 'Same as in the chat'], ['ask', 'No, only answer'], ['edit', 'Change files'], ['full', 'Files and commands']];
  function openEditor(agent, note) {
    const a = Object.assign({ name: '', description: '', instructions: '', ai: '', model: '', effort: '', mode: '', color: '', claudeSubagent: false, scope: 'global' }, agent || {}), isNew = !a.id;
    const f = {}; let mode = a.mode || '', color = a.color, err;
    const field = (label, input, hint) => { input.id = input.id || 'ag-' + label.toLowerCase().replace(/\W+/g, '-'); return el('div', { class: 'ag-field' }, el('label', { for: input.id }, label), input, hint ? el('small', { class: 'muted' }, hint) : null); };
    const modelList = el('datalist', { id: 'agentModels' });
    const fillModels = async pid => {
      modelList.innerHTML = ''; if (!pid) return;
      const info = App.models[pid] || await C.ai.models(pid).catch(() => ({ models: [] })); App.models[pid] = info;
      for (const m of info.models || []) modelList.append(el('option', { value: m.id }, m.label || m.id));
    };
    const pills = el('div', { class: 'ag-pills', role: 'radiogroup', 'aria-label': 'Is it allowed to change things?' }, ...MODES.map(([v, t]) => el('button', { type: 'button', role: 'radio', 'data-v': v, onclick: () => { mode = v; paint(); } }, t)));
    const paint = () => pills.querySelectorAll('button').forEach(b => { const on = b.dataset.v === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
    openModal(sh => sh.append(head(isNew ? 'Your new agent' : `Change ${a.name}`),
      el('div', { class: 'sheet-body ag-make' }, note ? el('p', { class: 'muted ag-note' }, note) : null,
        field('Name', f.name = el('input', { value: a.name, placeholder: 'For example: Spell checker' })),
        field('What should it do?', f.instructions = el('textarea', { rows: 8, placeholder: 'Write it like you would tell a person' }, a.instructions)),
        el('div', { class: 'ag-field' }, el('span', { class: 'ag-lab' }, 'Is it allowed to change things?'), pills),
        el('details', { class: 'ag-more' }, el('summary', {}, 'More settings'), el('div', { class: 'ag-grid' },
          field('Short description', f.description = el('input', { value: a.description, placeholder: 'Empty = first sentence from above' })),
          field('Which AI?', f.ai = el('select', { onchange: e => { f.model.value = ''; fillModels(e.target.value); } }, el('option', { value: '' }, 'The one picked in the chat'), ...App.config.order.map(App.prov).filter(p => p && p.enabled).map(p => el('option', { value: p.id }, p.name)))),
          field('Model', f.model = el('input', { value: a.model, list: 'agentModels', placeholder: 'Normal model of that AI' })), modelList,
          field('How long may it think?', f.effort = el('select', {}, ...[['', 'Normal'], ['minimal', 'Very short'], ['low', 'Short'], ['medium', 'Medium'], ['high', 'Long'], ['xhigh', 'Very long'], ['max', 'As long as possible']].map(([v, t]) => el('option', { value: v }, t)))),
          field('Where can I use it?', f.scope = el('select', {}, el('option', { value: 'global' }, 'In all projects'), el('option', { value: 'project', disabled: !App.folder }, App.folder ? `Only in ${App.base(App.folder)}` : 'Only in one project (open it first)')), 'For one project, it is saved as a file in that folder, so your team gets it too.'),
          field('Color', f.color = el('input', { type: 'color', value: a.color || '#7c3aed', oninput: e => { color = e.target.value; } })),
          el('label', { class: 'row' }, f.claudeSubagent = el('input', { type: 'checkbox', checked: !!a.claudeSubagent }), 'Claude may also call this agent by itself')))),
      el('div', { class: 'sheet-foot' }, err = el('span', { class: 'bad', role: 'alert' }), el('div', { class: 'spacer' }),
        isNew ? el('button', { onclick: () => save(false) }, 'Save') : el('button', { onclick: closeModal }, 'Cancel'),
        el('button', { class: 'primary', onclick: () => save(isNew) }, isNew ? 'Save and use' : 'Save'))), { keep: true });
    f.ai.value = a.ai || ''; f.effort.value = a.effort || ''; f.scope.value = a.scope === 'project' && App.folder ? 'project' : 'global'; paint(); fillModels(f.ai.value);
    if (f.ai.value !== (a.ai || '')) { f.ai.append(el('option', { value: a.ai }, `${(App.prov(a.ai) || {}).name || a.ai} (not connected)`)); f.ai.value = a.ai; }
    setTimeout(() => (a.name ? f.instructions : f.name).focus({ preventScroll: true }), 30);
    async function save(use) {
      if (!f.name.value.trim()) { err.textContent = 'Give it a name.'; return f.name.focus(); }
      if (!f.instructions.value.trim()) { err.textContent = 'Write what it should do.'; return f.instructions.focus(); }
      const out = { id: a.id, name: f.name.value.trim(), description: f.description.value.trim(), instructions: f.instructions.value, ai: f.ai.value, model: f.model.value.trim(), effort: f.effort.value, mode, color, claudeSubagent: f.claudeSubagent.checked, scope: f.scope.value };
      try { const saved = await C.agents.save(out, App.folder); closeModal(); if (use) await start(saved); else { await Chat.reloadAgents(); toast(`${saved.name} is saved.`); } }
      catch (e) { err.textContent = clean(e); }
    }
  }

  // ---------- import .md ----------
  async function askScope(n) {
    if (!App.folder) return 'global';
    return new Promise(resolve => {
      openModal(sh => {
        sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, `Import ${n} agent${n > 1 ? 's' : ''}`)),
          el('div', { class: 'sheet-body' }, el('p', {}, 'Where should the agents be available?')),
          el('div', { class: 'sheet-foot' }, el('button', { onclick: () => { closeModal(); resolve(null); } }, 'Cancel'), el('div', { class: 'spacer' }),
            el('button', { onclick: () => { closeModal(); resolve('global'); } }, 'All projects'),
            el('button', { class: 'primary', onclick: () => { closeModal(); resolve('project'); } }, `This project (${App.base(App.folder)})`)));
      });
    });
  }
  async function importFiles(files) {
    files = files.filter(f => /\.(md|markdown|txt)$/i.test(f.name));
    if (!files.length) return toast('Only .md files can be imported as agents.');
    const scope = await askScope(files.length); if (!scope) return;
    try {
      const done = await C.agents.importFiles(files, scope, App.folder);
      await Chat.reloadAgents();
      toast(`Imported ${done.length} agent${done.length > 1 ? 's' : ''}: ${done.map(a => a.name).join(', ')}`, 6000);
      if (done.length === 1) openEditor(done[0]);
    } catch (e) { toast(clean(e)); }
  }
  async function importPaths(paths) {
    const files = [];
    for (const p of paths) { try { files.push({ name: App.base(p), text: await C.fs.readText(p) }); } catch (e) { toast(clean(e)); } }
    if (files.length) importFiles(files);
  }

  // ---------- existing Claude Code agents ----------
  async function detect() {
    const box = $('#claudeDetect'); if (!box) return;
    let found = [];
    try { found = await C.agents.detectClaude(App.folder); } catch (_) {}
    const dismissed = new Set(App.state.dismissedClaude || []);
    found = found.filter(f => !dismissed.has(f.file));
    box.innerHTML = '';
    box.classList.toggle('hidden', !found.length);
    if (!found.length) return;
    box.append(el('div', {}, el('b', {}, `Found ${found.length} Claude Code agent${found.length > 1 ? 's' : ''}`), ` (${found.map(f => f.name).join(', ')}). Only Claude can use them right now.`),
      el('div', { class: 'ag-btns' },
        el('button', { class: 'small primary', onclick: async () => {
          try { const done = await C.agents.importClaude(found, App.folder); await Chat.reloadAgents(); toast(`${done.length} agent${done.length > 1 ? 's' : ''} can now be used by every AI.`); detect(); } catch (e) { toast(clean(e)); }
        } }, 'Make usable by all AIs'),
        el('button', { class: 'small', onclick: () => { App.state.dismissedClaude = [...dismissed, ...found.map(f => f.file)]; C.state.set({ dismissedClaude: App.state.dismissedClaude }); detect(); } }, 'Not now')));
  }

  // ---------- design agents from a document ----------
  async function fromDocument(doc) {
    // doc: { name, text } or undefined (then ask)
    let text = doc && doc.text, name = doc && doc.name;
    let fileBtn, openBtn, docLabel, provSel, genBtn, status, list, scopeSel, createBtn;
    let proposals = [];
    const providers = App.config.order.map(App.prov).filter(p => p && p.enabled);
    const setDoc = (n, t) => { name = n; text = t; docLabel.textContent = n ? `📄 ${n} (${t.length < 1000 ? t.length + " characters" : Math.round(t.length / 1000) + "k characters"})` : 'No document chosen'; genBtn.disabled = !t; };
    openModal(sh => {
      const picker = el('input', { type: 'file', accept: '.md,.markdown,.txt', class: 'hidden', onchange: async e => { const f = e.target.files[0]; if (f) setDoc(f.name, await f.text()); e.target.value = ''; } });
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'Several agents from a document'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal }, '✕')),
        el('div', { class: 'sheet-body' },
          el('p', { class: 'muted' }, 'Pick a Markdown file, for example a team description, a project spec or a list of roles. An AI reads it and proposes agents. You can review and edit them before anything is saved.'),
          el('div', { class: 'row' }, picker,
            fileBtn = el('button', { onclick: () => picker.click() }, 'Choose .md file…'),
            openBtn = el('button', { disabled: !(Editor.activePath() && /\.(md|markdown|txt)$/i.test(Editor.activePath())), onclick: async () => { const p = Editor.activePath(); setDoc(App.base(p), await C.fs.readText(p)); } }, 'Use the open file'),
            docLabel = el('span', { class: 'muted' })),
          el('div', { class: 'row' }, 'AI that designs the agents:', provSel = el('select', {}, ...providers.map(p => el('option', { value: p.id }, p.name))),
            genBtn = el('button', { class: 'primary', onclick: () => generate(false) }, 'Propose agents')),
          status = el('div', { class: 'cmsg hidden' }),
          list = el('div', { class: 'proposals' })),
        el('div', { class: 'sheet-foot' },
          App.folder ? el('label', { class: 'row' }, 'Save to', scopeSel = el('select', {}, el('option', { value: 'project' }, `This project (${App.base(App.folder)})`), el('option', { value: 'global' }, 'All projects'))) : null,
          el('div', { class: 'spacer' }), el('button', { onclick: closeModal }, 'Cancel'),
          createBtn = el('button', { class: 'primary', disabled: true, onclick: create }, 'Create agents')));
    }, { wide: true });
    provSel.value = providers.some(p => p.id === $('#provider').value) ? $('#provider').value : (providers[0] || {}).id;
    setDoc(name, text || '');

    async function generate(useAI) {
      if (!text) return;
      useAI = useAI === true;
      genBtn.disabled = true; status.classList.remove('hidden', 'bad'); status.textContent = useAI ? `${App.prov(provSel.value).name} is reading the document and designing agents…` : 'Reading the document…';
      list.innerHTML = '';
      try {
        const sel = provSel.value === $('#provider').value ? { model: $('#model').value.startsWith('__') ? '' : $('#model').value } : {};
        const r = await C.agents.design(Object.assign({ text, name, providerId: provSel.value, folder: App.folder, useAI }, sel));
        proposals = r.agents.map(a => Object.assign(a, { _on: true }));
        status.innerHTML = '';
        status.append(proposals.length ? `${r.parsed ? 'Found' : r.by + ' proposed'} ${proposals.length} agent${proposals.length > 1 ? 's' : ''}${r.parsed ? ' in your file (read exactly as written, no AI used)' : ''}. Untick any you don't want, edit them if needed, then click Create.` : `${r.by} didn't find any agents in this document.`);
        if (r.parsed) status.append(' ', el('a', { href: '#', onclick: e => { e.preventDefault(); generate(true); } }, `Let ${App.prov(provSel.value).name} design them instead`));
        renderProposals();
      } catch (e) { status.textContent = '✗ ' + clean(e); status.classList.add('bad'); }
      genBtn.disabled = false;
    }
    function renderProposals() {
      list.innerHTML = '';
      const provOpts = () => [el('option', { value: '' }, 'Any AI'), ...providers.map(p => el('option', { value: p.id }, p.name))];
      for (const a of proposals) {
        let aiSel, modeSel;
        list.append(el('div', { class: 'card prop' + (a._on ? '' : ' off') },
          el('div', { class: 'prov-head' },
            el('input', { type: 'checkbox', checked: a._on, onchange: e => { a._on = e.target.checked; renderProposals(); } }),
            el('input', { type: 'color', value: a.color, oninput: e => a.color = e.target.value }),
            el('input', { class: 'pname', value: a.name, oninput: e => a.name = e.target.value }),
            aiSel = el('select', { onchange: e => a.ai = e.target.value }, ...provOpts()),
            modeSel = el('select', { onchange: e => a.mode = e.target.value }, el('option', { value: '' }, 'chat setting'), el('option', { value: 'ask' }, 'ask only'), el('option', { value: 'edit' }, 'edit files'), el('option', { value: 'full' }, 'full access'))),
          el('input', { class: 'full', value: a.description, placeholder: 'When to use it', oninput: e => a.description = e.target.value, style: 'margin-top:6px' }),
          el('details', {}, el('summary', {}, 'Instructions'), el('textarea', { rows: 8, class: 'full', oninput: e => a.instructions = e.target.value }, a.instructions))));
        aiSel.value = providers.some(p => p.id === a.ai) ? a.ai : ''; modeSel.value = a.mode || '';
      }
      const n = proposals.filter(a => a._on).length;
      createBtn.disabled = !n; createBtn.textContent = n ? `Create ${n} agent${n > 1 ? 's' : ''}` : 'Create agents';
    }
    async function create() {
      const scope = scopeSel ? scopeSel.value : 'global';
      let ok = 0;
      for (const a of proposals.filter(x => x._on)) {
        try { const { _on, ...rest } = a; await C.agents.save(Object.assign(rest, { scope }), App.folder); ok++; } catch (e) { toast(clean(e)); }
      }
      closeModal(); await Chat.reloadAgents();
      document.body.classList.remove('side-hidden'); setView('agents');
      toast(`Created ${ok} agent${ok > 1 ? 's' : ''}. Click one to use it.`, 6000);
    }
  }

  async function init() {
    templates = await C.agents.templates();
    $('#btnNewAgent').onclick = create;
    $('#btnAgentMore').onclick = e => under(e.currentTarget, [{ label: 'Write one myself', run: () => openEditor() }, { label: 'Several from a document…', run: () => fromDocument() }, { label: 'From agent files (.md)…', run: () => $('#agentFileInput').click() }]);
    $('#agentFileInput').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; importFiles(await Promise.all(fs.map(async f => ({ name: f.name, text: await f.text() })))); };
    // Drag & drop .md files anywhere on the Agents panel.
    const zone = $('#view-agents');
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragging'); });
    zone.addEventListener('dragleave', e => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('dragging'); });
    zone.addEventListener('drop', async e => {
      e.preventDefault(); zone.classList.remove('dragging');
      const files = [...e.dataTransfer.files];
      if (files.length) importFiles(await Promise.all(files.map(async f => ({ name: f.name, text: await f.text() }))));
    });
    // Live refresh when agent files change on disk (yours, or ones an AI wrote).
    let t = null;
    const reload = () => { clearTimeout(t); t = setTimeout(() => { Chat.reloadAgents(); detect(); }, 300); };
    C.agents.onChanged(reload);
    C.fs.onChanged(paths => { if (paths.some(p => /[\\/]\.(codidor|claude)[\\/]agents([\\/]|$)/i.test(p))) reload(); });
  }
  return { render, mark, create, openEditor, init, importPaths, fromDocument, detect };
})();
