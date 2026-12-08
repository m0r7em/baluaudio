'use strict';
const S = globalThis.BaluaudioSettings;
const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const FS = 48000;
let settings, clip, result, audio = null, hearing = 'b', playing = null, position = 0;

// --- sections ---
function route() {
  const asked = location.hash.slice(1);
  const want = document.querySelector(`[data-tab="${CSS.escape(asked)}"]`) ? asked : 'try';
  for (const s of document.querySelectorAll('[data-tab]')) s.hidden = s.dataset.tab !== want;
  for (const a of $('tabs').children) {
    if (a.hash === '#' + want) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (want === 'try') draw();
}
addEventListener('hashchange', route);
if (query.get('folder')) { $('addTab').hidden = false; $('folder').textContent = query.get('folder'); }
$('copy').onclick = async () => { await navigator.clipboard.writeText($('folder').textContent); $('copy').textContent = 'Copied'; };

// --- settings ---
const TARGETS = [[-27, 'Quiet'], [-24.5, 'Cinema'], [-21, 'Living room'], [0, 'Loud']];
function paint() {
  $('power').checked = settings.enabled;
  $('powerText').textContent = settings.enabled ? 'On' : 'Off';
  for (const k of ['soften', 'lift']) {
    const v = Math.round(settings[k] * 100);
    $(k).value = v;
    $(k).style.setProperty('--fill', v + '%');
    $(k + 'Out').textContent = v ? v + '%' : 'Off';
  }
  const p = S.presetOf(settings);
  for (const b of $('presets').children) b.setAttribute('aria-pressed', b.dataset.p === p);
  for (const b of $('where').children) b.setAttribute('aria-pressed', b.dataset.w === settings.where);
  $('minMinutes').value = String(settings.minMinutes);
  $('hints').checked = settings.hints;
  $('clarity').checked = settings.clarity;
  $('ai').checked = $('ai2').checked = settings.ai;
  $('target').value = settings.target;
  $('target').style.setProperty('--fill', ((settings.target + 30) / 14) * 100 + '%');
  $('targetName').textContent = TARGETS.find(([t]) => settings.target <= t)[1];
  $('targetOut').textContent = '−' + Math.abs(settings.target) + ' dB';
  const hosts = Object.keys(settings.sites).sort();
  $('sites').replaceChildren(...hosts.map((h) => item(h, settings.sites[h] === 'always' ? 'Always' : 'Never', 'Remove',
    () => S.save({ sites: S.ruled(settings.sites, h, 'auto') }))));
  $('noSites').hidden = hosts.length > 0;
}
function item(name, rule, label, fn) {
  const li = document.createElement('li'), a = document.createElement('span'), r = document.createElement('em'), b = document.createElement('button');
  a.textContent = name;
  r.textContent = rule;
  b.textContent = label;
  b.className = 'btn';
  b.onclick = fn;
  b.setAttribute('aria-label', `${label} ${name}`);
  li.append(a, r, b);
  return li;
}
async function paintDeaf() {
  const { deaf } = await chrome.storage.local.get({ deaf: {} });
  const hosts = Object.keys(deaf);
  $('deafBox').hidden = !hosts.length;
  $('deaf').replaceChildren(...hosts.map((h) => item(h, '', 'Try again',
    () => chrome.storage.local.set({ deaf: S.ruled(deaf, h, 'auto') }))));
}
$('power').onchange = () => S.save({ enabled: $('power').checked });
let later = 0;
for (const k of ['soften', 'lift']) {
  $(k).oninput = () => {
    settings[k] = $(k).value / 100;
    paint();
    clearTimeout(later);
    later = setTimeout(() => S.save({ soften: settings.soften, lift: settings.lift }), 120);
  };
}
$('presets').onclick = (e) => { const p = S.PRESETS[e.target.dataset.p]; if (p) S.save(p); };
$('where').onclick = (e) => { if (e.target.dataset.w) S.save({ where: e.target.dataset.w }); };
$('minMinutes').onchange = () => S.save({ minMinutes: Number($('minMinutes').value) });
$('hints').onchange = () => S.save({ hints: $('hints').checked });
$('clarity').onchange = () => S.save({ clarity: $('clarity').checked });
for (const k of ['ai', 'ai2']) $(k).onchange = () => S.save({ ai: $(k).checked });
$('target').oninput = () => {
  settings.target = Number($('target').value);
  paint();
  clearTimeout(later);
  later = setTimeout(() => S.save({ target: settings.target }), 120);
};
$('keys').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
$('reset').onclick = () => S.save(Object.assign({ deaf: {} }, S.DEFAULTS));
$('addSite').onsubmit = (e) => {
  e.preventDefault();
  const typed = $('siteName').value.trim();
  if (!typed) return;
  let h;
  try {
    h = new URL(/^\w+:\/\//.test(typed) ? typed : 'https://' + typed).hostname;
  } catch (err) {
    $('siteName').setCustomValidity('That doesn\'t look like a site address.');
    $('siteName').reportValidity();
    return;
  }
  S.save({ sites: S.ruled(settings.sites, S.clean(h), $('siteRule').value) });
  $('siteName').value = '';
};
$('siteName').oninput = () => $('siteName').setCustomValidity('');

// --- the scene: worked out in full, so the whole effect can be seen at once ---
const toDb = (p) => (p > 1e-9 ? 10 * Math.log10(p) : -90);
const bench = new Worker('bench.js');
let job = 0, busy = false, again = false, slow = 0;
function give() { // hand the bench a copy of the clip
  result = null;
  $('play').disabled = true;
  bench.postMessage({ clip: { left: clip.left, right: clip.right, rate: clip.rate } });
}
function work() {
  if (!clip) return;
  if (busy) { again = true; return; }
  busy = true;
  clearTimeout(slow);
  slow = setTimeout(() => { $('busy').textContent = 'Listening through it…'; }, 350);
  bench.postMessage({ params: S.engineParams(settings), job: ++job });
}
bench.onmessage = (e) => {
  busy = false;
  if (again) { again = false; work(); return; }
  clearTimeout(slow);
  $('busy').textContent = '';
  show(e.data);
};
function show(r) {
  result = r;
  $('play').disabled = false;
  const { inDb, outDb, kind, bins, up, down } = r;
  $('aiNote').textContent = !settings.ai ? 'Standard listening' : r.thought ? 'The voice model decides who\'s talking' : 'Model not available, using standard';
  // Typical talk against the loudest fifth of the bangs, before and after.
  const talk = (a) => {
    let s = 0, c = 0;
    for (let b = 0; b < bins; b++) if (kind[b] === 1 && inDb[b] > -60) { s += 10 ** (a[b] / 10); c++; }
    return c ? toDb(s / c) : null;
  };
  const bang = (a) => {
    const l = [];
    for (let b = 0; b < bins; b++) if (kind[b] === 2) l.push([inDb[b], a[b]]);
    if (!l.length) return null;
    l.sort((x, y) => y[0] - x[0]);
    return l[Math.floor(l.length * 0.2)][1];
  };
  const gap = (a) => { const t = talk(a), l = bang(a); return t === null || l === null ? '–' : Math.round(l - t) + ' dB'; };
  $('gapA').textContent = gap(inDb);
  $('gapB').textContent = gap(outDb);
  $('upMax').textContent = (up >= 0.5 ? '+' : '') + Math.round(up) + ' dB';
  $('downMax').textContent = (down >= 0.5 ? '−' : '') + Math.round(down) + ' dB';
  if (playing) { const at = now(); stop(); start(at); }
  draw();
  document.documentElement.dataset.ready = '1';
}

const canvas = $('wave');
let still = null;
function layer(w, h, q) {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d'), mid = h / 2;
  const y = (db) => Math.max(q, Math.min(1, Math.max(0, (db + 56) / 52)) ** 1.2 * (mid - 4 * q));
  const C = ['#8d9aab', '#57c4b0', '#f08c3c'];
  const { bins, inDb, outDb, kind } = result;
  const each = w / bins;
  const pick = Math.max(1, Math.floor(bins / w));
  for (let b = 0; b < bins; b += pick) {
    const a = y(outDb[b]);
    g.fillStyle = C[kind[b]];
    g.fillRect(b * each, mid - a, each * pick + 0.7, a * 2);
  }
  g.strokeStyle = '#64738a';
  g.lineWidth = 1.5 * q;
  g.lineJoin = 'round';
  for (const s of [-1, 1]) {
    g.beginPath();
    for (let b = 0; b < bins; b += pick) g.lineTo((b + 0.5) * each, mid + s * y(inDb[b]));
    g.stroke();
  }
  still = { c, w, h, result, q };
}
function draw() {
  if (!result || canvas.offsetParent === null) return;
  const r = canvas.getBoundingClientRect(), q = devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * q)), h = Math.max(1, Math.round(r.height * q));
  if (!still || still.result !== result || still.w !== w || still.h !== h) layer(w, h, q);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h);
  g.drawImage(still.c, 0, 0);
  g.fillStyle = '#f4efe4';
  g.fillRect((now() / clip.seconds) * w - q, 0, 2 * q, h);
  canvas.setAttribute('aria-valuenow', Math.round(now()));
  canvas.setAttribute('aria-valuemax', Math.round(clip.seconds));
}
addEventListener('resize', draw);
function frame() {
  if (!playing) return;
  if (now() >= clip.seconds) { stop(); position = 0; draw(); return; }
  draw();
  requestAnimationFrame(frame);
}

