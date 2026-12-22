'use strict';
/* Shared UI helpers and app state. */
const C = window.codi;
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

const App = {
  folder: null, config: null, cooldowns: {}, accInfo: {}, accStatus: {}, state: { recent: [], lastChat: {}, layout: {} },
  sep: C.platform === 'win32' ? '\\' : '/',
  rel(p) { if (!App.folder || !p) return p; return p.toLowerCase().startsWith(App.folder.toLowerCase()) ? p.slice(App.folder.length).replace(/^[\\/]/, '') : p; },
  join(...parts) { return parts.join(App.sep).replace(/[\\/]+/g, App.sep); },
  base(p) { return String(p).split(/[\\/]/).pop(); },
  dirname(p) { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i > 0 ? p.slice(0, i) : p; },
  prov(id) { return App.config && App.config.providers.find(p => p.id === id); },
  cooling(id) { return (App.cooldowns[id] || 0) > Date.now(); }
};

function toast(msg, ms = 4200) {
  msg = String(msg || '');
  const kind = /^✓|connected|saved|created|imported|copied|up to date|works/i.test(msg) ? 'ok' : /^✗|fail|error|could not|couldn't|not |no ai/i.test(msg) ? 'err' : /outdated|out of usage|update/i.test(msg) ? 'warn' : '';
  const box = $('#toasts');
  const t = el('div', { class: 'toast ' + kind, role: 'status' });
  t.innerHTML = icon(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : kind === 'warn' ? 'alert' : 'info');
  t.append(el('span', {}, msg.replace(/^[✓✗]\s*/, '')));
  t.onclick = () => t.remove();
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, ms);
}
function status(msg) { $('#stMsg').textContent = msg || ''; }
const fmtTime = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---------- context menu ----------
function showMenu(x, y, items) {
  const m = $('#ctxMenu'); m.innerHTML = '';
  for (const it of items) {
    if (it === '-') { m.append(el('div', { class: 'sep' })); continue; }
    m.append(el('div', { class: 'mi', onclick: () => { hideMenu(); it.run(); } }, it.label));
  }
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
}
function hideMenu() { $('#ctxMenu').classList.add('hidden'); }
document.addEventListener('mousedown', e => { if (!e.target.closest('#ctxMenu')) hideMenu(); });

// ---------- modal ----------
/** keep: a click outside or Esc doesn't close it, so typed text isn't lost. */
function openModal(build, { wide, keep } = {}) {
  const sheet = $('#sheet'); sheet.innerHTML = ''; sheet.classList.toggle('wide', !!wide); sheet.classList.toggle('keep', !!keep);
  build(sheet);
  $('#modal').classList.remove('hidden');
}
function closeModal() { const a = document.activeElement; if (a && $('#sheet .set') && $('#sheet').contains(a)) a.blur(); /* saves what was just typed */ $('#modal').classList.add('hidden'); $('#sheet').innerHTML = ''; }
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal' && !$('#sheet').classList.contains('keep')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { hideMenu(); if (!$('#modal').classList.contains('hidden') && !$('#sheet').classList.contains('wide') && !$('#sheet').classList.contains('keep')) closeModal(); } });

/** Text input dialog (window.prompt does not exist in Electron). */
function askText(title, value = '', okLabel = 'OK') {
  return new Promise(resolve => {
    let input;
    const done = v => { closeModal(); resolve(v); };
    openModal(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h2', {}, title)),
        el('div', { class: 'sheet-body' }, input = el('input', { value, class: 'full', onkeydown: e => { if (e.key === 'Enter') done(input.value.trim() || null); } })),
        el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), el('button', { onclick: () => done(null) }, 'Cancel'), el('button', { class: 'primary', onclick: () => done(input.value.trim() || null) }, okLabel)));
    });
    setTimeout(() => { input.focus(); const dot = value.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 ? dot : value.length); }, 30);
  });
}

