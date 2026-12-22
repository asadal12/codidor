'use strict';
/* AI accounts: one-click Connect (install official tool if needed, then sign in). */
const Accounts = (() => {
  let checking = false;
  const busy = new Set();

  async function refresh() {
    if (checking) return; checking = true;
    renderAll();
    try { App.accStatus = await C.acc.status(); } catch (e) { toast('Could not check AI accounts: ' + e.message); }
    checking = false;
    renderAll(); Chat.renderProviders();
    const old = Object.values(App.accStatus).filter(x => x && x.installed && x.outdated);
    if (old.length && !refresh.warned) { refresh.warned = true; toast(`${old.map(x => App.accInfo[x.id].name).join(', ')}: outdated version. Open AI accounts and click Update.`, 9000); }
  }
  function label(id) {
    const s = App.accStatus[id];
    if (busy.has(id)) return ['busy', 'Connecting…'];
    if (!s) return ['unk', checking ? 'Checking…' : 'Unknown'];
    if (!s.installed) return ['off', 'Not connected'];
    if (!s.signedIn) return ['warn', 'Installed, not signed in'];
    if (s.outdated) return ['warn', `Update needed (${s.version})`];
    return ['ok', 'Ready' + (s.detail ? ` · ${s.detail}` : '')];
  }
  function card(id, compact) {
    const info = App.accInfo[id]; const s = App.accStatus[id]; const [cls, text] = label(id);
    const ready = s && s.installed && s.signedIn;
    const prov = App.config.providers.find(p => p.account === id);
    return el('div', { class: 'acc' + (compact ? ' compact' : '') },
      el('div', { class: 'acc-top' }, el('i', { class: 'dot', style: `background:${info.color}` }), el('b', {}, info.name), el('span', { class: 'st ' + cls }, text)),
      compact ? null : el('div', { class: 'muted small' }, info.plan),
      s && s.installed && !compact ? el('div', { class: 'muted small', title: s.path || '' }, s.version ? `Version ${s.version}${s.latest ? (s.outdated ? ` · latest is ${s.latest}` : ' · up to date') : ''}` : '') : null,
      s && s.outdated ? el('div', { class: 'small warn-text' }, `This version is outdated, so new models can fail. Click Update.`) : null,
      el('div', { class: 'acc-btns' },
        s && s.outdated ? el('button', { class: 'primary', disabled: busy.has(id), onclick: () => update(id) }, 'Update') : null,
        ready ? el('button', { onclick: () => test(id) }, 'Test') : el('button', { class: s && s.outdated ? '' : 'primary', disabled: busy.has(id), onclick: () => connect(id) }, s && s.installed ? 'Sign in' : 'Connect'),
        ready && !compact ? el('button', { onclick: () => connect(id) }, 'Sign in again') : null,
        !compact && prov ? el('label', { class: 'small', title: 'Use this AI in Codidor' }, el('input', { type: 'checkbox', checked: prov.enabled, onchange: e => setEnabled(prov.id, e.target.checked) }), ' Use') : null));
  }
  function renderAll() {
    const list = $('#accList'); if (list) { list.innerHTML = ''; for (const id of Object.keys(App.accInfo)) list.append(card(id, false)); }
    Welcome.render(); Settings.refresh();
    const need = Object.keys(App.accInfo).some(id => { const s = App.accStatus[id]; return !s || !s.installed || !s.signedIn; });
    const any = Object.values(App.accStatus).some(s => s && s.installed && s.signedIn);
    $('#accBadge').classList.toggle('hidden', any || !need);
  }
  async function setEnabled(pid, on) {
    const cfg = JSON.parse(JSON.stringify(App.config));
    cfg.providers.find(p => p.id === pid).enabled = on;
    App.config = await C.ai.saveConfig(cfg); Chat.renderProviders();
  }
  /** Connect: install the official tool in the background if needed, then sign in in the browser. No terminal. */
  function connect(id) {
    if (busy.has(id)) return;
    busy.add(id); renderAll();
    const info = App.accInfo[id];
    let logBox, stepInstall, stepLogin, stepDone, msgEl, urlBtn, codeRow, codeInput, closeBtn, off;
    const setStep = (node, state) => { node.className = 'cstep ' + state; };
    const finish = async ok => {
      off && off(); busy.delete(id);
      const s = await C.acc.statusOne(id).catch(() => null);
      if (s) App.accStatus[id] = s;
      const prov = App.config.providers.find(p => p.account === id);
      if (ok && prov && !prov.enabled) await setEnabled(prov.id, true);
      if (ok) Chat.clearModels();
      renderAll(); Chat.renderProviders();
    };
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('i', { class: 'dot', style: `background:${info.color};width:12px;height:12px;border-radius:50%` }), el('h2', {}, `Connect ${info.name}`)),
        el('div', { class: 'sheet-body' },
          el('div', { class: 'muted' }, info.plan),
          el('div', { class: 'csteps' },
            stepInstall = el('div', { class: 'cstep' }, el('span', { class: 'ci' }), `Install ${info.name}'s official app (only the first time)`),
            stepLogin = el('div', { class: 'cstep' }, el('span', { class: 'ci' }), 'Sign in with your account in the browser'),
            stepDone = el('div', { class: 'cstep' }, el('span', { class: 'ci' }), 'Ready to use in Codidor')),
          msgEl = el('div', { class: 'cmsg' }, 'Starting…'),
          urlBtn = el('button', { class: 'primary hidden', onclick: () => urlBtn.dataset.url && C.openExternal(urlBtn.dataset.url) }, 'Open the sign-in page'),
          codeRow = el('div', { class: 'row hidden' }, codeInput = el('input', { class: 'full', placeholder: 'Paste the code from the browser here' }),
            el('button', { class: 'primary', onclick: () => { if (codeInput.value.trim()) { C.acc.input(id, codeInput.value.trim() + '\r'); codeInput.value = ''; msgEl.textContent = 'Code sent. Finishing sign-in…'; } } }, 'Send')),
          el('details', { class: 'clog' }, el('summary', {}, 'Details'), logBox = el('pre', {}))),
        el('div', { class: 'sheet-foot' },
          el('button', { onclick: () => { C.acc.cancel(id); closeModal(); finish(false); Accounts.connectInTerminal(id); } }, 'Use a terminal instead'),
          el('div', { class: 'spacer' }),
          closeBtn = el('button', { onclick: () => { C.acc.cancel(id); closeModal(); finish(false); } }, 'Cancel')));
    });
    off = C.acc.onEvent(ev => {
      if (ev.id !== id) return;
      if (ev.type === 'log') { logBox.textContent = (logBox.textContent + ev.text).slice(-20000); logBox.scrollTop = logBox.scrollHeight; }
      if (ev.type === 'step' && ev.step === 'install') { setStep(stepInstall, 'active'); msgEl.textContent = ev.text + ' This can take a minute.'; }
      if (ev.type === 'step' && ev.step === 'login') {
        if (stepInstall.className.includes('active')) setStep(stepInstall, 'ok'); else setStep(stepInstall, 'ok skip');
        setStep(stepLogin, 'active');
        msgEl.textContent = 'Your browser opens with the sign-in page. Sign in and approve, then come back. Codidor notices automatically.';
      }
      if (ev.type === 'url') { urlBtn.dataset.url = ev.url; urlBtn.classList.remove('hidden'); urlBtn.textContent = 'Browser didn\'t open? Open the sign-in page'; }
      if (ev.type === 'needsCode') { codeRow.classList.remove('hidden'); codeInput.focus(); msgEl.textContent = 'If the browser shows a code, paste it here.'; }
      if (ev.type === 'done') {
        setStep(stepInstall, stepInstall.className.includes('ok') ? stepInstall.className.replace('cstep ', '') : 'ok skip'); setStep(stepLogin, 'ok'); setStep(stepDone, 'ok');
        msgEl.textContent = `✓ ${info.name} is connected. You can use it in the chat now.`; urlBtn.classList.add('hidden'); codeRow.classList.add('hidden');
        closeBtn.textContent = 'Done'; closeBtn.className = 'primary'; closeBtn.onclick = () => closeModal();
        finish(true);
      }
      if (ev.type === 'error') {
        msgEl.textContent = '✗ ' + ev.text; msgEl.classList.add('bad');
        const active = [stepInstall, stepLogin].find(n => n.className.includes('active')); if (active) setStep(active, 'bad');
        closeBtn.textContent = 'Close';
        finish(false);
      }
    });
    C.acc.connect(id).catch(e => { msgEl.textContent = '✗ ' + String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); finish(false); });
  }
  /** Update the official tool in the background. */
  function update(id) {
    if (busy.has(id)) return;
    busy.add(id); renderAll();
    const info = App.accInfo[id]; let msgEl, logBox, closeBtn, off;
    openModal(sh => {
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, `Update ${info.name}`)),
        el('div', { class: 'sheet-body' },
          msgEl = el('div', { class: 'cmsg' }, el('span', { class: 'typing' }, el('b'), el('b'), el('b')), ' Starting the official updater…'),
          el('details', { class: 'clog' }, el('summary', {}, 'Details'), logBox = el('pre', {}))),
        el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), closeBtn = el('button', { onclick: () => { C.acc.cancel(id); closeModal(); done(); } }, 'Cancel')));
    });
    const done = async () => { off && off(); busy.delete(id); App.accStatus[id] = await C.acc.statusOne(id).catch(() => App.accStatus[id]); Chat.clearModels(); renderAll(); Chat.renderProviders(); };
    off = C.acc.onEvent(ev => {
      if (ev.id !== id) return;
      if (ev.type === 'log') { logBox.textContent = (logBox.textContent + ev.text).slice(-20000); logBox.scrollTop = logBox.scrollHeight; }
      if (ev.type === 'step') msgEl.textContent = ev.text + ' This can take a minute.';
      if (ev.type === 'done' || ev.type === 'error') {
        msgEl.textContent = (ev.type === 'done' ? '✓ ' : '✗ ') + ev.text; msgEl.classList.toggle('bad', ev.type === 'error');
        closeBtn.textContent = 'Close'; closeBtn.className = 'primary'; closeBtn.onclick = () => closeModal();
        done();
      }
    });
    C.acc.update(id).catch(e => { msgEl.textContent = '✗ ' + e.message; done(); });
  }
  /** Old way, for when the browser flow doesn't work: run install + sign-in in the terminal panel. */
  async function connectInTerminal(id) {
    let st = await C.acc.steps(id);
    if (st.install) { await Term.runTask(`Install ${st.name}`, st.install.file, st.install.args); st = await C.acc.steps(id); if (!st.login) return toast(`${st.name} did not finish installing. See the terminal.`); }
    toast(st.loginHint, 9000);
    await Term.runTask(`Sign in: ${st.name}`, st.login.file, st.login.args);
    App.accStatus[id] = await C.acc.statusOne(id); renderAll(); Chat.renderProviders();
  }
  async function test(id) {
    const prov = App.config.providers.find(p => p.account === id);
    if (!prov) return;
    toast(`Asking ${prov.name} to reply "OK"…`, 15000);
    const r = await C.ai.test(prov.id);
    toast(r.ok ? `${prov.name} works ✓ (${(r.ms / 1000).toFixed(1)}s)` : `${prov.name}: ${r.error}`, 8000);
  }
  $('#btnAccRefresh').onclick = refresh;
  $('#accToSettings').onclick = e => { e.preventDefault(); Settings.open('ais'); };
  return { refresh, renderAll, card, connect, connectInTerminal, update };
})();

/* Welcome screen (shown when no file is open). */
const Welcome = {
  render() {
    const acc = $('#welAccounts'); if (!acc || !App.config) return;
    acc.innerHTML = '';
    for (const id of Object.keys(App.accInfo)) acc.append(Accounts.card(id, true));
    acc.append(el('a', { href: '#', class: 'small', onclick: e => { e.preventDefault(); Settings.open('ais'); } }, '+ API keys, local models…'));
    const rec = $('#recentList'); rec.innerHTML = '';
    const list = (App.state.recent || []).slice(0, 8);
    if (!list.length) rec.textContent = 'Nothing yet';
    for (const f of list) rec.append(el('a', { href: '#', title: f, onclick: e => { e.preventDefault(); Explorer.openFolder(f); } }, App.base(f), el('small', { class: 'muted' }, '  ' + f)));
  }
};
$('#welOpen').onclick = e => { e.preventDefault(); Explorer.openFolder(); };
$('#welChat').onclick = e => { e.preventDefault(); toggleChat(true); };
