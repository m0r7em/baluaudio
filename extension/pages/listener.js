// Hidden page that evens out a whole tab's sound.
'use strict';
const { prepare, build } = globalThis.BaluaudioEngine;
const tabs = new Map(); // tabId -> { stream, ctx, engine, data, badge }
const panels = new Map(); // port -> tabId

async function start(tabId, streamId, params) {
  stop(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  });
  const ctx = new AudioContext();
  const mode = await prepare(ctx);
  const rec = { stream, ctx, data: null, badge: '' };
  rec.engine = build(ctx, mode, params, (d) => {
    rec.data = d;
    const b = d.duck > 2.5 ? 'loud' : d.boost > 1.5 ? 'voice' : 'on';
    if (b !== rec.badge && !rec.wait) {
      rec.badge = b;
      rec.wait = setTimeout(() => { rec.wait = 0; }, 350);
      chrome.runtime.sendMessage({ type: 'badge', tabId, state: b }).catch(() => {});
    }
    for (const [port, id] of panels) if (id === tabId) port.postMessage({ frame: 'tab', whole: true, attached: true, playing: true, data: d });
  });
  ctx.createMediaStreamSource(stream).connect(rec.engine.node);
  rec.engine.node.connect(ctx.destination);
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    if (tabs.get(tabId) === rec) { stop(tabId); chrome.runtime.sendMessage({ type: 'tab.ended', tabId }).catch(() => {}); }
  });
  tabs.set(tabId, rec);
}
function stop(tabId) {
  const rec = tabs.get(tabId);
  if (!rec) return;
  tabs.delete(tabId);
  rec.engine.stop();
  for (const t of rec.stream.getTracks()) t.stop();
  rec.ctx.close();
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.to !== 'listener') return false;
  if (msg.type === 'start') {
    start(msg.tabId, msg.streamId, msg.params).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'stop') { stop(msg.tabId); reply({ ok: true }); }
  if (msg.type === 'params') for (const r of tabs.values()) r.engine.set(msg.params);
  return false;
});
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('whole:')) return;
  panels.set(port, Number(port.name.slice(6)));
  port.onDisconnect.addListener(() => panels.delete(port));
});
