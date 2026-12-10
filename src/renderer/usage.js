'use strict';
/* Usage panel: ring gauges for live plan limits, a 14-day chart, stat tiles and model shares. */
const Usage = (() => {
  let loading = false;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); kids.forEach(k => n.append(k)); return n; };
  const k = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(n);
  const dayLabel = t => { const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0); return d.getTime() === today.getTime() ? 'Today' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const when = t => {
    if (!t) return '';
    const d = t - Date.now(); if (d <= 0) return 'now';
    const mins = Math.max(1, Math.round(d / 6e4)), h = Math.floor(mins / 60), m = mins % 60;
    return h >= 24 ? new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : h ? `in ${h} h ${m} min` : `in ${m} min`;
  };

  // ---------- tooltip ----------
  const tip = el('div', { class: 'viz-tip hidden', role: 'tooltip' }); document.body.append(tip);
  function showTip(e, rows, title) {
    tip.innerHTML = ''; if (title) tip.append(el('div', { class: 'tt' }, title));
    for (const r of rows) tip.append(el('div', { class: 'tr' }, r.color ? el('i', { style: `background:${r.color}` }) : null, el('span', {}, r.label), el('b', {}, r.value)));
    tip.classList.remove('hidden');
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8), y = Math.max(8, e.clientY - tip.offsetHeight - 10);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  const hideTip = () => tip.classList.add('hidden');

  // ---------- ring gauge: one plan window ----------
  function ring(w, color) {
    const p = Math.max(0, Math.min(100, Number(w.usedPercent) || 0));
    const R = 26, C = 2 * Math.PI * R;
    const g = svg('svg', { viewBox: '0 0 64 64', class: 'ring-svg', 'aria-hidden': 'true' },
      svg('circle', { cx: 32, cy: 32, r: R, class: 'ring-track' }),
      svg('circle', { cx: 32, cy: 32, r: R, class: 'ring-arc', stroke: color, 'stroke-dasharray': `${(C * p / 100).toFixed(2)} ${C.toFixed(2)}`, transform: 'rotate(-90 32 32)' }));
    const low = p >= 80;
    return el('div', { class: 'ring', title: `${w.label}: ${p}% used${w.resetsAt ? ', resets ' + when(w.resetsAt) : ''}` },
      el('div', { class: 'ring-g' }, g, el('div', { class: 'ring-v' }, el('b', {}, `${Math.round(p)}%`), el('span', {}, 'used'))),
      el('div', { class: 'ring-l' }, w.label),
      w.resetsAt ? el('div', { class: 'ring-r' }, `resets ${when(w.resetsAt)}`) : null,
      low ? el('div', { class: 'ring-low', html: icon('alert') + '<span>' + (p >= 100 ? 'Used up' : 'Almost used up') + '</span>' }) : null);
  }

  // ---------- column chart (stacked when several AIs) ----------
  function columns(series, { height = 96, showAxis = true } = {}) {
    // series: [{ name, color, days: [{ day, requests, tokens, failed }] }]
    const n = series[0] ? series[0].days.length : 0;
    const W = 280, H = height, top = 6, bottom = showAxis ? 18 : 2, plotH = H - top - bottom;
    const totals = Array.from({ length: n }, (_, i) => series.reduce((a, s) => a + s.days[i].requests, 0));
    const max = Math.max(1, ...totals);
    const step = W / n, bw = Math.max(4, Math.min(16, step - 4));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cols', preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Requests per day, last 14 days' });
    // gridline at max
    root.append(svg('line', { x1: 0, x2: W, y1: top + 0.5, y2: top + 0.5, class: 'grid' }));
    root.append(svg('line', { x1: 0, x2: W, y1: top + plotH + 0.5, y2: top + plotH + 0.5, class: 'base' }));
    for (let i = 0; i < n; i++) {
      const x = i * step + (step - bw) / 2;
      let y = top + plotH;
      const segs = series.filter(s => s.days[i].requests > 0);
      segs.forEach((s, si) => {
        const h = Math.max(2, (s.days[i].requests / max) * plotH - (si < segs.length - 1 ? 2 : 0));
        y -= h;
        const isTop = si === segs.length - 1;
        // rounded data-end only on the top segment; 2px surface gap between segments
        root.append(svg('path', { d: isTop ? rTop(x, y, bw, h, Math.min(4, bw / 2, h)) : `M${x},${y}h${bw}v${h}h${-bw}z`, fill: s.color, class: 'seg' }));
        if (!isTop) y -= 2;
      });
      // hit target: full column height, wider than the mark
      const hit = svg('rect', { x: i * step, y: 0, width: step, height: H, class: 'hit' });
      hit.addEventListener('mousemove', e => showTip(e, series.map(s => ({ color: series.length > 1 ? s.color : null, label: series.length > 1 ? s.name : 'Requests', value: String(s.days[i].requests) }))
        .concat(series.length > 1 ? [{ label: 'Total', value: String(totals[i]) }] : [{ label: 'Tokens', value: '≈ ' + k(series[0].days[i].tokens) }]), dayLabel(series[0].days[i].day)));
      hit.addEventListener('mouseleave', hideTip);
      root.append(hit);
    }
    const wrap = el('div', { class: 'cols-wrap', style: `height:${H}px` }, root);
    if (showAxis && n) wrap.append(el('div', { class: 'cols-axis' }, el('span', {}, dayLabel(series[0].days[0].day)), el('span', {}, `max ${max}/day`), el('span', {}, 'Today')));
    return wrap;
  }
  const rTop = (x, y, w, h, r) => `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;

  // ---------- model share bars ----------
  function shares(byModel, color, pid) {
    const list = Object.entries(byModel || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (!list.length) return null;
    const total = list.reduce((a, [, n]) => a + n, 0);
    const box = el('div', { class: 'shares' }, el('div', { class: 'sec' }, 'Models this week'));
    for (const [m, n] of list) box.append(el('div', { class: 'share' },
      el('span', { class: 'sl' }, prettyModel(pid, m)), el('span', { class: 'sb' }, el('i', { style: `width:${Math.max(3, n / total * 100)}%;background:${color}` })), el('span', { class: 'sn' }, String(n))));
    return box;
  }
  function prettyModel(pid, id) {
    const info = App.models && App.models[pid]; const hit = info && info.models.find(x => x.id === id);
    if (hit) return hit.label.replace(/\s*\(.*\)$/, '');
    const m = String(id).match(/^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)/);
    return m ? `${m[1][0].toUpperCase() + m[1].slice(1)} ${m[2]}.${m[3]}` : id;
  }

  // ---------- render ----------
  async function refresh() {
    if (loading) return; loading = true;
    const box = $('#usageList');
    box.innerHTML = ''; box.append(el('div', { class: 'u-loading' }, el('span', { class: 'typing' }, el('b'), el('b'), el('b')), 'Asking each AI for its current limits…'));
    let data = {};
    try { data = await C.usage.get(); } catch (e) { box.innerHTML = ''; box.append(el('p', { class: 'pad bad' }, String(e.message))); loading = false; return; }
    box.innerHTML = '';
    const ids = App.config.order.filter(id => data[id]);
    if (!ids.length) { box.append(el('p', { class: 'muted pad' }, 'Connect an AI to see its usage here.')); loading = false; return; }

    // Overview: all AIs stacked, so you see who did the work each day.
    const series = ids.map(id => ({ id, name: data[id].name, color: data[id].color, days: data[id].stats.days || [] })).filter(s => s.days.length);
    const any = series.some(s => s.days.some(d => d.requests));
    const ov = el('section', { class: 'ucard overview' }, el('h4', {}, 'Requests per day, last 14 days'));
    if (any) {
      ov.append(columns(series.filter(s => s.days.some(d => d.requests)), { height: 110 }));
      const legend = el('div', { class: 'legend' });
      for (const s of series) { const t = s.days.reduce((a, d) => a + d.requests, 0); if (t) legend.append(el('span', {}, el('i', { style: `background:${s.color}` }), s.name, el('b', {}, String(t)))); }
      ov.append(legend);
    } else ov.append(el('p', { class: 'muted small' }, 'Nothing sent from Codidor in the last 14 days.'));
    box.append(ov);

    for (const id of ids) {
      const u = data[id]; const s = u.stats; const live = u.live;
      const card = el('section', { class: 'ucard' },
        el('div', { class: 'acc-top' }, el('i', { class: 'dot', style: `background:${u.color}` }), el('b', {}, u.name),
          App.cooling(id) ? el('span', { class: 'st warn' }, `out of usage · back ${when(App.cooldowns[id])}`) : null));
      // live plan limits
      if (live && live.windows && live.windows.length) {
        if (live.plan) card.append(el('div', { class: 'muted small' }, `Plan: ${live.plan[0].toUpperCase() + live.plan.slice(1)}`));
        card.append(el('div', { class: 'rings' }, ...live.windows.slice(0, 6).map(w => ring(w, u.color))));
        if (live.note) card.append(el('div', { class: 'muted small' }, live.note));
      } else if (live && live.facts && live.facts.length) {
        card.append(el('dl', { class: 'facts' }, ...live.facts.flatMap(([a, b]) => [el('dt', {}, a), el('dd', {}, b)])));
      } else if (live && (live.error || live.note || live.text)) {
        card.append(el('div', { class: 'u-note', html: icon('info') }, el('span', {}, live.error ? `Live limits aren't available right now: ${live.error}` : live.note || live.text)));
      }
      if (s.lastLimit && s.lastLimit.resetAt && s.lastLimit.resetAt > Date.now())
        card.append(el('div', { class: 'u-note warn', html: icon('alert') }, el('span', {}, `Hit its limit at ${new Date(s.lastLimit.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Back ${when(s.lastLimit.resetAt)}.`)));
      // stat tiles
      card.append(el('div', { class: 'sec-l' }, 'Requests sent from Codidor'));
      card.append(el('div', { class: 'tiles' }, ...[['today', s.d1], ['7 days', s.d7], ['30 days', s.d30]].map(([label, w]) =>
        el('div', { class: 'tile', title: `${w.requests} requests · ≈ ${k(w.inTok)} tokens in, ${k(w.outTok)} tokens out` }, el('b', {}, String(w.requests)), el('span', {}, label), el('small', {}, `≈ ${k(w.inTok + w.outTok)} tokens`)))));
      if ((s.days || []).some(d => d.requests)) card.append(columns([{ name: u.name, color: u.color, days: s.days }], { height: 52, showAxis: false }));
      const sh = shares(s.byModel, u.color, id); if (sh) card.append(sh);
      if (u.page) card.append(el('a', { href: '#', class: 'small ext-link', onclick: e => { e.preventDefault(); C.openExternal(u.page); } }, 'Open the official usage page'));
      box.append(card);
    }
    box.append(el('p', { class: 'muted small pad' }, 'Rings show each AI\'s own plan limits. Requests and tokens count what was sent from Codidor; tokens are estimates where the AI doesn\'t report them.'));
    loading = false;
  }
  $('#btnUsageRefresh').onclick = refresh;
  return { refresh };
})();
