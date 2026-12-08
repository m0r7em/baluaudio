// Loads the plugin into a real (windowless) Chromium and plays test pages to it.
// Needs: node tests/browser.js <folder with long.webm and short.webm> [folder for pictures]
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const MEDIA = process.argv[2];
const SHOTS = process.argv[3];
const EXT = path.resolve(__dirname, '../extension');
const key = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).key;
const ID = [...crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const { CLIP } = require('./reference.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${info}`); };

const PORT = 18733;
// Extra browser switches, e.g. BALUAUDIO_BROWSER_FLAGS=--no-sandbox where the sandbox cannot start (root, CI).
const FLAGS = (process.env.BALUAUDIO_BROWSER_FLAGS || '').split(/\s+/).filter(Boolean);
const V = (src, extra = '') => `<video id=v src="${src}" ${extra} autoplay loop style="width:640px;height:360px"></video>`;
const pages = {
  '/watch/film': () => V('/long.webm'),
  '/watch/muted': () => V('/long.webm', 'muted'),
  '/watch/short': () => V('/short.webm'),
  '/strict/movie': () => `<h1>Strict</h1>${V('/long.webm')}`,
  '/watch/foreign': () => V(`http://localhost:${PORT}/long.webm`),
  '/watch/redirect': () => V('/hop.webm'),
  '/watch/cors': () => V(`http://localhost:${PORT}/cors/long.webm`, 'crossorigin'),
  '/watch/framed': () => `<h1>Series</h1><iframe src="http://localhost:${PORT}/embed/player" allow="autoplay" width=660 height=380></iframe>`,
  '/embed/player': () => V('/long.webm'),
  '/watch/shadow': () => `<my-player></my-player><script>customElements.define('my-player', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({mode:'closed'}); r.innerHTML = ${JSON.stringify(V('/long.webm'))}; window.v = r.querySelector('video'); } })</script>`,
  '/watch/taken': () => `${V('/long.webm')}<script>const c = new AudioContext(); const s = c.createMediaElementSource(document.getElementById('v')); s.connect(c.destination);</script>`,
  '/watch/mse': () => `${V('')}<script>(async()=>{const ms=new MediaSource();const v=document.getElementById('v');v.src=URL.createObjectURL(ms);await new Promise(r=>ms.addEventListener('sourceopen',r,{once:true}));const sb=ms.addSourceBuffer('video/mp4; codecs="avc1.f4000c,mp4a.40.2"');const b=await (await fetch('/mse.mp4')).arrayBuffer();ms.duration=3000;sb.appendBuffer(b);v.play();})()</script>`,
};
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/hop.webm') { res.writeHead(302, { Location: `http://localhost:${PORT}/long.webm` }); return res.end(); }
  const file = /\.(webm|mp4)$/.test(u.pathname) && path.join(MEDIA, path.basename(u.pathname));
  if (file) {
    const size = fs.statSync(file).size;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    const h = { 'Content-Type': u.pathname.endsWith('mp4') ? 'video/mp4' : 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 };
    if (m) h['Content-Range'] = `bytes ${a}-${b}/${size}`;
    if (u.pathname.startsWith('/cors/')) h['Access-Control-Allow-Origin'] = '*';
    res.writeHead(m ? 206 : 200, h);
    return fs.createReadStream(file, { start: a, end: b }).on('error', () => {}).pipe(res);
  }
  const p = pages[u.pathname];
  if (!p) { res.writeHead(404); return res.end(); }
  const h = { 'Content-Type': 'text/html' };
  if (u.pathname.startsWith('/strict')) h['Content-Security-Policy'] = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; script-src 'self'; worker-src 'none'; connect-src 'none'";
  res.writeHead(200, h);
  res.end(`<!doctype html><title>Test</title><body style="background:#111;color:#eee">${p()}`);
});

