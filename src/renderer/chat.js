'use strict';
/* AI chat panel: one shared conversation, any AI, any model, agents and subagent teams. */
const Chat = (() => {
  let session = null, busy = false, live = null, liveText = '', raf = 0, teamBox = null;
  const team = new Set();
  let applyingAgent = false;
  App.models = {}; App.agents = [];
  const colorOf = id => (App.prov(id) || {}).color || '#888';
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // Several chats can work at the same time. What happens in each is kept, so it can be shown when the chat is opened.
  const runs = new Map(), starting = new Map(), steers = new Map(), lastArgs = new Map(), unread = new Set();
  const isOpen = id => !!session && session.id === id;
  function record(id, ev) {
    if (ev.type === 'done') { runs.delete(id); return; }
    if (ev.type === 'session' && !runs.has(id)) runs.set(id, []);
    const log = runs.get(id), last = log && log.at(-1); if (!log) return;
    if (last && ev.type === 'delta' && last.type === 'delta') { last.text += ev.text; last.t = ev.t; }
    else if (last && last.type === ev.type && /^(table|quota)$/.test(ev.type)) log[log.length - 1] = { ...ev };
    else log.push({ ...ev });
  }
  C.ai.onEvent(({ sessionId, ev }) => {
    ev.t = Date.now(); record(sessionId, ev); const open = isOpen(sessionId);
    if (open && ev.type === 'session' && !busy) setBusy(true); // started by itself or from the phone
    if (open) handle(ev);
    if (ev.type === 'done') {
      if (open && !starting.has(sessionId)) setBusy(false);
      if (!open) { App.cooldowns = ev.cooldowns || {}; unread.add(sessionId); if (!steers.has(sessionId)) toast(`${ev.error ? 'No AI could answer in' : '✓ Finished:'} "${ev.session.title}"`); }
      afterStop(sessionId, ev.session); Work.changed();
    }
    if (/^(session|done|waiting)$/.test(ev.type) && App.view === 'chats' && !$('#chatSearch').value.trim()) renderList();
  });
  /** The user corrected the AI while it worked: it has stopped now, so send that message. */
  function afterStop(id, s) {
    if (!steers.has(id)) return; const t = steers.get(id); steers.delete(id); status('');
    if (isOpen(id)) { const input = $('#input'), keep = input.value; sendText(t); if (keep.trim()) { input.value = keep; autosize(); } return; }
    const files = attachmentDrafts.get(id) || [], asked = [...s.messages].reverse().find(m => m.role === 'user'); attachmentDrafts.delete(id);
    C.ai.send({ mode: (asked && asked.mode) || 'ask', providerId: s.providerId, ...lastArgs.get(id), sessionId: id, content: t, retry: false, attachmentIds: files.map(a => a.id) }).catch(e => toast(clean(e)));
  }
  function resetLive() { live = null; liveText = ''; teamBox = null; tableNode = null; run = null; clearInterval(runTimer); runTimer = 0; paintBar(); }

  const attachmentDrafts = new Map();
  let attaching = false;
  const pendingFiles = () => session ? attachmentDrafts.get(session.id) || [] : [];
  async function attachmentChat() {
    if (!session) { session = await C.chats.create(App.folder || null, $('#provider').value || undefined); render(); }
    return session.id;
  }
  function attachmentNodes(files, remove) {
    return el('div', { class: 'attachment-list' }, ...files.map(a => el('div', { class: 'attachment-card', title: a.name },
      a.kind === 'image' ? el('img', { src: a.url, alt: a.name, loading: 'lazy' }) : el('span', { class: 'file-symbol' }, a.kind === 'pdf' ? 'PDF' : 'FILE'),
      el('button', { class: 'attachment-name', title: 'Show saved file', onclick: () => C.attachments.open(session.id, a.id) }, a.name, el('small', {}, a.size >= 1048576 ? (a.size / 1048576).toFixed(1) + ' MB' : Math.ceil(a.size / 1024) + ' KB')),
      remove ? el('button', { class: 'tbtn', 'aria-label': `Remove ${a.name}`, onclick: () => remove(a.id) }, '×') : null)));
  }
  function renderAttachmentTray() {
    const tray = $('#attachmentTray'); tray.innerHTML = '';
    tray.append(attachmentNodes(pendingFiles(), id => { attachmentDrafts.set(session.id, pendingFiles().filter(a => a.id !== id)); renderAttachmentTray(); syncSendBtn(); }));
    $('#btnPlus').classList.toggle('busy', attaching);
  }
  async function attachFiles(files) {
    if (attaching) return;
    attaching = true;
    try {
      const sid = await attachmentChat(); renderAttachmentTray();
      const old = attachmentDrafts.get(sid) || [];
      if (files && (files.length + old.length > 10 || [...files].some(f => f.size > 20 * 1048576))) throw new Error('Attach up to 10 files, each 20 MB or smaller.');
      const added = files ? await C.attachments.add(sid, await Promise.all([...files].map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))) : await C.attachments.pick(sid);
      if (old.length + added.length > 10 || [...old, ...added].reduce((n, a) => n + a.size, 0) > 50 * 1048576) throw new Error('Attach up to 10 files, totaling 50 MB or less.');
      attachmentDrafts.set(sid, [...old, ...added]);
    } catch (e) { toast(clean(e)); }
    finally { attaching = false; renderAttachmentTray(); syncSendBtn(); }
  }
  const compose = $('.compose-card');
  compose.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); compose.classList.add('file-drop'); } });
  compose.addEventListener('dragleave', e => { if (!compose.contains(e.relatedTarget)) compose.classList.remove('file-drop'); });
  compose.addEventListener('drop', e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); compose.classList.remove('file-drop'); attachFiles(e.dataTransfer.files); });
  $('#input').addEventListener('paste', e => {
    const images = [...e.clipboardData.items].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (images.length) { e.preventDefault(); attachFiles(images); }
  });
  $('#handoffContext').onchange = async e => {
    if (session) { session.contextMode = e.target.value; await C.chats.patch(session.id, { contextMode: e.target.value }); }
    updateMeter();
  };
  $('#btnHandoff').onclick = async () => {
    if (!busy || !session) return;
    const b = $('#btnHandoff'); b.disabled = true;
    try {
      await C.ai.handoff(session.id, { providerId: $('#provider').value, model: $('#model').value.startsWith('__') ? '' : $('#model').value, effort: $('#effort').value, contextMode: $('#handoffContext').value });
      status('Saving the work and switching…');
    } catch (e) { toast(clean(e)); }
    finally { b.disabled = false; }
  };

  // ---------- live events ----------
  function handle(ev) {
    const box = $('#messages');
    track(ev);
    if (ev.type === 'session') { session = ev.session; render(); }
    else if (ev.type === 'waiting') { session.resume = ev.resume; Work.chat(session, busy); }
    else if (ev.type === 'handoff') { tableNode = null; session.handoff = ev.checkpoint; const l = live && live.node; render(); if (l) { box.append(l); box.scrollTop = box.scrollHeight; } }
    else if (ev.type === 'table') {
      if (live) live.node.classList.add('hidden');
      const n = tableLive(ev.table); if (tableNode) tableNode.replaceWith(n); else box.append(n); tableNode = n; box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'quota') {
      const windows = ev.windows.filter(w => typeof w.usedPercent === 'number');
      const most = windows.sort((a, b) => b.usedPercent - a.usedPercent)[0];
      if (run) { run.quota = most ? `${Math.round(Math.max(0, 100 - most.usedPercent))}% of the plan left` : ''; paintBar(); }
    }
    else if (ev.type === 'team') {
      teamBox = el('div', { class: 'teamrun' }, el('div', { class: 'tr-head' }, `${ev.members.length} agent${ev.members.length > 1 ? 's are' : ' is'} working…`));
      teamBox.dataset.rounds = ev.rounds || 1;
      for (const m of ev.members) teamBox.append(el('div', { class: 'tr-item', 'data-key': m.key }, el('i', { style: `background:${m.color || '#888'}` }), el('b', {}, m.name), el('span', { class: 'st' }, 'waiting…')));
      box.append(teamBox); box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'sub' && teamBox) {
      const it = teamBox.querySelector(`[data-key="${CSS.escape(ev.key)}"] .st`); if (!it) return;
      if (ev.state === 'working') { it.textContent = ev.round > 1 ? `${ev.provider} is reading the notes…` : `${ev.provider} is working…`; it.className = 'st'; }
      if (ev.state === 'quiet') { it.textContent = 'nothing to add'; it.className = 'st ok'; }
      if (ev.state === 'switch') it.textContent = ev.text;
      if (ev.state === 'done') { it.textContent = ev.round > 1 ? `✓ replied (${ev.provider})` : `✓ done (${ev.provider})`; it.className = 'st ok'; }
      if (ev.state === 'error') { it.textContent = '✗ ' + ev.text.slice(0, 120); it.className = 'st bad'; }
    }
    else if (ev.type === 'round' && teamBox && ev.round > 1) { teamBox.querySelector('.tr-head').textContent = `Round ${ev.round} of ${ev.of}: the agents are reading each other's notes…`; }
    else if (ev.type === 'context' && live) { live.ctx = ev; live.node.classList.remove('hidden'); }
    else if (ev.type === 'leadStart' && teamBox) { teamBox.querySelector('.tr-head').textContent = 'The agents are finished. The lead is combining their work…'; }
    else if (ev.type === 'start') {
      if (live) live.node.remove();
      liveText = ''; if (run) run.quota = ''; running = { pid: ev.providerId, model: running && running.pid === ev.providerId ? running.model : '' }; syncHandoff();
      const body = el('div', { class: 'body' }, el('span', { class: 'typing' }, el('b'), el('b'), el('b')));
      const who = el('div', { class: 'who' }, el('span', { style: `color:${ev.color}` }, ev.name), el('span', { class: 'mdl' }), el('span', { class: 'time' }, 'working…'));
      const acts = el('div', { class: 'activity live' });
      live = { node: el('div', { class: 'msg assistant', style: `--rail:${ev.color}` }, who, acts, body), body, who, acts, n: 0 };
      box.append(live.node); box.scrollTop = box.scrollHeight;
      $('#stAI').textContent = `✦ ${ev.name} is working…`;
    }
    else if (ev.type === 'model' && live) { live.who.querySelector('.mdl').textContent = [modelName(running ? running.pid : $('#provider').value, ev.model), ev.effort && `effort ${ev.effort}`].filter(Boolean).join(' · '); }
    else if (ev.type === 'activity' && live) {
      live.n++; live.acts.append(actLine(ev));
      while (live.acts.children.length > 8) live.acts.firstChild.remove();
      live.who.querySelector('.time').textContent = `working… ${live.n} step${live.n > 1 ? 's' : ''}`;
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 200; if (near) box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'info') { box.insertBefore(el('div', { class: 'notice' }, el('span', {}, ev.text)), live && live.node.parentNode === box ? live.node : null); }
    else if (ev.type === 'delta' && live) {
      liveText += ev.text; live.who.querySelector('.time').textContent = 'writing…';
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!live) return; live.body.innerHTML = md(Memory.hide(liveText)); const near = box.scrollHeight - box.scrollTop - box.clientHeight < 200; if (near) box.scrollTop = box.scrollHeight; });
    }
    else if (ev.type === 'reset') liveText = '';
    else if (ev.type === 'switch') { box.insertBefore(msgNode({ role: 'notice', content: ev.text, kind: ev.kind, pid: ev.pid }), live ? live.node : null); if (live) { live.node.remove(); live = null; } }
    else if (ev.type === 'done') {
      live = null; teamBox = null; tableNode = null; session = ev.session; App.cooldowns = ev.cooldowns || {};
      renderProviders(); render(); renderList(); updateStatusAI();
      if (ev.error && !session.resume) toast('No AI could answer. The reason is in the chat.');
    }
  }

  // ---------- slash commands: type / in the chat box ----------
  const BUILTIN = [
    { name: 'new', description: 'Start a new chat', run: () => newChat() },
    { name: 'task', description: 'Start a task in its own copy, next to your other chats', run: () => Work.newTask() },
    { name: 'commit', description: 'Commit your changes, send them to GitHub or open a pull request', run: () => Work.commit() },
    { name: 'compact', description: 'Summarize older messages to save tokens', run: () => $('#btnCompact').click() },
    { name: 'find', description: 'Find in this chat', run: () => Find.open() },
    { name: 'changes', description: 'See or undo what the AI changed last', run: () => reviewLast() },
    { name: 'search', description: 'Search in the project files', run: () => Search.show() },
    { name: 'plugins', description: 'Install and manage plugins', run: () => Plugins.show('plugins') },
    { name: 'mcp', description: 'Connectors (MCP servers) for every AI', run: () => Plugins.show('mcp') },
    { name: 'agents', description: 'Open the agents', run: () => { document.body.classList.remove('side-hidden'); setView('agents'); } },
    { name: 'usage', description: 'How much of each plan is used', run: () => { document.body.classList.remove('side-hidden'); setView('usage'); } }
  ];
  let cmds = [], slashSel = 0, slashItems = [];
  async function reloadCommands() { try { cmds = await C.plugins.commands(App.folder || null); } catch (_) { cmds = []; } }
  const SRC = { plugin: 'plugin', skill: 'skill', user: 'your command', project: 'this project' };
  function hideSlash() { $('#slashMenu').classList.add('hidden'); slashItems = []; }
  function showSlash() {
    const v = $('#input').value;
    const m = v.match(/^\/([\w.:-]*)$/);
    if (!m) return hideSlash();
    const q = m[1].toLowerCase();
    const all = [...BUILTIN.map(b => ({ name: b.name, description: b.description, source: 'built-in', builtin: true })), ...cmds];
    slashItems = all.filter(c => !q || c.name.toLowerCase().includes(q) || (c.alias || '').toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q))
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) || (b.alias || '').toLowerCase().startsWith(q)) - (a.name.toLowerCase().startsWith(q) || (a.alias || '').toLowerCase().startsWith(q))).slice(0, 40);
    const box = $('#slashMenu'); box.innerHTML = '';
    if (!slashItems.length) { box.append(el('div', { class: 'sm-empty muted small' }, cmds.length ? 'No command matches.' : 'No commands yet. Install plugins in Plugins, or add .md files to .claude/commands.')); box.classList.remove('hidden'); return; }
    slashSel = Math.min(slashSel, slashItems.length - 1);
    slashItems.forEach((c, i) => box.append(el('div', { class: 'sm-item' + (i === slashSel ? ' on' : ''), role: 'option', 'aria-selected': String(i === slashSel), onmousedown: e => { e.preventDefault(); slashSel = i; acceptSlash(); } },
      el('span', { class: 'sm-cmd' }, el('code', {}, '/' + (c.alias || c.name)), c.argumentHint ? el('span', { class: 'muted small' }, ' ' + c.argumentHint) : null),
      el('span', { class: 'sm-desc muted small' }, c.description || ''), el('span', { class: 'sm-src' }, c.plugin || SRC[c.source] || c.source))));
    box.classList.remove('hidden');
    const on = box.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function acceptSlash() {
    const c = slashItems[slashSel]; if (!c) return;
    hideSlash();
    if (c.builtin) { $('#input').value = ''; autosize(); BUILTIN.find(b => b.name === c.name).run(); return; }
    $('#input').value = '/' + (c.alias || c.name) + ' '; autosize(); $('#input').focus();
    if (!c.argumentHint) status(`Press ${sendKey()} to send /${c.alias || c.name}, or add details after it.`);
  }
  $('#input').addEventListener('keydown', e => {
    if ($('#slashMenu').classList.contains('hidden') || !slashItems.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); slashSel = (slashSel + (e.key === 'ArrowDown' ? 1 : -1) + slashItems.length) % slashItems.length; showSlash(); }
    else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); acceptSlash(); }
    else if (e.key === 'Escape') { e.stopImmediatePropagation(); hideSlash(); }
  }, { capture: true });
  $('#input').addEventListener('input', () => { slashSel = 0; showSlash(); });
  $('#input').addEventListener('blur', () => setTimeout(hideSlash, 120));

  // ---------- find inside the open chat (Ctrl+F) ----------
  const Find = (() => {
    let ranges = [], cur = -1;
    const supported = typeof Highlight !== 'undefined' && CSS.highlights;
    function collect(text) {
      ranges = []; cur = -1;
      if (!text) return;
      const low = text.toLowerCase();
      const walker = document.createTreeWalker($('#messages'), NodeFilter.SHOW_TEXT, { acceptNode: n => {
        const p = n.parentElement;
        if (!p || p.closest('#chatEmpty')) return NodeFilter.FILTER_REJECT;
        const d = p.closest('details'); if (d && !d.open && !p.closest('summary')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      } });
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const v = n.nodeValue.toLowerCase(); let i = v.indexOf(low);
        while (i >= 0) { const r = new Range(); r.setStart(n, i); r.setEnd(n, i + text.length); ranges.push(r); i = v.indexOf(low, i + text.length); }
      }
    }
    function paint() {
      if (!supported) return;
      CSS.highlights.set('chat-find', new Highlight(...ranges));
      if (cur >= 0 && ranges[cur]) CSS.highlights.set('chat-find-now', new Highlight(ranges[cur])); else CSS.highlights.delete('chat-find-now');
      $('#cfCount').textContent = $('#cfQ').value ? (ranges.length ? `${cur + 1} of ${ranges.length}` : 'No results') : '';
    }
    function go(step) {
      if (!ranges.length) return paint();
      cur = (cur + step + ranges.length) % ranges.length; paint();
      const r = ranges[cur], box = $('#messages'), rb = r.getBoundingClientRect(), bb = box.getBoundingClientRect();
      if (rb.top < bb.top + 40 || rb.bottom > bb.bottom - 40) box.scrollTop += rb.top - bb.top - bb.height / 2;
    }
    /** Search again, e.g. after new messages arrived. Keeps the position near where it was. */
    function refresh() { if ($('#chatFind').classList.contains('hidden')) return; const keep = cur; collect($('#cfQ').value); cur = Math.min(keep, ranges.length - 1); paint(); }
    function open(text, near) {
      toggleChat(true);
      $('#chatFind').classList.remove('hidden');
      const q = $('#cfQ');
      if (text !== undefined) q.value = text.split(/\s+/)[0] || text;
      collect(q.value);
      if (near) { const i = ranges.findIndex(r => near.contains(r.startContainer)); cur = i >= 0 ? i - 1 : -1; }
      go(1); q.focus(); q.select();
    }
    function close() { $('#chatFind').classList.add('hidden'); ranges = []; cur = -1; if (supported) { CSS.highlights.delete('chat-find'); CSS.highlights.delete('chat-find-now'); } $('#cfCount').textContent = ''; }
    $('#cfQ').addEventListener('input', () => { collect($('#cfQ').value); go(1); });
    $('#cfQ').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } if (e.key === 'Escape') { e.stopPropagation(); close(); $('#input').focus(); } });
    $('#cfNext').onclick = () => go(1); $('#cfPrev').onclick = () => go(-1); $('#cfClose').onclick = close;
    $('#btnChatFind').onclick = () => $('#chatFind').classList.contains('hidden') ? open() : close();
    return { open, close, refresh };
  })();

  // ---------- live status: what the AI is doing right now ----------
  let run = null, runTimer = 0, running = null, tableNode = null;
  const clock = ms => { const t = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s2 = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s2).padStart(2, '0'); };
  const ago = ms => { const t = Math.floor(ms / 1000); return t < 60 ? `${t}s` : `${Math.floor(t / 60)} min`; };
  const STEP_TEXT = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', NotebookEdit: 'Editing', Delete: 'Deleting', Run: 'Running', Search: 'Searching', Find: 'Looking for', Web: 'Searching the web for', Subagent: 'Running subagent', Plan: 'Planning', Skill: 'Using skill', MCP: 'Using tool', Think: 'Thinking:' };
  function track(ev) {
    const now = ev.t || Date.now();
    if (ev.type === 'session' && !run) run = { t0: now, lastAt: now, name: 'AI', color: 'var(--accent)', steps: 0, files: new Set(), step: null, team: null };
    if (!run) return;
    if (ev.type === 'start') { run.name = ev.name; run.color = ev.color; run.step = null; run.lastAt = now; if (!run.team || run.team.lead) run.aiAt = now; }
    else if (ev.type === 'team') run.team = { n: ev.members.length, round: 1, of: ev.rounds || 1, done: new Set(), lead: false };
    else if (ev.type === 'round' && run.team) { run.team.round = ev.round; run.team.of = ev.of; run.team.done = new Set(); }
    else if (ev.type === 'sub' && run.team) { run.lastAt = now; if (/done|quiet|error/.test(ev.state)) run.team.done.add(ev.key); }
    else if (ev.type === 'leadStart' && run.team) run.team.lead = true;
    else if (ev.type === 'activity') { run.steps++; if (/Edit|Write|Delete/.test(ev.tool)) run.files.add(ev.detail); run.step = { tool: ev.tool, detail: ev.detail, at: now, running: true }; run.lastAt = now; run.wrote = false; }
    else if (ev.type === 'stepEnd' && run.step) { run.step.running = false; run.step.ok = ev.ok; run.step.endAt = now; run.lastAt = now; }
    else if (ev.type === 'delta') { run.lastAt = now; run.wrote = true; run.writingAt = now; }
    else if (ev.type === 'table') { run.table = ev.table.phase; run.lastAt = now; }
    else if (ev.type === 'handoff') run.table = null;
    else if (ev.type === 'done') { run = null; }
    paintBar();
    if (run && !runTimer) runTimer = setInterval(paintBar, 1000);
    if (!run && runTimer) { clearInterval(runTimer); runTimer = 0; }
  }
  function paintBar() {
    const bar = $('#liveBar');
    if (!run) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    const now = Date.now(), quiet = now - run.lastAt;
    let what;
    if (run.table) what = { draft: 'Writing a summary for the handoff…', check: 'The other AIs are checking the summary…', decide: 'Deciding on the suggested changes…', done: 'The AIs agreed on the summary.' }[run.table];
    else if (run.team && !run.team.lead) what = run.team.round > 1
      ? `Round ${run.team.round} of ${run.team.of}: the subagents are reading each other's notes (${run.team.done.size} of ${run.team.n} finished)`
      : `${run.team.n} subagents are working in parallel (${run.team.done.size} of ${run.team.n} finished)`;
    else if (run.wrote && now - run.writingAt < 4000) what = 'Writing…';
    else if (run.step && run.step.running) what = `${STEP_TEXT[run.step.tool] || run.step.tool} ${run.step.detail || ''} · ${clock(now - run.step.at)}`;
    else if (run.step) what = `${run.step.ok === false ? 'A step failed' : 'Finished'}: ${STEP_TEXT[run.step.tool] ? STEP_TEXT[run.step.tool].toLowerCase() : run.step.tool} ${run.step.detail || ''}${run.wrote ? '. It wrote an update and is still working.' : '. Deciding what to do next…'}`;
    else what = run.wrote ? 'It wrote an update and is still working.' : 'Starting and reading the chat…';
    const counts = [run.steps ? `${run.steps} step${run.steps > 1 ? 's' : ''}` : '', run.files.size ? `${run.files.size} file${run.files.size > 1 ? 's' : ''} changed` : '', run.quota].filter(Boolean).join(' · ');
    if (run.steering) what = 'Stopping it. Everything it did so far is kept, then your message is sent…';
    const hint = quiet > 90000 ? `No new output for ${ago(quiet)}. It is still running: builds, installs and big tasks can take a while. Press Stop if you want to end it.` : '';
    bar.classList.remove('hidden'); bar.style.setProperty('--ai', run.color);
    bar.innerHTML = '';
    bar.append(...[
      el('div', { class: 'lb-top' }, el('i', { class: 'lb-dot' }), el('b', {}, run.table ? 'Round table' : `${run.name} is working`), el('span', { class: 'lb-time' }, clock(now - run.t0)),
        counts ? el('span', { class: 'lb-count' }, counts) : null, el('div', { class: 'spacer' }),
        el('button', { class: 'small', title: 'Scroll to the answer that is being written', onclick: () => { const n = live && live.node; if (n) n.scrollIntoView({ block: 'end', behavior: 'smooth' }); else $('#messages').scrollTop = 1e9; } }, 'Show')),
      el('div', { class: 'lb-what', title: what }, what),
      hint ? el('div', { class: 'lb-hint' }, hint) : null].filter(Boolean));
  }

  // ---------- rendering ----------
  const ICON = { Read: 'file', Edit: 'edit', MultiEdit: 'edit', Write: 'filePlus', NotebookEdit: 'edit', Delete: 'trash', Run: 'terminal', Search: 'search', Find: 'search', Web: 'globe', Subagent: 'agents', Plan: 'check', Skill: 'puzzle', MCP: 'plug', Think: 'spark' };
  const actLine = a => el('div', { class: 'act-line' + (a.tool === 'Subagent' ? ' sub' : '') }, el('span', { class: 'ai', html: icon(ICON[a.tool] || 'info') }), el('b', {}, a.tool === 'Run' ? 'Ran' : a.tool), ' ', el('span', { class: 'ad' }, a.detail || ''));
  function activityBlock(list, open) {
    if (!list || !list.length) return null;
    const files = new Set(list.filter(a => /Edit|Write|Delete/.test(a.tool)).map(a => a.detail));
    const cmds = list.filter(a => a.tool === 'Run').length, subs = list.filter(a => a.tool === 'Subagent').length;
    const summary = [`${list.length} step${list.length > 1 ? 's' : ''}`, files.size ? `${files.size} file${files.size > 1 ? 's' : ''} changed` : '', cmds ? `${cmds} command${cmds > 1 ? 's' : ''}` : '', subs ? `${subs} subagent${subs > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
    return el('details', { class: 'activity', open: open || undefined }, el('summary', {}, summary), ...list.map(actLine));
  }
  const ktok = c => { const t = Math.max(1, Math.round(c / 4)); return t >= 1000 ? (t / 1000).toFixed(t >= 10000 ? 0 : 1) + 'k' : String(t); };
  /** How much Codidor sent for this answer. A continued session only gets what is new. */
  function ctxTag(c) {
    if (!c || !c.sent) return el('span', { class: 'ctx' });
    const saved = (c.resumed || c.compact || c.light) && c.full > c.sent;
    return el('span', { class: 'ctx' + (saved ? ' saved' : ''), title: c.compact ? `Compact handoff: task, progress, decisions and remaining work. Estimated text size ${ktok(c.sent)} tokens. Summaries can omit details; choose Full chat for complete history.` : saved && c.light
      ? `Codidor sent every message, but left out old thinking and old steps that changed nothing: about ${ktok(c.sent)} tokens instead of ${ktok(c.full)}. The chat is short, so a summary would cost more than it saves.` : saved
      ? `This AI continued its own session, so Codidor only sent what was new: about ${ktok(c.sent)} tokens instead of ${ktok(c.full)} for the whole chat. It still knows the whole chat.`
      : `Codidor sent the whole chat: about ${ktok(c.sent)} tokens.` }, saved ? `${ktok(c.sent)} tokens sent, ${ktok(c.full - c.sent)} saved` : `${ktok(c.sent)} tokens sent`);
  }

  // ---------- round table: how the AIs agreed on a handoff ----------
  const ROLE = { writer: 'wrote the summary', checker: 'checked it' };
  const andList = l => l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;
  const seat = (m, text) => el('div', { class: 'rt-seat ' + m.state, style: `--c:${m.color || 'var(--muted)'}` }, el('i', { html: icon({ agree: 'check', change: 'edit', absent: 'x' }[m.state] || (m.state === 'done' ? 'check' : 'spark')) }), el('div', { class: 'rt-say' }, el('b', {}, m.name), ' ', el('span', {}, text)));
  function tableLive(t) {
    const doing = m => m.role === 'writer' ? (m.state === 'working' ? (t.phase === 'decide' ? 'is deciding on the suggestions…' : 'is writing the summary…') : 'wrote the summary')
      : m.state === 'waiting' ? 'will check it' : m.state === 'working' ? 'is checking it…' : m.state === 'agree' ? 'agrees' : m.state === 'change' ? 'suggests a change' : 'is not taking part';
    return el('div', { class: 'roundtable live', role: 'status' },
      el('div', { class: 'rt-head' }, el('span', { html: icon('table') }), el('b', {}, 'The AIs are agreeing on a summary'), el('div', { class: 'spacer' }),
        t.phase === 'check' || t.phase === 'decide' ? el('button', { class: 'small', title: 'Continue right away with the summary as it is', onclick: e => { e.target.disabled = true; C.ai.skipTable(session.id); } }, 'Skip') : null),
      ...t.members.map(m => { const n = seat(m, doing(m)); if (m.reason) n.querySelector('.rt-say').append(el('p', {}, m.reason)); return n; }));
  }
  /** The saved handoff, at the place in the chat where it happened. Short at first, everything else on click. */
  function handoffCard(h) {
    const t = h.table, by = h.by || (App.prov(h.providerId) || {}).name || 'an AI', here = t ? t.members.filter(m => m.state !== 'absent') : [];
    const title = !h.generated ? 'Handoff notes saved' : here.length > 1 ? `${andList(here.map(m => m.name))} agreed on this summary` : `Summary by ${by}`;
    const yes = t ? t.changes.filter(c => c.accepted).length : 0;
    const sub = !h.generated ? 'What was recorded in this chat' : t && here.length > 1 ? (t.changes.length ? `${yes} of ${t.changes.length} suggested change${t.changes.length > 1 ? 's' : ''} accepted` : 'No changes needed') : 'For the AI that continues';
    const body = el('div', { class: 'rt-body' });
    if (t) {
      if (t.why) body.append(el('h5', {}, 'Why this summary'), el('p', {}, t.why));
      body.append(el('h5', {}, 'Who said what'), ...t.members.map(m => { const n = seat(m, m.role === 'writer' ? ROLE.writer : { agree: 'agreed', change: 'suggested a change', absent: 'did not take part' }[m.state] || ROLE.checker); if (m.reason) n.querySelector('.rt-say').append(el('p', {}, m.reason)); return n; }));
      if (t.changes.length) body.append(el('h5', {}, 'Suggested changes'), ...t.changes.map(c => el('div', { class: 'rt-change' + (c.accepted ? '' : ' no') }, el('span', { class: 'rt-tag' }, c.accepted ? 'Accepted' : 'Rejected'), el('div', {}, el('span', { class: 'rt-text' }, c.text), el('p', {}, [`${c.by}: ${c.why || 'no reason given'}`, c.reason].filter(Boolean).join(' → '))))));
    }
    body.append(el('h5', {}, h.generated ? 'The summary' : 'The notes'), el('div', { class: 'body', html: md(h.text) }));
    const used = t ? t.tokens : h.tokens;
    body.append(el('p', { class: 'muted small' }, [`Reason: ${h.reason}`, used ? `About ${ktok(used * 4)} tokens were used for this` : ''].filter(Boolean).join(' · ')));
    return el('details', { class: 'roundtable checkpoint' }, el('summary', {}, el('span', { html: icon(here.length > 1 ? 'table' : 'switch') }), el('span', { class: 'rt-title' }, el('b', {}, title), el('small', {}, sub)), el('span', { class: 'rt-dots' }, ...here.map(m => el('i', { style: `background:${m.color || 'var(--muted)'}` }))), el('span', { class: 'rt-open', html: icon('chevronDown') })), body);
  }
  /** The AI's own reasoning. The other AIs get it too, so they know why things were done. */
  function thoughtBlock(t) {
    if (!t) return null;
    return el('details', { class: 'activity thoughts' }, el('summary', {}, 'Thought process'), el('div', { class: 'thought-text' }, t));
  }
  const modelName = (pid, id) => {
    if (!id) return '';
    const info = App.models[pid]; const hit = info && info.models.find(x => x.id === id);
    if (hit) return hit.label.replace(/\s*\(.*\)$/, '');
    const m = String(id).match(/^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)(\[1m\])?/);
    if (m) return `${m[1][0].toUpperCase() + m[1].slice(1)} ${m[2]}.${m[3]}${m[4] ? ' · 1M' : ''}`;
    return id;
  };
  const metaLine = m => [m.model && m.model !== 'default' ? modelName(m.providerId, m.model) : '', m.effort && `effort ${m.effort}`].filter(Boolean).join(' · ');
  function msgNode(m, isLast) {
    if (m.error && m.kind === 'limit' && session.resume && m === session.messages.at(-1)) return el('div', { class: 'notice handoff' }, el('span', {}, 'No AI has usage left right now.'), el('details', { class: 'small' }, el('summary', {}, 'Details'), el('div', { style: 'white-space:pre-wrap' }, m.content)), m.changes ? Changes.card(session, m, update) : null);
    if (m.role === 'notice') return el('div', { class: 'notice' + (/→|instead|switched/.test(m.content) ? ' handoff' : '') }, el('span', {}, m.content),
      m.kind === 'model' && m.pid === 'claude' ? el('button', { class: 'small', style: 'margin-left:6px', onclick: () => Accounts.update('claude') }, 'Update Claude Code') : null);
    if (m.role === 'subagent') {
      const d = el('details', { class: 'sub' + (m.error ? ' error' : '') },
        el('summary', {}, el('i', { style: `background:${colorOf(m.providerId)}` }), m.round > 1 ? `${m.agentName} replied` : `Subagent: ${m.agentName}`, el('span', { class: 'muted' }, ` · ${m.round ? `round ${m.round} · ` : ''}${m.providerName}${m.model ? ' · ' + modelName(m.providerId, m.model) : ''}${m.error ? ' · failed' : ''}`)),
        el('div', { class: 'body', html: m.error ? esc(m.content) : md(m.content).replace(/(^|[\s(>])@([A-Za-z][\w-]{1,40})/g, '$1<span class="mention">@$2</span>') }));
      return el('div', { class: 'msg' }, d);
    }
    if (m.role === 'user' && m.auto) return el('div', { class: 'notice handoff' }, el('span', {}, 'Usage is back, so Codidor continued by itself.'));
    if (m.role === 'user') return el('div', { class: 'msg user' },
      (m.file || m.agentId || m.team) ? el('div', { class: 'ufile' }, [m.file ? App.base(m.file) : '', m.team ? `Team of ${m.team.length}` : ''].filter(Boolean).join('  ·  ')) : null,
      m.attachments && m.attachments.length ? attachmentNodes(m.attachments) : null,
      m.command ? el('div', { class: 'body' }, el('code', { class: 'cmd-chip' }, m.command.split(/\s/)[0]), ' ' + m.command.slice(m.command.split(/\s/)[0].length).trim()) : el('div', { class: 'body' }, m.content),
      m.command ? el('details', { class: 'activity' }, el('summary', {}, 'What the AI got'), el('div', { class: 'thought-text' }, m.content)) : null,
      el('div', { class: 'actions' }, el('button', { html: icon('copy') + 'Copy', onclick: () => navigator.clipboard.writeText(m.command || m.content).then(() => toast('Copied')) }), el('button', { html: icon('edit') + 'Edit', onclick: () => { $('#input').value = m.command || m.content; autosize(); $('#input').focus(); } })));
    const body = el('div', { class: 'body' });
    if (m.error) body.textContent = m.content;
    else if (m.stopped && !m.content) body.append(el('p', { class: 'muted' }, 'Stopped before it wrote an answer. The steps above are kept and the AI will see them.'));
    else body.innerHTML = md(m.content);
    const actions = el('div', { class: 'actions' });
    if (!m.error) actions.append(el('button', { html: icon('copy') + 'Copy', onclick: () => navigator.clipboard.writeText(m.content).then(() => toast('Copied')) }));
    if (isLast && m.stopped) actions.append(el('button', { class: 'primary', title: 'Let it carry on from where you stopped it', onclick: () => sendText('Continue where you stopped.') }, 'Continue'));
    if (isLast) actions.append(el('button', { html: icon('retry') + `Ask ${esc((App.prov($('#provider').value) || {}).name || 'again')}`, title: 'Answer the last message again with the selected AI', onclick: () => send(true) }));
    if (m.error && /outdated/i.test(m.content)) actions.append(el('button', { class: 'primary', onclick: () => Accounts.update('claude') }, 'Update Claude Code'));
    if (m.error && /model/i.test(m.content)) actions.append(el('button', { onclick: () => { $('#model').focus(); toast('Pick a model in the list under the chat box.'); } }, 'Pick another model'));
    else if (m.error && /install|sign/i.test(m.content)) actions.append(el('button', { onclick: () => { document.body.classList.remove('side-hidden'); setView('accounts'); } }, 'Open AI accounts'));
    if (!m.error && m.ctx) actions.append(ctxTag(m.ctx));
    return el('div', { class: 'msg assistant' + (isLast ? ' last' : '') + (m.error ? ' error' : '') + (m.stopped ? ' stopped' : '') },
      el('div', { class: 'who' }, el('span', { style: `color:${m.error ? 'var(--danger)' : colorOf(m.providerId)}` }, m.error ? 'No answer' : (m.providerName || 'AI')),
        m.agentName ? el('span', { class: 'agent-tag', style: `border-color:${m.agentColor || 'var(--line)'}` }, m.agentName) : null,
        m.mode === 'full' && !m.error ? el('span', { class: 'mode-tag' }, 'full access') : null,
        m.stopped ? el('span', { class: 'stop-tag', title: 'You stopped this answer. Everything it did and wrote so far is kept, and the next AI sees it.' }, m.handoff ? 'Handed off' : 'Stopped') : null,
        el('span', { class: 'mdl' }, metaLine(m)),
        el('span', { class: 'time' }, m.at ? fmtTime(m.at) : '')),
      thoughtBlock(m.thoughts), activityBlock(m.activity), body, Memory.chip(m), actions);
  }
  function render() {
    const box = $('#messages');
    box.querySelectorAll('.msg, .notice, .teamrun, .roundtable').forEach(n => n.remove());
    const msgs = session ? session.messages : [];
    $('#chatEmpty').classList.toggle('hidden', msgs.length > 0);
    $('#chatTitle').value = session ? session.title : 'New chat';
    let lastA = -1; msgs.forEach((m, i) => { if (m.role === 'assistant') lastA = i; });
    const lastU = msgs.map(m => m.role).lastIndexOf('user');
    const nodes = [];
    msgs.forEach((m, i) => {
      const n = msgNode(m, i === lastA && lastA > lastU); n.dataset.id = m.id; nodes.push(n); box.append(n);
      if (m.changes) n.insertBefore(Changes.card(session, m, changesDone), n.querySelector(':scope > .actions'));
      if (session.summary && session.summary.afterId === m.id) box.append(el('div', { class: 'notice' }, el('span', { title: session.summary.text }, `Everything above is sent to the AIs as a summary written by ${session.summary.by}.`)));
      if (session.handoff && session.handoff.afterId === m.id) box.append(handoffCard(session.handoff));
    });
    if (typeof Find !== 'undefined') setTimeout(() => Find.refresh(), 0);
    // Relay line: each stretch takes the color of the AI that answered it.
    const colorAt = i => { for (let j = i; j < msgs.length; j++) { const m = msgs[j]; if (m.role === 'assistant' && !m.error) return colorOf(m.providerId); if (m.role === 'assistant' && m.error) return 'var(--danger)'; } return colorOf($('#provider').value); };
    msgs.forEach((m, i) => {
      const c = m.role === 'assistant' ? (m.error ? 'var(--danger)' : colorOf(m.providerId)) : m.role === 'subagent' ? colorOf(m.providerId) : colorAt(i);
      nodes[i].style.setProperty('--rail', c);
    });
    renderAttachmentTray();
    updateMeter(); Work.chat(session, busy);
    colorize(box);
    box.scrollTop = box.scrollHeight;
  }

  /** After an undo: show the new state, and stay at the same place in the chat. */
  function changesDone(s) {
    if (!session || session.id !== s.id || live) return;
    const box = $('#messages'), top = box.scrollTop;
    session = s; render(); box.scrollTop = top;
  }
  function reviewLast() {
    const m = session && [...session.messages].reverse().find(x => x.changes);
    if (m) Changes.review(session, m, null, changesDone); else toast('No AI has changed files in this chat yet.');
  }

  // Syntax colors for code in answers (uses the editor's own highlighter once it has loaded).
  const LANG = { js: 'javascript', jsx: 'javascript', mjs: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', ps: 'powershell', yml: 'yaml', md: 'markdown', 'c#': 'csharp', cs: 'csharp', 'c++': 'cpp', rb: 'ruby', rs: 'rust', kt: 'kotlin', html: 'html', xml: 'xml', json: 'json', css: 'css', scss: 'scss', sql: 'sql', go: 'go', java: 'java', php: 'php', swift: 'swift', dart: 'dart', cpp: 'cpp', c: 'c', diff: 'plaintext', text: 'plaintext' };
  function colorize(root) {
    if (!window.monaco) return;
    root.querySelectorAll('pre.code:not([data-colored])').forEach(pre => {
      pre.dataset.colored = '1';
      const lang = (pre.querySelector('.code-bar span') || {}).textContent || '';
      const id = LANG[lang.toLowerCase()] || lang.toLowerCase();
      if (!id || id === 'code' || !monaco.languages.getLanguages().some(l => l.id === id)) return;
      const code = pre.querySelector('code');
      monaco.editor.colorize(code.textContent, id, { tabSize: 2 }).then(html => { code.innerHTML = html; }).catch(() => {});
    });
  }

  // ---------- composer chips (the visible controls; the hidden selects hold the values) ----------
  function renderChips() {
    const p = App.prov($('#provider').value);
    const ms = $('#model'), es = $('#effort');
    const mOpt = ms.options[ms.selectedIndex]; const eOpt = es.options[es.selectedIndex];
    const info = p && App.models[p.id];
    const modelLabel = mOpt && !mOpt.value.startsWith('__') ? (mOpt.value ? mOpt.textContent.replace(/\s*\(.*\)$/, '') : (info && info.defaultModel ? modelName(p.id, info.defaultModel) : 'default')) : '';
    const effort = !es.classList.contains('hidden') && es.value ? es.value : '';
    const chip = $('#aiChip'); chip.innerHTML = '';
    if (p) chip.append(el('span', { class: 'dot', style: `background:${p.color}` }), el('span', { class: 'label' }, p.name),
      el('span', { class: 'sub' }, [modelLabel, effort].filter(Boolean).join(' · ')), el('span', { html: icon('chevronDown') }));
    else chip.append(el('span', { class: 'label' }, 'Connect an AI'));
    chip.classList.toggle('warn', !!(p && App.cooling(p.id)));
    const mode = MODES.find(m => m.id === $('#mode').value) || MODES[0], mc = $('#modeChip'); mc.innerHTML = '';
    mc.append(el('span', { html: icon(mode.icon) }), el('span', { class: 'label' }, mode.name), el('span', { html: icon('chevronDown') })); mc.dataset.mode = mode.id; mc.title = $('#mode').title;
    // agent
    const a = App.agents.find(x => x.id === $('#agent').value);
    const ac = $('#agentChip'); ac.innerHTML = '';
    if (a) ac.append(el('span', { html: icon('person') }), el('span', { class: 'label' }, a.name));
    ac.classList.toggle('on', !!a); ac.classList.toggle('hidden', !a);
    if (a) ac.style.setProperty('--c', a.color || 'var(--accent)');
    const tb = $('#btnTeam'); tb.innerHTML = '';
    tb.append(el('span', { html: icon('team') }), el('span', { class: 'label' }, `Team of ${team.size}`));
    tb.classList.toggle('on', team.size > 0); tb.classList.toggle('hidden', !team.size); syncHandoff();
    hint(); updateStatusAI(); if (typeof Agents !== 'undefined') Agents.mark();
  }
  const MODES = [
    { id: 'ask', name: 'Ask', icon: 'info', d: 'Answers only. Changes nothing.' },
    { id: 'edit', name: 'Edit files', icon: 'edit', d: 'Can change files in this folder. You can undo it.' },
    { id: 'full', name: 'Full access', icon: 'terminal', d: 'Can also run commands, such as builds and tests.' }
  ];
  const tick = on => on ? el('span', { class: 'ck', html: icon('check') }) : null;
  const popItem = (ic, t, d, on, run) => el('button', { class: 'pop-item' + (on ? ' sel' : ''), onclick: () => { Kit.closePopover(); run(); } }, ic ? el('span', { html: icon(ic) }) : null, el('span', { class: 'grow' }, el('span', { class: 't' }, t), d ? el('span', { class: 'd wrap' }, d) : null), tick(on));
  function modePopover() {
    Kit.popover($('#modeChip'), pop => {
      pop.append(el('div', { class: 'pop-sec' }, 'What may the AI do?'));
      const off = $('#mode').disabled;
      for (const m of MODES) { const n = popItem(m.icon, m.name, m.d, m.id === $('#mode').value, () => { $('#mode').value = m.id; $('#mode').dataset.touched = '1'; renderChips(); }); n.disabled = off && m.id !== 'ask'; pop.append(n); }
      if (off) pop.append(el('div', { class: 'pop-foot' }, $('#mode').title + '.'));
    }, { place: 'top' });
  }
  function plusPopover() {
    Kit.popover($('#btnPlus'), pop => {
      const ctx = $('#handoffContext'), setCtx = v => { ctx.value = v; ctx.dispatchEvent(new Event('change')); setTimeout(plusPopover, 0); };
      pop.append(popItem('import', 'Add photos or files', 'You can also drop them here or paste a photo', false, () => attachFiles()),
        popItem('person', 'Use an agent', 'An AI with one job, like checking your code', false, () => App.agents.length ? setTimeout(agentPopover, 0) : Agents.create()),
        popItem('team', 'Work as a team', 'Several agents in parallel, one combines their work', false, () => { $('#teamBar').classList.remove('hidden'); renderTeam(); }),
        popItem('command', 'Commands and skills', 'Or type / in the message box', false, () => { const i = $('#input'); if (!i.value) i.value = '/'; i.focus(); i.dispatchEvent(new Event('input')); }),
        el('div', { class: 'pop-sep' }), el('div', { class: 'pop-sec' }, 'When another AI takes over, it gets'),
        popItem('spark', 'Automatic', 'A stronger AI gets a summary, a smaller one gets the chat itself for longer.', ctx.value === 'auto', () => setCtx('auto')),
        popItem('compress', 'A summary', 'Uses less of your plan. Short chats are still passed on whole.', ctx.value === 'compact', () => setCtx('compact')),
        popItem('files', 'The full chat', 'Nothing is left out, but it uses more.', ctx.value === 'full', () => setCtx('full')));
      const sw = el('label', { class: 'switch' }, el('input', { type: 'checkbox', checked: App.config.roundTable !== false, onchange: async e => { const cfg = JSON.parse(JSON.stringify(App.config)); cfg.roundTable = e.target.checked; App.config = await C.ai.saveConfig(cfg); } }), el('span'));
      if (ctx.value !== 'full') pop.append(el('label', { class: 'pop-foot' }, sw, el('span', {}, el('b', {}, 'Round table'), el('span', { class: 'd wrap' }, 'The other AIs check each summary and say why. More careful, but uses more.'))));
      if (session && session.messages.length > 1) pop.append(el('div', { class: 'pop-sep' }), popItem('compress', 'Shorten this chat', meter.text, false, compact));
    }, { place: 'top' });
  }
  function aiPopover() {
    Kit.popover($('#aiChip'), pop => {
      const cur = $('#provider').value;
      pop.append(el('div', { class: 'pop-sec' }, 'AI'));
      const enabled = App.config.order.map(App.prov).filter(p => p && p.enabled);
      for (const p of enabled) {
        const st = App.accStatus[p.account];
        const note = App.cooling(p.id) ? `out of usage until ${fmtTime(App.cooldowns[p.id])}` : p.type !== 'cli' ? (p.model ? 'API · ' + p.model : 'API key') : !st ? '' : !st.installed ? 'not connected' : !st.signedIn ? 'not signed in' : st.outdated ? 'update needed' : 'ready';
        pop.append(el('div', { class: 'pop-item' + (p.id === cur ? ' sel' : '') + (App.cooling(p.id) ? ' dis' : ''), onclick: () => { setSel('#provider', p.id); Kit.closePopover(); setTimeout(aiPopover, 0); } },
          el('span', { class: 'dot', style: `background:${p.color}` }), el('span', { class: 'grow' }, el('span', { class: 't' }, p.name), note ? el('span', { class: 'd' }, note) : null),
          p.id === cur ? el('span', { class: 'ck', html: icon('check') }) : null));
      }
      pop.append(el('div', { class: 'pop-sep' }), el('div', { class: 'pop-sec' }, 'Model'));
      const ms = $('#model');
      for (const o of ms.options) {
        if (o.value === '__refresh') continue;
        pop.append(el('div', { class: 'pop-item' + (o.value === ms.value ? ' sel' : ''), title: o.title || '', onclick: () => { setSel('#model', o.value); Kit.closePopover(); if (o.value !== '__custom') setTimeout(aiPopover, 0); } },
          el('span', { class: 'grow' }, el('span', { class: 't' }, o.textContent)), o.value === ms.value ? el('span', { class: 'ck', html: icon('check') }) : null));
      }
      pop.append(el('div', { class: 'pop-item', onclick: () => { setSel('#model', '__refresh'); Kit.closePopover(); toast('Refreshing the model list…'); } }, el('span', { html: icon('refresh') }), el('span', { class: 'grow muted' }, 'Refresh list from the AI')));
      const es = $('#effort');
      if (!es.classList.contains('hidden') && es.options.length > 1) {
        pop.append(el('div', { class: 'pop-sep' }), el('div', { class: 'pop-sec' }, 'Effort'));
        const row = el('div', { class: 'pop-efforts' });
        for (const o of es.options) row.append(el('button', { class: o.value === es.value ? 'on' : '', title: o.textContent, onclick: () => { setSel('#effort', o.value); Kit.closePopover(); setTimeout(aiPopover, 0); } }, o.value || 'default'));
        pop.append(row);
      }
      const sw = el('label', { class: 'switch' }, el('input', { type: 'checkbox', checked: $('#autoSwitch').checked, onchange: e => { $('#autoSwitch').checked = e.target.checked; $('#autoSwitch').dispatchEvent(new Event('change')); } }), el('span'));
      pop.append(el('div', { class: 'pop-sep' }), el('label', { class: 'pop-foot' }, sw, el('span', {}, 'When this AI runs out of usage, continue with the next one')));
    }, { place: 'top' });
  }
  function agentPopover() {
    Kit.popover($('#agentChip').classList.contains('hidden') ? $('#btnPlus') : $('#agentChip'), pop => {
      const cur = $('#agent').value;
      pop.append(el('div', { class: 'pop-item' + (!cur ? ' sel' : ''), onclick: () => { setSel('#agent', ''); Kit.closePopover(); } }, el('span', { class: 'grow' }, el('span', { class: 't' }, 'No agent'), el('span', { class: 'd' }, 'The AI answers as itself')), !cur ? el('span', { class: 'ck', html: icon('check') }) : null));
      if (App.agents.length) pop.append(el('div', { class: 'pop-sep' }));
      for (const a of App.agents) pop.append(el('div', { class: 'pop-item' + (a.id === cur ? ' sel' : ''), onclick: () => { setSel('#agent', a.id); Kit.closePopover(); } },
        el('span', { class: 'dot', style: `background:${a.color || '#888'}` }), el('span', { class: 'grow' }, el('span', { class: 't' }, a.name), el('span', { class: 'd' }, a.description || '')), a.id === cur ? el('span', { class: 'ck', html: icon('check') }) : null));
      pop.append(el('div', { class: 'pop-sep' }), popItem('plus', 'New agent', '', false, () => Agents.create()), popItem('agents', 'All agents', '', false, () => { document.body.classList.remove('side-hidden'); setView('agents'); }));
    }, { place: 'top' });
  }
  function setSel(sel, v) { const s = $(sel); if (![...s.options].some(o => o.value === v) && s.tagName === 'SELECT') s.append(el('option', { value: v }, v)); s.value = v; s.dispatchEvent(new Event('change')); }
  $('#aiChip').onclick = aiPopover;
  $('#agentChip').onclick = agentPopover;
  $('#modeChip').onclick = modePopover;
  $('#btnPlus').onclick = plusPopover;
  $('#btnHistory').onclick = () => { document.body.classList.remove('side-hidden'); setView('chats'); };
  const SUGGEST = ['Explain how this project is structured', 'Find bugs in the open file', 'Write tests for the open file', 'Add a README for this project'];
  $('#suggest').append(...SUGGEST.map(t => el('button', { onclick: () => { $('#input').value = t; autosize(); $('#input').focus(); } }, t)));

  // ---------- AI / model / effort pickers ----------
  function renderProviders() {
    const sel = $('#provider'); const cur = sel.value || (session && session.providerId) || App.config.defaultProvider;
    sel.innerHTML = '';
    const enabled = App.config.order.map(App.prov).filter(p => p && p.enabled);
    for (const p of enabled) {
      let label = p.name;
      if (App.cooling(p.id)) label += ' (out of usage)';
      else if (p.type === 'cli' && App.accStatus[p.account] && !App.accStatus[p.account].installed) label += ' (not connected)';
      sel.append(el('option', { value: p.id }, label));
    }
    if (!enabled.length) sel.append(el('option', { value: '' }, 'No AI enabled'));
    const want = (session && session.providerId) || cur;
    sel.value = enabled.some(p => p.id === want) ? want : (enabled[0] ? enabled[0].id : '');
    sel.style.borderColor = colorOf(sel.value);
    $('#autoSwitch').checked = !!App.config.autoSwitch;
    $('#handoffContext').value = session && session.contextMode || App.config.handoffContext || 'auto';
    updateModeAvailability();
    loadModels(sel.value);
  }
  async function loadModels(pid, refresh, want) {
    const p = App.prov(pid); const ms = $('#model'), es = $('#effort');
    if (!p) { ms.innerHTML = ''; es.innerHTML = ''; return; }
    if (!App.models[pid] || refresh) {
      ms.innerHTML = ''; ms.append(el('option', { value: p.model || '' }, 'loading models…'));
      try { App.models[pid] = await C.ai.models(pid, !!refresh); } catch (_) { App.models[pid] = { models: [], efforts: [] }; }
      if ($('#provider').value !== pid) return;
    }
    fillModelSelect(p, want);
  }
  function fillModelSelect(p, want = {}) {
    const info = App.models[p.id] || { models: [], efforts: [] };
    const ms = $('#model'), es = $('#effort');
    const curModel = want.model !== undefined ? want.model : (p.model || '');
    ms.innerHTML = '';
    const defLabel = p.type === 'cli' ? (info.defaultModel ? `Default (${info.defaultModel})` : 'Default model') : (p.model ? '' : 'Choose a model…');
    if (p.type === 'cli') ms.append(el('option', { value: '' }, defLabel));
    const ids = new Set();
    for (const m of info.models) { if (p.type === 'cli' && m.id === 'default') continue; ids.add(m.id); ms.append(el('option', { value: m.id, title: m.description || '' }, m.label || m.id)); }
    if (curModel && !ids.has(curModel) && !(p.type === 'cli' && curModel === 'default')) ms.append(el('option', { value: curModel }, curModel));
    if (p.type !== 'cli' && !curModel) ms.prepend(el('option', { value: '' }, 'Choose a model…'));
    ms.append(el('option', { value: '__custom' }, 'Other model…'));
    ms.append(el('option', { value: '__refresh' }, '⟳ Refresh list'));
    ms.value = p.type === 'cli' && curModel === 'default' ? '' : curModel;
    ms.title = `Model for ${p.name}` + (info.source && info.source !== 'none' ? ` (list from ${info.source})` : '');
    // effort
    const m = info.models.find(x => x.id === (ms.value || info.defaultModel));
    const efforts = (m && m.efforts && m.efforts.length ? m.efforts : info.efforts) || [];
    es.innerHTML = '';
    es.classList.toggle('hidden', !efforts.length);
    es.append(el('option', { value: '' }, m && m.defaultEffort ? `⚡ default (${m.defaultEffort})` : '⚡ default'));
    for (const e of efforts) es.append(el('option', { value: e }, `⚡ ${e}`));
    const curEffort = want.effort !== undefined ? want.effort : (p.effort || '');
    if (curEffort && !efforts.includes(curEffort)) es.append(el('option', { value: curEffort }, `⚡ ${curEffort}`));
    es.value = curEffort;
    renderChips();
  }
  async function persistModel(pid, patch) {
    if (applyingAgent) return;
    const cfg = JSON.parse(JSON.stringify(App.config));
    Object.assign(cfg.providers.find(x => x.id === pid), patch);
    App.config = await C.ai.saveConfig(cfg);
  }
  $('#model').onchange = async e => {
    const pid = $('#provider').value; const p = App.prov(pid); let v = e.target.value;
    if (v === '__refresh') { await loadModels(pid, true); return; }
    if (v === '__custom') {
      v = await askText(`Model id for ${p.name}`, p.model || '', 'Use');
      if (!v) { fillModelSelect(p); return; }
    }
    $('#agent').value = $('#agent').value; // keep agent, but this message uses the picked model
    await persistModel(pid, { model: v });
    fillModelSelect(App.prov(pid), { model: v });
  };
  $('#effort').onchange = e => persistModel($('#provider').value, { effort: e.target.value });

  function updateModeAvailability() {
    const p = App.prov($('#provider').value);
    const canAct = !!App.folder && p && p.type === 'cli';
    $('#mode').disabled = !canAct;
    $('#mode').title = !App.folder ? 'Open a folder to let AIs edit files' : (p && p.type !== 'cli') ? 'API AIs can only chat. Use a subscription AI to edit files.' : 'What the AI may do';
    if (!canAct) $('#mode').value = 'ask'; else if (!$('#mode').dataset.touched) $('#mode').value = App.config.defaultMode || 'edit';
    renderChips();
  }
  const meter = { text: '' };
  /** How long the chat is, in plain words. Shown in the + menu. */
  function updateMeter() {
    meter.text = ''; if (!session) return;
    let msgs = session.messages.filter(m => (m.role === 'user' || m.role === 'assistant') && !m.error);
    let chars = 0;
    if (session.summary) { const i = msgs.findIndex(m => m.id === session.summary.afterId); if (i >= 0) { msgs = msgs.slice(i + 1); chars += session.summary.text.length; } }
    const size = m => (m.content || '').length + (m.thoughts ? m.thoughts.length : 0);
    chars += msgs.reduce((a, m) => a + size(m), 0);
    const pid = $('#provider').value;
    const p = App.prov(pid); const max = p ? Number(p.maxContextChars) || 300000 : 0;
    const k = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
    // If this AI has its own session for this chat, it only gets what is new next time.
    const s = session.seen && session.seen[pid]; const at = s ? msgs.findIndex(m => m.id === s.lastId) : -1;
    const next = at >= 0 && App.config.reuseSessions !== false ? msgs.slice(at + 1).reduce((a, m) => a + size(m), 0) : chars;
    if (!chars) return;
    meter.text = `About ${k(Math.round(chars / 4))} tokens long.` + (at >= 0 && next < chars ? ` ${p ? p.name : 'This AI'} already knows ${next ? 'most of it' : 'all of it'}.` : max && chars > max * 0.8 ? ' That is nearly too long for this AI.' : '');
  }
  function updateAttach() {
    const p = Editor.activePath(); const a = $('#attach');
    if (!p || !App.folder) { a.classList.add('hidden'); return; }
    a.classList.remove('hidden'); a.innerHTML = '';
    const sel = Editor.selection();
    a.append(el('label', { title: 'Tell the AI which file you are looking at' }, el('input', { type: 'checkbox', checked: a.dataset.off !== '1', onchange: e => { a.dataset.off = e.target.checked ? '' : '1'; } }),
      ' ' + App.rel(p) + (sel ? ` (selection: ${sel.split('\n').length} lines)` : '')));
  }
  function updateStatusAI() {
    const p = App.prov($('#provider').value);
    const info = p && App.models[p.id];
    const mv = $('#model').value && !$('#model').value.startsWith('__') ? $('#model').value : (info && info.defaultModel) || '';
    const model = p && mv ? ' · ' + modelName(p.id, mv) : '';
    $('#stAI').textContent = p ? `✦ ${p.name}${model}${App.config.autoSwitch ? ' · auto-switch' : ''}` : '';
  }

  // ---------- agents & team ----------
  function renderAgents() {
    const sel = $('#agent'); const cur = sel.value;
    sel.innerHTML = ''; sel.append(el('option', { value: '' }, 'No agent'));
    for (const a of App.agents) sel.append(el('option', { value: a.id }, `${a.scope === 'project' ? '📁 ' : ''}${a.name}`));
    sel.value = App.agents.some(a => a.id === cur) ? cur : '';
    for (const id of [...team]) if (!App.agents.some(a => a.id === id)) team.delete(id);
    renderTeam(); renderChips();
  }
  async function applyAgent(id) {
    const a = App.agents.find(x => x.id === id);
    if (!a) return;
    applyingAgent = true;
    try {
      if (a.ai && App.prov(a.ai) && App.prov(a.ai).enabled) { $('#provider').value = a.ai; $('#provider').style.borderColor = colorOf(a.ai); updateModeAvailability(); }
      await loadModels($('#provider').value, false, { model: a.model || undefined, effort: a.effort || undefined });
      if (a.mode && !$('#mode').disabled) { $('#mode').value = a.mode; $('#mode').dataset.touched = '1'; }
    } finally { applyingAgent = false; renderChips(); }
  }
  function renderTeam() {
    const bar = $('#teamBar'); bar.innerHTML = '';
    renderChips();
    if (bar.classList.contains('hidden')) return;
    bar.append(el('button', { class: 'tbtn tb-close', title: 'Close', 'aria-label': 'Close', html: icon('x'), onclick: () => bar.classList.add('hidden') }));
    if (!App.agents.length) { bar.append(el('span', { class: 'muted' }, 'No agents yet. '), el('a', { href: '#', onclick: e => { e.preventDefault(); Agents.create(); } }, 'Make one')); return; }
    bar.append(el('span', { class: 'muted small' }, 'Who should work on it? They only read, and the lead combines their results.'));
    for (const a of App.agents) {
      const prov = a.ai && App.prov(a.ai);
      bar.append(el('label', { class: 'tchip' + (team.has(a.id) ? ' on' : ''), title: a.description || '' },
        el('input', { type: 'checkbox', checked: team.has(a.id), onchange: e => { if (e.target.checked) team.add(a.id); else team.delete(a.id); renderTeam(); } }),
        el('i', { style: `background:${a.color || '#888'}` }), a.name, prov ? el('small', { class: 'muted' }, ` · ${prov.name}`) : null));
    }
    if (team.size) bar.append(el('a', { href: '#', class: 'small', onclick: e => { e.preventDefault(); team.clear(); renderTeam(); } }, 'clear'));
  }
  $('#btnTeam').onclick = () => { $('#teamBar').classList.toggle('hidden'); renderTeam(); };
  $('#agent').onchange = e => { if (e.target.value) applyAgent(e.target.value); renderChips(); };

  // ---------- chat list ----------
  // ---------- search across chats ----------
  let listTimer = 0;
  const hl = (text, words) => {
    const frag = document.createDocumentFragment();
    if (!words.length) { frag.append(text); return frag; }
    const re = new RegExp('(' + words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
    let i = 0; for (const m of text.matchAll(re)) { frag.append(text.slice(i, m.index), el('mark', {}, m[0])); i = m.index + m[0].length; }
    frag.append(text.slice(i)); return frag;
  };
  async function renderSearch(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const res = await C.chats.search(query);
    if ($('#chatSearch').value.trim() !== query) return; // the user kept typing
    const box = $('#chatList'); box.innerHTML = '';
    box.append(el('p', { class: 'find-info' }, res.length ? `${res.length} chat${res.length === 1 ? '' : 's'} found in all folders` : 'No chat contains that. Try fewer or other words.'));
    for (const r of res) {
      const item = el('div', { class: 'csr' },
        el('div', { class: 'citem' + (session && session.id === r.id ? ' active' : ''), onclick: () => openChat(r.id), title: r.folder || 'No folder' },
          el('i', { style: `background:${colorOf(r.providerId)}` }),
          el('div', { class: 'ct' }, el('div', {}, hl(r.title, words)), el('small', { class: 'muted' }, (r.folder ? App.base(r.folder) + ' · ' : '') + new Date(r.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) + (r.count ? ` · ${r.count} match${r.count === 1 ? '' : 'es'}` : '')))));
      for (const h of r.hits) item.append(el('div', { class: 'csr-hit', tabindex: '0', onclick: () => openChat(r.id, h.msgId, query), onkeydown: e => { if (e.key === 'Enter') openChat(r.id, h.msgId, query); } },
        el('b', { style: h.role === 'user' ? '' : `color:${colorOf(h.providerId)}` }, h.who), ' ', hl(h.snippet, words)));
      box.append(item);
    }
  }
  $('#chatSearch').addEventListener('input', () => {
    $('#chatSearchClear').classList.toggle('hidden', !$('#chatSearch').value);
    clearTimeout(listTimer); listTimer = setTimeout(renderList, 220);
  });
  $('#chatSearch').addEventListener('keydown', e => { if (e.key === 'Escape' && $('#chatSearch').value) { e.stopPropagation(); $('#chatSearch').value = ''; $('#chatSearchClear').classList.add('hidden'); renderList(); } });
  $('#chatSearchClear').onclick = () => { $('#chatSearch').value = ''; $('#chatSearchClear').classList.add('hidden'); renderList(); $('#chatSearch').focus(); };

  async function renderList() {
    const query = $('#chatSearch').value.trim();
    $('#chatsAll').closest('label').classList.toggle('hidden', !!query);
    if (query) return renderSearch(query);
    const all = $('#chatsAll').checked;
    const list = await C.chats.list(all ? undefined : (App.folder || null));
    const box = $('#chatList'); box.innerHTML = '';
    if (!list.length) box.append(el('p', { class: 'muted pad' }, 'No chats yet.'));
    for (const s of list) {
      const works = s.running || runs.has(s.id), waits = s.resume && !s.resume.missed;
      box.append(el('div', { class: 'citem' + (session && session.id === s.id ? ' active' : '') + (works ? ' works' : '') + (unread.has(s.id) ? ' unread' : ''), onclick: () => openChat(s.id), title: (s.task ? s.task.root : s.folder) || 'No folder' },
        el('i', { style: `background:${colorOf(s.providerId)}` }),
        el('div', { class: 'ct' }, el('div', {}, s.title), el('small', { class: 'muted' }, works ? el('span', { class: 'now' }, 'Working… ') : waits ? el('span', { class: 'now' }, `Continues ${Work.when(s.resume.at)} `) : s.resume ? el('span', { class: 'now' }, 'Can continue ') : null, s.task ? 'Own copy · ' : '', (all && s.folder ? App.base(s.folder) + ' · ' : '') + new Date(s.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))),
        el('b', { title: 'Delete', onclick: async e => { e.stopPropagation(); if (!confirm(s.task ? 'Delete this chat and its copy of the project? Changes you haven\'t added to the project are lost.' : 'Delete this chat?')) return; await C.chats.remove(s.id); if (session && session.id === s.id) { session = null; await openForFolder(); } renderList(); } }, '×')));
    }
  }

  // ---------- actions ----------
  async function openChat(id, msgId, findText) {
    const s = await C.chats.get(id); if (!s) return;
    const same = session && session.id === id, log = runs.get(id);
    if (!same || log) resetLive();
    session = s; unread.delete(id); setBusy(!!log || starting.has(id)); renderProviders(); render();
    if (log) { if (!log.length) track({ type: 'session' }); for (const ev of log) handle({ ...ev }); } // catch up with what it did so far
    if (!same || !$('#chatSearch').value.trim()) renderList(); updateStatusAI();
    if (msgId) {
      toggleChat(true);
      const n = $('#messages').querySelector(`[data-id="${msgId}"]`);
      if (n) { n.querySelectorAll('details').forEach(d => { d.open = true; }); n.scrollIntoView({ block: 'center' }); n.classList.remove('flash'); void n.offsetWidth; n.classList.add('flash'); }
      if (findText) Find.open(findText, n);
    }
    App.state.lastChat = Object.assign({}, App.state.lastChat, { [App.folder || '_']: id }); C.state.set({ lastChat: App.state.lastChat });
  }
  async function newChat() {
    session = await C.chats.create(App.folder || null, $('#provider').value || undefined);
    await openChat(session.id); toggleChat(true);
  }
  async function openForFolder() {
    await reloadAgents(); reloadCommands();
    const key = App.folder || '_';
    const last = (App.state.lastChat || {})[key];
    const list = await C.chats.list(App.folder || null);
    const pick = list.find(s => s.id === last) || list[0];
    if (pick) await openChat(pick.id); else { session = null; renderProviders(); render(); }
    renderList();
  }
  async function reloadAgents() {
    try { App.agents = await C.agents.list(App.folder || null); } catch (_) { App.agents = []; }
    renderAgents(); if (typeof Agents !== 'undefined') { Agents.render(); Agents.detect(); }
  }
  // Correct the AI while it works: Enter stops it (its work is kept) and sends your message right after.
  function sendText(t) { $('#input').value = t; autosize(); send(); }
  function syncSendBtn() {
    const has = !!$('#input').value.trim() || pendingFiles().length > 0;
    $('#send').classList.toggle('hidden', busy && !has);
    $('#send').title = busy ? 'Stop the AI (its work is kept) and send this instead' : `Send (${sendKey()})`;
    $('#send').classList.toggle('steer', busy && has);
  }
  async function send(retry = false) {
    const input = $('#input');
    if (attaching) return toast('Wait for the attachments to finish loading.');
    if (busy) {
      const t = input.value.trim();
      if ((!t && !pendingFiles().length) || !session || steers.has(session.id)) return;
      steers.set(session.id, t); input.value = ''; autosize(); syncSendBtn();
      status('Stopping and sending your message…');
      if (run) { run.steering = true; paintBar(); }
      C.ai.cancel(session.id);
      return;
    }
    const content = input.value.trim();
    if (!retry && !content && !pendingFiles().length) return;
    const bi = !retry && BUILTIN.find(c => content === '/' + c.name);
    if (bi) { input.value = ''; autosize(); hideSlash(); bi.run(); return; }
    hideSlash();
    const providerId = $('#provider').value;
    if (!providerId) return toast('Connect an AI first (AI accounts).');
    const p = App.prov(providerId);
    const mv = $('#model').value;
    if (p.type !== 'cli' && (!mv || mv.startsWith('__'))) return toast(`Choose a model for ${p.name} first.`);
    if (!session) session = await C.chats.create(App.folder || null, providerId);
    const attachOn = !$('#attach').classList.contains('hidden') && $('#attach').dataset.off !== '1';
    const activeFile = attachOn ? Editor.activePath() : null;
    const selection = attachOn ? Editor.selection() : '';
    const sendSessionId = session.id;
    const sendingFiles = retry ? [] : [...pendingFiles()];
    if (!retry) { attachmentDrafts.set(sendSessionId, []); renderAttachmentTray(); input.value = ''; autosize(); }
    const mine = {}; starting.set(sendSessionId, mine); setBusy(true);
    try {
      await Editor.saveAll(); // the AI should see what you see
      const args = {
        sessionId: sendSessionId, content, providerId, retry, attachmentIds: sendingFiles.map(a => a.id), contextMode: $('#handoffContext').value, mode: $('#mode').disabled ? 'ask' : $('#mode').value, activeFile, selection,
        model: mv.startsWith('__') ? '' : mv, effort: $('#effort').classList.contains('hidden') ? '' : $('#effort').value,
        agentId: $('#agent').value || null, team: [...team]
      };
      lastArgs.set(sendSessionId, args); await C.ai.send(args);
    } catch (e) {
      if (live && isOpen(sendSessionId)) { live.node.remove(); live = null; }
      toast(clean(e));
      if (!retry && sendingFiles.length) { attachmentDrafts.set(sendSessionId, [...sendingFiles, ...(attachmentDrafts.get(sendSessionId) || [])]); renderAttachmentTray(); }
      if (!retry && content && !input.value && isOpen(sendSessionId)) { input.value = content; autosize(); }
    } finally {
      // A newer message may already be on its way, or another chat is open by now.
      if (starting.get(sendSessionId) === mine) { starting.delete(sendSessionId); if (isOpen(sendSessionId) && !runs.has(sendSessionId)) { setBusy(false); updateStatusAI(); if (run) resetLive(); } }
    }
  }
  /** Another AI was picked while one is working: offer to switch right away. */
  function syncHandoff() {
    const p = App.prov($('#provider').value), b = $('#btnHandoff'), from = running && App.prov(running.pid), model = $('#model').value;
    const other = busy && p && running && (p.id !== running.pid || (running.model && !model.startsWith('__') && model !== running.model));
    b.classList.toggle('hidden', !other); if (!other) return;
    b.innerHTML = ''; b.append(el('span', { html: icon('switch') }), el('span', {}, p.id === running.pid ? `Continue with the new model now` : `Switch to ${p.name} now`), el('small', {}, `${from ? from.name : 'The AI'}'s work is kept`));
  }
  function hint() {
    const a = App.agents.find(x => x.id === $('#agent').value);
    $('#input').placeholder = busy ? `Type to correct it. ${sendKey()} stops it (its work is kept) and sends this instead.` : a ? `What should ${a.name} do now?` : 'Ask anything, or describe a change';
  }
  function setBusy(b) { busy = b; if (b) running = { pid: $('#provider').value, model: $('#model').value }; else running = null; syncHandoff(); syncSendBtn(); hint(); $('#stop').classList.toggle('hidden', !b);  document.body.classList.toggle('ai-busy', b); Work.chat(session, b); }
  async function compact() {
    if (!session || busy) return;
    if (!confirm('Shorten this chat? The selected AI writes a summary, and the AIs get that instead of the older messages. You can still read everything here.')) return;
    const id = session.id; starting.set(id, {}); setBusy(true); status('Compacting chat…');
    try { await C.chats.patch(id, { providerId: $('#provider').value }); const r = await C.ai.compact(id); App.cooldowns = r.cooldowns || {}; if (isOpen(id)) { session = r.session; render(); } status('Chat compacted'); }
    catch (e) { toast('Compact failed: ' + clean(e)); }
    finally { starting.delete(id); if (isOpen(id)) setBusy(false); }
  }
  function mention(p) {
    toggleChat(true);
    const i = $('#input'); i.value = (i.value ? i.value + ' ' : '') + '`' + App.rel(p) + '` '; autosize(); i.focus();
  }
  function useAgent(id, asTeamMember) {
    toggleChat(true);
    if (asTeamMember) { team.add(id); $('#teamBar').classList.remove('hidden'); renderTeam(); }
    else { $('#agent').value = id; if (id) applyAgent(id); renderChips(); }
    $('#input').focus();
  }
  function focusWithSelection() { updateAttach(); $('#input').focus(); }
  function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, innerHeight * 0.35) + 'px'; }

  $('#messages').addEventListener('click', e => {
    const b = e.target.closest('.code-bar button'); if (!b) return;
    const code = b.closest('pre').querySelector('code').textContent;
    if (b.dataset.act === 'copy') { navigator.clipboard.writeText(code); b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy', 1200); }
    if (b.dataset.act === 'insert') Editor.insertAtCursor(code);
  });
  $('#input').addEventListener('input', () => { autosize(); syncSendBtn(); });
  $('#input').addEventListener('keydown', e => { if (Kit.sends(e)) { e.preventDefault(); send(); } });
  const sendKey = () => Kit.prefs().sendKey === 'ctrl' ? 'Ctrl+Enter' : 'Enter';
  $('#input').addEventListener('focus', updateAttach);
  $('#send').onclick = () => send();
  $('#stop').onclick = () => session && C.ai.cancel(session.id);
  $('#btnNewChat').onclick = $('#btnNewChatSide').onclick = newChat;
  $('#btnCompact').onclick = compact;
  $('#chatsAll').onchange = renderList;
  $('#mode').onchange = e => { e.target.dataset.touched = '1'; };
  $('#provider').onchange = async e => {
    $('#provider').style.borderColor = colorOf(e.target.value); updateModeAvailability(); updateMeter();
    await loadModels(e.target.value); updateStatusAI();
    if (session && !busy) { session = await C.chats.patch(session.id, { providerId: e.target.value }); render(); }
    syncHandoff();
  };
  $('#autoSwitch').onchange = async e => {
    const cfg = JSON.parse(JSON.stringify(App.config)); cfg.autoSwitch = e.target.checked;
    App.config = await C.ai.saveConfig(cfg); updateStatusAI();
    toast(e.target.checked ? 'Auto-switch on: when an AI runs out, the next one continues.' : 'Auto-switch off.');
  };
  $('#chatTitle').addEventListener('change', async e => { if (session) { session = await C.chats.patch(session.id, { title: e.target.value }); renderList(); } });
  $('#chatTitle').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  setInterval(() => { if (Object.keys(App.cooldowns).length && !busy) renderProviders(); }, 60000);

  /** Show the changed chat (its copy was added, or it stopped waiting). */
  function update(s) { if (!s || !isOpen(s.id) || busy) return; const box = $('#messages'), top = box.scrollTop, end = box.scrollHeight - top - box.clientHeight < 80; session = s; render(); if (!end) box.scrollTop = top; renderList(); }
  /** For a request that needs changed files. */
  function ask(text) { if ($('#mode').value === 'ask' && !$('#mode').disabled) { $('#mode').value = 'edit'; $('#mode').dataset.touched = '1'; renderChips(); } sendText(text); }
  return { open: openChat, update, ask, isBusy: () => busy, current: () => session, setRunning: ids => { for (const id of ids || []) if (!runs.has(id)) runs.set(id, []); }, syncKeys: () => { syncSendBtn(); hint(); }, reviewLast, reloadCommands, find: (t) => Find.open(t), colorize, renderChips, aiPopover, render, renderProviders, renderList, openForFolder, newChat, mention, focusWithSelection, updateAttach, updateStatusAI, reloadAgents, useAgent, clearModels: () => { App.models = {}; } };
})();
