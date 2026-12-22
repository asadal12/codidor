// Passes messages between a phone and Codidor on a PC. Both call here, so nobody has to open a port.
// Everything is encrypted between phone and PC (see codidor-android/www/secure.js). Nothing is stored or logged here.
//
//   /pc/<room>     the PC. It proves with its secret that the room is its own: room = start of SHA-256(secret).
//   /phone/<room>  a phone. The PC checks who it is; it throws out everyone without the code.
//
// PC side: text = { open: id } or { close: id, code }, binary = 8 characters phone id + message. Phone side: only the message.
import { DurableObject } from 'cloudflare:workers';

const MAX_MESSAGE = 300 * 1024, MAX_PHONES = 10;
const OFFLINE = 4404;

const roomOf = async secret => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);

export default {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/(pc|phone)\/([A-Za-z0-9_-]{22})$/);
    if (!m) return new Response('Not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (m[1] === 'pc') {
      const secret = (req.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(s => s.trim())[1] || '';
      if (secret.length < 40 || await roomOf(secret) !== m[2]) return new Response('Not your room', { status: 403 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(m[2])).fetch(req);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Answered without waking this up, so a quiet connection costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  pc(except) { return this.ctx.getWebSockets('pc').find(w => w !== except && w.readyState === WebSocket.OPEN); }

  async fetch(req) {
    const [client, ws] = Object.values(new WebSocketPair()), isPc = new URL(req.url).pathname.startsWith('/pc/');
    if (isPc) {
      for (const old of this.ctx.getWebSockets()) shut(old, old.deserializeAttachment()?.id ? OFFLINE : 4001, 'New connection from the PC');
      this.ctx.acceptWebSocket(ws, ['pc']); ws.serializeAttachment({});
      return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'codidor' } });
    }
    const pc = this.pc(), phones = this.ctx.getWebSockets('phone').filter(w => w.readyState === WebSocket.OPEN).length;
    if (!pc || phones >= MAX_PHONES) {
      ws.accept(); shut(ws, pc ? 4429 : OFFLINE, pc ? 'Too many phones' : 'The PC is offline');
      return new Response(null, { status: 101, webSocket: client });
    }
    const id = crypto.randomUUID().slice(0, 8);
    this.ctx.acceptWebSocket(ws, ['phone', 'id:' + id]); ws.serializeAttachment({ id });
    pc.send(JSON.stringify({ open: id }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    const { id } = ws.deserializeAttachment() || {};
    if (typeof msg === 'string') {
      if (id) return;
      let m; try { m = JSON.parse(msg); } catch (_) { return; }
      const phone = m && m.close && this.ctx.getWebSockets('id:' + m.close)[0];
      if (phone) shut(phone, m.code >= 4000 && m.code < 5000 ? m.code : 4000, '');
      return;
    }
    if (msg.byteLength > MAX_MESSAGE) return shut(ws, 1009, 'Too big');
    if (id) {
      const pc = this.pc(); if (!pc) return shut(ws, OFFLINE, 'The PC is offline');
      const out = new Uint8Array(8 + msg.byteLength); out.set(new TextEncoder().encode(id)); out.set(new Uint8Array(msg), 8);
      return send(pc, out);
    }
    if (msg.byteLength < 9) return;
    const phone = this.ctx.getWebSockets('id:' + new TextDecoder().decode(msg.slice(0, 8)))[0];
    if (phone) send(phone, msg.slice(8));
  }

  webSocketClose(ws, code) { this.gone(ws); shut(ws, code === 1005 || code === 1006 ? 1000 : code, ''); }
  webSocketError(ws) { this.gone(ws); }

  gone(ws) {
    const { id } = ws.deserializeAttachment() || {}, pc = this.pc(ws);
    if (id) { if (pc) send(pc, JSON.stringify({ close: id })); return; }
    if (!pc) for (const phone of this.ctx.getWebSockets('phone')) shut(phone, OFFLINE, 'The PC is offline');
  }
}

function send(ws, data) { try { ws.send(data); } catch (_) {} }
function shut(ws, code, why) { try { ws.close(code, why); } catch (_) {} }