// --- playing it, both versions in step ---
const now = () => (playing ? Math.min(clip.seconds, playing.from + Math.max(0, audio.currentTime - playing.at)) : position);
async function start(from) {
  audio = audio || new AudioContext();
  if (audio.state !== 'running') await audio.resume();
  if (playing || !result) return;
  const make = (l, r, on) => {
    const buf = audio.createBuffer(2, l.length, clip.rate);
    buf.copyToChannel(l, 0);
    buf.copyToChannel(r, 1);
    const src = audio.createBufferSource(), g = audio.createGain();
    src.buffer = buf;
    g.gain.value = on ? 1 : 0;
    src.connect(g).connect(audio.destination);
    return { src, g };
  };
  const a = make(clip.left, clip.right, hearing === 'a'), b = make(result.left, result.right, hearing === 'b');
  const at = audio.currentTime + 0.03;
  a.src.start(at, from);
  b.src.start(at, from);
  playing = { a, b, at, from };
  $('play').textContent = 'Pause';
  requestAnimationFrame(frame);
}
function stop() {
  if (!playing) return;
  position = now();
  for (const k of ['a', 'b']) { playing[k].src.stop(); playing[k].g.disconnect(); }
  playing = null;
  $('play').textContent = clip.own ? 'Play clip' : 'Play scene';
}
$('play').onclick = () => { if (playing) { stop(); draw(); } else start(position); };
$('ab').onclick = (e) => {
  const v = e.target.dataset.v;
  if (!v) return;
  hearing = v;
  for (const b of $('ab').children) b.setAttribute('aria-pressed', b.dataset.v === v);
  if (playing) for (const k of ['a', 'b']) playing[k].g.gain.setTargetAtTime(k === v ? 1 : 0, audio.currentTime, 0.015);
};
function seek(t) {
  const was = !!playing;
  stop();
  position = Math.max(0, Math.min(clip.seconds - 0.05, t));
  if (was) start(position);
  draw();
}
canvas.onpointerdown = (e) => {
  const r = canvas.getBoundingClientRect();
  seek(((e.clientX - r.left) / r.width) * clip.seconds);
};
canvas.onkeydown = (e) => {
  if (e.key === 'ArrowRight') seek(now() + 1);
  else if (e.key === 'ArrowLeft') seek(now() - 1);
  else if (e.key === ' ') { e.preventDefault(); $('play').click(); }
};

