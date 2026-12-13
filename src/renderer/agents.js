'use strict';
/* Agents panel: create roles that work with any AI, use them alone or as a team of subagents. */
const Agents = (() => {
  let templates = [];
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  function render() {
    const box = $('#agentList'); if (!box) return;
    box.innerHTML = '';
    if (!App.agents.length) box.append(el('p', { class: 'muted pad' }, 'No agents yet. Create one with ＋ or start from a template below.'));
    let lastScope = null;
    for (const a of App.agents) {
      const grp = a.scope === 'plugin' ? 'plugin:' + a.plugin : a.scope;
      if (grp !== lastScope) { box.append(el('div', { class: 'agroup' }, a.scope === 'project' ? `THIS PROJECT${App.folder ? ' · ' + App.base(App.folder) : ''}` : a.scope === 'plugin' ? `FROM PLUGIN · ${a.plugin}` : 'ALL PROJECTS')); lastScope = grp; }
      const prov = a.ai && App.prov(a.ai);
      box.append(el('div', { class: 'agent', title: a.description || '' },
        el('div', { class: 'ag-top' }, el('i', { style: `background:${a.color || '#888'}` }), el('b', {}, a.name),
          a.claudeSubagent ? el('span', { class: 'badge sub', title: 'Also a Claude Code subagent: Claude can call it on its own' }, 'Claude subagent') : null),
        a.description ? el('div', { class: 'muted small ag-desc' }, a.description) : null,
        el('div', { class: 'muted small' }, [prov ? prov.name : 'Any AI', a.model, a.effort && `effort ${a.effort}`, a.mode && { ask: 'ask only', edit: 'edits files', full: 'full access' }[a.mode]].filter(Boolean).join(' · ')),
        el('div', { class: 'ag-btns' },
          el('button', { class: 'small primary', onclick: () => Chat.useAgent(a.id, false) }, 'Use'),
          el('button', { class: 'small', title: 'Add as a subagent to the next message', onclick: () => Chat.useAgent(a.id, true) }, '+ Team'),
          a.readOnly ? el('button', { class: 'small', title: 'This agent comes from a plugin. Make your own copy to change it.', onclick: () => { const t = Object.assign({}, a); delete t.id; delete t.readOnly; delete t.file; t.scope = App.folder ? 'project' : 'global'; openEditor(null, t); } }, 'Copy and edit') : el('button', { class: 'small', onclick: () => openEditor(a) }, 'Edit'),
          a.readOnly ? null : el('button', { class: 'small', title: 'Delete', html: icon('trash'), onclick: async () => { if (!confirm(`Delete the agent "${a.name}"?`)) return; try { await C.agents.remove(a.id, App.folder); await Chat.reloadAgents(); } catch (e) { toast(clean(e)); } } }))));
    }
  }

  function openEditor(agent, template) {
    const a = Object.assign({ name: '', description: '', instructions: '', ai: '', model: '', effort: '', mode: '', color: '#7c3aed', claudeSubagent: false, scope: App.folder ? 'project' : 'global' }, template || {}, agent || {});
    if (template) delete a.id;
    const f = {};
    const provOpts = [el('option', { value: '' }, 'Any AI (whatever is selected in the chat)'), ...App.config.order.map(App.prov).filter(p => p && p.enabled).map(p => el('option', { value: p.id }, p.name))];
    const row = (label, input, hint) => [el('label', {}, label), el('div', {}, input, hint ? el('div', { class: 'muted small' }, hint) : null)];
    const modelList = el('datalist', { id: 'agentModels' });
    const fillModels = async pid => {
      modelList.innerHTML = '';
      if (!pid) return;
      const info = App.models[pid] || await C.ai.models(pid).catch(() => ({ models: [] }));
      App.models[pid] = info;
      for (const m of info.models || []) modelList.append(el('option', { value: m.id }, m.label || m.id));
    };
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, agent && agent.id ? `Edit agent: ${agent.name}` : 'New agent'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal }, '✕')),
        el('div', { class: 'sheet-body' }, el('div', { class: 'prov-body' },
          ...row('Name', f.name = el('input', { value: a.name, placeholder: 'e.g. Code Reviewer' })),
          ...row('When to use it', f.description = el('input', { value: a.description, placeholder: 'One sentence: what this agent is for' }), 'Also tells Claude when to call it as a subagent'),
          ...row('Instructions', f.instructions = el('textarea', { rows: 10, placeholder: 'How this agent should think and work, what to focus on, what to avoid, how to format results…' }, a.instructions)),
          ...row('Preferred AI', f.ai = el('select', { onchange: e => fillModels(e.target.value) }, ...provOpts)),
          ...row('Model', [f.model = el('input', { value: a.model, list: 'agentModels', placeholder: 'empty = the AI\'s default' }), modelList]),
          ...row('Effort', f.effort = el('select', {}, ...['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(v => el('option', { value: v }, v || 'Default')))),
          ...row('Permission', f.mode = el('select', {}, el('option', { value: '' }, 'Use the chat setting'), el('option', { value: 'ask' }, 'Ask only (no file changes)'), el('option', { value: 'edit' }, 'May edit files'), el('option', { value: 'full' }, 'Full access (edit + run commands)'))),
          ...row('Color', f.color = el('input', { type: 'color', value: a.color || '#7c3aed', style: 'width:48px;height:28px;padding:0' })),
          ...row('Available in', f.scope = el('select', {}, el('option', { value: 'project', disabled: !App.folder }, App.folder ? `This project only (${App.base(App.folder)}/.codidor/agents)` : 'This project (open a folder first)'), el('option', { value: 'global' }, 'All projects')),
            'Project agents are saved as files in the project, so you can commit and share them.'),
          ...row('Claude Code', el('label', { class: 'row' }, f.claudeSubagent = el('input', { type: 'checkbox', checked: !!a.claudeSubagent }), 'Also make it a Claude Code subagent'),
            'Claude can then delegate to this agent by itself while it works (saved in .claude/agents).')
        )),
        el('div', { class: 'sheet-foot' }, el('span', { class: 'muted', id: 'agentErr' }), el('div', { class: 'spacer' }),
          el('button', { onclick: closeModal }, 'Cancel'),
          el('button', { class: 'primary', onclick: save }, 'Save agent')));
    }, { wide: true });
    f.ai.value = a.ai || ''; f.effort.value = a.effort || ''; f.mode.value = a.mode || ''; f.scope.value = App.folder ? a.scope : 'global';
    fillModels(f.ai.value);
    setTimeout(() => f.name.focus(), 30);
    async function save() {
      const out = { id: agent && agent.id, name: f.name.value.trim(), description: f.description.value.trim(), instructions: f.instructions.value, ai: f.ai.value, model: f.model.value.trim(), effort: f.effort.value, mode: f.mode.value, color: f.color.value, claudeSubagent: f.claudeSubagent.checked, scope: f.scope.value };
      try { await C.agents.save(out, App.folder); closeModal(); await Chat.reloadAgents(); toast(`Agent "${out.name}" saved.`); }
      catch (e) { $('#agentErr').textContent = clean(e); }
    }
  }

  // ---------- import .md ----------
  const scopeNow = () => App.folder ? 'project' : 'global';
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
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, '✨ Create agents from a document'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal }, '✕')),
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
      toast(`Created ${ok} agent${ok > 1 ? 's' : ''}. Use them alone or tick several under 👥 Team.`, 6000);
    }
  }

  async function init() {
    templates = await C.agents.templates();
    const sel = $('#agentTemplate');
    for (const [i, t] of templates.entries()) sel.append(el('option', { value: String(i) }, `${t.name}: ${t.description}`));
    sel.onchange = () => { const t = templates[Number(sel.value)]; sel.value = ''; if (t) openEditor(null, t); };
    $('#btnNewAgent').onclick = () => openEditor();
    $('#btnAgentImport').onclick = () => $('#agentFileInput').click();
    $('#agentFileInput').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; importFiles(await Promise.all(fs.map(async f => ({ name: f.name, text: await f.text() })))); };
    $('#btnAgentFromDoc').onclick = () => fromDocument();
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
  return { render, openEditor, init, importPaths, fromDocument, detect };
})();
