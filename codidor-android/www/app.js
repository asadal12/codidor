'use strict';
/* Codidor Android Companion UI */
(function () {
  const { BridgeClient, parsePairLink, loadHosts, loadActive, saveActive, removeHost, STORAGE_THEME } = window.CodidorApi;
  const api = new BridgeClient();

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'style') n.style.cssText = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  }

  const state = {
    boot: null,
    config: null,
    cooldowns: {},
    models: {},
    agents: [],
    commands: [],
    chats: [],
    session: null,
    providerId: 'claude',
    model: '',
    effort: '',
    mode: 'edit',
    contextMode: 'compact',
    agentId: '',
    team: new Set(),
    activeFile: null,
    pendingFiles: [],
    busy: false,
    steer: null,
    live: null,
    liveText: '',
    run: null,
    runTimer: 0,
    teamBox: null,
    tab: 'chat',
    filesRoot: '',
    filesDir: ''
  };

  const ICON = { Read: '📖', Edit: '✏️', MultiEdit: '✏️', Write: '📝', NotebookEdit: '✏️', Delete: '🗑', Run: '▶', Search: '🔎', Find: '🔎', Web: '🌐', Subagent: '🤖', Plan: '☑', Skill: '🧩', MCP: '🔌', Think: '💭' };
  const STEP_TEXT = { Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', Delete: 'Deleting', Run: 'Running', Search: 'Searching', Find: 'Finding', Web: 'Searching web', Subagent: 'Subagent', Plan: 'Planning', Skill: 'Skill', MCP: 'Tool', Think: 'Thinking:' };

  const prov = id => state.config && state.config.providers.find(p => p.id === id);
  const colorOf = id => (prov(id) || {}).color || '#7385FF';
  const cooling = id => (state.cooldowns[id] || 0) > Date.now();
  const baseName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p || '';
  const fmtTime = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ktok = c => { const t = Math.max(1, Math.round(c / 4)); return t >= 1000 ? (t / 1000).toFixed(t >= 10000 ? 0 : 1) + 'k' : String(t); };
  const clock = ms => { const t = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

  function toast(msg, kind = '') {
    const box = $('#toasts');
    const t = el('div', { class: 'toast ' + kind, onclick: () => t.remove() }, String(msg));
    box.append(t);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => t.remove(), 3800);
  }

  // ---------- Theme ----------
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const pref = localStorage.getItem(STORAGE_THEME) || 'system';
    const dark = pref === 'dark' || (pref === 'system' && mq.matches);
    document.body.classList.toggle('dark', dark);
    document.body.classList.toggle('light', !dark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#171A23' : '#ECEEF3');
  }
  mq.addEventListener('change', applyTheme);
  applyTheme();

  // ---------- Bottom Sheet ----------
  function openSheet(build) {
    const sheet = $('#sheet');
    sheet.innerHTML = '';
    build(sheet);
    $('#sheetBackdrop').classList.remove('hidden');
  }
  function closeSheet() {
    $('#sheetBackdrop').classList.add('hidden');
    $('#sheet').innerHTML = '';
  }
  $('#sheetBackdrop').addEventListener('click', e => { if (e.target.id === 'sheetBackdrop') closeSheet(); });

  // ---------- Navigation ----------
  function showPairedUI(paired) {
    $('#view-pair').classList.toggle('hidden', paired);
    $('#tabbar').classList.toggle('hidden', !paired);
    $('#btnNewChat').classList.toggle('hidden', !paired);
    $('#btnCompact').classList.toggle('hidden', !paired);
    if (paired) switchTab(state.tab || 'chat');
    else {
      $$('#screens .screen').forEach(s => s.classList.toggle('hidden', s.id !== 'view-pair'));
      $('#topTitle').textContent = 'Codidor';
      renderSavedHosts();
    }
  }

  function switchTab(name) {
    state.tab = name;
    $$('#tabbar .tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('#screens .screen').forEach(s => s.classList.toggle('hidden', s.id !== 'view-' + name));
    if (name === 'chats') refreshChats();
    if (name === 'files') initFilesTab();
    if (name === 'usage') refreshUsage();
  }
  $$('#tabbar .tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  // ---------- Pairing & Connection ----------
  function renderSavedHosts() {
    const list = loadHosts();
    $('#savedHostsCard').classList.toggle('hidden', !list.length);
    const box = $('#savedHostsList');
    box.innerHTML = '';
    for (const h of list) {
      box.append(el('div', { class: 'saved-host' },
        el('div', { class: 'sh-info' }, el('div', { class: 'sh-name' }, h.name || h.url), el('div', { class: 'sh-url mono' }, h.pc ? 'From anywhere' : h.url)),
        el('button', { class: 'mini-btn primary', onclick: () => connectTo(h) }, 'Connect'),
        el('button', { class: 'mini-btn', onclick: () => { removeHost(h); renderSavedHosts(); } }, '×')
      ));
    }
  }

  async function connectTo(host) {
    const stEl = $('#pairStatus');
    stEl.className = 'status-note';
    stEl.textContent = 'Connecting to PC…';
    try {
      const { boot } = await api.test(host);
      const saved = { url: host.url, token: host.token, pc: host.pc, name: host.name || boot.hostname || host.url, hostname: boot.hostname };
      saveActive(saved);
      api.setHost(saved);
      applyBootstrap(boot);
      api.connectEvents();
      showPairedUI(true);
      await loadInitialChat();
      toast(`Connected to ${boot.hostname || 'PC'}`, 'ok');
    } catch (err) {
      stEl.className = 'status-note err';
      stEl.textContent = err.message;
      toast(err.message, 'err');
    }
  }

  function applyBootstrap(boot) {
    state.boot = boot;
    state.config = boot.config;
    state.cooldowns = boot.cooldowns || {};
    state.providerId = state.providerId && prov(state.providerId) ? state.providerId : (boot.config.defaultProvider || 'claude');
    state.mode = boot.config.defaultMode || 'edit';
    state.contextMode = boot.config.handoffContext || 'auto';
    $('#topTitle').textContent = (api.host && api.host.name) || boot.hostname || 'Codidor';
    $('#connDot').className = 'conn-dot ok';
    renderComposerChips();
    loadModels(state.providerId);
  }

  async function loadInitialChat() {
    await refreshChats();
    const first = state.chats[0];
    if (first) await openChat(first.id);
    else {
      state.session = null;
      renderChat();
    }
  }

  $('#btnApplyPairLink').onclick = () => {
    const parsed = parsePairLink($('#pairLinkInput').value);
    if (!parsed) {
      $('#pairStatus').className = 'status-note err';
      $('#pairStatus').textContent = 'This is not a link from Codidor. Copy the whole link on the PC.';
      return;
    }
    $('#hostUrlInput').value = parsed.url;
    $('#hostTokenInput').value = parsed.token;
    connectTo(parsed);
  };

  // ---------- QR Code Camera Scanner ----------
  let qrStream = null, qrRaf = 0;
  function closeQrScanner() {
    clearTimeout(qrRaf);
    qrRaf = 0;
    if (qrStream) { for (const t of qrStream.getTracks()) t.stop(); qrStream = null; }
    $('#qrVideo').srcObject = null;
    $('#qrModal').classList.add('hidden');
  }
  /** Reads the code in the picture. Not every Android version has a reader built in, so jsQR is the second choice. */
  async function qrReader() {
    if ('BarcodeDetector' in window) {
      try { if ((await window.BarcodeDetector.getSupportedFormats()).includes('qr_code')) { const d = new window.BarcodeDetector({ formats: ['qr_code'] }); return async v => (await d.detect(v)).map(c => c.rawValue); } } catch (_) {}
    }
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d', { willReadFrequently: true });
    return async v => {
      const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight, 1)); canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
      if (!canvas.width || !canvas.height) return [];
      g.drawImage(v, 0, 0, canvas.width, canvas.height); const d = g.getImageData(0, 0, canvas.width, canvas.height), r = window.jsQR(d.data, d.width, d.height, { inversionAttempts: 'dontInvert' }); return r ? [r.data] : [];
    };
  }
  async function openQrScanner() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Use the camera app of your phone to scan the code, or paste the link.', 'warn');
    try {
      const read = await qrReader();
      qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      const video = $('#qrVideo');
      video.srcObject = qrStream;
      $('#qrModal').classList.remove('hidden');
      await video.play();
      const tick = async () => {
        if (!qrStream) return;
        let hit = null;
        try { for (const text of await read(video)) hit = hit || parsePairLink(text); } catch (_) {}
        if (hit) { closeQrScanner(); return connectTo(hit); }
        qrRaf = setTimeout(tick, 120);
      };
      tick();
    } catch (e) {
      closeQrScanner();
      toast(e.name === 'NotAllowedError' ? 'Codidor may not use the camera. Allow it in the settings of your phone, or paste the link.' : 'The camera does not work: ' + e.message, 'err');
    }
  }
  $('#btnScanQr').onclick = openQrScanner;
  $('#btnCloseQr').onclick = closeQrScanner;

  $('#btnSaveConn').onclick = () => {
    connectTo({
      url: $('#hostUrlInput').value,
      token: $('#hostTokenInput').value.trim()
    });
  };

  function openConnectionSheet() {
    const pref = localStorage.getItem(STORAGE_THEME) || 'system';
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'PC Connection & Settings'), el('div', { class: 'spacer' }), el('button', { class: 'mini-btn', onclick: closeSheet }, 'Done')));
      if (api.host) {
        s.append(el('div', { class: 'card' },
          el('div', { class: 'row gap' }, el('span', { class: 'conn-dot ' + (api.connected ? 'ok' : 'warn') }), el('b', {}, api.host.name || api.host.hostname || 'PC')),
          el('div', { class: 'muted small mono' }, api.host.pc ? 'From anywhere, encrypted' : api.host.url),
          el('div', { class: 'row gap' },
            el('button', { class: 'mini-btn grow', onclick: async () => { closeSheet(); api.connectEvents(); try { applyBootstrap(await api.bootstrap()); toast('Synced with PC', 'ok'); } catch (e) { toast(e.message, 'err'); } } }, 'Reconnect'),
            el('button', { class: 'mini-btn grow', onclick: () => { closeSheet(); api.disconnectEvents(); showPairedUI(false); } }, 'Switch PC')
          )));
      }
      s.append(el('div', { class: 'sheet-sec' }, 'Theme'));
      const row = el('div', { class: 'pill-row' });
      for (const [id, label] of [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']]) {
        row.append(el('button', { class: pref === id ? 'on' : '', onclick: () => { localStorage.setItem(STORAGE_THEME, id); applyTheme(); openConnectionSheet(); } }, label));
      }
      s.append(row);
    });
  }
  $('#btnHostPill').onclick = () => api.host ? openConnectionSheet() : showPairedUI(false);
  $('#btnConnectTop').onclick = openConnectionSheet;
  $('#btnRetryConn').onclick = () => api.connectEvents();

  // ---------- Live updates ----------
  api.on('status', ({ connected, refused }) => {
    $('#connDot').className = 'conn-dot ' + (connected ? 'ok' : 'warn');
    $('#connBanner').classList.toggle('hidden', connected || !api.host);
    $('#connBannerText').textContent = refused ? 'This code no longer works. Scan the new code on the PC.' : 'Connecting to your PC…';
  });
  api.on('connected', async () => {
    if (state.session) {
      try {
        const fresh = await api.getChat(state.session.id);
        state.session = fresh;
        state.live = null; state.teamBox = null;
        if (!fresh.running) { state.run = null; clearInterval(state.runTimer); state.runTimer = 0; paintLiveBar(); }
        setBusy(!!fresh.running);
        renderChat();
      } catch (_) {}
    }
  });
  // A phone sleeps when the screen is off. Catch up right away when it is used again.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && api.host && !$('#tabbar').classList.contains('hidden')) api.connectEvents(); });
  api.on('cooldowns', ({ cooldowns }) => { state.cooldowns = cooldowns || {}; renderComposerChips(); });
  api.on('sessions:changed', () => { if (state.tab === 'chats') refreshChats(); });
  api.on('ai:event', ({ sessionId, ev }) => {
    if (!state.session || state.session.id !== sessionId) return;
    handleAiEvent(ev);
  });

  // ---------- Models, Agents, Commands ----------
  async function loadModels(pid, refresh = false) {
    if (!pid) return;
    if (!state.models[pid] || refresh) {
      try { state.models[pid] = await api.models(pid, refresh); }
      catch (_) { state.models[pid] = { models: [], efforts: [] }; }
    }
    renderComposerChips();
  }

  async function reloadFolderExtras(folder) {
    try { state.agents = await api.agents(folder || ''); } catch (_) { state.agents = []; }
    try { state.commands = await api.commands(folder || ''); } catch (_) { state.commands = []; }
    for (const id of [...state.team]) if (!state.agents.some(a => a.id === id)) state.team.delete(id);
    renderComposerChips();
  }

  function modelLabel(pid, mid) {
    if (!mid) {
      const info = state.models[pid];
      if (info && info.defaultModel) return modelLabel(pid, info.defaultModel);
      return 'default';
    }
    const info = state.models[pid];
    const hit = info && info.models && info.models.find(m => m.id === mid);
    return hit ? hit.label.replace(/\s*\(.*\)$/, '') : mid;
  }

  // ---------- Chat Rendering & Live Events ----------
  const SUGGEST = ['Explain how this project works', 'Find bugs in recent changes', 'Write tests for the latest code', 'Summarize what we should do next'];
  $('#suggestChips').append(...SUGGEST.map(t => el('button', { onclick: () => { $('#msgInput').value = t; autosize(); $('#msgInput').focus(); } }, t)));

  function renderComposerChips() {
    const p = prov(state.providerId);
    const aiBtn = $('#chipAI');
    aiBtn.innerHTML = '';
    if (p) {
      aiBtn.append(el('span', { class: 'dot', style: `background:${p.color}` }), el('span', {}, p.name),
        el('span', { class: 'muted' }, [modelLabel(p.id, state.model), state.effort].filter(Boolean).join(' · ')));
      aiBtn.classList.toggle('warn', cooling(p.id));
    } else aiBtn.textContent = 'Select AI';

    const canAct = !!(state.session && state.session.folder && p && p.type === 'cli');
    if (!canAct) state.mode = 'ask';
    $('#chipMode').textContent = state.mode === 'full' ? '⚡ Full' : state.mode === 'edit' ? '✏️ Edit' : '💬 Ask';
    $('#chipMode').classList.toggle('on', state.mode !== 'ask');

    const a = state.agents.find(x => x.id === state.agentId);
    $('#chipAgent').textContent = a ? `👤 ${a.name}` : '👤 Agent';
    $('#chipAgent').classList.toggle('on', !!a);

    $('#chipTeam').textContent = state.team.size ? `👥 Team (${state.team.size})` : '👥 Team';
    $('#chipTeam').classList.toggle('on', state.team.size > 0);

    $('#chipContext').textContent = state.contextMode === 'full' ? 'Handoff: Full' : state.contextMode === 'auto' ? 'Handoff: Automatic' : 'Handoff: Compact';
  }

  function renderChat() {
    const box = $('#messages');
    box.querySelectorAll('.msg, .notice, .sub-card, .checkpoint, .team-live').forEach(n => n.remove());
    const s = state.session;
    $('#chatFolderChip').textContent = s && s.folder ? '📁 ' + baseName(s.folder) : 'No folder';
    $('#topTitle').textContent = (s && s.title) || (api.host && api.host.name) || 'Codidor';

    const msgs = s ? s.messages || [] : [];
    $('#chatEmpty').classList.toggle('hidden', msgs.length > 0);
    let lastA = -1;
    msgs.forEach((m, i) => { if (m.role === 'assistant') lastA = i; });
    const lastU = msgs.map(m => m.role).lastIndexOf('user');

    msgs.forEach((m, i) => {
      box.append(buildMsgNode(m, i === lastA && lastA > lastU));
      if (s.summary && s.summary.afterId === m.id) {
        box.append(el('div', { class: 'notice' }, `Messages above compacted by ${s.summary.by}.`));
      }
    });

    if (s && s.resume && !s.resume.missed && s.resume.at > Date.now()) box.append(el('div', { class: 'notice' }, `No usage left right now. The PC continues by itself at ${new Date(s.resume.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.`));
    if (s && s.handoff) {
      box.append(el('details', { class: 'checkpoint' },
        el('summary', {}, 'Model handoff checkpoint'),
        el('div', { class: 'muted small', style: 'margin:4px 0' }, s.handoff.reason || ''),
        el('div', { class: 'body', html: window.md(s.handoff.text) })
      ));
    }

    updateCtxMeter();
    renderComposerChips();
    renderPendingAttachments();
    renderActiveFileBanner();
    box.scrollTop = box.scrollHeight;
  }

  function buildMsgNode(m, isLast) {
    if (m.role === 'notice') {
      return el('div', { class: 'notice' + (/→|instead|switched|handoff|saved/i.test(m.content) ? ' handoff' : '') }, m.content);
    }
    if (m.role === 'subagent') {
      return el('details', { class: 'sub-card' },
        el('summary', {}, el('span', { class: 'dot', style: `background:${colorOf(m.providerId)}` }),
          el('b', {}, m.agentName || 'Subagent'),
          el('span', { class: 'muted small' }, `· ${m.round > 1 ? `round ${m.round} · ` : ''}${m.providerName || 'AI'}`)),
        el('div', { class: 'body', style: 'margin-top:6px', html: window.md(m.content) })
      );
    }
    if (m.role === 'user') {
      const attBox = m.attachments && m.attachments.length ? el('div', { class: 'att-list' }, ...m.attachments.map(a =>
        el('div', { class: 'att-item' },
          a.kind === 'image' ? api.showPicture(el('img', { alt: a.name }), state.session.id, a.id) : el('span', {}, '📎'),
          el('span', {}, a.name))
      )) : null;
      return el('div', { class: 'msg user' },
        m.file ? el('div', { class: 'muted small', style: 'margin-bottom:4px' }, '📄 ' + baseName(m.file)) : null,
        attBox,
        el('div', { class: 'body' }, m.command || m.content)
      );
    }

    const body = el('div', { class: 'body' });
    if (m.error) body.textContent = m.content;
    else if (m.stopped && !m.content) body.append(el('p', { class: 'muted' }, 'Stopped before writing an answer. Steps above are preserved.'));
    else body.innerHTML = window.md(m.content);

    const acts = m.activity && m.activity.length ? el('details', { class: 'activity' },
      el('summary', {}, `${m.activity.length} step${m.activity.length > 1 ? 's' : ''}`),
      ...m.activity.map(a => el('div', { class: 'act-line' }, el('span', {}, ICON[a.tool] || '•'), el('b', {}, a.tool), el('span', {}, a.detail || '')))
    ) : null;

    const thoughts = m.thoughts ? el('details', { class: 'activity' },
      el('summary', {}, 'Thought process'),
      el('div', { class: 'thought-text' }, m.thoughts)
    ) : null;

    const ctxBadge = m.ctx && m.ctx.sent ? (() => {
      const saved = (m.ctx.resumed || m.ctx.compact) && m.ctx.full > m.ctx.sent;
      return el('span', { class: 'tag' + (saved ? ' saved' : '') }, saved ? `${ktok(m.ctx.sent)} tok · saved ${ktok(m.ctx.full - m.ctx.sent)}` : `${ktok(m.ctx.sent)} tok`);
    })() : null;

    const actions = el('div', { class: 'msg-actions' });
    if (!m.error && m.content) actions.append(el('button', { onclick: () => copyText(m.content) }, 'Copy'));
    if (isLast && m.stopped) actions.append(el('button', { class: 'primary', onclick: () => sendQuick('Continue where you stopped.') }, 'Continue'));
    if (isLast) actions.append(el('button', { onclick: () => sendMessage(true) }, `Retry (${(prov(state.providerId) || {}).name || 'AI'})`));

    return el('div', { class: 'msg assistant' + (m.error ? ' error' : '') + (m.stopped ? ' stopped' : ''), style: `--rail:${m.error ? 'var(--danger)' : colorOf(m.providerId)}` },
      el('div', { class: 'who' },
        el('span', { class: 'pname', style: `color:${m.error ? 'var(--danger)' : colorOf(m.providerId)}` }, m.error ? 'No answer' : (m.providerName || 'AI')),
        m.model ? el('span', { class: 'tag' }, modelLabel(m.providerId, m.model)) : null,
        m.agentName ? el('span', { class: 'tag' }, m.agentName) : null,
        m.stopped ? el('span', { class: 'tag' }, m.handoff ? 'Handed off' : 'Stopped') : null,
        ctxBadge,
        el('span', { class: 'time' }, m.at ? fmtTime(m.at) : '')
      ),
      thoughts, acts, body, actions
    );
  }

  function updateCtxMeter() {
    if (!state.session) { $('#chatCtxMeter').textContent = ''; return; }
    const msgs = (state.session.messages || []).filter(m => (m.role === 'user' || m.role === 'assistant') && !m.error);
    const chars = msgs.reduce((n, m) => n + (m.content || '').length, 0);
    $('#chatCtxMeter').textContent = chars ? `≈ ${ktok(chars)} tok` : '';
  }

  function handleAiEvent(ev) {
    const box = $('#messages');
    const now = Date.now();
    if (!state.run && ev.type !== 'done') {
      state.run = { t0: now, name: 'AI', color: 'var(--accent)', steps: 0, files: new Set(), step: null };
      setBusy(true);
      if (!state.runTimer) state.runTimer = setInterval(paintLiveBar, 1000);
    }

    if (ev.type === 'session') { state.session = ev.session; renderChat(); }
    else if (ev.type === 'handoff') { if (state.session) state.session.handoff = ev.checkpoint; renderChat(); }
    else if (ev.type === 'quota') {
      const ws = (ev.windows || []).filter(w => typeof w.usedPercent === 'number').sort((a, b) => b.usedPercent - a.usedPercent);
      const badge = $('#quotaBadge');
      if (ws.length) {
        const left = Math.max(0, 100 - ws[0].usedPercent);
        badge.textContent = `${left.toFixed(1)}% left`;
        badge.classList.remove('hidden');
        badge.classList.toggle('low', left <= 10);
      }
    }
    else if (ev.type === 'team') {
      state.teamBox = el('div', { class: 'sub-card team-live' }, el('b', {}, `👥 ${ev.members.length} subagents working…`));
      box.append(state.teamBox);
      box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'round' && state.teamBox && ev.round > 1) {
      state.teamBox.querySelector('b').textContent = `👥 Round ${ev.round} of ${ev.of}: peer review…`;
    }
    else if (ev.type === 'leadStart' && state.teamBox) {
      state.teamBox.querySelector('b').textContent = '👥 Combining team findings…';
    }
    else if (ev.type === 'start' || (!state.live && (ev.type === 'delta' || ev.type === 'activity'))) {
      // Joined in the middle of an answer: show it from here on. The whole answer comes at the end.
      if (ev.type !== 'start') { const p = prov(state.session.providerId) || {}, first = ev; handleAiEvent({ type: 'start', name: p.name || 'AI', color: p.color || '#7385FF' }); return handleAiEvent(first); }
      if (state.live) state.live.node.remove();
      state.liveText = '';
      if (state.run) { state.run.name = ev.name; state.run.color = ev.color; state.run.step = null; }
      const acts = el('div', { class: 'live-acts' });
      const body = el('div', { class: 'body' }, el('span', { class: 'muted' }, 'Working…'));
      const node = el('div', { class: 'msg assistant', style: `--rail:${ev.color}` },
        el('div', { class: 'who' }, el('span', { class: 'pname', style: `color:${ev.color}` }, ev.name), el('span', { class: 'time' }, 'live')),
        acts, body
      );
      state.live = { node, acts, body };
      box.append(node);
      box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'activity' && state.live) {
      if (state.run) {
        state.run.steps++;
        if (/Edit|Write|Delete/.test(ev.tool)) state.run.files.add(ev.detail);
        state.run.step = { tool: ev.tool, detail: ev.detail };
      }
      state.live.acts.append(el('div', { class: 'act-line' }, el('span', {}, ICON[ev.tool] || '•'), el('b', {}, ev.tool), el('span', {}, ev.detail || '')));
      while (state.live.acts.children.length > 5) state.live.acts.firstChild.remove();
      box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'delta' && state.live) {
      state.liveText += ev.text;
      state.live.body.innerHTML = window.md(state.liveText);
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 220;
      if (near) box.scrollTop = box.scrollHeight;
    }
    else if (ev.type === 'switch') {
      box.append(el('div', { class: 'notice handoff' }, ev.text));
      if (state.live) { state.live.node.remove(); state.live = null; }
    }
    else if (ev.type === 'info') {
      box.append(el('div', { class: 'notice' }, ev.text));
    }
    else if (ev.type === 'error') {
      toast(ev.message || 'AI error', 'err');
      setBusy(false);
    }
    else if (ev.type === 'done') {
      state.live = null;
      state.teamBox = null;
      state.run = null;
      clearInterval(state.runTimer);
      state.runTimer = 0;
      state.session = ev.session;
      state.cooldowns = ev.cooldowns || {};
      if (state.session && state.session.providerId) state.providerId = state.session.providerId;
      setBusy(false);
      renderChat();
      if (ev.error) toast('No AI could answer. See chat for details.', 'err');
      if (state.steer !== null) {
        const nextText = state.steer;
        state.steer = null;
        sendQuick(nextText);
      }
    }
    paintLiveBar();
  }

  function paintLiveBar() {
    const bar = $('#liveBar');
    if (!state.run) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    bar.classList.remove('hidden');
    bar.style.setProperty('--ai', state.run.color);
    const what = state.run.step
      ? `${STEP_TEXT[state.run.step.tool] || state.run.step.tool} ${state.run.step.detail || ''}`
      : 'Working on your PC…';
    bar.innerHTML = '';
    bar.append(
      el('div', { class: 'lb-top' },
        el('span', { class: 'lb-dot' }),
        el('b', {}, `${state.run.name} · ${clock(Date.now() - state.run.t0)}`),
        state.run.steps ? el('span', { class: 'muted small' }, `${state.run.steps} steps`) : null,
        el('div', { class: 'spacer' }),
        el('button', { class: 'mini-btn', onclick: openSwitchNowSheet }, 'Switch now')
      ),
      el('div', { class: 'lb-what' }, what)
    );
  }

  function setBusy(b) {
    state.busy = b;
    $('#btnStop').classList.toggle('hidden', !b);
    if (!b) $('#quotaBadge').classList.add('hidden');
    syncSendBtn();
  }

  function syncSendBtn() {
    const has = !!$('#msgInput').value.trim() || state.pendingFiles.length > 0;
    $('#btnSend').classList.toggle('hidden', state.busy && !has);
    $('#btnSend').classList.toggle('steer', state.busy && has);
    $('#msgInput').placeholder = state.busy ? 'Type to steer (stops current step & sends)…' : 'Ask, or describe a change…';
  }

  // ---------- Sending, Steering, Handoff, Compact ----------
  async function ensureSession() {
    if (state.session) return state.session;
    const folder = state.filesRoot || (state.boot && state.boot.lastFolder) || null;
    state.session = await api.createChat(folder, state.providerId);
    await reloadFolderExtras(state.session.folder);
    return state.session;
  }

  function sendQuick(text) {
    $('#msgInput').value = text;
    autosize();
    sendMessage(false);
  }

  async function sendMessage(retry = false) {
    const inp = $('#msgInput');
    if (state.busy) {
      const t = inp.value.trim();
      if (!t || !state.session || state.steer !== null) return;
      state.steer = t;
      inp.value = '';
      autosize();
      syncSendBtn();
      toast('Stopping current turn to send your correction…', 'warn');
      try { await api.cancel(state.session.id); } catch (e) { toast(e.message, 'err'); }
      return;
    }

    const content = inp.value.trim();
    if (!retry && !content && !state.pendingFiles.length) return;
    hideSlash();
    if (!retry && content === '/new') { inp.value = ''; autosize(); return createNewChat(); }
    if (!retry && content === '/compact') { inp.value = ''; autosize(); return compactChat(); }

    try {
      const s = await ensureSession();
      const attachmentIds = state.pendingFiles.map(a => a.id);
      if (!retry) {
        inp.value = '';
        autosize();
        state.pendingFiles = [];
        renderPendingAttachments();
      }
      setBusy(true);
      await api.send(s.id, {
        content,
        providerId: state.providerId,
        retry,
        mode: state.mode,
        activeFile: state.activeFile || null,
        model: state.model || '',
        effort: state.effort || '',
        agentId: state.agentId || null,
        team: [...state.team],
        attachmentIds,
        contextMode: state.contextMode
      });
    } catch (e) {
      setBusy(false);
      toast(e.message, 'err');
    }
  }

  async function createNewChat(folderOverride) {
    if (state.busy) return toast('Wait for the current turn to finish or press Stop.', 'warn');
    try {
      const folder = folderOverride !== undefined ? folderOverride : (state.session ? state.session.folder : (state.boot && state.boot.lastFolder) || null);
      const s = await api.createChat(folder, state.providerId);
      state.session = s;
      state.activeFile = null;
      await reloadFolderExtras(s.folder);
      renderChat();
      switchTab('chat');
    } catch (e) { toast(e.message, 'err'); }
  }

  async function compactChat() {
    if (!state.session || state.busy) return;
    if (!confirm('Summarize older messages to save context for every AI?')) return;
    setBusy(true);
    toast('Compacting chat…');
    try {
      const r = await api.compact(state.session.id);
      state.session = r.session;
      state.cooldowns = r.cooldowns || {};
      renderChat();
      toast('Chat compacted', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    finally { setBusy(false); }
  }

  function openSwitchNowSheet() {
    if (!state.session || !state.busy || !state.config) return;
    const enabled = state.config.order.map(prov).filter(p => p && p.enabled);
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'Switch AI now'), el('div', { class: 'spacer' }), el('button', { class: 'mini-btn', onclick: closeSheet }, 'Cancel')));
      s.append(el('p', { class: 'muted small', style: 'margin:0' }, 'Codidor will stop the current AI, keep everything it did, save a handoff checkpoint and continue with your chosen AI.'));
      for (const p of enabled) {
        s.append(el('div', { class: 'sheet-item', onclick: async () => {
          closeSheet();
          try {
            await api.handoff(state.session.id, { providerId: p.id, contextMode: state.contextMode });
            state.providerId = p.id;
            toast(`Handing off to ${p.name}…`, 'ok');
          } catch (e) { toast(e.message, 'err'); }
        } }, el('span', { class: 'dot', style: `background:${p.color}` }), el('b', { class: 'grow' }, p.name), cooling(p.id) ? el('span', { class: 'muted small' }, 'cooling down') : null));
      }
    });
  }

  // ---------- Composer Sheets (AI/Model/Effort, Mode, Agent, Team) ----------
  $('#chipAI').onclick = async () => {
    if (!state.config) return;
    await loadModels(state.providerId);
    const enabled = state.config.order.map(prov).filter(p => p && p.enabled);
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'AI, Model & Effort'), el('div', { class: 'spacer' }), el('button', { class: 'mini-btn', onclick: closeSheet }, 'Done')));
      s.append(el('div', { class: 'sheet-sec' }, 'AI Provider'));
      for (const p of enabled) {
        s.append(el('div', { class: 'sheet-item' + (p.id === state.providerId ? ' sel' : ''), onclick: async () => {
          state.providerId = p.id;
          state.model = p.model || '';
          state.effort = p.effort || '';
          if (state.session && !state.busy) {
            try { state.session = await api.patchChat(state.session.id, { providerId: p.id }); } catch (_) {}
          }
          await loadModels(p.id);
          renderComposerChips();
          $('#chipAI').click();
        } }, el('span', { class: 'dot', style: `background:${p.color}` }), el('b', { class: 'grow' }, p.name),
          el('span', { class: 'muted small' }, cooling(p.id) ? `until ${fmtTime(state.cooldowns[p.id])}` : (p.type === 'cli' ? 'subscription' : 'API'))));
      }
      const info = state.models[state.providerId] || { models: [], efforts: [] };
      if (info.models && info.models.length) {
        s.append(el('div', { class: 'sheet-sec' }, 'Model'));
        const row = el('div', { class: 'pill-row' });
        row.append(el('button', { class: !state.model ? 'on' : '', onclick: () => { state.model = ''; renderComposerChips(); closeSheet(); } }, 'Default'));
        for (const m of info.models) {
          row.append(el('button', { class: state.model === m.id ? 'on' : '', onclick: () => { state.model = m.id; renderComposerChips(); closeSheet(); } }, m.label.replace(/\s*\(.*\)$/, '')));
        }
        s.append(row);
      }
      if (info.efforts && info.efforts.length) {
        s.append(el('div', { class: 'sheet-sec' }, 'Reasoning Effort'));
        const row = el('div', { class: 'pill-row' });
        row.append(el('button', { class: !state.effort ? 'on' : '', onclick: () => { state.effort = ''; renderComposerChips(); closeSheet(); } }, 'default'));
        for (const ef of info.efforts) {
          row.append(el('button', { class: state.effort === ef ? 'on' : '', onclick: () => { state.effort = ef; renderComposerChips(); closeSheet(); } }, ef));
        }
        s.append(row);
      }
    });
  };

  $('#chipMode').onclick = () => {
    const p = prov(state.providerId);
    const canAct = !!(state.session && state.session.folder && p && p.type === 'cli');
    if (!canAct) return toast('Open a project chat with a subscription AI to enable Edit/Full modes.', 'warn');
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'Permission Mode'), el('div', { class: 'spacer' }), el('button', { class: 'mini-btn', onclick: closeSheet }, 'Done')));
      for (const [m, title, desc] of [
        ['ask', '💬 Ask', 'Answers only — never edits files or runs commands.'],
        ['edit', '✏️ Edit files', 'Can read and edit files in the project folder on your PC.'],
        ['full', '⚡ Full access', 'Can edit files AND run shell commands (builds, tests).']
      ]) {
        s.append(el('div', { class: 'sheet-item' + (state.mode === m ? ' sel' : ''), onclick: () => { state.mode = m; renderComposerChips(); closeSheet(); } },
          el('div', { class: 'grow' }, el('b', {}, title), el('div', { class: 'muted small' }, desc))));
      }
    });
  };

  $('#chipAgent').onclick = () => {
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'Agent Role'), el('div', { class: 'spacer' }), el('button', { class: 'mini-btn', onclick: closeSheet }, 'Done')));
      s.append(el('div', { class: 'sheet-item' + (!state.agentId ? ' sel' : ''), onclick: () => { state.agentId = ''; renderComposerChips(); closeSheet(); } },
        el('div', { class: 'grow' }, el('b', {}, 'No agent'), el('div', { class: 'muted small' }, 'The AI answers as itself'))));
      for (const a of state.agents) {
        s.append(el('div', { class: 'sheet-item' + (state.agentId === a.id ? ' sel' : ''), onclick: () => {
          state.agentId = a.id;
          if (a.ai && prov(a.ai) && prov(a.ai).enabled) state.providerId = a.ai;
          if (a.model) state.model = a.model;
          if (a.effort) state.effort = a.effort;
          renderComposerChips();
          closeSheet();
        } }, el('span', { class: 'dot', style: `background:${a.color || '#7385FF'}` }),
          el('div', { class: 'grow' }, el('b', {}, a.name), el('div', { class: 'muted small' }, a.description || ''))));
      }
    });
  };

  $('#chipTeam').onclick = () => {
    openSheet(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h3', {}, 'Subagent Team'), el('div', { class: 'spacer' }),
        state.team.size ? el('button', { class: 'mini-btn', onclick: () => { state.team.clear(); renderComposerChips(); closeSheet(); } }, 'Clear') : null,
        el('button', { class: 'mini-btn primary', onclick: closeSheet }, 'Done')));
      s.append(el('p', { class: 'muted small', style: 'margin:0' }, 'Pick up to 6 agents. They work in parallel on their assigned AIs and peer-review each other before the lead writes the final answer.'));
      if (!state.agents.length) s.append(el('p', { class: 'muted' }, 'No agents created on your PC yet.'));
      for (const a of state.agents) {
        const on = state.team.has(a.id);
        s.append(el('div', { class: 'sheet-item' + (on ? ' sel' : ''), onclick: () => {
          if (state.team.has(a.id)) state.team.delete(a.id);
          else if (state.team.size < 6) state.team.add(a.id);
          renderComposerChips();
          $('#chipTeam').click();
        } }, el('span', { class: 'dot', style: `background:${a.color || '#7385FF'}` }),
          el('div', { class: 'grow' }, el('b', {}, a.name), el('div', { class: 'muted small' }, a.description || '')),
          el('span', {}, on ? '✓' : '')));
      }
    });
  };

  $('#chipContext').onclick = async () => {
    state.contextMode = { auto: 'compact', compact: 'full' }[state.contextMode] || 'auto';
    if (state.session) {
      try { state.session = await api.patchChat(state.session.id, { contextMode: state.contextMode }); } catch (_) {}
    }
    renderComposerChips();
    toast({ auto: 'Handoff mode: Automatic', compact: 'Handoff mode: Compact checkpoint' }[state.contextMode] || 'Handoff mode: Full chat');
  };

  // ---------- Slash Commands & Attachments ----------
  function hideSlash() { $('#slashMenu').classList.add('hidden'); }
  function showSlash() {
    const v = $('#msgInput').value;
    const m = v.match(/^\/([\w.:-]*)$/);
    if (!m) return hideSlash();
    const q = m[1].toLowerCase();
    const builtins = [
      { name: 'new', description: 'Start a new chat' },
      { name: 'compact', description: 'Summarize older messages to save context' }
    ];
    const items = [...builtins, ...state.commands].filter(c => !q || c.name.toLowerCase().includes(q) || (c.alias || '').toLowerCase().includes(q)).slice(0, 20);
    const box = $('#slashMenu');
    box.innerHTML = '';
    if (!items.length) return hideSlash();
    for (const c of items) {
      box.append(el('div', { class: 'sm-item', onclick: () => {
        $('#msgInput').value = '/' + (c.alias || c.name) + ' ';
        hideSlash();
        autosize();
        $('#msgInput').focus();
      } }, el('code', {}, '/' + (c.alias || c.name)), el('span', { class: 'sm-desc' }, c.description || '')));
    }
    box.classList.remove('hidden');
  }

  function renderPendingAttachments() {
    const tray = $('#attachmentTray');
    tray.innerHTML = '';
    for (const a of state.pendingFiles) {
      tray.append(el('div', { class: 'att-item' },
        a.kind === 'image' ? api.showPicture(el('img', { alt: a.name }), state.session.id, a.id) : el('span', {}, '📎'),
        el('span', {}, a.name),
        el('button', { class: 'mini-btn', style: 'border:none;padding:2px 5px', onclick: () => { state.pendingFiles = state.pendingFiles.filter(x => x.id !== a.id); renderPendingAttachments(); syncSendBtn(); } }, '×')
      ));
    }
  }

  function renderActiveFileBanner() {
    const b = $('#attachFileBanner');
    if (!state.activeFile) { b.classList.add('hidden'); b.innerHTML = ''; return; }
    b.classList.remove('hidden');
    b.innerHTML = '';
    b.append(el('span', { class: 'grow mono small' }, '📄 ' + baseName(state.activeFile)),
      el('button', { class: 'mini-btn', onclick: () => { state.activeFile = null; renderActiveFileBanner(); } }, '×'));
  }

  $('#fileInput').addEventListener('change', async e => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    try {
      const s = await ensureSession();
      const payload = await Promise.all(files.slice(0, 10).map(async f => ({
        name: f.name,
        base64: await fileToBase64(f)
      })));
      const added = await api.uploadAttachments(s.id, payload);
      state.pendingFiles.push(...added);
      renderPendingAttachments();
      syncSendBtn();
      toast(`Attached ${added.length} file${added.length > 1 ? 's' : ''}`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('Could not read file'));
      r.readAsDataURL(file);
    });
  }

  // ---------- Chats Tab ----------
  let chatSearchTimer = 0;
  function populateProjectSelect(selectEl, includeAll) {
    const cur = selectEl.value;
    selectEl.innerHTML = '';
    if (includeAll) selectEl.append(el('option', { value: '__all' }, 'All projects & folders'));
    const seen = new Set();
    for (const p of (state.boot && state.boot.projects) || []) {
      seen.add(p.folder.toLowerCase());
      selectEl.append(el('option', { value: p.folder }, `📁 ${p.name}`));
    }
    for (const f of (state.boot && state.boot.recentFolders) || []) {
      if (seen.has(f.toLowerCase())) continue;
      seen.add(f.toLowerCase());
      selectEl.append(el('option', { value: f }, `📂 ${baseName(f)}`));
    }
    if (includeAll) selectEl.append(el('option', { value: '' }, 'No folder'));
    if ([...selectEl.options].some(o => o.value === cur)) selectEl.value = cur;
  }

  async function refreshChats() {
    populateProjectSelect($('#chatsProjectFilter'), true);
    const q = $('#chatSearchInput').value.trim();
    const box = $('#chatsList');
    box.innerHTML = '';
    try {
      if (q) {
        const res = await api.searchChats(q);
        if (!res.length) return box.append(el('p', { class: 'muted panel-pad' }, 'No matching chats found.'));
        for (const r of res) {
          box.append(el('div', { class: 'list-item' + (state.session && state.session.id === r.id ? ' active' : ''), onclick: () => openChat(r.id, true) },
            el('span', { class: 'dot', style: `background:${colorOf(r.providerId)}` }),
            el('div', { class: 'li-main' },
              el('div', { class: 'li-title' }, r.title),
              el('div', { class: 'li-sub' }, `${r.folder ? baseName(r.folder) + ' · ' : ''}${r.count || 0} matches`))
          ));
        }
        return;
      }
      const filter = $('#chatsProjectFilter').value;
      const list = await api.listChats(filter === '__all' ? undefined : filter);
      state.chats = list;
      if (!list.length) return box.append(el('p', { class: 'muted panel-pad' }, 'No chats yet. Tap + New chat to start.'));
      for (const s of list) {
        box.append(el('div', { class: 'list-item' + (state.session && state.session.id === s.id ? ' active' : ''), onclick: () => openChat(s.id, true) },
          el('span', { class: 'dot', style: `background:${colorOf(s.providerId)}` }),
          el('div', { class: 'li-main' },
            el('div', { class: 'li-title' }, s.title),
            el('div', { class: 'li-sub' }, `${s.folder ? baseName(s.folder) + ' · ' : ''}${new Date(s.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`)),
          s.running ? el('span', { class: 'run-pill' }, 'Running') : null,
          el('button', { class: 'mini-btn', onclick: async e => {
            e.stopPropagation();
            if (!confirm('Delete this chat on your PC?')) return;
            await api.deleteChat(s.id);
            if (state.session && state.session.id === s.id) state.session = null;
            refreshChats();
          } }, '×')
        ));
      }
    } catch (e) { box.append(el('p', { class: 'muted panel-pad' }, e.message)); }
  }

  async function openChat(id, goToTab = false) {
    try {
      const s = await api.getChat(id);
      state.session = s;
      if (s.providerId && prov(s.providerId)) state.providerId = s.providerId;
      state.contextMode = s.contextMode || (state.config && state.config.handoffContext) || 'auto';
      setBusy(!!s.running);
      await Promise.all([loadModels(state.providerId), reloadFolderExtras(s.folder)]);
      renderChat();
      if (goToTab) switchTab('chat');
    } catch (e) { toast(e.message, 'err'); }
  }

  $('#chatSearchInput').addEventListener('input', () => { clearTimeout(chatSearchTimer); chatSearchTimer = setTimeout(refreshChats, 250); });
  $('#chatsProjectFilter').addEventListener('change', refreshChats);
  $('#btnNewChatInFilter').onclick = () => {
    const f = $('#chatsProjectFilter').value;
    createNewChat(f === '__all' ? undefined : (f || null));
  };

  // ---------- Files Tab ----------
  function initFilesTab() {
    const sel = $('#filesWorkspaceSelect');
    populateProjectSelect(sel, false);
    if (!sel.options.length) {
      $('#filesList').innerHTML = '<p class="muted panel-pad">Open a project or folder in desktop Codidor first.</p>';
      return;
    }
    if (!state.filesRoot) {
      state.filesRoot = (state.session && state.session.folder) || sel.value;
      if ([...sel.options].some(o => o.value === state.filesRoot)) sel.value = state.filesRoot;
      else state.filesRoot = sel.value;
      state.filesDir = state.filesRoot;
    }
    loadDir(state.filesDir);
  }

  async function loadDir(dir) {
    state.filesDir = dir;
    renderBreadcrumbs();
    const box = $('#filesList');
    box.innerHTML = '<p class="muted panel-pad">Loading…</p>';
    try {
      const r = await api.fsList(dir);
      box.innerHTML = '';
      if (!r.entries.length) return box.append(el('p', { class: 'muted panel-pad' }, 'Empty folder.'));
      for (const ent of r.entries) {
        box.append(el('div', { class: 'list-item', style: ent.dim ? 'opacity:.55' : '', onclick: () => ent.dir ? loadDir(ent.path) : openFileViewer(ent.path) },
          el('span', {}, ent.dir ? '📁' : '📄'),
          el('div', { class: 'li-main' }, el('div', { class: 'li-title mono' }, ent.name))
        ));
      }
    } catch (e) { box.innerHTML = `<p class="muted panel-pad">${window.esc(e.message)}</p>`; }
  }

  function renderBreadcrumbs() {
    const box = $('#filesBreadcrumbs');
    box.innerHTML = '';
    if (!state.filesRoot || !state.filesDir) return;
    const rel = state.filesDir.slice(state.filesRoot.length).replace(/^[\\/]+/, '');
    const parts = rel ? rel.split(/[\\/]/).filter(Boolean) : [];
    const sep = state.filesRoot.includes('\\') ? '\\' : '/';
    box.append(el('button', { onclick: () => loadDir(state.filesRoot) }, baseName(state.filesRoot)));
    let acc = state.filesRoot;
    for (const part of parts) {
      acc += sep + part;
      const target = acc;
      box.append(el('span', {}, '/'), el('button', { onclick: () => loadDir(target) }, part));
    }
  }

  async function openFileViewer(filePath) {
    try {
      const r = await api.fsRead(filePath);
      if (r.binary) return toast('Binary file cannot be previewed.', 'warn');
      if (r.tooBig) return toast('File is too large to preview on mobile.', 'warn');
      $('#fvName').textContent = baseName(filePath);
      const lines = String(r.content || '').split('\n');
      $('#fvCode').textContent = lines.map((l, i) => `${String(i + 1).padStart(4, ' ')}  ${l}`).join('\n');
      $('#btnAskAboutFile').onclick = () => {
        state.activeFile = filePath;
        $('#fileViewer').classList.add('hidden');
        renderActiveFileBanner();
        switchTab('chat');
        $('#msgInput').focus();
      };
      $('#fileViewer').classList.remove('hidden');
    } catch (e) { toast(e.message, 'err'); }
  }

  $('#btnCloseViewer').onclick = () => $('#fileViewer').classList.add('hidden');
  $('#filesWorkspaceSelect').onchange = e => { state.filesRoot = e.target.value; loadDir(state.filesRoot); };
  $('#btnFilesSearchToggle').onclick = () => {
    $('#filesSearchBar').classList.toggle('hidden');
    if (!$('#filesSearchBar').classList.contains('hidden')) $('#filesSearchInput').focus();
    else loadDir(state.filesDir);
  };
  let fsSearchTimer = 0;
  $('#filesSearchInput').addEventListener('input', () => {
    clearTimeout(fsSearchTimer);
    fsSearchTimer = setTimeout(async () => {
      const q = $('#filesSearchInput').value.trim();
      if (!q) return loadDir(state.filesDir);
      const box = $('#filesList');
      box.innerHTML = '<p class="muted panel-pad">Searching…</p>';
      try {
        const res = await api.fsSearch(state.filesRoot, q);
        box.innerHTML = '';
        if (res.error) return box.append(el('p', { class: 'muted panel-pad' }, res.error));
        if (!res.files.length) return box.append(el('p', { class: 'muted panel-pad' }, 'No matches found.'));
        for (const f of res.files.slice(0, 60)) {
          box.append(el('div', { class: 'list-item', onclick: () => openFileViewer(f.path) },
            el('div', { class: 'li-main' },
              el('div', { class: 'li-title mono' }, f.rel),
              el('div', { class: 'li-sub mono' }, `L${f.matches[0].line}: ${f.matches[0].text.trim()}`))
          ));
        }
      } catch (e) { box.innerHTML = `<p class="muted panel-pad">${window.esc(e.message)}</p>`; }
    }, 300);
  });

  // ---------- Usage Tab ----------
  async function refreshUsage() {
    const box = $('#usageBody');
    box.innerHTML = '<p class="muted">Loading live usage from PC…</p>';
    try {
      const data = await api.usage();
      box.innerHTML = '';
      const entries = Object.entries(data || {});
      if (!entries.length) return box.append(el('p', { class: 'muted' }, 'No enabled AIs yet.'));
      for (const [, u] of entries) {
        const card = el('div', { class: 'usage-card' },
          el('div', { class: 'usage-head' }, el('span', { class: 'dot', style: `background:${u.color}` }), el('b', {}, u.name), el('span', { class: 'muted small' }, u.live && u.live.plan ? u.live.plan : ''))
        );
        if (u.live && u.live.windows && u.live.windows.length) {
          for (const w of u.live.windows) {
            const pct = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
            const resetStr = w.resetsAt ? `resets ${new Date(w.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
            card.append(el('div', { class: 'bar-row' },
              el('div', { class: 'bar-top' }, el('span', {}, w.label), el('span', { class: 'muted' }, `${pct}% used${resetStr ? ' · ' + resetStr : ''}`)),
              el('div', { class: 'bar-track' }, el('div', { class: 'bar-fill', style: `width:${pct}%;background:${pct >= 90 ? 'var(--danger)' : u.color}` }))
            ));
          }
        } else if (u.live && u.live.note) {
          card.append(el('p', { class: 'muted small', style: 'margin:0 0 6px' }, u.live.note));
        }
        if (u.stats) {
          card.append(el('div', { class: 'stat-grid' },
            el('div', { class: 'stat-box' }, el('b', {}, u.stats.h5.requests), el('span', {}, '5h msgs')),
            el('div', { class: 'stat-box' }, el('b', {}, u.stats.d7.requests), el('span', {}, '7d msgs')),
            el('div', { class: 'stat-box' }, el('b', {}, ktok((u.stats.d7.inTok + u.stats.d7.outTok) * 4)), el('span', {}, '7d tok'))
          ));
        }
        box.append(card);
      }
    } catch (e) { box.innerHTML = `<p class="muted">${window.esc(e.message)}</p>`; }
  }
  $('#btnRefreshUsage').onclick = refreshUsage;
  $('#btnClearCooldowns').onclick = async () => {
    try { await api.clearCooldowns(); state.cooldowns = {}; renderComposerChips(); toast('Usage cooldowns cleared', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };

  // ---------- Misc UI wiring ----------
  function copyText(t) {
    const old = () => { // without https there is no clipboard object
      const a = el('textarea', { style: 'position:fixed;top:0;left:0;opacity:0' }); a.value = t; document.body.append(a); a.select();
      const ok = document.execCommand('copy'); a.remove(); toast(ok ? 'Copied' : 'Could not copy', ok ? 'ok' : 'err');
    };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => toast('Copied', 'ok')).catch(old); else old();
  }
  $('#messages').addEventListener('click', e => {
    const b = e.target.closest('button[data-act="copy"]');
    if (!b) return;
    const code = b.closest('pre').querySelector('code').textContent;
    copyText(code);
  });

  function autosize() {
    const t = $('#msgInput');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 130) + 'px';
  }
  $('#msgInput').addEventListener('input', () => { autosize(); syncSendBtn(); showSlash(); });
  $('#msgInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.innerWidth >= 720) {
      e.preventDefault();
      sendMessage(false);
    }
  });
  $('#btnSend').onclick = () => sendMessage(false);
  $('#btnStop').onclick = async () => { if (state.session) try { await api.cancel(state.session.id); } catch (e) { toast(e.message, 'err'); } };
  $('#btnNewChat').onclick = () => createNewChat();
  $('#btnCompact').onclick = compactChat;

  // ---------- Boot ----------
  (async function boot() {
    // Handle Capacitor Android hardware back button and codidor-pair:// deep links.
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      window.Capacitor.Plugins.App.addListener('backButton', () => {
        if (!$('#qrModal').classList.contains('hidden')) return closeQrScanner();
        if (!$('#sheetBackdrop').classList.contains('hidden')) return closeSheet();
        if (!$('#fileViewer').classList.contains('hidden')) return $('#fileViewer').classList.add('hidden');
        if (state.tab !== 'chat' && api.host) return switchTab('chat');
      });
      window.Capacitor.Plugins.App.addListener('appUrlOpen', ({ url }) => {
        const parsed = parsePairLink(url);
        if (parsed) connectTo(parsed);
      });
    }

    // 1-tap auto-pair when opened via camera QR scan (https://<address>/#pair=<token>).
    if (window.location.hash && /pair=|token=/i.test(window.location.hash)) {
      const fromHash = parsePairLink(window.location.href);
      try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
      if (fromHash) {
        $('#hostUrlInput').value = fromHash.url;
        $('#hostTokenInput').value = fromHash.token;
        await connectTo(fromHash);
        return;
      }
    }

    const active = loadActive();
    if (active) {
      $('#hostUrlInput').value = active.url;
      $('#hostTokenInput').value = active.token;
      await connectTo(active);
      if (!api.host) showPairedUI(false);
      return;
    }
    // If opened directly in a phone browser served by the desktop Remote Bridge, pre-fill origin.
    if (/^https?:$/i.test(window.location.protocol) && window.location.hostname !== 'localhost') {
      $('#hostUrlInput').value = window.location.origin;
    }
    showPairedUI(false);
  })();
})();