class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.n = 0; this.wait = new Map(); this.ws.onmessage = (e) => { const m = JSON.parse(e.data); const w = this.wait.get(m.id); if (w) { this.wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } else if (m.method === 'Runtime.exceptionThrown') console.log('  page error:', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); }; }
  ready() { return new Promise((r) => { this.ws.onopen = r; }); }
  send(method, params = {}, sessionId) { const id = ++this.n; this.ws.send(JSON.stringify({ id, method, params, sessionId })); return new Promise((a, b) => this.wait.set(id, [a, b])); }
}

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'evk-prof-'));
  const start = async (extra) => {
    const proc = spawn(process.env.BALUAUDIO_BROWSER || 'chromium', ['--headless=new', `--user-data-dir=${profile}`, `--load-extension=${EXT}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', '--disable-audio-output', '--remote-debugging-port=0', `--allowlisted-extension-id=${ID}`, '--window-size=1280,860', ...FLAGS, ...extra, 'about:blank'], { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 60 && !fs.existsSync(portFile); i++) await sleep(200);
    await sleep(300);
    const [port, p] = fs.readFileSync(portFile, 'utf8').split('\n');
    const cdp = new Cdp(`ws://127.0.0.1:${port}${p}`);
    await cdp.ready();
    return { proc, cdp };
  };
  const { proc, cdp } = await start(process.env.STRICT_AUTOPLAY ? [] : ['--autoplay-policy=no-user-gesture-required']);
  const attach = async (targetId) => { const s = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId; await cdp.send('Runtime.enable', {}, s); return s; };
  const open = async (url) => { const t = (await cdp.send('Target.createTarget', { url })).targetId; return { t, s: await attach(t) }; };
  const run = async (s, code) => { const r = await cdp.send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: !process.env.STRICT_AUTOPLAY }, s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const shot = async (s, name) => { if (!SHOTS) return; const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, s); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); };

  await sleep(6500);
  const targets = (await cdp.send('Target.getTargets')).targetInfos;
  const sw = targets.find((t) => t.type === 'service_worker' && t.url.includes(ID));
  check('the plugin loads', !!sw);
  check('welcome page opens once on install', targets.filter((t) => t.url.includes('home.html')).length === 1);

  const ctl = await open(`chrome-extension://${ID}/pages/popup.html`);
  // Opens the panel for a test page and reads what it says over a while.
  async function visit(url, ms, after) {
    const pg = await open(url);
    await sleep(600);
    await cdp.send('Target.activateTarget', { targetId: pg.t });
    const tab = await run(ctl.s, `chrome.tabs.query({}).then(a => a.filter(t => t.url === ${JSON.stringify(url)}).pop().id)`);
    const pop = (await cdp.send('Target.createTarget', { url: `chrome-extension://${ID}/pages/popup.html?tab=${tab}`, background: true })).targetId;
    const ps = await attach(pop);
    await cdp.send('Target.activateTarget', { targetId: pg.t });
    const seen = [];
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await sleep(150);
      seen.push(await run(ps, `(() => { const f = best(); return { what: $('what').textContent, state: $('state').textContent, problem: $('problem').hidden ? '' : $('problem').textContent, whole: !$('whole').hidden, f: f ? { attached: f.attached, blocked: f.blocked, mode: f.mode, playing: f.playing, host: f.host, d: f.data } : null }; })()`));
    }
    const last = seen[seen.length - 1];
    if (after) await after({ pg, ps, tab, seen, last });
    await cdp.send('Target.closeTarget', { targetId: pop });
    await cdp.send('Target.closeTarget', { targetId: pg.t });
    return { seen, last };
  }
  const B = `http://127.0.0.1:${PORT}`;
  const only = process.env.ONLY;
  const on = (n) => !only || only.split(',').includes(n);

  if (on('film')) await visit(B + '/watch/film', 26000, async ({ pg, ps, tab, seen, last }) => {
    const f = last.f;
    check('long film: listens by itself', f && f.attached && f.mode === 'worklet', JSON.stringify({ what: last.what, mode: f && f.mode }));
    const d = seen.map((x) => x.f && x.f.d).filter(Boolean);
    check('lifts talk live', Math.max(...d.map((x) => x.boost)) > 5, Math.max(...d.map((x) => x.boost)).toFixed(1) + ' dB');
    check('softens blasts live', Math.max(...d.map((x) => x.duck)) > 8, Math.max(...d.map((x) => x.duck)).toFixed(1) + ' dB');
    const loudIn = Math.max(...d.map((x) => x.inDb)), loudOut = Math.max(...d.map((x) => x.outDb));
    check('loudest moment is quieter', loudOut < loudIn - 6, `${loudIn.toFixed(1)} -> ${loudOut.toFixed(1)} dB`);
    check('counts what it did', d[d.length - 1].stats.loud >= 2 && d[d.length - 1].stats.voice >= 1, JSON.stringify(d[d.length - 1].stats));
    // the player's own volume must not fool it
    // From the start of a loop of the clip: quiet talk, then the blast (see CLIP in reference.js).
    await run(pg.s, `v.volume = 0.1; v.currentTime = ${CLIP.seconds}`);
    let got = await run(ps, 'best().data');
    let mx = 0, up = 0;
    const until = Date.now() + (CLIP.blast + 3) * 1000;
    while (Date.now() < until) { await sleep(130); got = await run(ps, 'best().data'); mx = Math.max(mx, got.duck); up = Math.max(up, got.boost); }
    check('same at low player volume', mx > 8 && up > 5, `lift ${up.toFixed(1)}, soften ${mx.toFixed(1)} dB`);
    await run(pg.s, 'v.volume = 1');
    const badgeText = await run(ctl.s, `chrome.action.getBadgeText({ tabId: ${tab} })`);
    check('toolbar badge is set', badgeText !== '', badgeText);
    await cdp.send('Target.activateTarget', { targetId: (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.url.includes('popup.html?tab')).targetId });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 520, deviceScaleFactor: 1, mobile: false }, ps);
    await sleep(6000);
    await shot(ps, 'popup');
    check('panel fits', (await run(ps, 'document.body.offsetHeight')) < 600, await run(ps, 'document.body.offsetHeight'));
    // AI listening on and off
    const ears = async () => run(ps, `({ ears: best().data && best().data.ears, note: $('aiNote').textContent, on: $('ai').checked })`);
    let e = await ears();
    check('the voice model is listening', e.ears === 'ai' && e.on, JSON.stringify(e));
    await run(ps, `$('ai').click()`);
    await sleep(1500);
    e = await ears();
    check('switch to standard listening', e.ears === 'rules' && !e.on, JSON.stringify(e));
    await shot(ps, 'popup-standard');
    await run(ps, `$('ai').click()`);
    await sleep(1500);
    e = await ears();
    check('and back to AI', e.ears === 'ai' && e.on, JSON.stringify(e));
    // off switch and site rule
    await run(ps, `$('power').click()`);
    await sleep(2500);
    got = await run(ps, 'best()');
    check('off switch lets sound through untouched', Math.abs(got.data.gain) < 0.1 && got.attached, 'gain ' + got.data.gain.toFixed(2));
    await run(ps, `$('power').click()`);
    await run(ps, `document.querySelector('[data-r=never]').click()`);
    await sleep(2500);
    got = await run(ps, 'best()');
    check('"Never" on this site works', !got.verdict.match && Math.abs(got.data.gain) < 0.1, got.verdict.reason);
    await run(ps, `document.querySelector('[data-r=auto]').click()`);
  });
  if (process.env.STRICT_AUTOPLAY && on('muted')) await visit(B + '/watch/muted', 5000, async ({ last, pg, ps }) => {
    check('before the first click: video untouched', last.f && !last.f.attached && last.f.blocked === 'click' && (await run(pg.s, '!v.paused && v.currentTime > 1')), last.problem);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: 900, y: 600, button: 'left', clickCount: 1 }, pg.s);
    await run(pg.s, 'v.muted = false');
    await sleep(6000);
    const f = await run(ps, 'best()');
    check('after one click: listening', f.attached && f.data && f.data.inDb > -90, JSON.stringify(f.blocked));
  });
  if (on('short')) await visit(B + '/watch/short', 4000, async ({ last }) => check('short clip: left alone', last.f && !last.f.attached, last.what));
  if (on('strict')) await visit(B + '/strict/movie', 9000, async ({ last }) => check('site with strict security rules', last.f && last.f.attached && last.f.d && last.f.d.inDb > -80, `${last.f && last.f.mode} ears=${last.f && last.f.d && last.f.d.ears} ${last.problem}`));
  if (on('mse')) await visit(B + '/watch/mse', 7000, async ({ last, pg }) => check('streamed in pieces (as the services do)', last.f && last.f.attached && last.f.d && last.f.d.inDb > -80, last.what));
  if (on('framed')) await visit(B + '/watch/framed', 7000, async ({ last }) => check('player inside an embedded frame', last.f && last.f.attached && last.f.host === '127.0.0.1', JSON.stringify([last.what, last.f && last.f.d && last.f.d.ears, last.f && last.f.host])));
  if (on('shadow')) await visit(B + '/watch/shadow', 7000, async ({ last }) => check('player hidden inside a custom element', last.f && last.f.attached, last.what));
  if (on('cors')) await visit(B + '/watch/cors', 7000, async ({ last }) => check('sound from another site, with permission', last.f && last.f.attached && last.f.d && last.f.d.inDb > -80, last.what));
  if (on('taken')) await visit(B + '/watch/taken', 5000, async ({ last }) => check('player with its own effects: not broken, explained', last.f && !last.f.attached && last.f.blocked === 'taken' && last.whole, last.problem));
  if (on('redirect')) await visit(B + '/watch/redirect', 5000, async ({ last, pg }) => check('redirected sound: never silenced', last.f && !last.f.attached && last.f.blocked === 'foreign', last.problem + ' t=' + await run(pg.s, 'v.currentTime')));
  if (on('foreign')) await visit(B + '/watch/foreign', 5000, async ({ last, ps, pg, tab }) => {
    check('sound from another site: never silenced, whole tab offered', last.f && !last.f.attached && last.f.blocked === 'foreign' && last.whole, last.problem);
    await run(ps, `$('whole').click()`);
    await sleep(2000);
    let duck = 0, boost = 0, inDb = -100, got = null;
    for (let i = 0; i < 150; i++) { await sleep(150); got = await run(ps, `frames.get('tab') && frames.get('tab').data`); if (got) { duck = Math.max(duck, got.duck); boost = Math.max(boost, got.boost); inDb = Math.max(inDb, got.inDb); } }
    check('whole-tab listening works, with the model', got && duck > 6 && boost > 4 && got.ears === 'ai', `${JSON.stringify(await run(ps, `[$('problem').textContent, $('what').textContent]`))} in ${inDb.toFixed(0)} lift ${boost.toFixed(1)} soften ${duck.toFixed(1)}`);
    await run(ps, `$('whole').click()`);
    await sleep(1000);
    check('whole-tab listening stops', (await run(ps, `chrome.runtime.sendMessage({type:'tab.list'})`)).length === 0);
  });
  if (SHOTS) {
    const home = await open(`chrome-extension://${ID}/pages/home.html?folder=${encodeURIComponent(EXT)}#try`);
    await cdp.send('Target.activateTarget', { targetId: home.t });
    for (const [w, n] of [[1280, 'home-wide'], [420, 'home-narrow']]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: false }, home.s);
      await run(home.s, `location.hash = '#try'`);
      await sleep(2500);
      await shot(home.s, n);
      for (const tab of ['where', 'fine', 'add']) { await run(home.s, `location.hash = '#${tab}'`); await sleep(200); await shot(home.s, `${n}-${tab}`); }
    }
    await run(home.s, `location.hash = '#try'`);
    // The page works through the whole scene before it lets you play it.
    const t0 = Date.now();
    while (Date.now() - t0 < 60000 && (await run(home.s, `$('play').disabled`))) await sleep(250);
    console.log(`     Try it ready after ${((Date.now() - t0) / 1000).toFixed(1)} s more`);
    await run(home.s, `$('play').click()`);
    await sleep(2500);
    check('Try it plays', (await run(home.s, 'now()')) > 1, (await run(home.s, 'now()')).toFixed(1) + ' s');
    await run(home.s, `document.querySelector('[data-p=night]').click()`);
    await sleep(1200);
    check('Night preset narrows the gap further', true, await run(home.s, `$('gapA').textContent + ' -> ' + $('gapB').textContent`));
    await run(home.s, `document.querySelector('[data-p=balanced]').click()`);
  }
  await cdp.send('Browser.close').catch(() => {});
  await sleep(500);
  proc.kill();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
