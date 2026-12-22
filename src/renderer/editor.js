'use strict';
/* Code editor (Monaco) with tabs. */
const Editor = (() => {
  let monaco = null, ed = null;
  const tabs = []; // { path, model, saved, viewState, mtime }
  let active = null;
  const pending = [];

  function init(m) {
    monaco = m;
    monaco.editor.defineTheme('codidor-dark', { base: 'vs-dark', inherit: true, rules: [{ token: 'comment', foreground: '6E7591', fontStyle: 'italic' }], colors: {
      'editor.background': '#1B1E29', 'editor.lineHighlightBackground': '#222634', 'editorLineNumber.foreground': '#4A5068', 'editorLineNumber.activeForeground': '#B8BCCB',
      'editor.selectionBackground': '#3A4580', 'editorIndentGuide.background1': '#2A2F40', 'editorCursor.foreground': '#9AA7FF', 'editorWidget.background': '#282D3D',
      'editorGutter.background': '#1B1E29', 'minimap.background': '#1B1E29', 'scrollbarSlider.background': '#8A90A633', 'editorStickyScroll.background': '#1B1E29' } });
    monaco.editor.defineTheme('codidor-light', { base: 'vs', inherit: true, rules: [{ token: 'comment', foreground: '8A90A6', fontStyle: 'italic' }], colors: {
      'editor.background': '#F5F6F9', 'editor.lineHighlightBackground': '#ECEEF3', 'editorLineNumber.foreground': '#B0B5C6', 'editorLineNumber.activeForeground': '#3A3F52',
      'editor.selectionBackground': '#CDD4FF', 'editorCursor.foreground': '#4C5FE0', 'editorGutter.background': '#F5F6F9', 'minimap.background': '#F5F6F9', 'editorStickyScroll.background': '#F5F6F9' } });
    ed = monaco.editor.create($('#editorHost'), {
      automaticLayout: true, theme: document.body.classList.contains('dark') ? 'codidor-dark' : 'codidor-light',
      fontSize: 13.5, lineHeight: 21, fontFamily: '"JetBrains Mono Variable", "Cascadia Code", Consolas, monospace', fontLigatures: true, padding: { top: 10 },
      cursorSmoothCaretAnimation: 'on', cursorBlinking: 'smooth', roundedSelection: true, scrollBeyondLastLine: false,
      minimap: { enabled: true, renderCharacters: false }, smoothScrolling: true, tabSize: 2,
      renderWhitespace: 'selection', bracketPairColorization: { enabled: true }, stickyScroll: { enabled: true }, wordWrap: 'off'
    });
    ed.onDidChangeCursorPosition(e => { $('#stPos').textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`; });
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
    ed.addAction({ id: 'codidor.askAI', label: 'Ask AI about selection', contextMenuGroupId: 'navigation', contextMenuOrder: 0,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL], run: () => { toggleChat(true); Chat.focusWithSelection(); } });
    while (pending.length) pending.shift()();
    renderTabs();
  }
  const ready = fn => monaco ? fn() : pending.push(fn);
  const tabOf = p => tabs.find(t => t.path.toLowerCase() === String(p).toLowerCase());
  const dirty = t => t.model.getAlternativeVersionId() !== t.saved;

  function renderTabs() {
    const box = $('#tabs'); box.innerHTML = '';
    for (const t of tabs) {
      const n = el('div', { class: 'tab' + (t === active ? ' active' : '') + (dirty(t) ? ' dirty' : ''), title: t.path, onclick: () => activate(t), onauxclick: e => { if (e.button === 1) close(t); } },
        el('span', {}, App.base(t.path)), el('b', { title: dirty(t) ? 'Unsaved changes' : 'Close', onclick: e => { e.stopPropagation(); close(t); }, html: dirty(t) ? '●' : icon('x') }));
      box.append(n);
    }
    const has = tabs.length > 0;
    $('#welcome').classList.toggle('hidden', has);
    $('#editorHost').classList.toggle('hidden', !has);
    $('#tabs').classList.toggle('hidden', !has);
    if (active) { $('#stLang').textContent = active.model.getLanguageId(); } else { $('#stLang').textContent = ''; $('#stPos').textContent = ''; }
  }
  function activate(t) {
    if (active && active !== t) active.viewState = ed.saveViewState();
    active = t; ed.setModel(t.model);
    if (t.viewState) ed.restoreViewState(t.viewState);
    ed.focus(); renderTabs(); Explorer.render(); Chat.updateAttach();
  }
  function open(p, line, col, len) {
    ready(async () => {
      let t = tabOf(p);
      if (!t) {
        let r; try { r = await C.fs.read(p); } catch (e) { return toast(e.message); }
        if (r.binary) return toast(`${App.base(p)} is a binary file and can't be opened as text.`);
        if (r.tooBig) return toast(`${App.base(p)} is too large to open (${Math.round(r.size / 1048576)} MB).`);
        const uri = monaco.Uri.file(p);
        const model = monaco.editor.getModel(uri) || monaco.editor.createModel(r.content, undefined, uri);
        t = { path: p, model, saved: model.getAlternativeVersionId(), mtime: r.mtime };
        model.onDidChangeContent(() => renderTabs());
        tabs.push(t);
      }
      activate(t);
      App.state.recentFiles = [p, ...(App.state.recentFiles || []).filter(x => x !== p)].slice(0, 30); C.state.set({ recentFiles: App.state.recentFiles });
      if (line && col) { const r = { startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: col + (len || 0) }; ed.setSelection(r); ed.revealRangeInCenter(r); ed.focus(); }
      else if (line) { ed.revealLineInCenter(line); ed.setPosition({ lineNumber: line, column: 1 }); }
    });
  }
  async function save(t = active) {
    if (!t) return;
    try {
      t.mtime = await C.fs.write(t.path, t.model.getValue());
      t.saved = t.model.getAlternativeVersionId(); renderTabs(); status(`Saved ${App.base(t.path)}`);
    } catch (e) { toast('Save failed: ' + e.message); }
  }
  async function saveAll() { for (const t of tabs) if (dirty(t)) await save(t); }
  async function close(t = active) {
    if (!t) return true;
    if (dirty(t)) {
      const r = confirm(`Save changes to ${App.base(t.path)} before closing?\n\nOK = Save, Cancel = Discard`);
      if (r) await save(t);
    }
    const i = tabs.indexOf(t); tabs.splice(i, 1); t.model.dispose();
    if (active === t) { active = null; const n = tabs[Math.min(i, tabs.length - 1)]; if (n) activate(n); else { ed && ed.setModel(null); } }
    renderTabs(); Explorer.render(); Chat.updateAttach();
    return true;
  }
  async function closeAll() {
    const d = tabs.filter(dirty);
    if (d.length && !confirm(`You have ${d.length} unsaved file(s). Close them anyway? Unsaved changes will be lost.`)) return false;
    while (tabs.length) { const t = tabs.pop(); t.model.dispose(); }
    active = null; if (ed) ed.setModel(null); renderTabs();
    return true;
  }
  /** Files changed on disk (for example by an AI): reload tabs that have no unsaved edits. */
  async function externalChange(paths) {
    const set = new Set(paths.map(p => p.toLowerCase()));
    for (const t of tabs) {
      if (!set.has(t.path.toLowerCase())) continue;
      const st = await C.fs.stat(t.path);
      if (!st) continue;
      if (st.mtime === t.mtime) continue;
      if (dirty(t)) { status(`${App.base(t.path)} changed on disk (you have unsaved edits)`); continue; }
      const r = await C.fs.read(t.path);
      if (r.content === undefined || r.content === t.model.getValue()) { t.mtime = st.mtime; continue; }
      const vs = t === active ? ed.saveViewState() : t.viewState;
      t.model.pushEditOperations([], [{ range: t.model.getFullModelRange(), text: r.content }], () => null);
      t.saved = t.model.getAlternativeVersionId(); t.mtime = r.mtime;
      if (t === active && vs) ed.restoreViewState(vs);
      status(`Reloaded ${App.base(t.path)} (changed on disk)`);
    }
    renderTabs();
  }
  async function renamed(from, to) {
    const t = tabOf(from); if (!t) return;
    if (dirty(t)) await C.fs.write(to, t.model.getValue());
    t.saved = t.model.getAlternativeVersionId();
    await close(t); open(to);
  }
  function removed(p) { for (const t of [...tabs]) if (t.path.toLowerCase().startsWith(p.toLowerCase())) { t.saved = t.model.getAlternativeVersionId(); close(t); } }
  /** Close the tab of a file that no longer exists, without asking. */
  function closePath(p) { const t = tabOf(p); if (t) { t.saved = t.model.getAlternativeVersionId(); close(t); } }
  function selection() {
    if (!ed || !active) return '';
    const s = ed.getSelection(); return s && !s.isEmpty() ? active.model.getValueInRange(s) : '';
  }
  function insertAtCursor(text) {
    if (!ed || !active) return toast('Open a file first.');
    ed.executeEdits('codidor', [{ range: ed.getSelection(), text, forceMoveMarkers: true }]); ed.focus();
  }
  function setPrefs(p) { ready(() => ed.updateOptions({ fontSize: p.codeSize, lineHeight: Math.round(p.codeSize * 1.55), wordWrap: p.wrap ? 'on' : 'off', minimap: { enabled: p.minimap, renderCharacters: false } })); }
  function setTheme(dark) { if (monaco) monaco.editor.setTheme(dark ? 'codidor-dark' : 'codidor-light'); }
  async function newUntitled() {
    if (!App.folder) return toast('Open a folder first.');
    Explorer.newItem(false);
  }
  return {
    init, open, save, saveAll, close: () => close(), closeAll, externalChange, renamed, removed, selection, insertAtCursor, setTheme, setPrefs, newUntitled,
    activePath: () => active && active.path, isOpenActive: p => !!active && active.path.toLowerCase() === String(p).toLowerCase(),
    layout: () => { if (ed) ed.layout(); }, hasDirty: () => tabs.some(dirty), dirtyPaths: () => tabs.filter(dirty).map(t => t.path), closePath
  };
})();
