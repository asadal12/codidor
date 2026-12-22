'use strict';
/* Projects: a folder + instructions + knowledge files that every AI gets. */
const Projects = (() => {
  let list = [];
  const COLORS = ['#7385FF', '#E0607E', '#3DB39E', '#E8A93A', '#9B6BE8', '#4AA3DF', '#D9774B', '#7C8798'];
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const short = f => { const parts = String(f).split(/[\\/]/); return parts.length > 3 ? '…' + App.sep + parts.slice(-2).join(App.sep) : f; };

  async function load() { try { list = await C.projects.list(); } catch (_) { list = []; } App.projects = list; return list; }
  const current = () => App.folder ? list.find(p => p.folder.toLowerCase() === App.folder.toLowerCase()) || null : null;

  async function render() {
    await load();
    const box = $('#projectList'); if (!box) return;
    box.innerHTML = '';
    const cur = current();
    if (!list.length) box.append(el('div', { class: 'side-empty' }, el('p', {}, 'No projects yet. Create one for each codebase you work on.'), el('button', { class: 'primary', onclick: () => openEditor() }, 'New project')));
    for (const p of list) {
      const n = el('div', { class: 'proj' + (cur && cur.id === p.id ? ' active' : '') + (p.exists ? '' : ' missing'), style: `--pc:${p.color}`, tabindex: 0, title: p.folder,
        onclick: () => open(p), onkeydown: e => { if (e.key === 'Enter') open(p); } },
        el('div', { class: 'pj-top' }, el('i', { class: 'pj-sw' }), el('b', {}, p.name),
          el('button', { class: 'tbtn pj-more', title: 'Project options', html: icon('gear'), onclick: e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); menu(p, r.left, r.bottom + 4); } })),
        el('div', { class: 'pj-path' }, p.exists ? short(p.folder) : 'Folder not found: ' + short(p.folder)),
        el('div', { class: 'pj-meta' }, [p.instructions && p.instructions.trim() ? 'instructions' : '', p.files && p.files.length ? `${p.files.length} file${p.files.length > 1 ? 's' : ''}` : '', p.defaultProvider && App.prov(p.defaultProvider) ? App.prov(p.defaultProvider).name : ''].filter(Boolean).join(', ') || 'no instructions yet'));
      box.append(n);
    }
    // Offer to turn the open folder into a project.
    const sug = $('#projSuggest');
    if (App.folder && !cur) {
      sug.classList.remove('hidden'); sug.innerHTML = '';
      sug.append(el('div', {}, `"${App.base(App.folder)}" is open but isn't a project yet.`), el('div', {}, el('button', { class: 'small primary', onclick: () => openEditor({ name: App.base(App.folder), folder: App.folder }) }, 'Make it a project')));
    } else sug.classList.add('hidden');
    renderWelcome(); applyHeader();
  }
  function menu(p, x, y) {
    showMenu(x, y, [
      { label: 'Open', run: () => open(p) },
      { label: 'Edit project…', run: () => openEditor(p) },
      { label: 'What your AIs remember…', run: async () => { await open(p); if (p.exists) Memory.open(); } },
      { label: C.platform === 'win32' ? 'Show in File Explorer' : 'Show in file manager', run: () => C.fs.reveal(p.folder) },
      '-',
      { label: 'Remove from projects (keeps the folder)', run: async () => { if (!confirm(`Remove "${p.name}" from your projects? The folder and its files stay where they are.`)) return; await C.projects.remove(p.id); render(); } }
    ]);
  }
  async function open(p) {
    if (!p.exists) return toast(`The folder for "${p.name}" was moved or deleted. Edit the project to pick its new location.`);
    await Explorer.openFolder(p.folder);
  }
  /** Called after any folder opens: remember it, apply the project's defaults, update headers. */
  async function onFolderOpened() {
    if (!list.length) await load();
    const p = current();
    if (p) {
      C.projects.touch(p.folder);
      if (p.defaultProvider && App.prov(p.defaultProvider) && App.prov(p.defaultProvider).enabled) { const s = $('#provider'); s.value = p.defaultProvider; s.dispatchEvent(new Event('change')); }
      if (p.defaultMode && !$('#mode').disabled) { $('#mode').value = p.defaultMode; $('#mode').dataset.touched = '1'; Chat.renderChips(); }
    }
    render();
  }
  function applyHeader() {
    const p = current();
    $('#folderName').textContent = p ? p.name : (App.folder ? App.base(App.folder) : 'No folder');
    $('#stFolder').innerHTML = '';
    if (App.folder) $('#stFolder').append(el('span', { class: 'st-proj', style: p ? `--pc:${p.color}` : '' }, p ? el('i') : null, p ? p.name : App.base(App.folder)));
    document.title = p ? `${p.name} — Codidor` : App.folder ? `${App.base(App.folder)} — Codidor` : 'Codidor';
    const lab = $('#paletteLabel'); if (lab) lab.textContent = p ? `Search ${p.name}` : App.folder ? `Search ${App.base(App.folder)}` : 'Search files and commands';
  }
  function renderWelcome() {
    const box = $('#welProjects'); if (!box) return;
    box.innerHTML = '';
    if (!list.length) { box.append(el('span', {}, 'Projects you create appear here.')); return; }
    for (const p of list.slice(0, 6)) box.append(el('a', { href: '#', class: 'wel-proj', style: `--pc:${p.color}`, title: p.folder, onclick: e => { e.preventDefault(); open(p); } }, el('i'), p.name, el('small', {}, short(p.folder))));
  }

  // ---------- create / edit ----------
  function openEditor(existing) {
    const p = Object.assign({ name: '', folder: '', color: COLORS[list.length % COLORS.length], instructions: '', files: [], defaultProvider: '', defaultMode: '' }, existing || {});
    const isNew = !p.id;
    const f = {};
    let folderBox, filesBox, errBox;
    const renderFolder = () => {
      folderBox.innerHTML = '';
      folderBox.append(p.folder ? el('div', { class: 'pf-path', title: p.folder }, el('span', { html: icon('folderOpen') }), el('span', {}, p.folder)) : el('div', { class: 'muted' }, 'No folder chosen yet'));
      folderBox.append(el('div', { class: 'row' },
        el('button', { onclick: async () => { const d = await C.openFolderDialog(); if (d) { p.folder = d; if (!f.name.value.trim()) f.name.value = App.base(d); renderFolder(); } } }, p.folder ? 'Choose another folder…' : 'Choose a folder…'),
        isNew ? el('button', { onclick: async () => { const name = f.name.value.trim() || 'New project'; try { p.folder = await C.projects.createFolder(name); renderFolder(); } catch (e) { errBox.textContent = clean(e); } } }, 'Create a new empty folder') : null));
    };
    const renderFiles = () => {
      filesBox.innerHTML = '';
      if (!p.files.length) filesBox.append(el('div', { class: 'muted small' }, 'Add files the AIs should always know, such as a spec, coding guidelines or an API schema. Small text files work best.'));
      for (const file of p.files) filesBox.append(el('div', { class: 'pf-file', title: file }, el('span', { html: icon('file') }), el('span', { class: 'grow' }, p.folder && file.toLowerCase().startsWith(p.folder.toLowerCase()) ? file.slice(p.folder.length + 1) : file),
        el('button', { class: 'tbtn', title: 'Remove', html: icon('x'), onclick: () => { p.files = p.files.filter(x => x !== file); renderFiles(); } })));
      filesBox.append(el('button', { class: 'small', onclick: async () => { const add = await C.openFilesDialog(p.folder || undefined); p.files = [...new Set([...p.files, ...add])]; renderFiles(); } }, '+ Add files…'));
    };
    const providers = App.config.order.map(App.prov).filter(x => x && x.enabled);
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, isNew ? 'New project' : `Edit ${p.name}`), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body' }, el('div', { class: 'prov-body proj-form' },
          el('label', {}, 'Name'), f.name = el('input', { value: p.name, placeholder: 'e.g. Shop app' }),
          el('label', {}, 'Folder'), folderBox = el('div', { class: 'pf-folder' }),
          el('label', {}, 'Color'), el('div', { class: 'swatches' }, ...COLORS.map(c => el('button', { class: 'sw' + (c === p.color ? ' on' : ''), style: `background:${c}`, title: c, 'aria-label': 'Color ' + c, onclick: e => { p.color = c; e.currentTarget.parentElement.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b === e.currentTarget)); } }))),
          el('label', {}, 'Instructions'), el('div', {}, f.instructions = el('textarea', { rows: 9, placeholder: 'What every AI should know about this project. For example:\n- React + TypeScript frontend, Node API in /server\n- Use pnpm, never npm\n- Write tests with Vitest\n- Answer in German' }, p.instructions),
            el('div', { class: 'muted small' }, 'Sent to Claude, ChatGPT and Gemini with every message in this project, like a CLAUDE.md that works for all of them.')),
          el('label', {}, 'Knowledge files'), filesBox = el('div', { class: 'pf-files' }),
          el('label', {}, 'Start with'), el('div', { class: 'row' },
            f.ai = el('select', {}, el('option', { value: '' }, 'Whichever AI is selected'), ...providers.map(x => el('option', { value: x.id }, x.name))),
            f.mode = el('select', {}, el('option', { value: '' }, 'Usual permission'), el('option', { value: 'ask' }, 'Ask'), el('option', { value: 'edit' }, 'Edit files'), el('option', { value: 'full' }, 'Full access'))))),
        el('div', { class: 'sheet-foot' }, errBox = el('span', { class: 'bad small' }), el('div', { class: 'spacer' }),
          el('button', { onclick: closeModal }, 'Cancel'),
          el('button', { class: 'primary', onclick: save }, isNew ? 'Create project' : 'Save project')));
    }, { wide: true });
    f.ai.value = p.defaultProvider || ''; f.mode.value = p.defaultMode || '';
    renderFolder(); renderFiles();
    setTimeout(() => f.name.focus(), 30);
    async function save() {
      try {
        const saved = await C.projects.save({ id: p.id, name: f.name.value, folder: p.folder, color: p.color, instructions: f.instructions.value, files: p.files, defaultProvider: f.ai.value, defaultMode: f.mode.value });
        closeModal();
        toast(isNew ? `Project "${saved.name}" created.` : `Project "${saved.name}" saved.`);
        await load();
        if (!App.folder || App.folder.toLowerCase() !== saved.folder.toLowerCase()) await Explorer.openFolder(saved.folder); else render();
      } catch (e) { errBox.textContent = clean(e); }
    }
  }

  $('#btnNewProject').onclick = () => openEditor();
  $('#welNewProject').onclick = e => { e.preventDefault(); openEditor(); };
  return { render, openEditor, onFolderOpened, current, load, open, applyHeader };
})();
