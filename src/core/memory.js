'use strict';
// Project memory: short notes that every AI gets in a new chat, plus the earlier chats as text files it can search.
// No AI runs for this. Codidor saves the chats itself, and the AI that is answering anyway adds a line when the user
// decides something. Why it is this small: see research/memory-study/README.md.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const copies = require('./copies');

const NOTE_CHARS = 500, INDEX_CHARS = 2000, MAX_NOTES = 200, MAX_CHATS = 200;
let ROOT = null;
function init(dataDir) { ROOT = path.join(dataDir, 'memory'); }

const norm = f => path.resolve(String(copies.rootOf(f))).replace(/[\\/]+$/, '').toLowerCase();
const dirFor = folder => path.join(ROOT, crypto.createHash('sha1').update(norm(folder)).digest('hex').slice(0, 16));
const chatsDir = folder => path.join(dirFor(folder), 'chats');
const notesFile = folder => path.join(dirFor(folder), 'notes.json');

/** Passwords and keys must not end up in the notes or in the searchable chats. */
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_](?:[A-Za-z0-9]+[-_])*[A-Za-z0-9_-]{16,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bgithub_pat_\w{20,}/g, /\bglpat-[\w-]{16,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g, /\bAIza[\w-]{30,}/g, /\bxox[abprs]-[\w-]{10,}/g, /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g
];
const NAMED = /\b((?:[A-Za-z]+[_-])*(?:password|passwort|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)\b["']?\s*(?:[:=]|\bis\b|\bist\b)\s*["'`]?)(?=[^\s"'`]*\d)([^\s"'`,;]{8,})/gi;
const redact = s => SECRETS.reduce((t, re) => t.replace(re, '[hidden]'), String(s || '')).replace(/\b(Bearer\s+)[\w.~+/-]{16,}/g, '$1[hidden]').replace(NAMED, '$1[hidden]').replace(/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1[hidden]@');

const blank = () => ({ next: 1, off: false, notes: [], removed: [] });
function read(folder) {
  try { const d = JSON.parse(fs.readFileSync(notesFile(folder), 'utf8')); return { ...blank(), ...d, notes: Array.isArray(d.notes) ? d.notes : [], removed: Array.isArray(d.removed) ? d.removed : [] }; }
  catch (_) { return blank(); }
}
function write(folder, d) {
  const f = notesFile(folder); fs.mkdirSync(path.dirname(f), { recursive: true });
  d.removed = d.removed.slice(-20); if (d.notes.length > MAX_NOTES) d.notes = d.notes.slice(-MAX_NOTES);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(d, null, 2), 'utf8'); fs.renameSync(`${f}.tmp`, f);
}
const enabled = (cfg, folder) => !!(ROOT && folder && cfg.memory !== false && !read(folder).off);
const clean = t => redact(t).replace(/\s+/g, ' ').trim().slice(0, NOTE_CHARS);

// ---------- what the AIs get ----------
/** Always the same text, so an AI can continue its own session and the providers can reuse their cache. */
const HOW = `## Project memory
New chats in this project don't know this one. When the user decides or changes something that later work needs and the project files don't show (a rule, limit, name, format, plan for later, failed approach), end your reply with one short line per fact, with the exact values:
[remember] Invoices: due after 21 days, number starts with "INV-".
To correct note 3, write [remember 3] and the new text. Codidor keeps these lines outside the project and hides them, so they are fine even if nothing may be written into the project. Don't mention them. None for finished work or code.`;
/** One line at the very end of each request. Smaller models forget the instruction above by then. */
const REMIND = 'If the user just decided something for later work, end with [remember] lines (see "Project memory").';

/** The notes for an AI that starts fresh. Never part of HOW: notes change, and a changed start would make a saved session useless. */
function index(folder, { canRead } = {}) {
  const { notes } = read(folder), lines = []; let used = 0, left = 0;
  for (const n of [...notes].reverse()) { const l = `${n.n}. ${n.text}`; if (left || used + l.length > INDEX_CHARS) { left++; continue; } used += l.length + 1; lines.unshift(l); }
  const chats = canRead ? chatFiles(folder).length : 0;
  if (!lines.length && !chats) return '';
  return ['## Notes from earlier work in this project',
    lines.length && `If two disagree, the later one counts. The user's words in this chat count more.\n${lines.join('\n')}`,
    left && canRead && `${left} older notes are in ${notesFile(folder)}`,
    chats && `Earlier chats are saved as text files in ${chatsDir(folder)}\nOnly if the user means something earlier that is neither here nor in the project, search them for a word.`].filter(Boolean).join('\n');
}
/** For an AI that continues its own session: only the notes that other chats or the user changed in the meantime. */
function news(folder, since, sid) {
  const d = read(folder), add = d.notes.filter(n => n.at > since && n.sid !== sid), gone = d.removed.filter(n => n.at > since && n.sid !== sid);
  if (!add.length && !gone.length) return '';
  return ['The project notes changed since your last reply:', ...add.slice(-20).map(n => `${n.n}. ${n.text}`), ...gone.map(n => `No longer valid: ${n.text}`)].join('\n').slice(0, INDEX_CHARS + 400);
}

// ---------- what the AIs add ----------
const LINE = /^\s*(?:[-*]\s+)?[*_`]*\[remember(?:\s+#?(\d+))?\][*_`]*:?\s*(.*)$/i;
/** Take the [remember] lines out of an answer. Lines inside code blocks are part of the answer. */
function split(text) {
  const keep = [], found = []; let fence = false;
  for (const line of String(text || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(LINE);
    if (!m) { keep.push(line); continue; }
    const t = clean(m[2].replace(/[`*_]+$/, '')); if (t) found.push({ n: m[1] ? Number(m[1]) : null, text: t });
  }
  return found.length ? { text: keep.join('\n').replace(/\n{3,}/g, '\n\n').trim(), found } : { text: String(text || ''), found };
}
/**
 * The AI wrote nothing down although the user clearly decided something: keep the user's own words.
 * Only clear signs count. A question or a "never works" is not a decision.
 */
const DECIDED = /\b(?:(?:we|i)(?:['’]ve| have)? (?:all )?(?:decided|agreed)|from now on|keep (?:this |that |it )?in mind|remember (?:this|that)|wir haben (?:uns )?(?:\S+ ){0,4}(?:entschieden|beschlossen|geeinigt)|(?:haben|hatten) wir (?:\S+ ){0,4}(?:entschieden|beschlossen|vereinbart)|ab (?:jetzt|sofort)|merk(?:e|t)? (?:dir|euch))\b/i;
function ownWords(text) {
  return String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '').split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim())
    .filter(p => p.length >= 20 && p.length <= 1500 && !p.endsWith('?') && DECIDED.test(p)).slice(0, 3).map(p => ({ n: null, text: `The user said: ${p}` }));
}
const words = t => new Set(t.toLowerCase().match(/[\p{L}\p{N}_%-]+/gu) || []);
/** The same sentence with another value. Only trusted for long notes from the same chat: "button A is red" and "button B is red" are two facts. */
const alike = (a, b) => { const x = words(a), y = words(b), both = [...x].filter(w => y.has(w)).length; return both / (x.size + y.size - both || 1); };
const restated = (a, b) => Math.min(words(a).size, words(b).size) >= 10 && alike(a, b) >= 0.75;
/** Save them. Returns the texts that are new. */
function add(folder, found, { sid = null, msg = null, by = '' } = {}) {
  if (!found.length) return [];
  const d = read(folder), out = [], at = Date.now();
  for (const f of found.slice(0, 12)) {
    const text = clean(f.text); if (!text) continue;
    // In the study an AI guessed a number it had never seen and wiped out another rule. So the number only counts if the notes are about the same thing.
    const old = (f.n && d.notes.find(n => n.n === f.n && alike(n.text, text) >= 0.25)) || sid && msg && d.notes.find(n => n.sid === sid && n.msg && n.msg !== msg && restated(n.text, text));
    if (d.notes.some(n => n.text.toLowerCase() === text.toLowerCase())) continue;
    if (old) { old.prev = { text: old.text, sid: old.sid, msg: old.msg, by: old.by }; Object.assign(old, { text, sid, msg, by, at }); d.notes.push(d.notes.splice(d.notes.indexOf(old), 1)[0]); } // the newest is last: later counts more
    else d.notes.push({ n: d.next++, text, sid, msg, by, at });
    out.push(text);
  }
  if (out.length) write(folder, d);
  return out;
}
/** The user replaced an answer: what it wrote down goes too. */
function dropMessage(folder, msg) {
  const d = read(folder), hit = d.notes.filter(n => n.msg === msg); if (!msg || !hit.length) return;
  for (const n of hit) { if (n.prev) { Object.assign(n, n.prev, { at: Date.now() }); delete n.prev; } else { d.notes.splice(d.notes.indexOf(n), 1); d.removed.push({ text: n.text, at: Date.now(), sid: n.sid }); } }
  write(folder, d);
}

// ---------- earlier chats as searchable text ----------
const chatFiles = folder => { try { return fs.readdirSync(chatsDir(folder)).filter(f => f.endsWith('.md')); } catch (_) { return []; } };
const middle = (s, n) => { s = String(s || ''); return s.length <= n ? s : `${s.slice(0, Math.ceil(n * 0.7))}\n[…]\n${s.slice(-Math.floor(n * 0.3))}`; };
/** Pasted code is in the project or was never part of it. Without it, a search finds what was said. */
const said = (s, n) => middle(String(s || '').replace(/```[\s\S]*?(?:```|$)/g, b => b.length > 400 ? `${b.slice(0, 150)}\n[… code left out]\n` : b), n);
function chatText(session) {
  const out = [`# ${session.title}`, ''];
  for (const m of session.messages || []) {
    if (m.error || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const day = m.at ? new Date(m.at).toISOString().slice(0, 10) : '';
    if (m.role === 'user') { out.push(`## User, ${day}`, m.note || '', said(m.command || m.content, 6000), ''); continue; }
    const steps = m.activity || [], uniq = re => [...new Set(steps.filter(a => re.test(a.tool)).map(a => a.detail))];
    const files = uniq(/^(Edit|MultiEdit|Write|Delete)$/), ran = uniq(/^Run$/).slice(-6);
    out.push(`## ${m.providerName || 'AI'}, ${day}${m.stopped ? ' (stopped)' : ''}`, said(m.content, 1500), files.length ? `Changed files: ${files.slice(0, 40).join(', ')}` : '', ran.length ? `Commands: ${ran.join(' | ')}` : '', ...(m.remembered || []).map(t => `Noted: ${t}`), '');
  }
  return redact(out.filter((l, i) => l || out[i - 1]).join('\n'));
}
const slug = t => String(t || 'chat').normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'chat';
function forgetChat(folder, id) { if (!ROOT || !folder) return; for (const f of chatFiles(folder)) if (f.endsWith(`-${id}.md`)) fs.rmSync(path.join(chatsDir(folder), f), { force: true }); }
function saveChat(session) {
  if (!session.folder || !(session.messages || []).some(m => m.role === 'assistant' && !m.error)) return;
  const dir = chatsDir(session.folder); fs.mkdirSync(dir, { recursive: true });
  const name = `${new Date(session.createdAt || Date.now()).toISOString().slice(0, 10)}-${slug(session.title)}-${session.id}.md`;
  forgetChat(session.folder, session.id);
  fs.writeFileSync(path.join(dir, name), chatText(session), 'utf8');
}
/** Chats from before the memory existed. Done once per project. */
function backfill(folder, store) {
  const dir = chatsDir(folder); if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const s of store.listSessions(folder).slice(0, MAX_CHATS)) { try { const full = store.getSession(s.id); if (full) saveChat(full); } catch (_) { /* one broken chat must not stop the others */ } }
}

// ---------- for the window ----------
function get(folder) { const d = read(folder); return { off: d.off, notes: d.notes.map(({ n, text, by, at }) => ({ n, text, by, at })), chats: chatFiles(folder).length }; }
function edit(folder, { n, text, remove, off, clear }) {
  if (!folder) throw new Error('Open a project folder first.');
  const d = read(folder), at = Date.now(), gone = list => d.removed.push(...list.map(x => ({ text: x.text, at, sid: null })));
  if (typeof off === 'boolean') d.off = off;
  else if (clear) { gone(d.notes); d.notes = []; }
  else if (remove) { gone(d.notes.filter(x => x.n === n)); d.notes = d.notes.filter(x => x.n !== n); }
  else {
    const t = clean(text); if (!t) throw new Error('Write something first.');
    const old = d.notes.find(x => x.n === n);
    if (old) { Object.assign(old, { text: t, sid: null, msg: null, by: 'You', at }); delete old.prev; } else d.notes.push({ n: d.next++, text: t, sid: null, msg: null, by: 'You', at });
  }
  write(folder, d); return get(folder);
}
/** The project moved to another folder. */
function move(from, to) {
  if (!ROOT || !from || !to || norm(from) === norm(to)) return;
  const a = dirFor(from), b = dirFor(to); if (fs.existsSync(a) && !fs.existsSync(b)) fs.renameSync(a, b);
}

module.exports = { init, enabled, HOW, REMIND, ownWords, index, news, split, add, dropMessage, saveChat, forgetChat, backfill, get, edit, move, dirFor, chatsDir, redact, chatText };
