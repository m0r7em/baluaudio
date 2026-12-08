// Takes the Chrome Web Store screenshots (1280 x 800, PNG without alpha) in a real, windowless Chromium.
//   node tools/store-shots.js <media folder from tests/media.js> [out folder, default store-shots]
// Needs BALUAUDIO_BROWSER (Chromium / Chrome for Testing; branded Chrome ignores --load-extension)
// and ffmpeg, which turns long.webm into film.webm: the same sound with a moving picture.
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const MEDIA = path.resolve(process.argv[2] || 'media');
const OUT = path.resolve(process.argv[3] || 'store-shots');
const EXT = path.resolve(__dirname, '../extension');
const W = 1280, H = 800, PORT = 18744;
const FLAGS = (process.env.BALUAUDIO_BROWSER_FLAGS || '').split(/\s+/).filter(Boolean);
const key = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).key;
const ID = [...crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Makes film.webm once: a slow dark gradient under the 20-minute test sound (long enough to count as a show). */
function makeFilm() {
  const out = path.join(MEDIA, 'film.webm');
  if (fs.existsSync(out)) return;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    'gradients=s=640x360:r=5:d=1200:c0=0x0b1a2e:c1=0x3a1f4d:c2=0xc2643a:c3=0x0e2f3a:nb_colors=4:speed=0.004,vignette=PI/4',
    '-i', path.join(MEDIA, 'long.webm'), '-map', '0:v', '-map', '1:a', '-c:v', 'libvpx', '-b:v', '300k',
    '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'copy', '-shortest', out], { stdio: 'inherit' });
}

// A neutral video page (no real service's look) and a page that lays the popup over a picture of it.
const HOST = 'videos.example'; // mapped to this machine, so the popup names a plain site
const PLAYER = `<!doctype html><meta charset=utf-8><title>Harbour Lights · Episode 3 · Full episode</title>
<style>body{margin:0;background:#0d0f13;color:#e8eaef;font:15px system-ui,sans-serif}
header{height:56px;display:flex;align-items:center;padding:0 28px;font-weight:700;letter-spacing:.04em;color:#9aa3b2}
video{display:block;width:1040px;height:585px;margin:0 auto;background:#000;border-radius:10px;object-fit:cover}
h1{width:1040px;margin:18px auto 4px;font-size:22px}p{width:1040px;margin:0 auto;color:#9aa3b2}</style>
<header>MY VIDEOS</header><video id=v src="/film.webm" autoplay loop></video>
<h1>Harbour Lights · Episode 3</h1><p>Full episode · 20 min</p>`;
const COMPOSE = (page, pop) => `<!doctype html><style>body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:url(${page})}
img{position:absolute;top:8px;right:16px;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.08)}</style><img src="${pop}">`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/film.webm') {
    const file = path.join(MEDIA, 'film.webm'), size = fs.statSync(file).size;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    const h = { 'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 };
    if (m) h['Content-Range'] = `bytes ${a}-${b}/${size}`;
    res.writeHead(m ? 206 : 200, h);
    return fs.createReadStream(file, { start: a, end: b }).on('error', () => {}).pipe(res);
  }
  if (u.pathname === '/watch/harbour-lights') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PLAYER); }
  res.writeHead(404); res.end();
});

/** Minimal DevTools protocol client over the browser's WebSocket. */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url); this.n = 0; this.wait = new Map();
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data), w = this.wait.get(m.id);
      if (w) { this.wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); }
    };
  }
  ready() { return new Promise((r) => { this.ws.onopen = r; }); }
  send(method, params = {}, sessionId) {
    const id = ++this.n; this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((a, b) => this.wait.set(id, [a, b]));
  }
}

