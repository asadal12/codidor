'use strict';
/* What an AI changed: the list under its answer, the comparison, undo and put back. */
const Changes = (() => {
  const SHOW = 6;
  const opened = new Set(); // lists the user expanded
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const files = n => `${n} file${n === 1 ? '' : 's'}`;
  const KIND = { added: 'new', deleted: 'deleted', modified: '' };
  const counts = f => f.big ? el('span', { class: 'muted' }, 'too large') : f.bin ? el('span', { class: 'muted' }, 'binary') : el('span', { class: 'ch-num' }, f.add ? el('span', { class: 'ch-add' }, `+${f.add}`) : null, f.del ? el('span', { class: 'ch-del' }, `−${f.del}`) : null);
  const total = list => ({ add: list.reduce((n, f) => n + (f.add || 0), 0), del: list.reduce((n, f) => n + (f.del || 0), 0) });
  const nameOf = p => App.base(p), dirOf = p => p.slice(0, Math.max(0, p.length - nameOf(p).length - 1));

  /** A question with more than two answers. Closes with null on Escape or a click outside. */
  function choose(title, body, buttons) {
    return new Promise(resolve => {
      const before = document.activeElement;
      const done = v => { document.removeEventListener('keydown', key, true); box.remove(); if (before && before.focus) before.focus(); resolve(v); };
      const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
      const box = el('div', { class: 'modal ch-ask', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onmousedown: e => { if (e.target === box) done(null); } },
        el('div', { class: 'sheet' }, el('div', { class: 'sheet-head' }, el('h2', {}, title)), el('div', { class: 'sheet-body' }, ...body),
          el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), ...buttons.map(b => el('button', { class: b.cls || '', onclick: () => done(b.value) }, b.label)))));
      document.body.append(box); document.addEventListener('keydown', key, true);
      box.querySelector('.sheet-foot button').focus();
    });
  }

  /** Undo or put back. onDone gets the updated chat. */
  async function run(chat, set, { paths, redo }, onDone) {
    const list = set.files.filter(f => !f.big && !!f.undone === !!redo && (!paths || paths.includes(f.path)));
    if (!list.length) return;
    const unsaved = Editor.dirtyPaths().map(p => p.toLowerCase());
    const open = list.filter(f => unsaved.includes(App.join(chat.folder, f.path).toLowerCase()));
    if (open.length) return toast(`Could not ${redo ? 'put back' : 'undo'}: you are still editing ${open.map(f => nameOf(f.path)).join(', ')}. Save or close ${open.length === 1 ? 'it' : 'them'} first.`);
    try {
      let r = await C.changes.undo(chat.id, set.id, { paths, redo });
      if (r.conflicts.length) {
        const others = list.length - r.conflicts.length;
        const answer = await choose(redo ? 'Some files are different now' : 'Some files were changed again', [
          el('p', {}, redo ? 'These files were changed after you undid them. Putting the AI\'s version back replaces those changes:' : 'You, another AI or another program also changed these files. Undoing replaces those changes too:'),
          el('ul', { class: 'ch-list' }, ...r.conflicts.slice(0, 12).map(c => el('li', {}, el('code', {}, c.path), c.why === 'user' ? el('span', { class: 'muted' }, ' (you saved it while the AI was working)') : null)), r.conflicts.length > 12 ? el('li', { class: 'muted' }, `and ${r.conflicts.length - 12} more`) : null),
          el('p', { class: 'muted' }, 'What gets replaced is kept, so you can reverse this.')
        ], [{ label: 'Cancel', value: null }, ...(others > 0 ? [{ label: `Only the other ${files(others)}`, value: 'skip', cls: 'primary' }] : []), { label: redo ? 'Put back anyway' : 'Undo anyway', value: 'force', cls: 'danger' }]);
        if (!answer) return;
        r = await C.changes.undo(chat.id, set.id, { paths, redo, onConflict: answer });
      }
      for (const p of r.done) { const full = App.join(chat.folder, p); if (!(await C.fs.stat(full))) Editor.closePath(full); }
      if (r.failed.length) toast(`Could not ${redo ? 'put back' : 'undo'} ${files(r.failed.length)}: ${r.failed[0].path}: ${r.failed[0].error}`, 9000);
      else if (r.done.length) toast(redo ? `✓ ${files(r.done.length)} put back.` : `✓ ${files(r.done.length)} undone. The next AI will know. Click "Put back" to reverse it.`);
      onDone(r.session);
    } catch (e) { toast(clean(e)); }
  }

  /** The list under an answer. */
  function card(chat, m, onDone) {
    const set = m.changes, can = set.files.filter(f => !f.big), undone = can.filter(f => f.undone).length, t = total(set.files);
    const all = opened.has(set.id) || set.files.length <= SHOW + 1;
    const row = f => el('div', { class: 'ch-row' + (f.undone ? ' undone' : '') },
      el('button', { class: 'ch-file', title: `${f.path}\nClick to see what changed`, onclick: () => review(chat, m, f.path, onDone) },
        Explorer.glyph(nameOf(f.path)), el('span', { class: 'ch-name' }, nameOf(f.path)), el('span', { class: 'ch-dir' }, dirOf(f.path)), f.undone ? el('span', { class: 'ch-kind' }, 'undone') : KIND[f.kind] ? el('span', { class: `ch-kind ${f.kind}` }, KIND[f.kind]) : null, counts(f)),
      f.big ? null : el('button', { class: 'tbtn ch-one', title: f.undone ? `Put ${nameOf(f.path)} back` : `Undo ${nameOf(f.path)}`, 'aria-label': f.undone ? `Put ${f.path} back` : `Undo ${f.path}`, html: icon(f.undone ? 'refresh' : 'undo'), onclick: () => run(chat, set, { paths: [f.path], redo: !!f.undone }, onDone) }));
    return el('div', { class: 'changes' },
      el('div', { class: 'ch-top' }, el('b', {}, `${files(set.files.length)} changed`), el('span', { class: 'ch-num' }, t.add ? el('span', { class: 'ch-add' }, `+${t.add}`) : null, t.del ? el('span', { class: 'ch-del' }, `−${t.del}`) : null), el('div', { class: 'spacer' }),
        el('button', { class: 'small', onclick: () => review(chat, m, null, onDone) }, 'Review'),
        undone < can.length ? el('button', { class: 'small', title: 'Set these files back to how they were before this answer', onclick: () => run(chat, set, { redo: false }, onDone) }, undone ? 'Undo the rest' : can.length > 1 ? 'Undo all' : 'Undo') : null,
        undone ? el('button', { class: 'small', title: 'Use the AI\'s version again', onclick: () => run(chat, set, { redo: true }, onDone) }, 'Put back') : null),
      ...set.files.slice(0, all ? 500 : SHOW).map(row),
      all ? (set.files.length > 500 ? el('div', { class: 'muted small' }, `and ${set.files.length - 500} more`) : null) : el('button', { class: 'linkbtn ch-more', onclick: e => { opened.add(set.id); e.target.closest('.changes').replaceWith(card(chat, m, onDone)); } }, `Show ${set.files.length - SHOW} more`),
      set.shared ? el('div', { class: 'muted small' }, 'Another chat worked in this folder at the same time, so some of these changes can be from there.') : null);
  }

  // ---------- comparison ----------
  let view = null; // { editor, models }
  function dispose() { if (!view) return; const v = view; view = null; document.removeEventListener('keydown', v.key, true); if (v.editor) v.editor.dispose(); v.models.forEach(m => m.dispose()); $('#sheet').classList.remove('ch-review'); }
  // The window can also be closed by a click outside, or replaced by another one.
  new MutationObserver(() => { if (view && !view.host.isConnected) dispose(); }).observe($('#sheet'), { childList: true });

  function review(chat, m, first, onDone) {
    let msg = m, path = first || msg.changes.files[0].path, token = 0;
    const host = el('div', { class: 'ch-diff' }), list = el('div', { class: 'ch-side', role: 'listbox', 'aria-label': 'Changed files' }), foot = el('div', { class: 'sheet-foot' }), info = el('div', { class: 'ch-info muted small' });
    dispose();
    openModal(s => s.append(el('div', { class: 'sheet-head' }, el('h2', {}, `What ${msg.providerName || 'the AI'} changed`), el('div', { class: 'spacer' }),
      el('label', { class: 'row small', style: 'margin:0' }, el('input', { type: 'checkbox', checked: App.state.diffSplit !== false, onchange: e => { App.state.diffSplit = e.target.checked; C.state.set({ diffSplit: e.target.checked }); if (view && view.editor) view.editor.updateOptions({ renderSideBySide: e.target.checked }); } }), 'Side by side'),
      el('button', { class: 'tbtn', title: 'Close (Esc)', 'aria-label': 'Close', html: icon('x'), onclick: () => closeModal() })),
    el('div', { class: 'ch-body' }, list, el('div', { class: 'ch-main' }, info, host)), foot), { wide: true });
    $('#sheet').classList.add('ch-review');
    const step = d => { const l = msg.changes.files, i = l.findIndex(f => f.path === path) + d; if (l[i]) show(l[i].path); };
    const key = e => {
      if (document.querySelector('.ch-ask')) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeModal(); }
      else if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); e.stopPropagation(); step(e.key === 'ArrowDown' ? 1 : -1); }
    };
    view = { host, editor: null, models: [], key }; document.addEventListener('keydown', key, true);
    const mine = view;

    const updated = s => { onDone(s); const n = s.messages.find(x => x.changes && x.changes.id === msg.changes.id); if (n && view === mine) { msg = n; chat = s; paint(); } };
    function paint() {
      const set = msg.changes, f = set.files.find(x => x.path === path), left = set.files.filter(x => !x.big && !x.undone).length;
      list.innerHTML = ''; list.append(...set.files.slice(0, 500).map(x => el('button', { class: 'ch-item' + (x.path === path ? ' on' : '') + (x.undone ? ' undone' : ''), role: 'option', 'aria-selected': String(x.path === path), title: x.path, onclick: () => show(x.path) },
        Explorer.glyph(nameOf(x.path)), el('span', { class: 'ch-it' }, el('span', { class: 'ch-name' }, nameOf(x.path)), el('span', { class: 'ch-dir' }, dirOf(x.path))), counts(x))));
      foot.innerHTML = ''; foot.append(...[
        el('button', { disabled: f.undone ? f.replaced === null || f.before === null : f.kind === 'deleted', onclick: () => { closeModal(); Editor.open(App.join(chat.folder, f.path)); } }, 'Open file'), el('div', { class: 'spacer' }),
        f.big ? null : el('button', { onclick: () => run(chat, set, { paths: [f.path], redo: !!f.undone }, updated) }, f.undone ? 'Put this file back' : 'Undo this file'),
        left > 1 ? el('button', { onclick: () => run(chat, set, { redo: false }, updated) }, `Undo all (${left})`) : null,
        el('button', { class: 'primary', onclick: () => closeModal() }, 'Done')].filter(Boolean));
      info.innerHTML = ''; info.append(el('code', {}, f.path), f.undone ? ' · You undid this change. Below is what the AI had changed.' : f.kind === 'added' ? ' · New file' : f.kind === 'deleted' ? ' · Deleted' : '');
    }
    async function show(p) {
      path = p; paint(); const t = ++token; list.querySelector('.on').scrollIntoView({ block: 'nearest' });
      const say = text => { if (mine.editor) { mine.editor.dispose(); mine.editor = null; mine.models.forEach(x => x.dispose()); mine.models = []; } host.innerHTML = ''; host.append(el('p', { class: 'muted pad' }, text)); };
      let v; try { v = await C.changes.file(chat.id, msg.changes.id, p); } catch (e) { if (view === mine && t === token) say(`The saved versions can't be read: ${clean(e)}`); return; }
      if (view !== mine || t !== token) return;
      if (v.big) return say('This file is too large to compare or undo.');
      if (v.bin) return say('This is not a text file, so there is nothing to compare. You can still undo the change.');
      if (!window.monaco) return say('The editor is still loading. Close this window and try again in a moment.');
      if (v.beforeText.replace(/\r\n/g, '\n') === v.afterText.replace(/\r\n/g, '\n')) return say(v.kind === 'modified' ? 'Only the line endings changed.' : 'This file is empty.');
      const model = (side, text) => monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: 'codidor-change', authority: `${side}-${Date.now()}`, path: '/' + p }));
      const old = mine.models; mine.models = [model('before', v.beforeText), model('after', v.afterText)];
      if (!mine.editor) { host.innerHTML = ''; mine.editor = monaco.editor.createDiffEditor(host, { readOnly: true, originalEditable: false, automaticLayout: true, renderSideBySide: App.state.diffSplit !== false, useInlineViewWhenSpaceIsLimited: true, minimap: { enabled: false }, fontSize: 13, lineHeight: 20, fontFamily: '"JetBrains Mono Variable", "Cascadia Code", Consolas, monospace', scrollBeyondLastLine: false, hideUnchangedRegions: { enabled: true }, renderOverviewRuler: false }); }
      mine.editor.setModel({ original: mine.models[0], modified: mine.models[1] }); old.forEach(x => x.dispose());
    }
    show(path);
  }
  return { card, review, choose };
})();
