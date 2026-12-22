'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mcp = require('../src/core/mcp');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codidor-mcp-')); mcp.init(root); test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const one = t => { const r = mcp.fromText(t); assert.equal(r.length, 1); return r[0]; };

test('an address is enough', () => {
  assert.deepEqual(one(' https://mcp.context7.com/mcp '), { name: 'context7', config: { type: 'http', url: 'https://mcp.context7.com/mcp' } });
  assert.deepEqual(one('https://mcp.linear.app/sse'), { name: 'linear', config: { type: 'sse', url: 'https://mcp.linear.app/sse' } });
  assert.equal(one('http://localhost:3000/mcp').name, 'localhost');
});
test('a start command is enough, and gets a short name', () => {
  assert.deepEqual(one('npx -y @playwright/mcp@latest'), { name: 'playwright', config: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } });
  for (const [t, n] of [['npx -y @modelcontextprotocol/server-github', 'github'], ['npx chrome-devtools-mcp@latest', 'chrome-devtools'], ['uvx mcp-server-fetch', 'fetch'], ['$ npx -y server-memory', 'memory'], ['node "C:\\My Files\\weather-server.js"', 'weather'], ['cmd /c npx -y some-mcp', 'some']]) assert.equal(one(t).name, n, t);
  const c = one('API_KEY=abc npx -y my-mcp --dir "C:\\My Files" --name=\'a b\'').config; assert.deepEqual(c.env, { API_KEY: 'abc' }); assert.deepEqual(c.args, ['-y', 'my-mcp', '--dir', 'C:\\My Files', '--name=a b']);
});
test('"mcp add" commands for the AIs are understood', () => {
  assert.deepEqual(one('claude mcp add airtable -s user -e KEY=1 OTHER=2 -- npx -y airtable-mcp-server'), { name: 'airtable', config: { type: 'stdio', command: 'npx', args: ['-y', 'airtable-mcp-server'], env: { KEY: '1', OTHER: '2' } } });
  assert.deepEqual(one('claude mcp add --transport http github https://api.githubcopilot.com/mcp/ --header "Authorization: Bearer abc"'), { name: 'github', config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer abc' } } });
  assert.deepEqual(one('claude mcp add --transport=sse linear \\\n  https://mcp.linear.app/sse').config, { type: 'sse', url: 'https://mcp.linear.app/sse' });
  assert.deepEqual(one('codex mcp add docs --url https://example.com/mcp').config, { type: 'http', url: 'https://example.com/mcp' });
  assert.deepEqual(one('claude mcp add playwright npx @playwright/mcp@latest --headless').config.args, ['@playwright/mcp@latest', '--headless']);
  assert.deepEqual(one('claude mcp add-json weather \'{"command":"node","args":["w.js"]}\''), { name: 'weather', config: { type: 'stdio', command: 'node', args: ['w.js'] } });
});
test('code blocks are understood, also without the outer brackets', () => {
  assert.equal(one('```json\n{"mcpServers":{"github":{"command":"npx","args":["-y","x"],}}}\n```').name, 'github'); assert.equal(one('"github": {"url":"https://a.com/mcp"}').config.url, 'https://a.com/mcp');
  assert.equal(mcp.fromText('{"mcpServers":{"a":{"command":"x"},"b":{"url":"https://b.com"}}}').length, 2);
});
test('anything else gets a clear answer and is never turned into a program', () => {
  for (const t of ['', 'I want to use GitHub', 'github', 'rm -rf x', '{"a":', 'claude mcp add', 'claude mcp add name']) assert.throws(() => mcp.fromText(t), /[.]$/, t);
});
test('the ready connectors can be saved, and need at most one thing', () => {
  const names = new Set();
  for (const c of mcp.READY) {
    names.add(c.name); assert.ok(c.title && c.text.length < 45); if (c.needs) { assert.ok(c.needs.label && c.needs.help); if (c.needs.kind === 'header') assert.match(c.needs.link, /^https:/); }
    mcp.upsert({ scope: 'global', name: c.name, config: c.config });
  }
  assert.equal(names.size, mcp.READY.length); assert.equal(mcp.list(null).length, names.size);
});
test('changing a connector keeps who may use it and its start folder', () => {
  mcp.upsert({ scope: 'global', name: 'mine', config: { command: 'node', args: ['a.js'], cwd: 'C:/x' } }); mcp.setMeta('global:mine', { ais: { codex: false } });
  const s = mcp.list(null).find(x => x.name === 'mine'); mcp.upsert({ scope: 'global', name: 'renamed', oldName: 'mine', meta: { autoAllow: false }, config: { type: 'stdio', command: 'node', args: ['b.js'], env: {}, cwd: s.cwd } });
  const n = mcp.list(null).find(x => x.name === 'renamed'); assert.deepEqual([n.ais, n.autoAllow, n.cwd, n.args], [{ claude: true, codex: false, agy: true }, false, 'C:/x', ['b.js']]); assert.ok(!mcp.list(null).some(x => x.name === 'mine'));
});
