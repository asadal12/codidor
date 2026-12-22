'use strict';
/* Encrypted messages between phone and PC over the relay. The same file runs on both sides.
   Phone sends 1 byte version + 16 random bytes, the PC answers the same way. The keys come from the code in the
   QR picture (which the relay never sees) and both random parts, so every connection has new keys: recorded messages
   are worthless later. Each direction has its own key and counts its messages, so none can be repeated or swapped. */
(function (root) {
  const VERSION = 1, CHUNK = 200 * 1024, MAX = 40 * 1024 * 1024, enc = new TextEncoder(), dec = new TextDecoder();
  const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

  function hello() { return join(new Uint8Array([VERSION]), crypto.getRandomValues(new Uint8Array(16))); }
  function isHello(m) { return m.length === 17 && m[0] === VERSION; }

  /** post(bytes) sends to the other side, onMessage(header, bytes) gets whole messages, onBad() is called when something is not genuine. */
  class Channel {
    constructor({ isPc, code, room, phoneHello, pcHello, post, onMessage, onBad }) {
      Object.assign(this, { post, onMessage, onBad, sent: 0, got: 0, parts: [], size: 0, dead: false });
      this.keys = (async () => {
        const base = await crypto.subtle.importKey('raw', enc.encode(code), 'HKDF', false, ['deriveKey']);
        const key = way => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: join(phoneHello, pcHello), info: enc.encode(`codidor ${way} ${room}`) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        const [up, down] = await Promise.all([key('phone to pc'), key('pc to phone')]);
        return isPc ? { out: down, in: up } : { out: up, in: down };
      })();
      this.outgoing = this.incoming = this.keys.then(() => {});
    }

    send(header, body) {
      const h = enc.encode(JSON.stringify(header)), all = join(new Uint8Array(new Uint32Array([h.length]).buffer), h, body || new Uint8Array(0));
      return this.outgoing = this.outgoing.then(async () => {
        const { out } = await this.keys;
        for (let at = 0; at < all.length && !this.dead; at += CHUNK) {
          const last = at + CHUNK >= all.length ? 1 : 0;
          this.post(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: count(this.sent++) }, out, join(new Uint8Array([last]), all.subarray(at, at + CHUNK)))));
        }
      });
    }

    receive(bytes) {
      this.incoming = this.incoming.then(async () => {
        if (this.dead) return;
        let plain; try { plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: count(this.got++) }, (await this.keys).in, bytes)); } catch (_) { return this.bad(); }
        this.parts.push(plain.subarray(1)); this.size += plain.length;
        if (this.size > MAX) return this.bad();
        if (!plain[0]) return;
        const all = join(...this.parts); this.parts = []; this.size = 0;
        const n = new DataView(all.buffer).getUint32(0, true); let header;
        try { header = JSON.parse(dec.decode(all.subarray(4, 4 + n))); } catch (_) { return this.bad(); }
        this.onMessage(header, all.subarray(4 + n));
      }).catch(() => {});
    }

    bad() { if (!this.dead) { this.dead = true; this.onBad(); } }
    close() { this.dead = true; }
  }
  function count(n) { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(n)); return iv; }

  /** The phone's end: requests like fetch, over one connection that is made when it is needed. */
  class Link {
    constructor({ url, token, pc }) { Object.assign(this, { url, token, room: pc, waiting: new Map(), next: 1, ready: null, ws: null }); }

    connect() {
      return this.ready = this.ready || new Promise((resolve, reject) => {
        const ws = this.ws = new WebSocket(`${this.url.replace(/^http/, 'ws')}/phone/${this.room}`), mine = hello(); ws.binaryType = 'arraybuffer';
        let channel = null, beat = 0, heard = Date.now();
        const end = code => {
          clearTimeout(slow); clearInterval(beat); if (channel) channel.close();
          if (this.ws === ws) { this.ws = null; this.ready = null; }
          const e = code === 4401 ? Object.assign(new Error('This code no longer works. Scan the new code on the PC.'), { status: 401 }) : new Error('Your PC does not answer. Is it on, with Codidor open?');
          reject(e); for (const [id, w] of this.waiting) if (w.ws === ws) { this.waiting.delete(id); w.reject(e); }
          try { ws.close(); } catch (_) {}
        };
        const slow = setTimeout(() => end(0), 15000);
        ws.onopen = () => ws.send(mine); ws.onclose = e => end(e.code); ws.onerror = () => {};
        ws.onmessage = e => {
          heard = Date.now(); if (typeof e.data === 'string') return;
          const m = new Uint8Array(e.data); if (channel) return channel.receive(m); if (!isHello(m)) return end(0);
          channel = new Channel({ isPc: false, code: this.token, room: this.room, phoneHello: mine, pcHello: m, post: b => ws.send(b), onBad: () => end(0), onMessage: (h, body) => { const w = this.waiting.get(h.id); if (w) { this.waiting.delete(h.id); w.resolve({ status: h.s, type: h.t, body }); } } });
          clearTimeout(slow); beat = setInterval(() => { if (Date.now() - heard > 50000) return end(0); try { ws.send('ping'); } catch (_) {} }, 20000);
          resolve({ ws, channel });
        };
      });
    }

    async request(path, { method = 'GET', body, signal } = {}) {
      const { ws, channel } = await this.connect(), id = this.next++;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { ws, resolve, reject });
        if (signal) signal.addEventListener('abort', () => { if (this.waiting.delete(id)) { channel.send({ id, stop: true }); reject(new Error('Stopped')); } });
        channel.send({ id, m: method, p: path }, body === undefined ? undefined : enc.encode(body)).catch(reject);
      });
    }

    close() { if (this.ws) this.ws.close(); }
  }

  const exported = { Channel, Link, hello, isHello };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported; else root.CodidorSecure = exported;
})(typeof window !== 'undefined' ? window : globalThis);
