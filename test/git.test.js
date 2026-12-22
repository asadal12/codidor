'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../src/core/git');
const copies = require('../src/core/copies');

const roots = [];
const temp = name => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `codidor-${name}-`))); roots.push(d); return d; };
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (dir, f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
function project(name = 'shop') {
  const dir = temp(name); sh(dir, 'init', '-b', 'main'); sh(dir, 'config', 'user.name', 'Test'); sh(dir, 'config', 'user.email', 'test@example.com'); sh(dir, 'config', 'commit.gpgsign', 'false');
  put(dir, '.gitignore', 'node_modules/\n.env\n'); put(dir, 'cart.js', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n'); put(dir, 'old.js', 'old\n'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-m', 'Start'); return dir;
}
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true, maxRetries: 5 }); });

test('status lists changes and warns about secrets', async () => {
  const dir = project(); put(dir, 'cart.js', 'changed\n'); put(dir, 'ünï code.js', 'x\n'); put(dir, 'server.pem', 'x'); put(dir, 'conf.js', 'const k = "ghp_' + 'a1B2'.repeat(9) + '";\n'); fs.unlinkSync(path.join(dir, 'old.js'));
  const s = await git.files(dir), of = p => s.files.find(f => f.path === p);
  assert.equal(s.branch, 'main'); assert.equal(of('cart.js').kind, 'modified'); assert.equal(of('ünï code.js').kind, 'added'); assert.equal(of('old.js').kind, 'deleted');
  assert.equal(of('server.pem').warn, 'secret'); assert.equal(of('conf.js').warn, 'secret'); assert.equal(of('cart.js').warn, undefined);
});
test('a commit holds only the chosen files and leaves other prepared files alone', async () => {
  const dir = project(); put(dir, 'cart.js', 'changed\n'); put(dir, 'new.js', 'new\n'); put(dir, 'other.js', 'other\n'); sh(dir, 'add', 'other.js'); fs.unlinkSync(path.join(dir, 'old.js'));
  const r = await git.save(dir, { message: 'Change the cart', paths: ['cart.js', 'new.js', 'old.js'] });
  assert.deepEqual(r.done, ['commit']); assert.equal(r.count, 3);
  assert.deepEqual(sh(dir, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['cart.js', 'new.js', 'old.js']);
  assert.match(sh(dir, 'status', '--porcelain'), /^A {2}other\.js/m);
});
test('sending, a pull request branch, and newer changes on the server', async () => {
  const dir = project(), server = temp('server'); sh(server, 'init', '--bare', '-b', 'main'); sh(dir, 'remote', 'add', 'origin', server); sh(dir, 'push', '-u', 'origin', 'main');
  put(dir, 'cart.js', 'pr\n'); const r = await git.save(dir, { message: 'Add Größe & colour!', paths: ['cart.js'], to: 'pr' });
  assert.deepEqual(r.done, ['branch', 'commit', 'push']); assert.equal(r.status.branch, 'add-gro-e-colour'); assert.match(sh(server, 'branch'), /add-gro-e-colour/);
  assert.equal(sh(dir, 'rev-parse', 'main').trim(), sh(server, 'rev-parse', 'main').trim());
  await git.home(dir); assert.equal(sh(dir, 'branch', '--show-current').trim(), 'main');
  const other = temp('other'); sh(other, 'clone', server, '.'); sh(other, 'config', 'user.name', 'O'); sh(other, 'config', 'user.email', 'o@example.com'); put(other, 'theirs.js', 't\n'); sh(other, 'add', '-A'); sh(other, 'commit', '-m', 'Theirs'); sh(other, 'push');
  put(dir, 'mine.js', 'm\n');
  await assert.rejects(git.save(dir, { message: 'Mine', paths: ['mine.js'], to: 'server' }), e => e.kind === 'behind' && e.done.includes('commit'));
  await git.pull(dir); assert.ok(fs.existsSync(path.join(dir, 'theirs.js'))); assert.equal((await git.push(dir)).ahead, 0);
  put(other, 'cart.js', 'their line\n'); sh(other, 'pull'); sh(other, 'commit', '-am', 'Theirs 2'); sh(other, 'push'); put(dir, 'cart.js', 'my line\n'); await git.commit(dir, { message: 'Mine 2', paths: ['cart.js'] });
  await assert.rejects(git.pull(dir), e => e.kind === 'conflict'); assert.equal(read(dir, 'cart.js'), 'my line\n'); assert.equal((await git.status(dir)).merging, false);
});
test('addresses and pull request pages', () => {
  assert.equal(git.webUrl('git@github.com:me/shop.git'), 'https://github.com/me/shop'); assert.equal(git.webUrl('https://user:pw@github.com/me/shop.git'), 'https://github.com/me/shop'); assert.equal(git.webUrl('ssh://git@gitlab.example.com:22/a/b/c.git'), 'https://gitlab.example.com/a/b/c'); assert.equal(git.webUrl('C:\\x\\y'), '');
  assert.equal(git.requestUrl({ web: 'https://github.com/me/shop', host: 'GitHub', branch: 'a/b', main: 'main' }, 'Fix & go'), 'https://github.com/me/shop/compare/main...a/b?expand=1&title=Fix%20%26%20go');
});

test('a copy starts with unfinished work and gives back only its own changes', async () => {
  const dir = project(), data = temp('data'); copies.init(data); put(dir, 'cart.js', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n'); put(dir, 'draft.js', 'draft\n'); put(dir, '.env', 'KEY=1\n'); put(dir, 'node_modules/x/i.js', 'x');
  const before = sh(dir, 'status', '--porcelain'), c = await copies.create('abc123def', dir);
  assert.equal(sh(dir, 'status', '--porcelain'), before); assert.equal(sh(dir, 'branch').trim(), '* main');
  assert.match(read(c.folder, 'cart.js'), /^ONE/); assert.equal(read(c.folder, 'draft.js'), 'draft\n'); assert.equal(read(c.folder, '.env'), 'KEY=1\n'); assert.ok(!fs.existsSync(path.join(c.folder, 'node_modules')));
  assert.equal(copies.rootOf(c.folder), dir); assert.equal(copies.rootOf(dir), dir);
  put(c.folder, 'cart.js', 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n'); put(c.folder, 'sub/new.js', 'new\n'); fs.unlinkSync(path.join(c.folder, 'old.js'));
  put(dir, 'cart.js', 'ONE\nTWO\nthree\nfour\nfive\nsix\nseven\n'); put(dir, 'mine.js', 'mine\n'); // the user goes on working
  assert.deepEqual((await copies.state(c.task)).files.map(f => `${f.kind} ${f.path}`), ['modified cart.js', 'deleted old.js', 'added sub/new.js']);
  const r = await copies.add(c.task); assert.deepEqual(r.conflicts, []); assert.equal(r.count, 3);
  assert.equal(read(dir, 'cart.js'), 'ONE\nTWO\nthree\nfour\nfive\nsix\nSEVEN\n'); assert.equal(read(dir, 'sub/new.js'), 'new\n'); assert.ok(!fs.existsSync(path.join(dir, 'old.js'))); assert.equal(read(dir, 'mine.js'), 'mine\n');
  assert.equal(await copies.remove('abc123def'), true); assert.ok(!fs.existsSync(c.folder)); assert.equal(sh(dir, 'worktree', 'list').trim().split('\n').length, 1); assert.equal(sh(dir, 'for-each-ref', 'refs/codidor').trim(), '');
});
test('conflicts change nothing until they are solved in the copy', async () => {
  const dir = project(); copies.init(temp('data')); const c = await copies.create('conf12345', dir);
  put(c.folder, 'cart.js', 'one\ntask\nthree\nfour\nfive\nsix\nseven\n'); put(c.folder, 'extra.js', 'x\n'); put(dir, 'cart.js', 'one\nuser\nthree\nfour\nfive\nsix\nseven\n');
  assert.deepEqual((await copies.add(c.task)).conflicts, ['cart.js']); assert.ok(!fs.existsSync(path.join(dir, 'extra.js'))); assert.match(read(dir, 'cart.js'), /user/);
  const s = await copies.sync(c.task); assert.deepEqual(s.conflicts, ['cart.js']); assert.match(read(c.folder, 'cart.js'), /<<<<<<< task\ntask\n=======\nuser\n>>>>>>> project/); c.task.base = s.base;
  put(c.folder, 'cart.js', 'one\nuser and task\nthree\nfour\nfive\nsix\nseven\n'); const r = await copies.add(c.task);
  assert.deepEqual(r.conflicts, []); assert.match(read(dir, 'cart.js'), /user and task/); assert.equal(read(dir, 'extra.js'), 'x\n'); await copies.remove('conf12345');
});
test('a folder without commits is explained instead of failing', async () => {
  const dir = temp('plain'); copies.init(temp('data')); await assert.rejects(copies.create('plain12345', dir), e => e.kind === 'norepo');
  put(dir, 'a.js', 'a\n'); const s = await git.init(dir); assert.equal(s.repo, true); assert.equal(s.commit, false); assert.ok(fs.existsSync(path.join(dir, '.gitignore')));
  await assert.rejects(copies.create('plain12345', dir), e => e.kind === 'nocommit');
});
