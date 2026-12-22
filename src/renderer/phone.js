'use strict';
/* Use Codidor from the phone: choose how, scan the code, done. */
const Phone = (() => {
  let st = null, error = '', forApp = false, address = 0, shown = ''; // shown: what the window shows now, so it is only drawn again when that changes
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const isOpen = () => !!$('#sheet .ph-body');

  async function choose(mode) {
    error = ''; address = 0;
    try { st = await C.bridge.setMode(mode); } catch (e) { error = clean(e); st = await C.bridge.status(); }
    paint(true);
  }
  function paint(force) {
    const b = $('#stPhone'); b.classList.toggle('hidden', !st || st.mode === 'off');
    if (st && st.mode !== 'off') b.textContent = st.links ? (st.phones ? 'Phone connected' : 'Phone access on') : 'Phone: connecting…';
    if (!isOpen()) return;
    const now = JSON.stringify([st.mode, st.links, st.online.state, st.online.message, st.online.error, st.phones, st.error, error]);
    if (force || now !== shown) { shown = now; draw(); }
  }
  function draw() {
    const body = $('#sheet .ph-body'), foot = $('#sheet .sheet-foot'); body.innerHTML = ''; foot.innerHTML = '';
    const problem = error || st.error || '', done = el('button', { class: 'primary', onclick: closeModal }, 'Done');
    if (st.mode === 'off') {
      body.append(el('p', {}, 'Chat with your AIs from your phone. The work happens on this PC, so keep it on and Codidor open.'),
        problem ? el('p', { class: 'bad', role: 'alert' }, problem) : '',
        el('div', { class: 'ph-pick' },
          el('button', { onclick: () => choose('anywhere') }, el('b', {}, 'From anywhere'), el('small', {}, 'Over the internet, also with mobile data.')),
          el('button', { onclick: () => choose('home') }, el('b', {}, 'Only at home'), el('small', {}, 'Phone and PC are in the same Wi-Fi.'))),
        el('p', { class: 'muted small' }, 'You get a code to scan. Whoever has that code can use your AIs and open your projects, so don\'t share it. "From anywhere" goes over Codidor\'s own address, encrypted between your phone and this PC.'));
      return foot.append(el('div', { class: 'spacer' }), el('button', { onclick: closeModal }, 'Close'));
    }
    const off = el('button', { onclick: () => choose('off') }, 'Turn off');
    const links = st.mode === 'home' && st.addresses[address] ? st.addresses[address].links : st.links;
    if (!links) {
      const t = st.online;
      body.append(el('p', { role: 'status' }, st.mode === 'home' ? 'This PC is not connected to a network.' : t.error ? t.error : t.message || 'Connecting…'), '');
      return foot.append(off, el('div', { class: 'spacer' }), done);
    }
    const link = forApp ? links.app : links.web, qr = el('div', { class: 'ph-qr', role: 'img', 'aria-label': 'Code to scan with your phone' });
    C.bridge.qr(link).then(svg => { qr.innerHTML = svg; });
    body.append(el('div', { class: 'ph-on' }, qr, el('div', {},
      el('ol', {}, ...(forApp ? ['Open the Codidor app on your phone.', 'Tap "Scan the code" and point it here.'] : ['Open the camera on your phone.', 'Point it at this code and tap the link.', 'Your chats open. That\'s all.']).map(t => el('li', {}, t)),
        st.mode === 'home' ? el('li', {}, 'If Windows asks, allow access for private networks.') : null),
      st.phones ? el('p', { class: 'ph-count' }, st.phones === 1 ? 'Your phone is connected.' : `${st.phones} phones are connected.`) : null)),
      el('p', { class: 'muted small' }, st.mode === 'home' ? 'This works in the same Wi-Fi as this PC.' : 'This works everywhere. You only scan once, also after a restart.'),
      el('details', { open: forApp || address > 0 }, el('summary', {}, 'More'), el('div', {},
        el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: forApp, onchange: e => { forApp = e.target.checked; draw(); } }), 'Show the code for the Android app instead'),
        st.mode === 'home' && st.addresses.length > 1 ? el('label', { class: 'row' }, 'If it doesn\'t open, try another address', el('select', { 'aria-label': 'Address of this PC', onchange: e => { address = Number(e.target.value); draw(); } }, ...st.addresses.map((a, i) => el('option', { value: i, selected: i === address }, `${a.ip} (${a.name})`)))) : null,
        el('div', { class: 'row' }, el('button', { class: 'small', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Link copied. Send it only to yourself.')) }, 'Copy the link'),
          el('button', { class: 'small', onclick: async () => { if (!confirm('Make a new code? Every phone has to scan again.')) return; try { st = await C.bridge.newCode(); toast('Old codes no longer work.'); } catch (e) { toast(clean(e)); } paint(true); } }, 'Disconnect all phones')))));
    foot.append(off, el('div', { class: 'spacer' }), done);
  }
  async function open() {
    st = await C.bridge.status(); error = ''; address = 0;
    openModal(s => s.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'Use on your phone'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close', 'aria-label': 'Close', html: icon('x'), onclick: closeModal })), el('div', { class: 'sheet-body ph-body' }), el('div', { class: 'sheet-foot' })));
    paint(true);
  }
  function init() {
    $('#actPhone').onclick = open; $('#stPhone').onclick = open;
    C.bridge.onStatus(s => { st = s; paint(); });
    C.bridge.status().then(s => { st = s; paint(); }).catch(() => {});
  }
  return { open, init };
})();
