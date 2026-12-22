'use strict';
/* Settings dialog + help. */
const Settings = (() => {
  let draft = null;
  const TYPE_LABEL = { cli: 'Subscription app (CLI)', openai: 'API · OpenAI-compatible', anthropic: 'API · Anthropic', gemini: 'API · Google Gemini' };
  const field = (label, input, hint) => [el('label', {}, label), el('div', {}, input, hint ? el('div', { class: 'muted small' }, hint) : null)];
  const lines = a => (a || []).join('\n');
  const toArr = v => v.split('\n').map(s => s.trim()).filter(Boolean);

  function open() {
    draft = JSON.parse(JSON.stringify(App.config));
    openModal(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'Settings'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal }, '✕')));
      const body = el('div', { class: 'sheet-body', id: 'setBody' });
      s.append(body);
      s.append(el('div', { class: 'sheet-foot' },
        el('button', { onclick: async () => { if (!confirm('Reset all AI settings to defaults? API keys are removed.')) return; App.config = await C.ai.resetConfig(); open(); Chat.renderProviders(); } }, 'Reset to defaults'),
        el('span', { id: 'saveStatus', class: 'muted' }), el('div', { class: 'spacer' }),
        el('button', { onclick: closeModal }, 'Cancel'), el('button', { class: 'primary', onclick: save }, 'Save')));
      renderBody();
    }, { wide: true });
  }
  function renderBody() {
    const body = $('#setBody'); body.innerHTML = '';
    const defSel = el('select', { onchange: e => draft.defaultProvider = e.target.value }, ...draft.providers.map(p => el('option', { value: p.id, selected: p.id === draft.defaultProvider }, p.name)));
    const modeSel = el('select', { onchange: e => draft.defaultMode = e.target.value }, ...[['ask', 'Ask (answers only)'], ['edit', 'Edit files'], ['full', 'Full access (edit + run commands)']].map(([v, t]) => el('option', { value: v, selected: draft.defaultMode === v }, t)));
    body.append(el('section', { class: 'card' }, el('h3', {}, 'Switching between AIs'),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: draft.autoSwitch, onchange: e => draft.autoSwitch = e.target.checked }), 'Auto-switch to the next AI when one runs out of usage or fails'),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: draft.proactiveHandoff !== false, onchange: e => draft.proactiveHandoff = e.target.checked }), 'Save a checkpoint and hand off when the provider reports that plan usage is almost exhausted'),
      el('label', { class: 'row' }, 'Remaining reserve', el('input', { type: 'number', min: 1, max: 20, value: draft.handoffRemainingPercent || 2, style: 'width:64px', oninput: e => draft.handoffRemainingPercent = Math.min(20, Math.max(1, Number(e.target.value) || 2)) }), '%'),
      el('p', { class: 'muted small' }, 'Usage is checked every 30 seconds when the provider exposes quota numbers. Providers without live percentages cannot guarantee an exact 2% handoff. Context estimates and per-request token counts never trigger automatic switching. Ambiguous quota data is ignored. A checkpoint is saved even if the outgoing model cannot summarize.'),
      el('label', { class: 'row' }, 'When another AI takes over, it gets', el('select', { onchange: e => draft.handoffContext = e.target.value }, ...[['compact', 'A summary (short chats are still passed on whole)'], ['full', 'The full chat']].map(([value, label]) => el('option', { value, selected: (draft.handoffContext || 'compact') === value }, label)))),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: draft.roundTable !== false, onchange: e => draft.roundTable = e.target.checked }), 'Round table: up to two other AIs check each summary and say why. More careful, but uses more of your plans. They get your messages, not the whole chat.'),
      el('label', { class: 'row' }, 'Skip an AI that ran out of usage for', el('input', { type: 'number', min: 1, value: draft.cooldownMinutes, style: 'width:80px', oninput: e => draft.cooldownMinutes = Number(e.target.value) }), 'minutes'),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: draft.memory !== false, onchange: e => draft.memory = e.target.checked }), 'Project memory: new chats know what you decided in earlier chats of the same project'),
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: draft.reuseSessions !== false, onchange: e => draft.reuseSessions = e.target.checked }), 'Save tokens: when an AI answers again, only send it what is new since its last reply (it keeps the rest in its own session)'),
      el('label', { class: 'row' }, 'Team agents may talk to each other for up to', el('input', { type: 'number', min: 1, max: 5, value: draft.teamRounds || 3, style: 'width:64px', oninput: e => draft.teamRounds = Math.max(1, Math.min(5, Number(e.target.value) || 1)) }), 'rounds'),
      el('label', { class: 'row' }, 'Default AI for new chats', defSel),
      el('label', { class: 'row' }, 'Default permission in a folder', modeSel),
      el('button', { onclick: async () => { App.cooldowns = await C.ai.clearCooldowns(); Chat.renderProviders(); toast('All AIs marked available again.'); } }, 'Reset “out of usage” marks')));
    body.append(el('section', { class: 'card' }, el('h3', {}, 'Phone'), el('div', { class: 'row' }, el('span', { class: 'grow' }, 'Chat with your AIs from your phone.'), el('button', { onclick: () => Phone.open() }, 'Set up'))));
    body.append(el('p', { class: 'muted' }, 'AIs are tried top to bottom when switching. Subscription AIs use the company\'s official app signed in with your account (connect them under AI accounts). API AIs use a key and are billed per use; they can chat but not edit files.'));
    draft.order.forEach((id, idx) => { const p = draft.providers.find(x => x.id === id); if (p) body.append(card(p, idx)); });
    body.append(el('button', { onclick: add }, '+ Add an AI (API key or custom command)'));
  }
  function card(p, idx) {
    const set = (k, conv = v => v) => e => { p[k] = conv(e.target.type === 'checkbox' ? e.target.checked : e.target.value); };
    const out = el('div', { class: 'test-out' });
    const grid = el('div', { class: 'prov-body' });
    grid.append(...field('Type', el('select', { onchange: e => { p.type = e.target.value; renderBody(); } }, ...Object.entries(TYPE_LABEL).map(([v, t]) => el('option', { value: v, selected: p.type === v }, t)))));
    if (p.type === 'cli') {
      p.modeArgs = p.modeArgs || { ask: [], edit: [], full: [] };
      grid.append(...field('Command', el('input', { value: p.command || '', oninput: set('command') }), 'Program name or full path'));
      grid.append(...field('Arguments', el('textarea', { rows: 4, oninput: e => p.args = toArr(e.target.value) }, lines(p.args)), 'One per line. {instruction} = the prompt, {mode} = the permission flags below'));
      for (const m of ['ask', 'edit', 'full']) grid.append(...field(`Flags for “${m}”`, el('input', { value: (p.modeArgs[m] || []).join(' '), oninput: e => p.modeArgs[m] = e.target.value.split(/\s+/).filter(Boolean) })));
      grid.append(...field('Model flag', el('input', { value: (p.modelArgs || []).join(' '), placeholder: 'e.g. --model {model}', oninput: e => p.modelArgs = e.target.value.split(/\s+/).filter(Boolean) }), 'How the model is passed. Pick the model itself under the chat box.'));
      grid.append(...field('Effort flag', el('input', { value: (p.effortArgs || []).join(' '), placeholder: 'e.g. --effort {effort}', oninput: e => p.effortArgs = e.target.value.split(/\s+/).filter(Boolean) })));
      grid.append(...field('Send conversation via', el('select', { onchange: set('promptMode') }, ...[['stdin', 'Standard input'], ['arg', 'Prompt argument'], ['file', 'File the AI reads']].map(([v, t]) => el('option', { value: v, selected: (p.promptMode || 'stdin') === v }, t)))));
      grid.append(...field('Timeout (seconds)', el('input', { type: 'number', min: 10, value: p.timeoutSec || 1800, oninput: set('timeoutSec', Number) })));
    } else {
      grid.append(...field('Base URL', el('input', { value: p.baseUrl || '', oninput: set('baseUrl') })));
      grid.append(...field('Model', el('input', { value: p.model || '', placeholder: 'model id', oninput: set('model') }), 'The model id from the provider (e.g. from its model list)'));
      grid.append(...field('API key', el('input', { type: 'password', value: p.apiKey || '', placeholder: /localhost/.test(p.baseUrl || '') ? 'not needed' : 'paste key', autocomplete: 'off', oninput: set('apiKey') }), 'Stored only on this PC'));
      if (p.type === 'anthropic') grid.append(...field('Max output tokens', el('input', { type: 'number', value: p.maxTokens || 8192, oninput: set('maxTokens', Number) })));
    }
    grid.append(...field('Context budget (characters)', el('input', { type: 'number', min: 1000, value: p.maxContextChars || 300000, oninput: set('maxContextChars', Number) }), 'Older messages are trimmed to fit (≈ 4 characters per token)'));
    if (p.note) grid.append(el('div', { class: 'prov-note' }, p.note));
    grid.append(out);
    const move = d => { const o = draft.order; const j = idx + d; if (j < 0 || j >= o.length) return; [o[idx], o[j]] = [o[j], o[idx]]; renderBody(); };
    const test = async btn => {
      btn.disabled = true; out.className = 'test-out'; out.textContent = 'Testing… (unsaved changes are not tested; save first)';
      const r = await C.ai.test(p.id).catch(e => ({ ok: false, error: e.message }));
      out.className = 'test-out ' + (r.ok ? 'ok' : 'bad'); out.textContent = r.ok ? `✓ Works (${(r.ms / 1000).toFixed(1)}s): ${r.text}` : `✗ ${r.error}`;
      btn.disabled = false;
    };
    return el('div', { class: 'card prov' + (p.enabled ? '' : ' disabled') },
      el('div', { class: 'prov-head' },
        el('input', { type: 'checkbox', checked: p.enabled, title: 'Enabled', onchange: e => { p.enabled = e.target.checked; renderBody(); } }),
        el('input', { type: 'color', value: p.color || '#888888', oninput: set('color') }),
        el('input', { class: 'pname', value: p.name, oninput: set('name') }),
        el('span', { class: 'badge' + (p.type === 'cli' ? ' sub' : '') }, p.type === 'cli' ? 'subscription' : 'API'),
        el('span', { class: 'badge' }, '#' + (idx + 1)),
        el('button', { class: 'small', title: 'Higher priority', onclick: () => move(-1) }, '↑'),
        el('button', { class: 'small', title: 'Lower priority', onclick: () => move(1) }, '↓'),
        el('button', { class: 'small', onclick: e => test(e.target) }, 'Test'),
        el('button', { class: 'small', title: 'Remove', onclick: () => { if (confirm(`Remove ${p.name}?`)) { draft.providers = draft.providers.filter(x => x !== p); draft.order = draft.order.filter(x => x !== p.id); renderBody(); } } }, '🗑')),
      el('details', { open: p.enabled && p.type !== 'cli' && !p.model }, el('summary', {}, 'Details'), grid));
  }
  function add() {
    const id = 'custom-' + Math.random().toString(36).slice(2, 7);
    draft.providers.push({ id, name: 'New AI', type: 'openai', enabled: true, color: '#9333ea', baseUrl: 'https://', model: '', apiKey: '', maxContextChars: 300000 });
    draft.order.push(id); renderBody();
    $('#setBody').lastElementChild.previousElementSibling.scrollIntoView({ behavior: 'smooth' });
  }
  async function save() {
    try {
      App.config = await C.ai.saveConfig(draft); draft = JSON.parse(JSON.stringify(App.config));
      $('#saveStatus').textContent = 'Saved ✓'; Chat.renderProviders(); Accounts.renderAll(); renderBody();
    } catch (e) { $('#saveStatus').textContent = 'Error: ' + e.message; }
  }
  function help() {
    openModal(s => {
      s.append(el('div', { class: 'sheet-head' }, el('h2', {}, 'How Codidor works'), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', onclick: closeModal }, '✕')),
        el('div', { class: 'sheet-body', html: md(`**One conversation, many AIs.** Every chat keeps one shared history. Whichever AI you pick gets the whole conversation, including what the other AIs said, so it can continue where the last one stopped.

**Using your subscriptions.** Subscriptions like Claude Pro, ChatGPT Plus and Google AI plans come with official coding apps (Claude Code, Codex and Antigravity) that sign in with your account. Under **AI accounts**, *Connect* installs the official app and opens its sign-in. After that, Codidor runs it in the background whenever you chat.

**Memory.** When you decide something in a chat, Codidor keeps it for the project. New chats know it, whichever AI you use. File › What your AIs remember shows, changes and deletes the notes.

**Auto-switch.** If an AI reports that it ran out of usage, is not signed in or fails, the next AI in your list answers instead, with the same context. AIs that ran out are skipped for a while (Settings).

**Permissions** (when a folder is open):
- **Ask**: the AI only answers.
- **Edit files**: the AI may change files in your folder. Open files reload automatically.
- **Full access**: the AI may also run commands such as builds and tests. Only use this in folders you trust.

**Tips**
- Ctrl+L asks the AI about the selected code. Right-click a file and choose *Ask AI about this*.
- ⇊ (Compact) summarizes long chats so they use less context.
- *Insert at cursor* on a code block puts the code in the open file.
- API keys and local models (Ollama) can be added in Settings as extra fallbacks.`) }),
        el('div', { class: 'sheet-foot' }, el('div', { class: 'spacer' }), el('button', { class: 'primary', onclick: closeModal }, 'Got it')));
    });
  }
  $('#actSettings').onclick = open;
  return { open, help };
})();
