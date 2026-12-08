// Runs in every frame: finds playing videos, decides whether they're movies or shows, and routes
// their sound through the listening core. Nothing about the page leaves the browser.
(function () {
  'use strict';
  if (globalThis.__baluaudio) return;
  globalThis.__baluaudio = true;

  const S = globalThis.BaluaudioSettings;
  const { judge } = globalThis.BaluaudioSpotter;
  const { prepare, build } = globalThis.BaluaudioEngine;
  const frameKey = Math.random().toString(36).slice(2);
  const known = new Map();  // video -> record
  const panels = new Set(); // open popups
  let settings = null;
  let tab = { host: location.hostname, path: location.pathname, title: document.title };
  let ctx = null, mode = null, preparing = null;
  let tabMode = false;
  let current = null;       // the record the popup shows
  let lastBadge = '';
  let dead = false;

  const alive = () => {
    if (dead) return false;
    try { if (chrome.runtime.id) return true; } catch (e) { /* extension was reloaded */ }
    dead = true;
    clearInterval(timer);
    return false;
  };
  function tell(msg) {
    if (!alive()) return Promise.resolve();
    return chrome.runtime.sendMessage(msg).catch(() => {});
  }

  // --- finding videos ---
  function collect(node, out) {
    for (const v of node.querySelectorAll('video')) out.push(v);
    for (const el of node.querySelectorAll(':not(:defined), *')) {
      if (!el.localName.includes('-') && !el.shadowRoot) continue;
      let r = el.shadowRoot;
      if (!r) { try { r = chrome.dom.openOrClosedShadowRoot(el); } catch (e) { r = null; } }
      if (r) collect(r, out);
    }
  }
  function scan() {
    const list = [];
    collect(document, list);
    for (const v of list) track(v);
    for (const [v, rec] of known) if (!v.isConnected && !rec.engine) known.delete(v);
  }

  function track(video) {
    if (known.has(video)) return known.get(video);
    const rec = { video, engine: null, verdict: { match: false, reason: 'Waiting for the video' }, blocked: null, data: null, heard: false, noted: false, encrypted: false };
    known.set(video, rec);
    const on = (name, fn) => video.addEventListener(name, fn);
    on('encrypted', () => { rec.encrypted = true; review(rec); });
    on('playing', () => review(rec));
    on('pause', () => review(rec));
    on('durationchange', () => review(rec));
    on('loadstart', () => { rec.noted = false; if (!rec.engine) rec.blocked = null; rec.heard = false; });
    on('volumechange', () => rec.engine && rec.engine.set({ volume: video.volume || 1 }));
    review(rec);
    return rec;
  }

  function facts(rec) {
    const v = rec.video;
    const box = v.getBoundingClientRect();
    return {
      host: tab.host || location.hostname, path: location.pathname + ' ' + (tab.path || ''), title: `${document.title} ${tab.title || ''}`,
      duration: v.duration, protectedStream: rec.encrypted || !!v.mediaKeys,
      width: box.width, height: box.height,
      rule: settings.sites[S.clean(tab.host)], where: settings.where, minMinutes: settings.minMinutes,
    };
  }

  // Sound from another site without its permission would come out silent, so never take it.
  function readable(video) {
    if (video.srcObject) return true;
    const src = video.currentSrc || video.src || '';
    if (!/^https?:/i.test(src)) return true; // blob:, data:, filesystem:
    let origin;
    try { origin = new URL(src).origin; } catch (e) { return false; }
    if (origin !== location.origin && !video.crossOrigin) return false;
    if (video.mediaKeys) return origin === location.origin || !!video.crossOrigin;
    try { // catches addresses that redirect elsewhere
      for (const t of video.captureStream().getTracks()) t.stop();
      return true;
    } catch (e) {
      return e.name !== 'SecurityError';
    }
  }

  async function context() {
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      preparing = prepare(ctx).then((m) => { mode = m; });
      const wake = () => { if (ctx.state !== 'running') ctx.resume().then(reviewAll, () => {}); };
      for (const n of ['pointerdown', 'keydown', 'touchend']) document.addEventListener(n, () => setTimeout(wake, 0), true);
      ctx.addEventListener('statechange', () => { if (ctx.state === 'running') reviewAll(); else if ([...known.values()].some((r) => r.engine)) wake(); });
    }
    await preparing;
    return ctx;
  }

  async function review(rec) {
    if (!settings || !alive()) return;
    const v = rec.video;
    rec.verdict = judge(facts(rec));
    const playing = !v.paused && !v.ended && v.readyState >= 3;
    rec.playing = playing;
    const want = settings.enabled && rec.verdict.match;
    if (rec.engine) {
      rec.engine.set(Object.assign(S.engineParams(settings), { enabled: want && !tabMode, volume: v.volume || 1 }));
      if (playing && ctx.state !== 'running') ctx.resume().catch(() => {});
      if (playing && want) note(rec);
    } else if (want && playing && !tabMode && !rec.busy) {
      rec.busy = true;
      try { await attach(rec); } finally { rec.busy = false; }
    }
    choose();
  }
  const reviewAll = () => { for (const rec of known.values()) review(rec); };

  async function attach(rec) {
    const v = rec.video;
    if (settings.deaf && settings.deaf[S.clean(tab.host)]) { rec.blocked = 'deaf'; return; }
    if (!readable(v)) { rec.blocked = 'foreign'; return; }
    const c = await context();
    if (c.state !== 'running') {
      if (!navigator.userActivation || navigator.userActivation.hasBeenActive) await Promise.race([c.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
      if (c.state !== 'running') { rec.blocked = 'click'; return; } // the browser wants one click first
    }
    if (rec.engine || v.paused) return;
    const engine = build(c, mode, Object.assign(S.engineParams(settings), { enabled: true, volume: v.volume || 1 }), (d) => hear(rec, d));
    let source;
    try {
      source = c.createMediaElementSource(v);
    } catch (e) {
      engine.stop();
      rec.blocked = 'taken'; // the page already runs this sound through its own processing
      return;
    }
    source.connect(engine.node);
    engine.node.connect(c.destination);
    rec.source = source;
    rec.engine = engine;
    rec.blocked = null;
    rec.since = performance.now();
    note(rec);
  }

  function hear(rec, d) {
    rec.data = d;
    const v = rec.video;
    if (d.silence < 0.5 && d.inDb > -90) {
      if (!rec.heard && rec.blocked === 'silent') { rec.blocked = null; setDeaf(false); }
      rec.heard = true;
    }
    if (!rec.heard && rec.blocked !== 'silent' && rec.playing && !v.muted && v.volume > 0 && !v.paused && d.silence > 12) {
      rec.blocked = 'silent';
      setDeaf(true);
      toast(rec, 'baluaudio hears nothing here. Reload the page if the sound is gone.');
    }
    if (rec === current) {
      badge(rec);
      for (const p of panels) post(p, rec);
    }
  }
  async function setDeaf(on) {
    if (!alive()) return;
    const got = await chrome.storage.local.get({ deaf: {} });
    const host = S.clean(tab.host);
    if (on) got.deaf[host] = true; else delete got.deaf[host];
    settings.deaf = got.deaf;
    chrome.storage.local.set({ deaf: got.deaf });
  }

  // Which video to show: attached and playing first, then matching, then the biggest.
  function choose() {
    let best = null, top = -1;
    for (const rec of known.values()) {
      const b = rec.video.getBoundingClientRect();
      const s = (rec.engine ? 8 : 0) + (rec.playing ? 4 : 0) + (rec.verdict.match ? 2 : 0) + Math.min(1, (b.width * b.height) / 2e6);
      if (s > top) { top = s; best = rec; }
    }
    current = best;
    if (current) badge(current);
    for (const p of panels) post(p, current);
  }

  function badge(rec) {
    let s = 'idle';
    if (rec && rec.verdict.match && settings.enabled && !tabMode) {
      if (rec.blocked) s = rec.blocked === 'click' ? 'wait' : 'cant';
      else if (rec.engine) s = rec.playing ? (rec.data && (rec.data.duck > 2.5 ? 'loud' : rec.data.boost > 1.5 ? 'voice' : 'on')) || 'on' : 'on';
    }
    if (s === lastBadge) return;
    if (badge.timer) return;
    lastBadge = s;
    tell({ type: 'badge', state: s });
    badge.timer = setTimeout(() => { badge.timer = 0; if (alive() && current) badge(current); }, 350);
  }

  function post(port, rec) {
    const v = rec && rec.video;
    try {
      port.postMessage({
        frame: frameKey, host: S.clean(tab.host),
        found: !!rec,
        verdict: rec ? rec.verdict : null,
        attached: !!(rec && rec.engine), playing: !!(rec && rec.playing), blocked: rec ? rec.blocked : null,
        size: v ? v.clientWidth * v.clientHeight : 0, mode, tabMode,
        data: rec && rec.engine ? rec.data : null,
      });
    } catch (e) { panels.delete(port); }
  }

  // --- a brief note over the video ---
  function note(rec) {
    if (rec.noted || !settings.hints) return;
    rec.noted = true;
    toast(rec, rec.verdict.service ? `baluaudio is evening out ${rec.verdict.service}` : 'baluaudio is evening out the sound');
  }
  function toast(rec, text) {
    const host = document.createElement('div');
    const box = rec.video.getBoundingClientRect();
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;left:' +
      Math.max(16, box.left + 24) + 'px;top:' + Math.max(16, box.top + 24) + 'px';
    const root = host.attachShadow({ mode: 'closed' });
    const p = document.createElement('div');
    p.textContent = text;
    p.style.cssText = 'font:600 14px/1.3 system-ui,sans-serif;color:#f4efe4;background:rgba(22,27,36,.9);padding:10px 16px;border-radius:8px;max-width:340px';
    root.append(p);
    (document.fullscreenElement && document.fullscreenElement !== rec.video ? document.fullscreenElement : document.documentElement).append(host);
    p.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.88 }, { opacity: 0 }], { duration: 3800 }).onfinish = () => host.remove();
    setTimeout(() => host.remove(), 4200);
  }

  // --- wiring ---
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'panel') return;
    panels.add(port);
    port.onDisconnect.addListener(() => panels.delete(port));
    scan();
    choose();
  });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'tabmode') { tabMode = msg.on; lastBadge = msg.on ? '' : 'idle'; reviewAll(); }
  });

  async function refreshTab() {
    const t = await tell({ type: 'whereami' });
    if (t && t.host) tab = t;
    if (t) tabMode = !!t.tabMode;
  }

  // Media events don't bubble but they can be caught on the way down.
  for (const n of ['playing', 'loadedmetadata']) {
    document.addEventListener(n, (e) => {
      if (e.target instanceof HTMLVideoElement) refreshTab().then(() => review(track(e.target)));
    }, true);
  }

  let lastUrl = location.href;
  let ticks = 0;
  const timer = setInterval(async () => {
    if (!alive() || !settings) return;
    ticks++;
    if (document.hidden && ticks % 4) return;
    scan();
    if (!known.size) return;
    if (location.href !== lastUrl || ticks % 8 === 0) { lastUrl = location.href; await refreshTab(); }
    reviewAll();
  }, 1500);

  S.watch((s) => {
    const before = settings && settings.sites[S.clean(tab.host)];
    settings = s;
    if (before !== s.sites[S.clean(tab.host)]) for (const r of known.values()) if (r.blocked === 'deaf') r.blocked = null;
    chrome.storage.local.get({ deaf: {} }).then((d) => { settings.deaf = d.deaf; reviewAll(); });
  });
  Promise.all([S.load(), chrome.storage.local.get({ deaf: {} }), refreshTab()]).then(([s, d]) => {
    settings = s;
    settings.deaf = d.deaf;
    scan();
    reviewAll();
  });
})();