// ---------- layout ----------
function setView(name) {
  $$('#activity .act[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === name && !document.body.classList.contains('side-hidden')));
  $$('#side .view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + name));
  App.view = name;
  document.body.classList.toggle('usage-open', name === 'usage' && !document.body.classList.contains('side-hidden'));
  if (name === 'chats') Chat.renderList();
  if (name === 'accounts') Accounts.refresh();
  if (name === 'agents') Agents.render();
  if (name === 'usage') Usage.refresh();
  if (name === 'projects') Projects.render();
  if (name === 'plugins') Plugins.load();
}
$$('#activity .act[data-view]').forEach(b => b.addEventListener('click', () => {
  if (App.view === b.dataset.view && !document.body.classList.contains('side-hidden')) { document.body.classList.add('side-hidden'); b.classList.remove('active'); }
  else { document.body.classList.remove('side-hidden'); setView(b.dataset.view); }
  Editor.layout();
}));

function toggleChat(force) {
  const hide = force === undefined ? !document.body.classList.contains('chat-hidden') : !force;
  document.body.classList.toggle('chat-hidden', hide);
  $('#actChat').classList.toggle('active', !hide);
  const tb = $('#tbChat'); if (tb) { tb.setAttribute('aria-pressed', String(!hide)); tb.classList.toggle('on', !hide); tb.title = hide ? 'Show the chat (Ctrl+Alt+B)' : 'Hide the chat (Ctrl+Alt+B)'; }
  if (!hide) $('#input').focus();
  Editor.layout(); saveLayout();
}
$('#actChat').onclick = () => toggleChat();
$('#tbChat').onclick = () => toggleChat();
$('#btnHideChat').onclick = () => toggleChat(false);

// Drag-to-resize for the sidebar, chat panel and terminal panel.
$$('[data-resize]').forEach(h => h.addEventListener('mousedown', e => {
  e.preventDefault();
  const kind = h.dataset.resize; const startX = e.clientX, startY = e.clientY;
  const target = { side: $('#side'), chat: $('#chat'), panel: $('#panel') }[kind];
  const start = kind === 'panel' ? target.offsetHeight : target.offsetWidth;
  document.body.classList.add('resizing');
  const move = ev => {
    if (kind === 'side') target.style.width = Math.max(160, Math.min(600, start + ev.clientX - startX)) + 'px';
    if (kind === 'chat') target.style.width = Math.max(300, Math.min(900, start - (ev.clientX - startX))) + 'px';
    if (kind === 'panel') { target.classList.remove('collapsed'); target.style.height = Math.max(80, Math.min(innerHeight - 200, start - (ev.clientY - startY))) + 'px'; }
    Editor.layout(); Term.fit();
  };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('resizing'); saveLayout(); };
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
}));
function saveLayout() {
  const layout = Object.assign({}, App.state.layout, {
    side: $('#side').style.width, chat: $('#chat').style.width, panel: $('#panel').style.height,
    chatHidden: document.body.classList.contains('chat-hidden')
  });
  App.state.layout = layout; C.state.set({ layout });
}
function restoreLayout() {
  const l = App.state.layout || {};
  if (l.side) $('#side').style.width = l.side;
  if (l.chat) $('#chat').style.width = l.chat;
  if (l.panel) $('#panel').style.height = l.panel;
  if (l.chatHidden) document.body.classList.add('chat-hidden'); else $('#actChat').classList.add('active');
  { const hid = !!l.chatHidden, tb = $('#tbChat'); tb.setAttribute('aria-pressed', String(!hid)); tb.classList.toggle('on', !hid); tb.title = hid ? 'Show the chat (Ctrl+Alt+B)' : 'Hide the chat (Ctrl+Alt+B)'; }
}

// Links in AI answers open in the real browser.
document.addEventListener('click', e => {
  const a = e.target.closest('a.ext'); if (a) { e.preventDefault(); C.openExternal(a.href); }
});
