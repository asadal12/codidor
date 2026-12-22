'use strict';
/* What the AIs remember about the open project: see, edit, add, delete, turn off. */
const Memory = (() => {
  const clean = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  /** The line the AI writes for Codidor. It is taken out of the saved answer; this hides it while the answer is still coming in. */
  const hide = t => t.replace(/^\s*(?:[-*]\s+)?[*_`]*\[remember[^\n]*$/gim, '');

  /** Small line under an answer. */
  const chip = m => m.remembered && m.remembered.length ? el('button', { class: 'noted', title: 'See everything your AIs remember about this project', onclick: () => open() },
    el('span', { html: icon('check') }), el('span', {}, `Remembered: ${m.remembered.join(' · ')}`)) : null;

  async function open() {
    const folder = App.folder;
    if (!folder) return toast('Open a project folder first. Your AIs remember things per project.');
    let data; try { data = await C.memory.get(folder); } catch (e) { return toast(clean(e)); }
    const p = Projects.current(), name = p ? p.name : App.base(folder);
    let list, input, foot;
    const change = async patch => { try { data = await C.memory.edit(folder, patch); draw(); return true; } catch (e) { toast(clean(e)); return false; } };
    const row = n => {
      const box = el('div', { class: 'mem-row' });
      const show = () => { box.innerHTML = ''; box.append(
        el('div', { class: 'mem-text' }, el('div', {}, n.text), el('small', { class: 'muted' }, [n.by, n.at ? new Date(n.at).toLocaleDateString() : ''].filter(Boolean).join(', '))),
        el('button', { class: 'tbtn', title: 'Change', 'aria-label': 'Change this note', html: icon('edit'), onclick: write }),
        el('button', { class: 'tbtn', title: 'Forget this', 'aria-label': 'Forget this note', html: icon('trash'), onclick: () => change({ n: n.n, remove: true }) })); };
      const write = () => {
        const t = el('textarea', { rows: 3, maxlength: 500, 'aria-label': 'Note' }, n.text), save = () => t.value.trim() && t.value.trim() !== n.text ? change({ n: n.n, text: t.value }) : show();
        t.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); show(); } };
        box.innerHTML = ''; box.append(t, el('button', { class: 'small primary', onclick: save }, 'Save')); t.focus();
      };
      show(); return box;
    };
    const draw = () => {
      list.innerHTML = ''; list.classList.toggle('off', data.off);
      if (!data.notes.length) list.append(el('div', { class: 'mem-empty' }, el('b', {}, 'Nothing yet'), el('div', { class: 'muted' }, 'When you decide something in a chat, such as "invoices are due after 21 days", it appears here by itself.')));
      for (const n of [...data.notes].reverse()) list.append(row(n));
      foot.innerHTML = '';
      foot.append(el('span', { class: 'muted small' }, data.chats ? `Your AIs can also look things up in ${data.chats} earlier chat${data.chats > 1 ? 's' : ''}.` : ''), el('div', { class: 'spacer' }),
        ...(data.notes.length ? [el('button', { onclick: () => { if (confirm(`Forget all ${data.notes.length} notes about "${name}"? Your chats stay.`)) change({ clear: true }); } }, 'Forget everything')] : []),
        el('button', { class: 'primary', onclick: closeModal }, 'Done'));
    };
    openModal(sh => {
      const add = async () => { if (input.value.trim() && await change({ text: input.value })) { input.value = ''; input.focus(); } };
      sh.append(el('div', { class: 'sheet-head' }, el('h2', {}, `What your AIs remember about ${name}`), el('div', { class: 'spacer' }), el('button', { class: 'tbtn', title: 'Close', onclick: closeModal, html: icon('x') })),
        el('div', { class: 'sheet-body mem' },
          el('p', { class: 'muted' }, 'Every AI gets these notes when you start a new chat, so you don\'t have to say things twice. Passwords and keys are left out.'),
          App.config.memory === false ? el('p', { class: 'warn-box' }, 'Memory is turned off in Settings.')
            : el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: !data.off, onchange: e => change({ off: !e.target.checked }) }), 'Remember things in this project'),
          el('div', { class: 'mem-add' }, input = el('input', { placeholder: 'Add something they should know', maxlength: 500, 'aria-label': 'Add a note', onkeydown: e => { if (e.key === 'Enter') add(); } }), el('button', { onclick: add }, 'Add')),
          list = el('div', { class: 'mem-list' })),
        foot = el('div', { class: 'sheet-foot' }));
    });
    draw();
  }
  return { open, chip, hide };
})();