function marks() {
  $('marks').replaceChildren(...(clip.marks || []).map((m) => {
    const s = document.createElement('span');
    s.textContent = m.label;
    s.className = m.kind;
    s.style.left = (m.t / clip.seconds) * 100 + '%';
    return s;
  }));
}
// The sample scene: the opening of "Tears of Steel" (CC BY, Blender Foundation), with its marks.
async function reference() {
  const [sound, about] = await Promise.all([
    fetch('../media/reference.ogg').then((r) => r.arrayBuffer()),
    fetch('../media/reference.marks.json').then((r) => r.json()),
  ]);
  const buf = await new OfflineAudioContext(2, 1, FS).decodeAudioData(sound);
  const left = buf.getChannelData(0);
  const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
  // Only what baluaudio changes gets a label: talk it lifts and sounds it softens.
  const kind = { quiet: 'voice', loud: 'loud' };
  const marks = about.marks.filter((m) => kind[m.kind]).map((m) => ({ t: m.t, label: m.label, kind: kind[m.kind] }));
  return { left, right, rate: FS, seconds: buf.length / FS, marks };
}
async function open(file) {
  stop();
  $('clip').textContent = 'Reading…';
  try {
    const ctx = new OfflineAudioContext(2, 1, FS);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const n = Math.min(buf.length, FS * 600);
    const left = buf.getChannelData(0).slice(0, n);
    const right = buf.numberOfChannels > 1 ? buf.getChannelData(1).slice(0, n) : left;
    clip = { left, right, rate: FS, seconds: n / FS, marks: [], own: true };
    position = 0;
    $('clip').textContent = file.name + (buf.length > n ? ' (first 10 minutes)' : '');
    $('play').textContent = 'Play clip';
    marks();
    give();
    work();
  } catch (e) {
    $('clip').textContent = 'That file has no sound this browser can read.';
  }
}
$('file').onchange = () => { if ($('file').files[0]) open($('file').files[0]); $('file').value = ''; };
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) { location.hash = '#try'; open(e.dataTransfer.files[0]); }
});

(async () => {
  settings = await S.load();
  let used = Object.assign({}, settings);
  paint();
  paintDeaf();
  S.watch((s) => {
    const sound = ['soften', 'lift', 'clarity', 'target', 'ai'].some((k) => s[k] !== used[k]);
    settings = s;
    paint();
    paintDeaf();
    if (sound) { used = Object.assign({}, s); work(); }
  });
  route();
  try {
    clip = await reference();
  } catch (e) {
    $('clip').textContent = 'The sample scene could not be read. Try your own clip instead.';
    return;
  }
  marks();
  give();
  work();
})();
