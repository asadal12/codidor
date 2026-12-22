'use strict';
/* Around the chat: waiting for usage, tasks in their own copy, commits and pull requests, updates of Codidor. */
const Work = (() => {
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const files = n => `${n} file${n === 1 ? '' : 's'}`;
  const button = (text, fn, attrs = {}) => el('button', { onclick: fn, ...attrs }, text);
  const small = (text, fn, cls = '', title = '') => button(text, fn, { class: `small ${cls}`, title: title || undefined });
  /** "at 14:30", "tomorrow at 09:00", "on Fri 26 Dec at 09:00" */
  function when(at) {
    const d = new Date(at), day = x => new Date(x).setHours(0, 0, 0, 0), days = Math.round((day(at) - day(Date.now())) / 864e5);
    return `${days <= 0 ? '' : days === 1 ? 'tomorrow ' : `on ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} `}at ${fmtTime(at)}`;
  }

  // ---------- the lines above the message box ----------
  let counts = new Map(), asked = 0;
  function chat(s, busy) {
    const box = $('#chatBar'); if (!box) return; box.innerHTML = ''; if (!s) return;
    if (s.resume && !busy) box.append(waitBar(s));
    if (s.task) { box.append(taskBar(s, busy)); if (!busy && !counts.has(s.id)) countTask(s.id); }
  }
  const again = () => chat(Chat.current(), Chat.isBusy());
  function waitBar(s) {
    const p = App.prov(s.resume.providerId), name = p ? p.name : 'the AI';
    const go = async () => { try { await C.ai.continueNow(s.id); } catch (e) { toast(clean(e)); } }, stop = async () => Chat.update(await C.ai.stopWaiting(s.id));
    return s.resume.missed
      ? el('div', { class: 'cbar wait', role: 'status' }, el('span', { html: icon('clock') }), el('div', { class: 'cb-text' }, `${name} should have usage again.`, el('small', {}, 'Codidor wasn\'t open at that time, so it waits for you.')), small('Continue', go, 'primary'), small('Not now', stop))
      : el('div', { class: 'cbar wait', role: 'status' }, el('span', { html: icon('clock') }), el('div', { class: 'cb-text' }, `Continues by itself with ${name} ${when(s.resume.at)}.`, el('small', {}, 'Your work is saved. Leave Codidor open.')), small('Try now', go), small('Don\'t continue', stop));
  }
  function taskBar(s, busy) {
    const c = counts.get(s.id), text = busy ? 'The AI is working here. Other chats can go on.' : !c ? 'Checking what changed…' : c.error ? c.error : c.files.length ? `${files(c.files.length)} changed. Your project is untouched until you add them.` : 'Nothing changed yet.';
    return el('div', { class: 'cbar task' }, el('span', { html: icon('split') }), el('div', { class: 'cb-text', title: c && c.files ? c.files.slice(0, 40).map(f => f.path).join('\n') : '' }, 'Own copy of the project', el('small', {}, text)),
      button('Add to project', () => addTask(s), { class: 'small primary', disabled: busy || !c || !c.files || !c.files.length }), el('button', { class: 'tbtn', title: 'Delete this copy', 'aria-label': 'Delete this copy', disabled: busy, onclick: () => dropTask(s), html: icon('trash') }));
  }
  async function countTask(id) {
    const n = ++asked, r = await C.tasks.state(id).catch(e => ({ error: clean(e) }));
    counts.set(id, r); if (n === asked || (Chat.current() || {}).id === id) again();
  }

  // ---------- tasks in their own copy ----------
  async function newTask() {
    if (!App.folder) return toast('Open a project folder first.');
    status('Making a copy of the project…'); const b = $('#btnNewTask'); b.disabled = true;
    try {
      const make = () => C.tasks.create(App.folder, $('#provider').value || undefined);
      let r = await make();
      if (r.kind === 'norepo' || r.kind === 'nocommit') { if (!(await begin('To work on several tasks at once, the project needs a Git history. That is how Codidor makes the copies and brings the changes back together.'))) return; r = await make(); }
      if (r.kind === 'missing') return noGit(); if (r.error) return toast(`Could not make the copy: ${r.error}`, 9000);
      await Chat.open(r.id); toggleChat(true); Chat.renderList(); if (!$('#mode').disabled && $('#mode').value === 'ask') { $('#mode').value = 'edit'; $('#mode').dataset.touched = '1'; Chat.renderChips(); }
    } catch (e) { toast(clean(e)); } finally { status(''); b.disabled = false; }
  }
  async function addTask(s) {
    const own = Editor.dirtyPaths().map(p => p.toLowerCase()), c = counts.get(s.id), open = c.files.filter(f => own.includes(App.join(s.task.root, f.path).toLowerCase()));
    if (open.length) return toast(`You are still editing ${open.map(f => App.base(f.path)).join(', ')}. Save or close it first.`);
    status('Adding the changes…');
    try {
      const r = await C.tasks.add(s.id); if (r.error) return toast(r.error, 9000);
      if (r.conflicts) {
        const go = await Changes.choose('You changed the same places', [el('p', {}, 'While the AI worked in its copy, these files also changed in your project, in the same places:'), el('ul', { class: 'ch-list' }, ...r.conflicts.slice(0, 12).map(f => el('li', {}, el('code', {}, f)))), el('p', { class: 'muted' }, 'Nothing was added yet. The AI can combine both versions in its copy. Then click "Add to project" again.')],
          [{ label: 'Cancel', value: null }, { label: 'Let the AI combine them', value: 'ai', cls: 'primary' }]);
        if (!go) return;
        const x = await C.tasks.sync(s.id); if (x.error) return toast(x.error, 9000);
        counts.delete(s.id); await Chat.open(s.id); if (!x.conflicts.length) return toast('The newest version of your project is in the copy now. Click "Add to project" again.');
        return Chat.ask(`The project changed while you worked, and I brought those changes into this copy. These files need both versions combined: ${x.conflicts.join(', ')}.\nBoth versions are marked with <<<<<<< task, ======= and >>>>>>> project. Keep what both sides wanted and remove the marks. A file without marks was deleted or can't be combined line by line: decide what fits the project and tell me.`);
      }
      counts.delete(s.id); Chat.update(r.session); toast(r.count ? `✓ ${files(r.count)} added to your project.` : 'There was nothing to add.'); changed();
    } catch (e) { toast(clean(e)); } finally { status(''); }
  }
  async function dropTask(s) {
    const c = counts.get(s.id), n = c && c.files ? c.files.length : 0;
    if (!confirm(n ? `Delete this copy? The changes in ${files(n)} are lost. The chat stays.` : 'Delete this copy? The chat stays.')) return;
    const r = await C.tasks.discard(s.id).catch(e => ({ error: clean(e) })); if (r.error) return toast(r.error); counts.delete(s.id); Chat.update(r.session);
  }

  // ---------- Git ----------
  let git = null, timer = 0, run = 0;
  /** Something in the project changed: look again, but not for every single file. */
  function changed() { clearTimeout(timer); timer = setTimeout(refresh, 900); const s = Chat.current(); if (s && s.task) { counts.delete(s.id); if (!Chat.isBusy()) countTask(s.id); } }
  async function refresh() {
    const folder = App.folder, n = ++run; if (!folder) { git = null; return bar(); }
    const r = await C.git.status(folder).catch(() => null); if (n !== run || folder !== App.folder) return; git = r && !r.error ? r : null; bar();
  }
  function bar() {
    const b = $('#gitBar'); b.innerHTML = ''; b.classList.toggle('hidden', !git || !git.repo); if (!git || !git.repo) return;
    const n = git.files.length + git.more, text = [n ? `${files(n)} changed` : git.ahead && git.remote ? `${git.ahead} not on ${git.host} yet` : 'Nothing to commit', git.branch && git.branch !== git.main ? git.branch : ''].filter(Boolean).join(' · ');
    b.append(el('span', { html: icon('commit') }), el('span', { class: 'gb-text', title: `Branch: ${git.branch || 'none'}` }, text), small(n ? 'Commit…' : git.ahead && git.remote ? 'Send…' : 'Open…', () => commit(), n ? 'primary' : ''));
  }
  const noGit = () => Changes.choose('Git is missing', [el('p', {}, 'Commits, pull requests and tasks in their own copy need Git. It is free. Install it, then start Codidor again.')], [{ label: 'Close', value: null }, { label: 'Download Git', value: 1, cls: 'primary' }]).then(v => { if (v) C.openExternal('https://git-scm.com/downloads'); });
  function askWho() {
    return new Promise(resolve => {
      const name = el('input', { class: 'full', 'aria-label': 'Name', placeholder: 'Name' }), mail = el('input', { class: 'full', 'aria-label': 'Email', type: 'email', placeholder: 'Email' }), done = v => { box.remove(); resolve(v); };
      const box = el('div', { class: 'modal ch-ask', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Who are you?' }, el('div', { class: 'sheet' }, el('div', { class: 'sheet-head' }, el('h2', {}, 'Who are you?')), el('div', { class: 'sheet-body' }, el('p', {}, 'Every commit shows who made it. Others can see this when you send it to GitHub. Saved for this project.'), name, mail),
        el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), button('Cancel', () => done(null)), button('Save', () => { if (name.value.trim() && /\S+@\S+/.test(mail.value)) done({ name: name.value.trim(), email: mail.value.trim() }); else toast('Fill in both fields.'); }, { class: 'primary' }))));
      document.body.append(box); name.focus();
    });
  }
  /** Start a Git history for this project. */
  async function begin(why) {
    const go = await Changes.choose('Start a history for this project?', [el('p', {}, why), el('p', { class: 'muted' }, 'Codidor saves the current files as the first version. It stays on this PC. Files that look like passwords or keys are left out.')], [{ label: 'Cancel', value: null }, { label: 'Start', value: 1, cls: 'primary' }]); if (!go) return false;
    let r = await C.git.begin(App.folder); if (r.need === 'who') { const who = await askWho(); if (!who) return false; r = await C.git.begin(App.folder, who); }
    if (r.kind === 'missing') { noGit(); return false; } if (r.error) { toast(r.error, 9000); return false; } refresh(); return true;
  }

  const WHERE = s => [['pc', 'Only on this PC', 'You can send it later.', 'Commit'], ['server', `Also send to ${s.host || 'GitHub'}`, `Goes straight into "${s.branch}".`, 'Commit and send'], ['pr', 'As a pull request', s.branch === s.main ? 'Goes to its own branch. Others can check it before it becomes part of the project.' : `Sends "${s.branch}" and opens the page for the pull request.`, 'Commit and open pull request']];
  let draft = null;
  async function commit(problem) {
    if (!App.folder) return toast('Open a project folder first.');
    await Editor.saveAll(); const folder = App.folder; status('Looking for changes…'); let s = await C.git.files(folder).catch(e => ({ error: clean(e) })); status('');
    if (s.error) return toast(s.error); if (!s.installed) return noGit();
    if (!s.repo) { if (!(await begin('Commits save versions of your project, so you can always go back. You can also send them to GitHub.'))) return; s = await C.git.files(folder); }
    git = s; bar();
    const cur = Chat.current(), title = cur && !cur.task && cur.title !== 'New chat' && String(cur.folder || '').toLowerCase() === folder.toLowerCase() ? cur.title : '';
    if (!draft || draft.folder !== folder) draft = { folder, text: title, off: new Set(), on: new Set() };
    let to = s.remote ? App.state.gitTo || 'pc' : 'pc'; const n = s.files.length, left = s.files.filter(f => f.kind === 'conflict');
    if (!n && s.remote) to = to === 'pr' || s.branch !== s.main ? 'pr' : 'server';
    const picked = f => draft.on.has(f.path) || (!f.warn && !draft.off.has(f.path)), chosen = () => s.files.filter(picked);
    openModal(sheet => {
      const err = el('div', { class: 'cm-err hidden', role: 'alert' }), num = el('b'), ok = el('button', { class: 'primary' }), list = el('div', { class: 'cm-files' }), msg = el('textarea', { class: 'cm-msg', rows: 2, maxlength: 1500, 'aria-label': 'What changed?', placeholder: 'What changed? For example: Add a discount for large orders', oninput: () => { draft.text = msg.value; paint(); } }, draft.text);
      const fail = (text, ...more) => { err.innerHTML = ''; err.append(el('span', {}, text), ...more.filter(Boolean)); err.classList.remove('hidden'); };
      const paint = () => {
        const c = chosen().length, x = WHERE(s).find(w => w[0] === to); num.textContent = `${c} of ${files(n)}`;
        ok.textContent = n ? x[3] : to === 'pr' ? 'Open pull request' : `Send to ${s.host || 'GitHub'}`; ok.disabled = n ? !c || !draft.text.trim() || left.length > 0 : to === 'pr' ? s.branch === s.main && !s.ahead : !s.ahead;
      };
      for (const f of s.files.slice(0, 500)) list.append(el('label', { title: f.path }, el('input', { type: 'checkbox', checked: picked(f), onchange: e => { (e.target.checked ? draft.on : draft.off).add(f.path); (e.target.checked ? draft.off : draft.on).delete(f.path); paint(); } }), Explorer.glyph(App.base(f.path)), el('span', { class: 'ch-name' }, App.base(f.path)), el('span', { class: 'ch-dir' }, f.path.slice(0, -App.base(f.path).length - 1)),
        f.warn ? el('span', { class: 'cm-warn' }, f.warn === 'big' ? 'very large' : 'may contain a password or key') : f.kind !== 'modified' ? el('span', { class: `ch-kind ${f.kind}`, style: 'margin-left:auto' }, { added: 'new', deleted: 'deleted', conflict: 'conflict' }[f.kind]) : null));
      if (s.files.length > 500) list.append(el('div', { class: 'muted small pad' }, `and ${s.files.length - 500 + s.more} more, included`));
      const ai = App.prov($('#provider').value), write = ai && button(`Let ${ai.name} write it`, async e => {
        const b = e.currentTarget, d = draft; b.disabled = ok.disabled = true; b.textContent = 'Writing…'; const m = $('#model').value, r = await C.git.message(folder, chosen().map(f => f.path), { providerId: ai.id, model: m.startsWith('__') ? '' : m }).catch(x => ({ error: clean(x) }));
        b.disabled = false; b.textContent = `Let ${ai.name} write it`; paint(); if (r.error) return fail(r.error); if (draft !== d) return; msg.value = d.text = r.text; msg.rows = Math.min(8, Math.max(2, r.text.split('\n').length)); paint();
      }, { class: 'linkbtn', title: 'Uses a little of your plan' });
      const get = () => button('Get the newest changes', async e => { e.currentTarget.disabled = true; const r = await C.git.pull(folder); if (r.error) return pullFailed(r, fail); commit(); }, { class: 'small' });
      const target = el('div', { class: 'cm-to', role: 'radiogroup', 'aria-label': 'Where to' }, ...WHERE(s).filter(w => n || w[0] !== 'pc').map(([v, t, d]) => { const off = v !== 'pc' && !s.remote; return el('label', { class: off ? 'off' : '' }, el('input', { type: 'radio', name: 'cmTo', checked: to === v, disabled: off, onchange: () => { to = v; App.state.gitTo = v; C.state.set({ gitTo: v }); paint(); } }), el('span', {}, el('b', {}, t), el('small', {}, d))); }));
      ok.onclick = async () => {
        const paths = n ? chosen().map(f => f.path).concat() : []; ok.disabled = true; ok.textContent = to === 'pc' ? 'Committing…' : 'Sending…'; err.classList.add('hidden');
        const call = who => C.git.save(folder, { message: draft.text, paths, to, who }).catch(e => ({ error: clean(e) }));
        let r = await call(); if (r.need === 'who') { const who = await askWho(); if (!who) return paint(); r = await call(who); }
        if (r.error) { if ((r.done || []).includes('commit')) { draft = null; return commit(r); } paint(); return show(r); }
        draft = null; git = r.status; bar(); closeModal();
        if (r.url) { C.openExternal(r.url); toast(`✓ Sent. The page for the pull request opens in your browser.`, 7000); } else toast(to === 'pc' ? `✓ Committed: ${files(r.count)} saved.` : `✓ Sent to ${s.host}.`);
      };
      const show = r => fail(`${(r.done || []).includes('commit') ? 'Your commit is saved on this PC, but it wasn\'t sent. ' : ''}${r.error}`, r.kind === 'behind' ? get() : null);
      sheet.append(el('div', { class: 'sheet-head' }, el('h2', {}, n ? 'Commit your changes' : 'Everything is committed'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close (Esc)', 'aria-label': 'Close', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body' }, err,
          s.branch !== s.main && s.branch ? el('div', { class: 'cm-head' }, el('span', { class: 'muted' }, `You are on the branch "${s.branch}".`), !n ? button(`Back to "${s.main}"`, async () => { const r = await C.git.home(folder); if (r.error) return fail(r.error); closeModal(); changed(); toast(`You are on "${s.main}" again.`); }, { class: 'small' }) : null) : null,
          left.length ? el('p', {}, `${files(left.length)} still have conflicts. Solve them first, or ask your AI to.`) : null,
          n ? el('div', { class: 'cm-head' }, num, el('div', { class: 'spacer' }), write || null) : null, n ? msg : null, n ? list : null,
          n || s.ahead || s.branch !== s.main ? target : el('p', { class: 'muted' }, 'There is nothing new to save or send.'),
          !s.remote ? el('div', { class: 'cm-head' }, el('span', { class: 'muted small' }, 'To send it, connect the project to GitHub.'), button('Connect…', async () => { const u = await askText('Address of your GitHub project, for example me/shop', '', 'Connect'); if (u) { const r = await C.git.connect(folder, u); if (r.error) toast(r.error); } commit(); }, { class: 'small' }), button('Make a new one', () => C.openExternal('https://github.com/new'), { class: 'small' })) : null),
        el('div', { class: 'sheet-foot' }, s.remote ? get() : null, el('div', { class: 'spacer' }), button('Close', closeModal), ok));
      paint(); if (problem && problem.error) show(problem); if (n) setTimeout(() => msg.focus(), 30);
    });
  }
  function pullFailed(r, say) {
    if (r.kind !== 'conflict') return say(r.error);
    say(`${r.error} Nothing was changed.`, button('Ask the AI to combine them', () => { closeModal(); toggleChat(true); $('#input').value = `Merge the newest changes from ${r.from} into this branch with Git and solve the conflicts. Keep what both sides wanted.`; $('#input').dispatchEvent(new Event('input')); $('#input').focus(); toast('Check the message and send it. It needs "Full access", because the AI runs Git.', 8000); }, { class: 'small' }));
  }
  async function pull() {
    if (!App.folder) return toast('Open a project folder first.'); status('Getting the newest changes…'); const r = await C.git.pull(App.folder).catch(e => ({ error: clean(e) })); status('');
    if (r.error) return r.kind === 'conflict' ? commit().then(() => pullFailed(r, t => toast(t, 9000))) : toast(r.error, 8000); git = r; bar(); toast('✓ You have the newest changes.');
  }

  // ---------- updates ----------
  let upd = { state: 'none' };
  const updateText = () => { const v = App.version ? `Version ${App.version}` : ''; return { checking: `${v} · Checking…`, latest: `${v} · You have the newest version.`, downloading: `${v} · Downloading ${upd.version}: ${upd.percent || 0}%`, ready: `${v} · ${upd.version} is ready to install.`, available: `${v} · ${upd.version} is available.`, error: `${v} · ${upd.error || 'The update failed.'}` }[upd.state] || v; };
  function updateButton() {
    if (upd.state === 'ready') return button('Restart and update', install, { class: 'primary' });
    if (upd.state === 'available') return button('Get it', getIt, { class: 'primary' });
    return button('Check for updates', () => C.update.check(), { disabled: /checking|downloading/.test(upd.state) });
  }
  const getIt = () => C.platform === 'win32' && !upd.url ? C.update.check() : C.openExternal(upd.url || upd.page);
  async function install() {
    const go = await Changes.choose(`Codidor ${upd.version} is ready`, [el('p', {}, 'Codidor closes, updates and opens again. That takes a few seconds. Chats, projects and settings stay.')], [{ label: 'Later', value: null }, { label: 'What\'s new', value: 'news' }, { label: 'Restart now', value: 'go', cls: 'primary' }]);
    if (go === 'news') return C.openExternal(upd.page); if (!go) return;
    if (Editor.hasDirty()) return toast('You still have unsaved files. Save or close them first.');
    try { await C.update.install(); } catch (e) { toast(clean(e)); }
  }
  function showUpdate(s) {
    upd = s || upd; const b = $('#tbUpdate'), on = upd.state === 'ready' || upd.state === 'available'; b.classList.toggle('hidden', !on); b.innerHTML = '';
    if (on) { b.append(el('span', { html: icon('arrowDown') }), el('span', {}, upd.state === 'ready' ? 'Update ready' : 'New version')); b.title = `Codidor ${upd.version}`; b.onclick = upd.state === 'ready' ? install : getIt; }
    Settings.updated();
  }

  function init() {
    C.fs.onChanged(changed); window.addEventListener('focus', changed); C.update.onState(showUpdate); C.update.get().then(showUpdate).catch(() => {});
    $('#suggest').after(el('p', { class: 'small', style: 'margin-top:14px' }, button('Or start it as a task in its own copy', newTask, { class: 'linkbtn' })));
  }
  $('#btnNewTask').onclick = newTask;
  return { init, chat, when, newTask, commit: () => commit(), pull, changed, folderChanged: () => { git = null; bar(); refresh(); }, updateText, updateButton };
})();
