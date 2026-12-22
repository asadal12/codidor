'use strict';
/* Settings: sections on the left, one setting per line on the right. Every change is saved right away. */
const Settings = (() => {
  const TYPE_LABEL = { cli: 'Subscription app', openai: 'API key (OpenAI-compatible)', anthropic: 'API key (Anthropic)', gemini: 'API key (Google Gemini)' };
  const copy = x => JSON.parse(JSON.stringify(x)), clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let page = 'general', query = '', openAi = null, techOpen = false, content = null, nav = null, saved = null, savedTimer = 0, queue = Promise.resolve();
  const isOpen = () => !!content && content.isConnected;

  // ---------- saving ----------
  function flash(text, bad) {
    if (!saved || !saved.isConnected) { if (bad) toast(text); return; }
    saved.textContent = text; saved.className = 'set-saved on' + (bad ? ' bad' : ''); clearTimeout(savedTimer);
    if (!bad) savedTimer = setTimeout(() => { saved.className = 'set-saved'; }, 1400);
  }
  /** One change after the other, always on top of the newest settings, so nothing gets lost. */
  function change(fn, redraw) {
    queue = queue.then(async () => {
      const cfg = copy(App.config); fn(cfg);
      App.config = await C.ai.saveConfig(cfg);
      Chat.renderProviders(); Chat.updateStatusAI(); flash('Saved');
    }).catch(e => flash('Not saved: ' + clean(e), true)).then(() => { if (redraw && isOpen()) draw(); });
    return queue;
  }
  const set = (key, value, redraw) => change(c => { c[key] = value; }, redraw);
  const setAi = (id, patch, redraw) => change(c => { const p = c.providers.find(x => x.id === id); if (p) Object.assign(p, patch); }, redraw);
  function pref(key, value) { App.state.prefs = { ...App.state.prefs, [key]: value }; C.state.set({ prefs: App.state.prefs }); Kit.applyPrefs(); flash('Saved'); }

  // ---------- building blocks ----------
  const row = (title, text, control, cls = '') => el('div', { class: 'set-row ' + cls }, el('div', { class: 'set-text' }, el('b', {}, title), text ? el('small', {}, text) : null), control ? el('div', { class: 'set-ctl' }, control) : null);
  const group = (title, ...rows) => el('section', { class: 'set-group' }, title ? el('h4', {}, title) : null, el('div', { class: 'set-box' }, ...rows));
  const toggle = (label, on, fn) => el('label', { class: 'switch' }, el('input', { type: 'checkbox', role: 'switch', checked: !!on, 'aria-label': label, onchange: e => fn(e.target.checked) }), el('span'));
  const select = (label, options, value, fn) => {
    const list = options.some(o => String(o[0]) === String(value)) ? options : [[value, String(value)], ...options];
    return el('select', { 'aria-label': label, onchange: e => fn(e.target.value) }, ...list.map(([v, t]) => el('option', { value: v, selected: String(v) === String(value) }, t)));
  };
  const seg = (label, options, value, fn) => {
    const box = el('div', { class: 'set-seg', role: 'group', 'aria-label': label });
    for (const [v, t] of options) box.append(el('button', { class: v === value ? 'on' : '', 'aria-pressed': String(v === value), onclick: e => { box.querySelectorAll('button').forEach(b => { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); }); fn(v); } }, t));
    return box;
  };
  const input = (label, value, fn, attrs = {}) => el('input', { 'aria-label': label, value: value === undefined || value === null ? '' : value, onchange: e => fn(e.target.value.trim()), ...attrs });
  const button = (text, fn, attrs = {}) => el('button', { onclick: fn, ...attrs }, text);

  // ---------- pages ----------
  const LANGS = ['English', 'Deutsch', 'Español', 'Français', 'Italiano', 'Português', 'Nederlands', 'Polski', 'Türkçe', 'العربية', 'اردو', 'हिन्दी', 'Русский', '中文', '日本語', '한국어'];
  const PAGES = {
    general: { t: 'General', i: 'gear', build() {
      const p = Kit.prefs(), c = App.config;
      return [
        group('Look',
          row('Theme', '', seg('Theme', [['system', 'Like my PC'], ['light', 'Light'], ['dark', 'Dark']], App.state.theme || 'system', v => { Kit.setTheme(v); flash('Saved'); })),
          row('Text size in the chat', '', seg('Text size in the chat', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']], p.chatSize, v => pref('chatSize', v)))),
        group('Chat',
          row('Send messages with', p.sendKey === 'ctrl' ? 'Enter starts a new line.' : 'Shift+Enter starts a new line.', seg('Send messages with', [['enter', 'Enter'], ['ctrl', 'Ctrl+Enter']], p.sendKey, v => { pref('sendKey', v); draw(); })),
          row('Tell me when an answer is ready', 'A notification, only when you are in another window.', toggle('Tell me when an answer is ready', c.notify !== false, v => set('notify', v))),
          row('Keep the PC awake while an AI works', 'Your PC doesn\'t go to sleep in the middle of a long task. The screen can still turn off.', toggle('Keep the PC awake while an AI works', c.keepAwake, v => set('keepAwake', v)))),
        group('Phone', row('Use Codidor on your phone', 'Chat with your AIs from anywhere. The work happens on this PC.', button('Set up', () => Phone.open())))
      ];
    } },
    ais: { t: 'Your AIs', i: 'spark', build() {
      const c = App.config, list = c.order.map(App.prov).filter(Boolean), main = list.filter(p => p.enabled || p.type === 'cli'), more = list.filter(p => !main.includes(p));
      return [
        group('', row('New chats start with', '', select('New chats start with', main.map(p => [p.id, p.name]), c.defaultProvider, v => set('defaultProvider', v)))),
        el('section', { class: 'set-group' }, el('h4', {}, 'In use'), el('p', { class: 'set-hint' }, 'When one runs out of usage, the next one from top to bottom continues. Click an AI to choose its model.'), el('div', { class: 'set-box' }, ...main.map((p, i) => aiRow(p, main, i)))),
        el('section', { class: 'set-group' }, el('h4', {}, 'More AIs'), el('p', { class: 'set-hint' }, 'With an API key you pay per use. These can chat, but not change files. A local AI is free and runs on your PC.'),
          el('div', { class: 'set-box' }, ...more.map(p => aiRow(p)), el('div', { class: 'set-row' }, button('Add another AI…', addAi))))
      ];
    } },
    answers: { t: 'Answers and permissions', i: 'edit', build() {
      const c = App.config, text = el('textarea', { rows: 4, maxlength: 4000, 'aria-label': 'Instructions for every AI', placeholder: 'For example: Explain things simply. Keep answers short. I use TypeScript.', onchange: e => set('instructions', e.target.value.trim()) }, c.instructions || '');
      const MODES = [['ask', 'Only answer', 'The AI reads and explains, but changes nothing.'], ['edit', 'Change files', 'The AI can change files in your folder. You can see and undo every change.'], ['full', 'Full access', 'The AI can also run commands, such as builds and tests, without asking. Only for folders you trust.']];
      return [
        group('How they answer',
          row('Language', 'Code stays as it is.', select('Language', [['', 'The language I write in'], ...LANGS.map(l => [l, l])], c.language || '', v => set('language', v))),
          el('div', { class: 'set-row col' }, el('div', { class: 'set-text' }, el('b', {}, 'Instructions for every AI'), el('small', {}, 'Every AI follows these in every chat and project. Keep them short, because they are sent each time an AI starts.')), text)),
        el('section', { class: 'set-group' }, el('h4', {}, 'What an AI may do in your folder'), el('p', { class: 'set-hint' }, 'This is the start value. You can change it for each message under the message box.'),
          el('div', { class: 'set-box', role: 'radiogroup', 'aria-label': 'What an AI may do in your folder' }, ...MODES.map(([v, t, d]) => el('label', { class: 'set-row set-pick' }, el('input', { type: 'radio', name: 'setMode', value: v, checked: c.defaultMode === v, onchange: () => { delete $('#mode').dataset.touched; set('defaultMode', v); } }), el('div', { class: 'set-text' }, el('b', {}, t), el('small', {}, d))))))
      ];
    } },
    switching: { t: 'Switching AIs', i: 'switch', build() {
      const c = App.config, early = c.proactiveHandoff !== false, cooling = Object.keys(App.cooldowns).filter(App.cooling).map(App.prov).filter(Boolean);
      return [
        group('When an AI runs out',
          row('Continue with the next AI', 'When an AI runs out of usage or fails, the next one in your list takes over.', toggle('Continue with the next AI', c.autoSwitch, v => set('autoSwitch', v))),
          row('Stop shortly before the limit', 'Saves the work and hands it over in time. Only works when the AI\'s provider shows how much is left.', toggle('Stop shortly before the limit', early, v => set('proactiveHandoff', v, true))),
          early ? row('Stop when this much is left', '', select('Stop when this much is left', [1, 2, 5, 10, 20].map(n => [n, n + '%']), c.handoffRemainingPercent || 2, v => set('handoffRemainingPercent', Number(v))), 'sub') : null,
          row('Continue by itself when usage is back', 'When no AI has usage left, the chat waits and goes on at the reset. Codidor has to be open.', toggle('Continue by itself when usage is back', c.autoContinue !== false, v => set('autoContinue', v))),
          row('Try an AI again after', cooling.length ? `Waiting now: ${cooling.map(p => p.name).join(', ')}` : 'Only used when the AI doesn\'t say when its usage is back.', [
            cooling.length ? button('Try now', async () => { App.cooldowns = await C.ai.clearCooldowns(); Chat.renderProviders(); draw(); flash('Done'); }) : null,
            select('Try an AI again after', [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [300, '5 hours']], c.cooldownMinutes, v => set('cooldownMinutes', Number(v)))])),
        group('What the next AI gets',
          row('From the chat so far', 'Automatic: a stronger AI gets a summary, a smaller one gets the chat itself for longer. In studies each did better that way. Short chats are always passed on whole.', seg('From the chat so far', [['auto', 'Automatic'], ['compact', 'A summary'], ['full', 'Everything']], c.handoffContext || 'auto', v => set('handoffContext', v))),
          row('Round table', 'Up to two other AIs check each summary and say why. More careful, but uses more of your plans.', toggle('Round table', c.roundTable !== false, v => set('roundTable', v))))
      ];
    } },
    tokens: { t: 'Memory and tokens', i: 'history', build() {
      const c = App.config;
      return [
        group('Memory',
          row('Remember what I decide', 'A new chat knows what you decided in earlier chats of the same project.', toggle('Remember what I decide', c.memory !== false, v => set('memory', v))),
          row('What your AIs remember', App.folder ? 'See, change or delete the notes of this project.' : 'Open a project first to see its notes.', button('Show', () => Memory.open(), { disabled: !App.folder }))),
        group('Save tokens',
          row('Only send what\'s new', 'An AI that answers again doesn\'t get the whole chat a second time.', toggle('Only send what\'s new', c.reuseSessions !== false, v => set('reuseSessions', v))),
          row('Team discussion', 'How often agents in a team can reply to each other. More rounds use more tokens.', select('Team discussion', [[1, 'No discussion'], [2, 'Up to 2 rounds'], [3, 'Up to 3 rounds'], [4, 'Up to 4 rounds'], [5, 'Up to 5 rounds']], c.teamRounds || 3, v => set('teamRounds', Number(v)))),
          row('How much is used', 'What is left of each plan.', button('Show usage', () => { closeModal(); Kit.run('usage'); })))
      ];
    } },
    editor: { t: 'Editor', i: 'file', build() {
      const p = Kit.prefs();
      return [group('',
        row('Text size', 'For the editor and the terminal.', select('Text size', [11, 12, 13, 14, 15, 16, 18, 20].map(n => [n, String(n)]), p.codeSize, v => pref('codeSize', Number(v)))),
        row('Wrap long lines', 'So you don\'t have to scroll sideways.', toggle('Wrap long lines', p.wrap, v => pref('wrap', v))),
        row('Small overview on the right', 'Shows the whole file at a glance.', toggle('Small overview on the right', p.minimap, v => pref('minimap', v))))];
    } },
    keys: { t: 'Shortcuts', i: 'command', build() {
      const ctrl = Kit.prefs().sendKey === 'ctrl';
      return [group('', ...[{ t: 'Send the message', k: ctrl ? 'Ctrl Enter' : 'Enter' }, { t: 'New line in the message', k: ctrl ? 'Enter' : 'Shift Enter' }, { t: 'All commands', k: 'Ctrl Shift P' }, { t: 'Ask the AI about the selected code', k: 'Ctrl L' }, ...Kit.shortcuts()]
        .map(x => row(x.t.replace(/…$/, ''), '', x.k.split(' ').map(k => el('kbd', {}, k)), 'key')))];
    } },
    about: { t: 'About', i: 'info', build() {
      return [
        group('', row('Codidor', Work.updateText(), Work.updateButton()), row('Get new versions by itself', 'Downloaded in the background from GitHub. Installed only when you click.', toggle('Get new versions by itself', App.config.autoUpdate !== false, v => set('autoUpdate', v))), row('How Codidor works', '', button('Read', help)),
          row('Your chats and settings', 'Everything is saved on this PC.', button('Open folder', () => C.win.action('dataFolder')))),
        group('', row('Reset all settings', 'Back to how Codidor was at the start. Your API keys are removed. Chats, projects and notes stay.', button('Reset…', reset, { class: 'set-danger' })))
      ];
    } }
  };
  async function reset() {
    if (!confirm('Reset all settings? Your API keys and the AIs you added are removed. Chats, projects and notes stay.')) return;
    await queue;
    try { App.config = await C.ai.resetConfig(); } catch (e) { return flash('Not reset: ' + clean(e), true); }
    App.state.prefs = {}; C.state.set({ prefs: {} }); Kit.setTheme('system'); Kit.applyPrefs(); delete $('#mode').dataset.touched;
    Chat.clearModels(); Chat.renderProviders(); Accounts.renderAll(); draw(); flash('Reset');
  }

  // ---------- one AI ----------
  function aiState(p) {
    if (App.cooling(p.id)) return ['warn', `Out of usage until ${fmtTime(App.cooldowns[p.id])}`];
    if (p.type !== 'cli') return /localhost|127\.0\.0\.1/.test(p.baseUrl || '') ? ['', p.model ? `On this PC · ${p.model}` : 'On this PC'] : p.hasKey ? (p.model ? ['ok', `API key · ${p.model}`] : ['warn', 'Choose a model']) : ['', 'Needs an API key'];
    if (!p.account) return ['', 'Own command'];
    const s = App.accStatus[p.account];
    return !s ? ['', 'Checking…'] : !s.installed ? ['', 'Not connected'] : !s.signedIn ? ['warn', 'Not signed in'] : s.outdated ? ['warn', 'Needs an update'] : ['ok', p.model ? `Ready · ${p.model}` : 'Ready'];
  }
  function aiRow(p, main, at) {
    const open = openAi === p.id, [cls, text] = aiState(p), s = p.account && App.accStatus[p.account], flip = () => { openAi = open ? null : p.id; techOpen = false; draw(); };
    const fix = p.account && s && (!s.installed || !s.signedIn) ? button(s.installed ? 'Sign in' : 'Connect', () => Accounts.connect(p.account), { class: 'primary' }) : p.account && s && s.outdated ? button('Update', () => Accounts.update(p.account), { class: 'primary' }) : null;
    return el('div', { class: 'set-ai' + (open ? ' open' : ''), 'data-ai': p.id },
      el('div', { class: 'set-row' },
        el('button', { class: 'set-aibtn', 'aria-expanded': String(open), onclick: flip }, el('i', { style: `background:${p.color || '#888'}` }), el('span', { class: 'set-text' }, el('b', {}, p.name), el('small', { class: cls }, text)), el('span', { class: 'set-chev', html: icon('chevronRight') })),
        el('div', { class: 'set-ctl' }, fix, toggle(`Use ${p.name}`, p.enabled, v => setAi(p.id, { enabled: v }, true).then(() => Accounts.renderAll())))),
      open ? aiDetails(p, main, at) : null);
  }
  function aiDetails(p, main, at) {
    const box = el('div', { class: 'set-more' }), line = (label, control, hint) => box.append(el('div', { class: 'set-line' }, el('span', {}, label), el('div', {}, control, hint ? el('small', {}, hint) : null)));
    const local = /localhost|127\.0\.0\.1/.test(p.baseUrl || '');
    if (p.note) box.append(el('p', { class: 'set-hint' }, p.note));
    if (p.type !== 'cli' && !local) line('API key', input('API key', p.apiKey, v => setAi(p.id, { apiKey: v, ...(v && !p.hasKey ? { enabled: true } : {}) }, true).then(() => { delete App.models[p.id]; if (isOpen()) draw(); }), { type: 'password', placeholder: 'Paste your key', autocomplete: 'off' }), 'Saved only on this PC.');
    const model = el('div', { class: 'set-pair' }), effort = el('div', { class: 'set-pair' }); line('Model', model);
    const effortLine = el('div', { class: 'set-line hidden' }, el('span', {}, 'Thinking effort'), el('div', {}, effort, el('small', {}, 'More effort is slower and uses more, but helps with hard tasks.'))); box.append(effortLine);
    const fill = info => {
      const models = info.models.filter(m => m.id !== 'default'), cli = p.type === 'cli', cur = p.model === 'default' ? '' : p.model || '', m = models.find(x => x.id === (cur || info.defaultModel));
      const efforts = (m && m.efforts && m.efforts.length ? m.efforts : info.efforts) || [], options = [['', cli ? (info.defaultModel ? `Standard (${info.defaultModel})` : 'Standard') : 'Choose a model'], ...models.map(x => [x.id, x.label || x.id])];
      if (cur && !options.some(o => o[0] === cur)) options.push([cur, cur]);
      model.innerHTML = ''; model.append(select('Model', [...options, ['__other', 'Other…']], cur, v => {
        if (v !== '__other') return setAi(p.id, { model: v }, true);
        const f = input('Name of the model', cur, x => setAi(p.id, { model: x }, true), { placeholder: 'Name of the model' }); model.innerHTML = ''; model.append(f); f.focus();
      }));
      effortLine.classList.toggle('hidden', !efforts.length); effort.innerHTML = '';
      effort.append(select('Thinking effort', [['', m && m.defaultEffort ? `Standard (${m.defaultEffort})` : 'Standard'], ...efforts.map(e => [e, e[0].toUpperCase() + e.slice(1)])], p.effort || '', v => setAi(p.id, { effort: v })));
    };
    if (App.models[p.id]) fill(App.models[p.id]);
    else { model.append(el('span', { class: 'muted' }, 'Loading the models…')); C.ai.models(p.id).catch(() => ({ models: [], efforts: [] })).then(info => { App.models[p.id] = info; if (model.isConnected) fill(info); }); }

    const out = el('div', { class: 'test-out', role: 'status' });
    const test = async e => {
      const b = e.currentTarget; b.disabled = true; out.className = 'test-out'; out.textContent = 'Asking for a short answer…'; await queue;
      const r = await C.ai.test(p.id).catch(x => ({ ok: false, error: clean(x) }));
      out.className = 'test-out ' + (r.ok ? 'ok' : 'bad'); out.textContent = r.ok ? `It works. Answer after ${(r.ms / 1000).toFixed(1)} seconds.` : r.error; b.disabled = false;
    };
    const move = d => change(c => { const a = c.order.indexOf(p.id), b = c.order.indexOf(main[at + d].id); [c.order[a], c.order[b]] = [c.order[b], c.order[a]]; }, true);
    box.append(el('div', { class: 'set-btns' }, button('Test', test), main ? button('Move up', () => move(-1), { disabled: at === 0 }) : null, main ? button('Move down', () => move(1), { disabled: at === main.length - 1 }) : null,
      p.account && App.accStatus[p.account] && App.accStatus[p.account].signedIn ? button('Sign in again', () => Accounts.connect(p.account)) : null,
      p.account ? null : button('Remove', () => { if (confirm(`Remove ${p.name}?`)) { openAi = null; change(c => { c.providers = c.providers.filter(x => x.id !== p.id); c.order = c.order.filter(x => x !== p.id); }, true); } }, { class: 'set-danger' })), out, technical(p));
    return box;
  }
  /** Everything a normal user never needs. */
  function technical(p) {
    const words = v => v.split(/\s+/).filter(Boolean), grid = el('div', { class: 'set-tech' }), line = (label, control, hint) => grid.append(el('div', { class: 'set-line' }, el('span', {}, label), el('div', {}, control, hint ? el('small', {}, hint) : null)));
    const text = (label, key, hint) => line(label, input(label, p[key], v => setAi(p.id, { [key]: v })), hint), number = (label, key, value, min, hint) => line(label, input(label, value, v => setAi(p.id, { [key]: Math.max(min, Number(v) || value) }), { type: 'number', min }), hint);
    line('Name', input('Name', p.name, v => v && setAi(p.id, { name: v }, true))); line('Color', el('input', { type: 'color', 'aria-label': 'Color', value: p.color || '#888888', onchange: e => setAi(p.id, { color: e.target.value }, true) }));
    if (!p.account) line('Kind', select('Kind', Object.entries(TYPE_LABEL).map(([v, t]) => [v, v === 'cli' ? 'Own command' : t]), p.type, v => setAi(p.id, { type: v, ...(v === 'cli' ? { modeArgs: p.modeArgs || { ask: [], edit: [], full: [] }, args: p.args || ['{instruction}'] } : {}) }, true)));
    if (p.type === 'cli') {
      text('Command', 'command', 'Program name or full path');
      line('Arguments', el('textarea', { rows: 4, 'aria-label': 'Arguments', onchange: e => setAi(p.id, { args: e.target.value.split('\n').map(x => x.trim()).filter(Boolean) }) }, (p.args || []).join('\n')), 'One per line. {instruction} is the request, {mode} the flags below.');
      for (const [m, t] of [['ask', 'Only answer'], ['edit', 'Change files'], ['full', 'Full access']]) line(`Flags: ${t}`, input(`Flags: ${t}`, ((p.modeArgs || {})[m] || []).join(' '), v => change(c => { const x = c.providers.find(y => y.id === p.id); x.modeArgs = { ask: [], edit: [], full: [], ...x.modeArgs, [m]: words(v) }; })));
      line('Flag for the model', input('Flag for the model', (p.modelArgs || []).join(' '), v => setAi(p.id, { modelArgs: words(v) }), { placeholder: '--model {model}' })); line('Flag for the effort', input('Flag for the effort', (p.effortArgs || []).join(' '), v => setAi(p.id, { effortArgs: words(v) }), { placeholder: '--effort {effort}' }));
      line('Chat is sent as', select('Chat is sent as', [['stdin', 'Standard input'], ['arg', 'Argument'], ['file', 'File']], p.promptMode || 'stdin', v => setAi(p.id, { promptMode: v })));
      number('Longest run (seconds)', 'timeoutSec', p.timeoutSec || 1800, 10);
    } else { text('Address', 'baseUrl', 'Base URL of the API'); if (p.type === 'anthropic') number('Longest answer (tokens)', 'maxTokens', p.maxTokens || 8192, 256); }
    number('Longest chat (characters)', 'maxContextChars', p.maxContextChars || 300000, 1000, 'Older messages are left out above this. 4 characters are about 1 token.');
    return el('details', { open: techOpen, ontoggle: e => { techOpen = e.target.open; } }, el('summary', {}, 'Technical details'), grid);
  }
  function addAi() {
    const id = 'custom-' + Math.random().toString(36).slice(2, 7); openAi = id; techOpen = true;
    change(c => { c.providers.push({ id, name: 'New AI', type: 'openai', enabled: false, color: '#8b5cf6', baseUrl: 'https://', model: '', apiKey: '', maxContextChars: 300000 }); c.order.push(id); }, true)
      .then(() => { const n = $(`.set-ai[data-ai="${id}"]`); if (n) n.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
  }

  // ---------- window ----------
  function draw() {
    const top = content.scrollTop, focus = document.activeElement && content.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null, q = query.trim().toLowerCase();
    nav.querySelectorAll('button').forEach(b => { const on = !q && b.dataset.page === page; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    content.innerHTML = '';
    if (!q) content.append(el('h3', {}, PAGES[page].t), ...PAGES[page].build());
    else {
      for (const [id, pg] of Object.entries(PAGES)) {
        const whole = pg.t.toLowerCase().includes(q), nodes = pg.build(); let any = false;
        for (const n of nodes) {
          const rows = [...n.querySelectorAll('.set-box > *')]; let here = false;
          for (const r of rows) { const hit = whole || r.textContent.toLowerCase().includes(q); if (hit) here = any = true; else r.remove(); }
          if (!here) n.remove(); n.hit = here;
        }
        if (any) content.append(el('h3', {}, el('button', { class: 'set-goto', title: 'Open this section', onclick: () => go(id) }, pg.t)), ...nodes.filter(n => n.hit));
      }
      if (!content.children.length) content.append(el('p', { class: 'set-none' }, `No setting found for "${query.trim()}".`));
    }
    content.scrollTop = top;
    if (focus) { const n = [...content.querySelectorAll('[aria-label]')].find(x => x.getAttribute('aria-label') === focus && x.matches('input,select,textarea,button')); if (n) n.focus({ preventScroll: true }); }
  }
  function go(id) { page = id; query = ''; const s = $('#setSearch'); if (s) s.value = ''; draw(); content.scrollTop = 0; }
  /** Opens at a section: general, ais, answers, switching, tokens, editor, keys, about. */
  function open(at) {
    page = PAGES[at] ? at : 'general'; query = ''; openAi = null; techOpen = false;
    openModal(s => {
      nav = el('nav', { class: 'set-nav', 'aria-label': 'Settings' }, el('input', { id: 'setSearch', type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', oninput: e => { query = e.target.value; draw(); content.scrollTop = 0; } }),
        ...Object.entries(PAGES).map(([id, p]) => el('button', { 'data-page': id, onclick: () => go(id) }, el('span', { html: icon(p.i) }), p.t)));
      s.append(el('div', { class: 'set' }, nav, el('div', { class: 'set-main' },
        el('div', { class: 'set-top' }, saved = el('span', { class: 'set-saved', role: 'status' }), el('button', { class: 'tbtn', title: 'Close (Esc)', 'aria-label': 'Close', onclick: closeModal, html: icon('x') })),
        content = el('div', { class: 'set-content' }))));
      draw();
    }, { wide: true });
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !isOpen() || e.defaultPrevented) return;
    if (query) { query = ''; $('#setSearch').value = ''; draw(); } else closeModal();
  });
  /** The accounts changed (connected, updated): show it, but never while someone is typing. */
  function refresh() { if (isOpen() && page === 'ais' && !content.querySelector('input:not([type=checkbox]):focus, textarea:focus, select:focus')) draw(); }

  function help() {
    openModal(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'How Codidor works'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body', html: md(`**One conversation, many AIs.** Every chat keeps one shared history. Whichever AI you pick gets the whole conversation, including what the other AIs said, so it can continue where the last one stopped.

**Using your subscriptions.** Subscriptions like Claude Pro, ChatGPT Plus and Google AI plans come with official coding apps (Claude Code, Codex and Antigravity) that sign in with your account. Under **AI accounts**, *Connect* installs the official app and opens its sign-in. After that, Codidor runs it in the background whenever you chat.

**Memory.** When you decide something in a chat, Codidor keeps it for the project. New chats know it, whichever AI you use. File › What your AIs remember shows, changes and deletes the notes.

**Switching.** If an AI runs out of usage, is not signed in or fails, the next AI in your list answers instead, with the same context. If none has usage left, the chat waits and continues by itself when the first one is back. You can change this under Settings › Switching AIs.

**Several tasks at once.** *New task in its own copy* (in Chats) gives an AI a separate copy of your project. Other chats go on at the same time, and nobody gets in the way. When you like the result, click *Add to project*. This needs Git.

**Commits and pull requests.** The line above your files shows what changed. *Commit* saves a version, sends it to GitHub or opens a pull request.

**Permissions** (when a folder is open):
- **Ask**: the AI only answers.
- **Edit files**: the AI may change files in your folder. Open files reload automatically.
- **Full access**: the AI may also run commands such as builds and tests. Only use this in folders you trust.

**Tips**
- Ctrl+L asks the AI about the selected code. Right-click a file and choose *Ask AI about this*.
- *Shorten this chat* in the **+** menu summarizes a long chat so it uses less.
- *Insert at cursor* on a code block puts the code in the open file.
- API keys and local models (Ollama) can be added under Settings › Your AIs.`) }),
        el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), el('button', { class: 'primary', onclick: closeModal }, 'Got it')));
    });
  }
  $('#actSettings').onclick = () => open();
  return { open, help, refresh, updated: () => { if (isOpen() && page === 'about') draw(); } };
})();
