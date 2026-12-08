'use strict';
const S = globalThis.BaluaudioSettings;
const $ = (id) => document.getElementById(id);
let settings, tabId, host = '';
const scope = new globalThis.BaluaudioScope($('scope'));
const frames = new Map();
let whole = false, wholeError = '', aiSince = Date.now();

const page = (hash) => chrome.tabs.create({ url: chrome.runtime.getURL('pages/home.html' + hash) });
$('try').onclick = (e) => { e.preventDefault(); page('#try'); };
$('more').onclick = (e) => { e.preventDefault(); page('#where'); };

function paint() {
  document.body.classList.toggle('off', !settings.enabled);
  $('power').checked = settings.enabled;
  for (const k of ['soften', 'lift']) {
    const v = Math.round(settings[k] * 100);
    $(k).value = v;
    $(k).style.setProperty('--fill', v + '%');
    $(k + 'Out').textContent = v === 0 ? 'Off' : v + '%';
  }
  $('ai').checked = settings.ai;
  const p = S.presetOf(settings);
  for (const b of $('presets').children) b.setAttribute('aria-pressed', b.dataset.p === p);
  const rule = settings.sites[host] || 'auto';
  for (const b of $('rule').children) b.setAttribute('aria-pressed', b.dataset.r === rule);
  $('host').textContent = host ? 'On ' + host : '';
  $('site').hidden = !host;
  show();
}

$('power').onchange = () => S.save({ enabled: $('power').checked });
$('ai').onchange = () => { aiSince = Date.now(); S.save({ ai: $('ai').checked }); };
for (const k of ['soften', 'lift']) $(k).oninput = () => { settings[k] = $(k).value / 100; paint(); S.save({ [k]: settings[k] }); };
$('presets').onclick = (e) => { const p = S.PRESETS[e.target.dataset.p]; if (p) S.save(p); };
$('rule').onclick = (e) => {
  const r = e.target.dataset.r;
  if (r) S.save({ sites: S.ruled(settings.sites, host, r) });
};

const PROBLEMS = {
  click: 'Click once anywhere on the page. The browser needs that before baluaudio may touch the sound.',
  foreign: 'This player\'s sound comes from another site, so baluaudio can\'t pick it up on its own. Listen to the whole tab instead.',
  taken: 'This player already runs its sound through its own effects. Listen to the whole tab instead.',
  silent: 'No sound has reached baluaudio from this player. If the movie is silent, reload the page, then listen to the whole tab.',
  deaf: 'This player kept its sound to itself last time, so baluaudio leaves it alone. Listen to the whole tab instead.',
};

function best() {
  let top = null, score = -1;
  for (const f of frames.values()) {
    if (Date.now() - f.at > 4000) continue;
    const s = (f.whole ? 64 : 0) + (f.attached ? 16 : 0) + (f.playing ? 8 : 0) + (f.verdict && f.verdict.match ? 4 : 0) + (f.found ? 1 : 0) + Math.min(0.9, (f.size || 0) / 1e7);
    if (s > score) { score = s; top = f; }
  }
  return top;
}
function show() {
  const f = best();
  const d = f && f.data;
  const v = f && f.verdict;
  let what;
  if (!host) what = 'Open a movie or show and this comes to life.';
  else if (whole) what = 'Listening to the whole tab';
  else if (!f || !f.found) what = 'No video on this page';
  else if (v.match) what = [v.service, v.reason].filter(Boolean).join(' · ');
  else what = v.reason;
  $('what').textContent = what;

  let state = '', gain = '', color = '';
  if (!settings.enabled) state = 'Off';
  else if (d && (f.whole || v.match)) {
    if (!f.playing) state = 'Paused';
    else if (d.duck > 2.5) { state = 'Loud sound'; color = 'var(--loud)'; }
    else if (d.boost > 1) { state = 'Conversation'; color = 'var(--voice)'; }
    else state = d.state === 'quiet' ? 'Quiet' : 'Listening';
    const g = Math.round(d.gain);
    if (f.playing && g) gain = (g > 0 ? '+' : '−') + Math.abs(g) + ' dB';
  } else if (f && f.found && v && v.match) state = f.playing ? (f.blocked ? 'Not listening' : 'Getting ready') : 'Press play';
  $('state').textContent = state;
  $('gain').textContent = gain;
  $('gain').style.color = $('state').style.color = color;

  let note = 'Standard listening';
  if (settings.ai) {
    if (d && f.playing && d.ears === 'ai') note = 'The voice model decides who\'s talking';
    else if (d && f.playing && (d.earsError || Date.now() - aiSince > 6000)) note = 'Model not available, using standard';
    else note = 'Runs only on this computer';
  }
  $('aiNote').textContent = note;

  const prob = settings.enabled && !whole && f && f.blocked ? PROBLEMS[f.blocked] : '';
  $('problem').hidden = !(prob || wholeError);
  $('problem').textContent = wholeError || prob;
  const offer = whole || (host && f && f.found && f.blocked && f.blocked !== 'click');
  $('whole').hidden = !offer;
  $('whole').textContent = whole ? 'Stop listening to the tab' : 'Listen to the whole tab';
}

function got(m) {
  m.at = Date.now();
  frames.set(m.frame, m);
  if (m.host && !host) { host = m.host; paint(); }
  if (best() === m && m.data && m.playing) scope.push(m.data);
  if (!got.wait) got.wait = setTimeout(() => { got.wait = 0; show(); }, 110);
}
function listenWhole() {
  const p = chrome.runtime.connect({ name: 'whole:' + tabId });
  p.onMessage.addListener(got);
  p.onDisconnect.addListener(() => { void chrome.runtime.lastError; });
}
$('whole').onclick = async () => {
  wholeError = '';
  const r = await chrome.runtime.sendMessage({ type: whole ? 'tab.stop' : 'tab.start', tabId });
  if (!r || !r.ok) wholeError = 'The tab\'s sound could not be opened. ' + ((r && r.error) || '');
  else {
    whole = !whole;
    if (whole) listenWhole();
  }
  show();
};

(async () => {
  settings = await S.load();
  const forced = new URLSearchParams(location.search).get('tab');
  const tab = forced ? await chrome.tabs.get(Number(forced)) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  tabId = tab && tab.id;
  try { const u = new URL(tab.url); if (/^https?:$/.test(u.protocol)) host = S.clean(u.hostname); } catch (e) { /* nothing open */ }
  whole = ((await chrome.runtime.sendMessage({ type: 'tab.list' })) || []).includes(tabId);
  paint();
  S.watch((s) => { settings = s; paint(); });
  if (tabId !== undefined) {
    const port = chrome.tabs.connect(tabId, { name: 'panel' });
    port.onMessage.addListener(got);
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; });
    if (whole) listenWhole();
  }
  setInterval(show, 1000);
})();
