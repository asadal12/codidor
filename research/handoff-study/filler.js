'use strict';
// The other conversation in a "long" chat: questions about unrelated code, placed after message 2 and before the handoff.
// The code is real (parts of Codidor from the studied commit). The answers are made by this script, not by an AI:
// that costs no requests and gives every AI exactly the same text.
const fs = require('node:fs');
const path = require('node:path');

const FILES = ['accounts.js', 'attachments.js', 'connect.js', 'mcp.js', 'models.js', 'platform.js', 'plugins.js', 'search.js', 'store.js', 'usage.js'];
// Leave out code that contains prompts: an AI could take them for instructions.
const PROMPT_LIKE = /\byou are\b|\byour (task|role|instructions)\b|\bdo not\b|\binstructions\b|\bfollow\b|\bSKILL\.md\b/i;
const ASK = [
  'Different topic, from another project of mine. What does this part do?',
  'Not about our project: can you explain this code to me?',
  'Quick side question. I found this in another code base, what is it for?',
  'Something else in between. Is there anything unusual in this part?'
];

function pieces(root, size) {
  const out = [];
  for (const name of FILES) {
    const file = path.join(root, name); if (!fs.existsSync(file)) continue;
    let part = [], len = 0;
    const flush = () => { const text = part.join('\n').trim(); if (text.length > 400) out.push({ name, text }); part = []; len = 0; };
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) { if (len + line.length > size && len) flush(); part.push(line); len += line.length + 1; }
    flush();
  }
  return out;
}

function answer({ name, text }) {
  const names = [...new Set([...text.matchAll(/(?:function|const|let)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]))].slice(0, 8);
  const uses = [['fs.', 'reads or writes files'], ['spawn', 'starts another program'], ['fetch(', 'talks to a server'], ['JSON.parse', 'reads JSON'], ['match(', 'looks for patterns in text'], ['setTimeout', 'waits or stops after some time']].filter(([k]) => text.includes(k)).map(([, v]) => v);
  return [`This is a part of \`${name}\`, ${text.split('\n').length} lines long.`,
    names.length ? `The main names in it are ${names.map(n => `\`${n}\``).join(', ')}.` : 'It continues code that starts further up.',
    uses.length ? `It ${uses.join(', ')}.` : 'I see nothing unusual in it.',
    'It has nothing to do with the project we are working on, so I did not change any files.'].join(' ');
}

/** Messages with about `chars` characters in total. Never contains one of the task's decisions. */
function buildFiller({ root, chars, avoid = [], size = 2400 }) {
  const usable = pieces(root, size).filter(p => !PROMPT_LIKE.test(p.text) && !avoid.some(a => p.text.toLowerCase().includes(a.toLowerCase())));
  const out = []; let total = 0;
  for (let i = 0; i < usable.length && total < chars; i++) {
    const ask = `${ASK[i % ASK.length]}\n\n\`\`\`js\n${usable[i].text}\n\`\`\``, reply = answer(usable[i]);
    out.push({ role: 'user', content: ask }, { role: 'assistant', content: reply }); total += ask.length + reply.length;
  }
  if (total < chars) throw new Error(`Only ${total} characters of other conversation are available, ${chars} were asked for.`);
  return out;
}

module.exports = { buildFiller };
