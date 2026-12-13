'use strict';
/* Search in the project's files (Ctrl+Shift+F). */
const Search = (() => {
  const opts = { caseSensitive: false, wholeWord: false, regex: false };
  const collapsed = new Set();
  let timer = 0, last = null, lastKey = '';

  const q = () => $('#findQ').value;
  const info = (t, cls = '') => { const n = $('#findInfo'); n.className = 'find-info ' + cls; n.textContent = t; };

  function schedule(ms = 250) { clearTimeout(timer); timer = setTimeout(run, ms); }

  async function run(force) {
    const query = q();
    const key = JSON.stringify([App.folder, query, opts, $('#findInclude').value, $('#findExclude').value]);
    if (!force && key === lastKey) return;
    lastKey = key;
    if (!App.folder) { last = null; render(); return info('Open a folder to search in its files.'); }
    if (!query) { last = null; render(); return info(''); }
    info('Searching…');
    const r = await C.fs.search(App.folder, query, Object.assign({}, opts, { include: $('#findInclude').value, exclude: $('#findExclude').value }));
    if (!r || r.cancelled) return;
    if (r.error) { last = null; render(); return info(r.error, 'bad'); }
    last = r; render();
    const files = r.files.length;
    info(r.total
      ? `${r.total}${r.truncated ? '+' : ''} result${r.total === 1 ? '' : 's'} in ${files} file${files === 1 ? '' : 's'}${r.truncated ? '. Showing the first 5,000, so try a narrower search.' : ''}`
      : `No results in ${r.searched} file${r.searched === 1 ? '' : 's'}. Big folders like node_modules and build output are skipped.`);
  }

  /** The line with the match highlighted. */
  function preview(m) {
    const span = el('span', { class: 'fr-text' });
    const s = m.col - 1 - m.start;
    const before = m.text.slice(0, s), hit = m.text.slice(s, s + m.len), after = m.text.slice(s + m.len);
    span.append((m.start ? '…' : '') + before.replace(/^\s+/, m.start ? '' : ''), el('mark', {}, hit), after);
    return span;
  }

  function render() {
    const box = $('#findResults'); box.innerHTML = '';
    if (!last || !last.files.length) return;
    for (const f of last.files) {
      const isOpen = !collapsed.has(f.path);
      const dir = f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '';
      const head = el('div', { class: 'fr-file' + (isOpen ? ' open' : ''), title: f.rel, onclick: () => { if (isOpen) collapsed.add(f.path); else collapsed.delete(f.path); render(); } },
        el('span', { class: 'chev', html: icon('chevronRight') }), Explorer.glyph(App.base(f.path)),
        el('span', { class: 'fr-name' }, App.base(f.path)), dir ? el('span', { class: 'fr-dir' }, dir) : null,
        el('span', { class: 'fr-count' }, String(f.matches.length)));
      box.append(head);
      if (!isOpen) continue;
      for (const m of f.matches) {
        box.append(el('div', { class: 'fr-line', tabindex: '0', title: `Line ${m.line}`,
          onclick: () => Editor.open(f.path, m.line, m.col, m.len),
          onkeydown: e => { if (e.key === 'Enter') Editor.open(f.path, m.line, m.col, m.len); } },
          el('span', { class: 'fr-ln' }, String(m.line)), preview(m)));
      }
    }
  }

  function setOpt(name, on) {
    opts[name] = on === undefined ? !opts[name] : on;
    const b = document.querySelector(`#view-search .fopt[data-opt="${name}"]`);
    b.setAttribute('aria-pressed', String(opts[name])); b.classList.toggle('on', opts[name]);
    run();
  }

  /** Open the Search view, starting with the text selected in the editor if there is any. */
  function show(text) {
    document.body.classList.remove('side-hidden'); setView('search');
    const input = $('#findQ');
    if (text && !text.includes('\n')) { input.value = text; run(); }
    input.focus(); input.select();
  }

  $('#findQ').addEventListener('input', () => schedule());
  $('#findQ').addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(timer); run(true); }
    if (e.key === 'Escape' && q()) { e.stopPropagation(); $('#findQ').value = ''; run(); }
    if (e.altKey && ['c', 'w', 'r'].includes(e.key.toLowerCase())) { e.preventDefault(); setOpt({ c: 'caseSensitive', w: 'wholeWord', r: 'regex' }[e.key.toLowerCase()]); }
  });
  $('#findInclude').addEventListener('input', () => schedule(400));
  $('#findExclude').addEventListener('input', () => schedule(400));
  $$('#view-search .fopt').forEach(b => b.addEventListener('click', () => setOpt(b.dataset.opt)));
  $('#findMoreBtn').onclick = () => {
    const hid = $('#findMore').classList.toggle('hidden');
    $('#findMoreBtn').setAttribute('aria-expanded', String(!hid));
    if (!hid) $('#findInclude').focus();
  };
  $('#btnFindRefresh').onclick = () => run(true);
  $('#btnFindCollapse').onclick = () => {
    if (!last) return;
    const allClosed = last.files.every(f => collapsed.has(f.path));
    for (const f of last.files) { if (allClosed) collapsed.delete(f.path); else collapsed.add(f.path); }
    render();
  };

  /** A new folder means old results are wrong. */
  function folderChanged() { last = null; lastKey = ''; collapsed.clear(); render(); if (q()) run(true); else info(''); }

  return { show, run, folderChanged };
})();
