'use strict';
/* Talks to Codidor on the PC, with pairing link parsing & saved host storage. */
(function (root) {
  const Secure = typeof module !== 'undefined' && module.exports ? require('./secure.js') : root.CodidorSecure;
  const STORAGE_HOSTS = 'codidor_android_hosts_v1';
  const STORAGE_ACTIVE = 'codidor_android_active_v1';
  const STORAGE_THEME = 'codidor_android_theme_v1';

  function normalizeUrl(raw) {
    let s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    try {
      const u = new URL(s);
      return u.origin;
    } catch (_) {
      return '';
    }
  }

  /** Parse "codidor-pair://?url=...&token=...", "https://.../#pair=<token>", or JSON {"url","token"}. */
  function parsePairLink(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (s.startsWith('{')) {
      try {
        const j = JSON.parse(s);
        const url = normalizeUrl(j.url || j.host);
        const token = String(j.token || '').trim();
        if (url && token) return { url, token, name: j.name || '' };
      } catch (_) {}
    }
    try {
      const normalized = s.replace(/^codidor-pair:\/\//i, 'http://pair/');
      const u = new URL(normalized);
      // 1) codidor-pair://?url=...&token=...
      const qUrl = normalizeUrl(u.searchParams.get('url') || '');
      const qToken = (u.searchParams.get('token') || '').trim();
      const qName = (u.searchParams.get('name') || '').trim();
      if (qUrl && qToken) return { url: qUrl, token: qToken, name: qName, ...room(u.searchParams) };
      // 2) https://host/#pair=<token> (token stays in URL fragment, never sent to proxy logs)
      if (/^https?:$/i.test(u.protocol) && u.hostname !== 'pair' && u.hash) {
        const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
        const hToken = (hp.get('pair') || hp.get('token') || '').trim();
        const hName = (hp.get('name') || '').trim();
        if (hToken) return { url: u.origin, token: hToken, name: hName, ...room(hp) };
      }
    } catch (_) {}
    return null;
  }

  /** With "From anywhere" all PCs share one address, and pc says which one is meant. */
  function room(params) { const pc = params.get('pc') || ''; return /^[A-Za-z0-9_-]{22}$/.test(pc) ? { pc } : {}; }
  const same = (a, b) => a.url === b.url && (a.pc || '') === (b.pc || '');

  function loadHosts() {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_HOSTS) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveHosts(list) {
    localStorage.setItem(STORAGE_HOSTS, JSON.stringify(list));
  }

  function loadActive() {
    try {
      const j = JSON.parse(localStorage.getItem(STORAGE_ACTIVE) || 'null');
      return j && j.url && j.token ? j : null;
    } catch (_) {
      return null;
    }
  }

  function saveActive(host) {
    if (!host) { localStorage.removeItem(STORAGE_ACTIVE); return; }
    localStorage.setItem(STORAGE_ACTIVE, JSON.stringify(host));
    const list = loadHosts().filter(h => !same(h, host));
    list.unshift({ url: host.url, token: host.token, pc: host.pc, name: host.name || host.hostname || host.url });
    saveHosts(list.slice(0, 8));
  }

  function removeHost(host) {
    saveHosts(loadHosts().filter(h => !same(h, host)));
    const act = loadActive();
    if (act && same(act, host)) saveActive(null);
  }

  class BridgeClient {
    constructor() {
      this.host = null;
      this.loop = null; // the running "what is new?" loop
      this.phone = Math.random().toString(36).slice(2, 12);
      this.listeners = new Map();
      this.connected = false;
      this.link = null; // the encrypted connection, only for "From anywhere"
      this.pictures = new Map();
    }

    on(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event).add(fn);
      return () => this.listeners.get(event).delete(fn);
    }

    emit(event, data) {
      const set = this.listeners.get(event);
      if (set) for (const fn of set) { try { fn(data); } catch (_) {} }
    }

    setHost(host) {
      this.host = host ? { ...host, url: normalizeUrl(host.url) } : null;
      this.pictures.clear();
    }

    /** One request, directly or over the encrypted connection. Returns { status, ok, text(), blob() }. */
    async call(host, path, opts = {}) {
      if (!host.pc) return fetch(`${host.url}${path}`, opts);
      const l = this.link;
      if (!l || l.url !== host.url || l.room !== host.pc || l.token !== host.token) { if (l) l.close(); this.link = new Secure.Link(host); }
      const r = await this.link.request(path, opts);
      return { status: r.status, ok: r.status >= 200 && r.status < 300, text: async () => new TextDecoder().decode(r.body), blob: async () => new Blob([r.body], { type: r.type }) };
    }

    async test({ url, token, pc }) {
      const base = normalizeUrl(url);
      if (!base) throw new Error('This address is not complete.');
      if (pc) {
        const r = await this.call({ url: base, token, pc }, '/api/bootstrap'), boot = JSON.parse(await r.text());
        if (!r.ok) throw new Error(boot.error || 'Your PC does not answer.');
        return { boot };
      }
      const gone = 'Your PC does not answer. Is it on, with Codidor open, and is your phone in the same Wi-Fi?';
      let health;
      try {
        const r = await fetch(`${base}/api/health`, { cache: 'no-store' });
        if (!r.ok) throw new Error(gone);
        health = await r.json();
      } catch (_) { throw new Error(gone); }
      if (!health || health.app !== 'codidor') throw new Error('There is no Codidor at this address.');
      const bootRes = await fetch(`${base}/api/bootstrap`, { headers: { Authorization: `Bearer ${token}` } });
      if (bootRes.status === 401) throw new Error('This code no longer works. Scan the new code on the PC.');
      if (!bootRes.ok) throw new Error((await bootRes.json().catch(() => ({}))).error || `Your PC answered with an error (${bootRes.status}).`);
      return { health, boot: await bootRes.json() };
    }

    async req(path, opts = {}) {
      if (!this.host || !this.host.url) throw new Error('Not connected to a PC.');
      const headers = Object.assign({ Authorization: `Bearer ${this.host.token}` }, opts.headers || {});
      if (opts.body !== undefined && typeof opts.body !== 'string') {
        headers['Content-Type'] = 'application/json';
        opts = { ...opts, body: JSON.stringify(opts.body) };
      }
      const res = await this.call(this.host, path, { ...opts, headers });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_) {}
      if (!res.ok) throw Object.assign(new Error((json && json.error) || 'Your PC does not answer.'), { status: res.status });
      return json;
    }

    attachmentUrl(sessionId, fileId) {
      if (!this.host) return '';
      return `${this.host.url}/api/attachments/${encodeURIComponent(sessionId)}/${encodeURIComponent(fileId)}?token=${encodeURIComponent(this.host.token)}`;
    }

    /** Puts an attachment into an <img>. The encrypted connection has no address for pictures, so they are loaded first. */
    showPicture(img, sessionId, fileId) {
      if (!this.host || !this.host.pc) { img.src = this.attachmentUrl(sessionId, fileId); return img; }
      const key = sessionId + '/' + fileId;
      if (!this.pictures.has(key)) this.pictures.set(key, this.call(this.host, `/api/attachments/${encodeURIComponent(sessionId)}/${encodeURIComponent(fileId)}`).then(async r => r.ok ? URL.createObjectURL(await r.blob()) : ''));
      this.pictures.get(key).then(src => { if (src) img.src = src; }, () => this.pictures.delete(key));
      return img;
    }

    /** Asks the PC again and again what is new; it answers as soon as something happens. */
    connectEvents() {
      this.disconnectEvents();
      if (!this.host || !this.host.url || !this.host.token) return;
      const loop = { ctl: null }; this.loop = loop;
      (async () => {
        let feed = '', since = '', wait = 1200;
        while (this.loop === loop) {
          loop.ctl = new AbortController();
          const timer = setTimeout(() => loop.ctl.abort(), 40000);
          try {
            const r = await this.req(`/api/events?phone=${this.phone}&feed=${feed}&since=${since}`, { signal: loop.ctl.signal, cache: 'no-store' });
            if (this.loop !== loop) return;
            feed = r.feed; since = r.seq; wait = 1200;
            if (!this.connected) { this.connected = true; this.emit('status', { connected: true }); }
            if (r.reset) this.emit('connected', {});
            for (const e of r.events) this.emit(e.event, e.data);
          } catch (e) {
            if (this.loop !== loop) return;
            this.connected = false;
            this.emit('status', { connected: false, refused: e.status === 401 });
            if (e.status === 401) { this.loop = null; return; }
            await new Promise(r => setTimeout(r, wait));
            wait = Math.min(12000, Math.round(wait * 1.6));
          } finally { clearTimeout(timer); }
        }
      })();
    }

    disconnectEvents() {
      const loop = this.loop; this.loop = null; this.connected = false;
      if (loop && loop.ctl) loop.ctl.abort();
    }

    // Convenience API wrappers
    bootstrap() { return this.req('/api/bootstrap'); }
    accounts() { return this.req('/api/accounts'); }
    models(pid, refresh) { return this.req(`/api/models/${encodeURIComponent(pid)}${refresh ? '?refresh=1' : ''}`); }
    usage() { return this.req('/api/usage'); }
    clearCooldowns() { return this.req('/api/cooldowns/clear', { method: 'POST' }); }
    projects() { return this.req('/api/projects'); }
    agents(folder) { return this.req('/api/agents' + (folder ? `?folder=${encodeURIComponent(folder)}` : '')); }
    commands(folder) { return this.req('/api/commands' + (folder ? `?folder=${encodeURIComponent(folder)}` : '')); }
    listChats(folder) { return this.req('/api/chats' + (folder !== undefined ? `?folder=${encodeURIComponent(folder || '')}` : '')); }
    searchChats(q) { return this.req(`/api/chats/search?q=${encodeURIComponent(q)}`); }
    getChat(id) { return this.req(`/api/chats/${encodeURIComponent(id)}`); }
    createChat(folder, providerId) { return this.req('/api/chats', { method: 'POST', body: { folder, providerId } }); }
    patchChat(id, patch) { return this.req(`/api/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }); }
    deleteChat(id) { return this.req(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
    send(id, payload) { return this.req(`/api/chats/${encodeURIComponent(id)}/send`, { method: 'POST', body: payload }); }
    cancel(id) { return this.req(`/api/chats/${encodeURIComponent(id)}/cancel`, { method: 'POST' }); }
    handoff(id, payload) { return this.req(`/api/chats/${encodeURIComponent(id)}/handoff`, { method: 'POST', body: payload }); }
    compact(id) { return this.req(`/api/chats/${encodeURIComponent(id)}/compact`, { method: 'POST' }); }
    uploadAttachments(id, files) { return this.req(`/api/chats/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: { files } }); }
    fsList(dir) { return this.req(`/api/fs/list?dir=${encodeURIComponent(dir)}`); }
    fsRead(file) { return this.req(`/api/fs/read?file=${encodeURIComponent(file)}`); }
    fsSearch(root, q) { return this.req(`/api/fs/search?root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}`); }
  }

  const exported = { BridgeClient, normalizeUrl, parsePairLink, loadHosts, saveHosts, loadActive, saveActive, removeHost, STORAGE_THEME };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else root.CodidorApi = exported;
})(typeof window !== 'undefined' ? window : globalThis);
