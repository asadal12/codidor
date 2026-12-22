'use strict';
/* File explorer. */
const Explorer = (() => {
  const cache = new Map();      // dir -> entries
  const expanded = new Set();
  let selected = null;
  const G = { js: ['JS', '#C9A400'], mjs: ['JS', '#C9A400'], cjs: ['JS', '#C9A400'], ts: ['TS', '#3178C6'], jsx: ['JSX', '#1E9FC4'], tsx: ['TSX', '#1E9FC4'], py: ['PY', '#3572A5'], json: ['{ }', '#8A7A2E'],
    md: ['MD', '#6A7088'], html: ['<>', '#D2522B'], css: ['CSS', '#7952B3'], scss: ['SC', '#C6538C'], java: ['JV', '#B07219'], kt: ['KT', '#A97BFF'], cs: ['C#', '#6A2A9C'], cpp: ['C++', '#00599C'], c: ['C', '#555E9E'], h: ['H', '#555E9E'],
    go: ['GO', '#00ADD8'], rs: ['RS', '#B7410E'], php: ['PHP', '#777BB3'], rb: ['RB', '#CC342D'], dart: ['DT', '#00B4AB'], swift: ['SW', '#F05138'], sh: ['SH', '#4E8A3E'], ps1: ['PS', '#2D6FB7'], bat: ['BAT', '#4E8A3E'],
    yml: ['YML', '#9A4D7A'], yaml: ['YML', '#9A4D7A'], xml: ['XML', '#0F7F86'], sql: ['SQL', '#D9822B'], png: ['IMG', '#3D8A6B'], jpg: ['IMG', '#3D8A6B'], jpeg: ['IMG', '#3D8A6B'], svg: ['SVG', '#D9822B'], gif: ['IMG', '#3D8A6B'],
    txt: ['TXT', '#6A7088'], lock: ['LCK', '#6A7088'], env: ['ENV', '#7C7F2B'], toml: ['TML', '#9C4221'], ini: ['INI', '#6A7088'], vue: ['VUE', '#41B883'], svelte: ['SV', '#FF3E00'] };
  const icon = (name, dir, open) => {
    const s = document.createElement('span');
    if (dir) { s.className = 'fglyph folder'; s.innerHTML = window.icon(open ? 'folderOpen' : 'folderPlus').replace(/<path d="M12 10v6M9 13h6"\/>/, ''); return s; }
    const ext = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
    const [t, c] = G[ext] || [ext ? ext.slice(0, 3).toUpperCase() : '•', '#6A7088'];
    s.className = 'fglyph'; s.style.background = c; s.textContent = t; return s;
  };

  async function load(dir) {
    if (!cache.has(dir)) { try { cache.set(dir, await C.fs.list(dir)); } catch (_) { cache.set(dir, []); } }
    return cache.get(dir);
  }
  async function render() {
    const tree = $('#tree');
    $('#noFolder').classList.toggle('hidden', !!App.folder);
    tree.classList.toggle('hidden', !App.folder);
    if (typeof Projects !== 'undefined') Projects.applyHeader(); else $('#folderName').textContent = App.folder ? App.base(App.folder) : 'No folder';
    if (!App.folder) { renderRecent(); return; }
    const frag = document.createDocumentFragment();
    async function walk(dir, depth) {
      for (const e of await load(dir)) {
        const open = e.dir && expanded.has(e.path);
        const row = el('div', { class: 'node' + (e.dim ? ' dim' : '') + (selected === e.path ? ' sel' : '') + (Editor.isOpenActive(e.path) ? ' cur' : ''), style: `padding-left:${8 + depth * 14}px`, title: e.path, 'data-path': e.path },
          el('span', { class: 'tw' + (open ? ' open' : ''), html: e.dir ? window.icon('chevronRight') : '' }), el('span', { class: 'ic' }, icon(e.name, e.dir, open)), el('span', { class: 'nm' }, e.name));
        row.addEventListener('click', () => click(e));
        row.addEventListener('contextmenu', ev => { ev.preventDefault(); selected = e.path; menu(ev, e); render(); });
        frag.append(row);
        if (open) await walk(e.path, depth + 1);
      }
    }
    await walk(App.folder, 0);
    tree.innerHTML = ''; tree.append(frag);
  }
  function click(e) {
    selected = e.path;
    if (e.dir) { if (expanded.has(e.path)) expanded.delete(e.path); else expanded.add(e.path); render(); }
    else { Editor.open(e.path); render(); }
  }
  const targetDir = () => {
    if (!selected) return App.folder;
    const e = [...cache.values()].flat().find(x => x.path === selected);
    return e && e.dir ? e.path : App.dirname(selected);
  };
  async function newItem(isDir, dir) {
    if (!App.folder) return toast('Open a folder first.');
    dir = dir || targetDir();
    const name = await askText(isDir ? 'New folder name' : 'New file name', '', 'Create');
    if (!name) return;
    const p = App.join(dir, name);
    try { await C.fs.create(p, isDir); cache.delete(dir); expanded.add(dir); selected = p; await render(); if (!isDir) Editor.open(p); }
    catch (e) { toast(e.message); }
  }
  async function rename(e) {
    const name = await askText('Rename', e.name, 'Rename'); if (!name || name === e.name) return;
    const to = App.join(App.dirname(e.path), name);
    try { await C.fs.rename(e.path, to); cache.delete(App.dirname(e.path)); Editor.renamed(e.path, to); selected = to; render(); } catch (err) { toast(err.message); }
  }
  async function remove(e) {
    if (!confirm(`Move "${e.name}" to the Recycle Bin?`)) return;
    try { await C.fs.trash(e.path); cache.delete(App.dirname(e.path)); Editor.removed(e.path); render(); } catch (err) { toast(err.message); }
  }
  function menu(ev, e) {
    const dir = e.dir ? e.path : App.dirname(e.path);
    showMenu(ev.clientX, ev.clientY, [
      ...(e.dir ? [] : [{ label: 'Open', run: () => Editor.open(e.path) }]),
      { label: 'Ask AI about this', run: () => Chat.mention(e.path) },
      ...(!e.dir && /\.(md|markdown)$/i.test(e.name) ? [
        { label: 'Import as an agent', run: () => Agents.importPaths([e.path]) },
        { label: '✨ Create agents from this document…', run: async () => Agents.fromDocument({ name: e.name, text: await C.fs.readText(e.path) }) }] : []),
      '-',
      { label: 'New file…', run: () => newItem(false, dir) },
      { label: 'New folder…', run: () => newItem(true, dir) },
      { label: 'Rename…', run: () => rename(e) },
      { label: 'Delete', run: () => remove(e) },
      '-',
      { label: 'Copy path', run: () => navigator.clipboard.writeText(e.path) },
      { label: 'Copy relative path', run: () => navigator.clipboard.writeText(App.rel(e.path)) },
      { label: C.platform === 'win32' ? 'Reveal in File Explorer' : 'Reveal in file manager', run: () => C.fs.reveal(e.path) },
      { label: 'Open terminal here', run: () => Term.create({ cwd: dir }) }
    ]);
  }
  function renderRecent() {
    const box = $('#recentSide'); box.innerHTML = '';
    for (const f of (App.state.recent || []).slice(0, 6)) box.append(el('a', { href: '#', class: 'recent', title: f, onclick: ev => { ev.preventDefault(); openFolder(f); } }, App.base(f)));
  }
  let refreshTimer = null;
  function onChanged(paths) {
    for (const p of paths) { cache.delete(App.dirname(p)); cache.delete(p); }
    clearTimeout(refreshTimer); refreshTimer = setTimeout(render, 150);
  }
  async function openFolder(folder) {
    if (!folder) folder = await C.openFolderDialog();
    if (!folder) return;
    const st = await C.fs.stat(folder);
    if (!st || !st.dir) { toast('That folder no longer exists.'); App.state.recent = App.state.recent.filter(f => f !== folder); C.state.set({ recent: App.state.recent }); renderRecent(); return; }
    if (!(await Editor.closeAll())) return;
    App.folder = folder; cache.clear(); expanded.clear(); selected = null;
    App.state.recent = [folder, ...(App.state.recent || []).filter(f => f.toLowerCase() !== folder.toLowerCase())].slice(0, 12);
    C.state.set({ recent: App.state.recent, lastFolder: folder });
    C.fs.watch(folder);
    setView('explorer'); document.body.classList.remove('side-hidden');
    await render();
    Welcome.render();
    await Projects.onFolderOpened();
    Search.folderChanged(); Work.folderChanged();
    await Chat.openForFolder();
  }
  C.fs.onChanged(paths => { onChanged(paths); Editor.externalChange(paths); });
  $('#btnNewFile').onclick = () => newItem(false);
  $('#btnNewFolder').onclick = () => newItem(true);
  $('#btnRefresh').onclick = () => { cache.clear(); render(); };
  $('#btnOpenFolder').onclick = $('#btnOpenFolder2').onclick = () => openFolder();
  return { glyph: name => icon(name, false), render, openFolder, newItem, reveal: p => { selected = p; let d = App.dirname(p); while (d && d.length > (App.folder || '').length) { expanded.add(d); d = App.dirname(d); } render(); } };
})();
