'use strict';
// New versions of Codidor from its GitHub releases. Downloads in the background, checks the file against the checksum
// GitHub publishes, and installs only when the user clicks. On Mac and Linux it opens the download instead.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = 'asadal12/codidor', API = `https://api.github.com/repos/${REPO}/releases/latest`, FILES = `https://github.com/${REPO}/releases/`;
const DAY = 24 * 3600 * 1000;

const parts = v => String(v || '').replace(/^v/, '').split('.').map(Number);
const newer = (a, b) => { const x = parts(a), y = parts(b); if (x.length < 3 || x.some(Number.isNaN)) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
/** The file for this computer. */
function assetFor(release, platform, arch) {
  const v = String(release.tag_name || '').replace(/^v/, ''), name = platform === 'win32' ? `Codidor-Setup-${v}.exe` : platform === 'darwin' ? `Codidor-${v}-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.dmg` : `Codidor-${v}-linux-x86_64.AppImage`;
  const a = (release.assets || []).find(x => x.name === name && x.state !== 'starter'); if (!a || !String(a.browser_download_url).startsWith(`${FILES}download/`)) return null;
  const sha = String(a.digest || '').match(/^sha256:([a-f0-9]{64})$/i);
  return { name, url: a.browser_download_url, size: a.size, sha256: sha ? sha[1].toLowerCase() : '' };
}

function create({ version, dir, platform = process.platform, arch = process.arch, enabled = true, auto = () => true, onState = () => {}, fetch: get = fetch, run = spawn }) {
  let state = { state: 'none', current: version }, busy = null, timer = null;
  const set = s => { state = { current: version, ...s }; onState(state); return state; };
  const canInstall = platform === 'win32';

  async function download(a, v, page) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, a.name), part = `${file}.part`;
    for (const f of fs.readdirSync(dir)) if (f !== a.name) fs.rmSync(path.join(dir, f), { force: true });
    const good = async () => { if (!fs.existsSync(file)) return false; const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(file)) h.update(c); return h.digest('hex') === a.sha256; };
    if (!(await good())) {
      const r = await get(a.url, { headers: { 'User-Agent': 'Codidor' } }); if (!r.ok || !r.body) throw new Error(`The download failed (${r.status}).`);
      const h = crypto.createHash('sha256'), out = fs.createWriteStream(part); let got = 0, shown = 0;
      try {
        for await (const c of r.body) {
          got += c.length; h.update(c); if (got > a.size) throw new Error('The download has the wrong size.');
          if (!out.write(c)) await new Promise((ok, no) => { out.once('drain', ok); out.once('error', no); });
          const pc = Math.floor(got / a.size * 100); if (pc >= shown + 5) { shown = pc; set({ state: 'downloading', version: v, page, percent: pc }); }
        }
        await new Promise((ok, no) => { out.once('error', no); out.end(ok); });
      } catch (e) { out.destroy(); fs.rmSync(part, { force: true }); throw e; }
      if (got !== a.size || h.digest('hex') !== a.sha256) { fs.rmSync(part, { force: true }); throw new Error('The download was damaged and has been deleted.'); }
      fs.renameSync(part, file);
    }
    return set({ state: 'ready', version: v, page, file });
  }
  /** by hand: the user clicked, so tell about problems too and download even if that is switched off. */
  function check(byHand = false) {
    if (!enabled) return Promise.resolve(state);
    if (busy) return busy;
    if (state.state === 'ready' && !byHand) return Promise.resolve(state);
    busy = (async () => {
      try {
        if (byHand) set({ state: 'checking' });
        const r = await get(API, { headers: { 'User-Agent': 'Codidor', Accept: 'application/vnd.github+json' } }); if (!r.ok) throw new Error(`GitHub didn't answer (${r.status}).`);
        const rel = await r.json(), v = String(rel.tag_name || '').replace(/^v/, ''), page = String(rel.html_url || '').startsWith(FILES) ? rel.html_url : `${FILES}latest`;
        if (rel.draft || rel.prerelease || !newer(v, version)) { fs.rmSync(dir, { recursive: true, force: true }); return set({ state: 'latest' }); }
        const a = assetFor(rel, platform, arch); if (!a) return set({ state: 'latest' }); // the files are still being built
        if (!canInstall || !a.sha256) return set({ state: 'available', version: v, page, url: a.url });
        if (!byHand && !auto()) return set({ state: 'available', version: v, page });
        set({ state: 'downloading', version: v, page, percent: 0 });
        return await download(a, v, page);
      } catch (e) { return set(byHand ? { state: 'error', error: e.cause ? 'No connection to GitHub.' : e.message } : { state: 'none' }); }
    })().finally(() => { busy = null; });
    return busy;
  }
  /** Starts the setup without its windows. It closes Codidor, replaces it and opens it again. Chats and settings stay. */
  function install() {
    if (state.state !== 'ready' || !canInstall || !fs.existsSync(state.file)) throw new Error('The update isn\'t ready yet.');
    const child = run(state.file, ['/S', '/RESTART'], { detached: true, stdio: 'ignore' }); child.on('error', e => set({ ...state, state: 'error', error: e.message })); child.unref(); return true;
  }
  function start() { if (!enabled) return; setTimeout(() => check(), 20000).unref(); timer = setInterval(() => check(), DAY); timer.unref(); }
  return { check, install, start, get: () => state, stop: () => clearInterval(timer) };
}
module.exports = { create, newer, assetFor };