(async () => {
  makeFilm();
  fs.mkdirSync(OUT, { recursive: true });
  await new Promise((r) => server.listen(PORT, r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'baluaudio-shots-'));
  const proc = spawn(process.env.BALUAUDIO_BROWSER || 'chromium', ['--headless=new', `--user-data-dir=${profile}`,
    `--load-extension=${EXT}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run',
    '--disable-audio-output', '--remote-debugging-port=0', '--hide-scrollbars', `--window-size=${W},${H}`,
    '--autoplay-policy=no-user-gesture-required', '--force-device-scale-factor=1', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, ...FLAGS, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 60 && !fs.existsSync(portFile); i++) await sleep(200);
  await sleep(300);
  const [port, p] = fs.readFileSync(portFile, 'utf8').split('\n');
  const cdp = new Cdp(`ws://127.0.0.1:${port}${p}`);
  await cdp.ready();

  const open = async (url, w = W, h = H) => {
    const t = (await cdp.send('Target.createTarget', { url })).targetId;
    const s = (await cdp.send('Target.attachToTarget', { targetId: t, flatten: true })).sessionId;
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, s);
    return { t, s };
  };
  const run = async (s, code) => {
    const r = await cdp.send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }, s);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (s, code, ms = 90000) => { const end = Date.now() + ms; while (!(await run(s, code).catch(() => false))) { if (Date.now() > end) throw new Error(`timed out: ${code}`); await sleep(150); } };
  // JPEG would lose the crisp text; PNG straight from the compositor has no alpha on an opaque page.
  const grab = async (s, clip) => (await cdp.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, s)).data;
  const save = (name, data) => { fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64')); console.log(path.join(OUT, name)); };
  const home = (tab) => `chrome-extension://${ID}/pages/home.html#${tab}`;

  await sleep(4000); // service worker start, welcome tab
  for (const t of (await cdp.send('Target.getTargets')).targetInfos) if (t.type === 'page' && t.url.includes('home.html')) await cdp.send('Target.closeTarget', { targetId: t.targetId });

  // 1. The popup on a playing episode.
  const film = await open(`http://${HOST}:${PORT}/watch/harbour-lights`);
  await until(film.s, 'document.getElementById("v").currentTime > 1');
  await run(film.s, 'document.getElementById("v").currentTime = 61'); // land on talk followed by a bang
  await sleep(9000);
  const page = await grab(film.s);
  const tab = (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.url.includes('harbour-lights')).targetId;
  const tabId = await (async () => {
    const sw = (await cdp.send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(ID));
    const s = (await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId;
    return run(s, `chrome.tabs.query({url: "http://${HOST}/*"}).then(t => t[0].id)`);
  })();
  const pop = await open(`chrome-extension://${ID}/pages/popup.html?tab=${tabId}`, 340, 600);
  await sleep(9000); // let the popup's scope fill with what it hears
  await cdp.send('Target.activateTarget', { targetId: tab });
  await sleep(1500);
  await until(pop.s, '/dB/.test(document.getElementById("gain").textContent)', 12000).catch(() => {}); // show a live gain if one comes
  const popH = await run(pop.s, 'Math.ceil(document.documentElement.getBoundingClientRect().height)');
  const popImg = await grab(pop.s, { x: 0, y: 0, width: 340, height: popH });
  const comp = await open('about:blank');
  await run(comp.s, `document.write(${JSON.stringify(COMPOSE('data:image/png;base64,' + page, 'data:image/png;base64,' + popImg))}); document.close();
    Promise.all([...document.images].map(i => i.decode())).then(() => 1)`);
  await sleep(300);
  save('1-popup.png', await grab(comp.s));

  // 2. Try it: play the sample scene for a while, then pause so the wave and the numbers are filled in.
  const tryIt = await open(home('try'));
  await until(tryIt.s, 'document.documentElement.dataset.ready === "1" && !document.getElementById("play").disabled'); // the reference film takes ~10 s to analyse
  await run(tryIt.s, 'document.getElementById("play").click()');
  await sleep(14000);
  await run(tryIt.s, 'document.getElementById("play").click()');
  await sleep(800);
  save('2-try-it.png', await grab(tryIt.s));

  // 3. Where it works, with two example rules. 4. Fine tuning.
  const where = await open(home('where'));
  await until(where.s, 'document.documentElement.dataset.ready === "1"');
  for (const [site, rule] of [['jellyfin.local', 'always'], ['news.example', 'never']]) {
    await run(where.s, `(() => { document.getElementById('siteName').value = '${site}'; document.getElementById('siteRule').value = '${rule}';
      document.getElementById('addSite').requestSubmit(); })()`);
    await sleep(400);
  }
  await sleep(600);
  save('3-where-it-works.png', await grab(where.s));
  const fine = await open(home('fine'));
  await until(fine.s, 'document.documentElement.dataset.ready === "1"');
  await sleep(800);
  save('4-fine-tuning.png', await grab(fine.s));

  try { await cdp.send('Browser.close'); } catch (e) { /* already gone */ }
  proc.kill();
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* the browser may still be writing */ }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
