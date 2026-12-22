'use strict';
/* Integrated terminal (xterm.js + real shell via node-pty). */
const Term = (() => {
  const terms = new Map(); // id -> { term, fit, node, title, alive, onExit }
  let active = null, seq = 0;
  const dark = () => document.body.classList.contains('dark');
  const theme = () => dark()
    ? { background: '#1B1E29', foreground: '#D9DCE6', cursor: '#9AA7FF', selectionBackground: '#3A4580', black: '#2D3243', blue: '#7385FF', green: '#5CCB98', yellow: '#E8B85A', red: '#F2737B', magenta: '#C792EA', cyan: '#5CC6D0', white: '#D9DCE6', brightBlack: '#626881' }
    : { background: '#F5F6F9', foreground: '#1C2030', cursor: '#4C5FE0', selectionBackground: '#CDD4FF', black: '#1C2030', blue: '#4C5FE0', green: '#1B8A5A', yellow: '#A26C00', red: '#C8323C', magenta: '#8E44AD', cyan: '#0F7F86', white: '#6A7088', brightBlack: '#9AA0B4' };

  C.pty.onData(({ id, data }) => { const t = terms.get(id); if (t) t.term.write(data); });
  C.pty.onExit(({ id, code }) => {
    const t = terms.get(id); if (!t) return;
    t.alive = false; t.code = code;
    t.term.write(`\r\n\x1b[90m[finished with exit code ${code}]\x1b[0m\r\n`);
    renderTabs();
    if (t.onExit) t.onExit(code);
  });

  function showPanel(show = true) {
    $('#panel').classList.toggle('collapsed', !show);
    setTimeout(() => { fit(); Editor.layout(); }, 30);
  }
  function renderTabs() {
    const list = $('#termTabList'); list.innerHTML = '';
    for (const [id, t] of terms) {
      list.append(el('span', { class: 'ttab' + (id === active ? ' active' : '') + (t.alive ? '' : ' dead'), onclick: () => select(id) }, t.title,
        el('b', { title: 'Close', onclick: e => { e.stopPropagation(); close(id); } }, '×')));
    }
  }
  let size = 12.5;
  function setSize(n) { if (n === size) return; size = n; for (const t of terms.values()) t.term.options.fontSize = n; fit(); }
  function select(id) {
    active = id;
    for (const [tid, t] of terms) t.node.classList.toggle('hidden', tid !== id);
    renderTabs(); fit();
    const t = terms.get(id); if (t) t.term.focus();
  }
  async function create({ title, file, args, cwd, onExit } = {}) {
    showPanel(true);
    const id = 't' + (++seq);
    const node = el('div', { class: 'term' }); $('#termHost').append(node);
    const term = new window.Terminal({ fontFamily: '"JetBrains Mono Variable", "Cascadia Mono", Consolas, monospace', fontSize: size, lineHeight: 1.25, cursorBlink: true, theme: theme(), scrollback: 5000, allowProposedApi: true });
    const fit = new window.FitAddon.FitAddon(); term.loadAddon(fit);
    term.open(node);
    const rec = { term, fit, node, title: title || 'terminal', alive: true, onExit };
    terms.set(id, rec);
    select(id);
    try { fit.fit(); } catch (_) {}
    term.onData(d => C.pty.write(id, d));
    term.onResize(({ cols, rows }) => C.pty.resize(id, cols, rows));
    term.attachCustomKeyEventHandler(ev => {
      // Ctrl+C copies when text is selected; Ctrl+V pastes.
      if (ev.type === 'keydown' && ev.ctrlKey && ev.key === 'c' && term.hasSelection()) { navigator.clipboard.writeText(term.getSelection()); return false; }
      if (ev.type === 'keydown' && ev.ctrlKey && ev.key === 'v') { navigator.clipboard.readText().then(t => C.pty.write(id, t)); return false; }
      return true;
    });
    try {
      const r = await C.pty.create({ id, file, args, cwd: cwd || App.folder || undefined, cols: term.cols, rows: term.rows });
      if (!title) { rec.title = r.shell.replace(/\.exe$/i, ''); renderTabs(); }
    } catch (e) {
      term.write(`\x1b[31mCould not start terminal: ${e.message}\x1b[0m\r\n`); rec.alive = false; renderTabs();
      if (onExit) onExit(-1);
    }
    return id;
  }
  /** Run a command in a new terminal tab and resolve with its exit code. */
  function runTask(title, file, args, cwd) {
    return new Promise(resolve => { create({ title, file, args, cwd: cwd || undefined, onExit: resolve }); });
  }
  function close(id) {
    const t = terms.get(id); if (!t) return;
    if (t.alive) C.pty.kill(id);
    t.term.dispose(); t.node.remove(); terms.delete(id);
    if (t.onExit && t.alive) t.onExit(-1);
    if (active === id) { const next = [...terms.keys()].pop(); if (next) select(next); else { active = null; showPanel(false); } }
    renderTabs();
  }
  function fit() { const t = terms.get(active); if (t && !$('#panel').classList.contains('collapsed')) { try { t.fit.fit(); } catch (_) {} } }
  function toggle() {
    const collapsed = $('#panel').classList.contains('collapsed');
    if (collapsed && !terms.size) create(); else showPanel(collapsed);
  }
  function retheme() { for (const t of terms.values()) t.term.options.theme = theme(); }
  window.addEventListener('resize', () => fit());

  $('#btnNewTerm').onclick = () => create();
  $('#btnKillTerm').onclick = () => active && close(active);
  $('#btnTogglePanel').onclick = () => showPanel(false);
  return { setSize, create, runTask, close, fit, toggle, showPanel, retheme };
})();
