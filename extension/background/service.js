// Toolbar badge, the keyboard shortcut, and "whole tab" listening for players the page script
// may not touch.
importScripts('../core/settings.js');
const S = globalThis.BaluaudioSettings;

const BADGES = {
  idle: ['', '#3a4658'], on: ['on', '#3d7d74'], voice: ['▲', '#2f9c8c'], loud: ['▼', '#d9772b'],
  wait: ['…', '#8a7a3a'], cant: ['!', '#a8483c'],
};
function badge(tabId, state) {
  const [text, color] = BADGES[state] || BADGES.idle;
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' }).catch(() => {});
}

const capturing = async () => (await chrome.storage.session.get({ tabs: [] })).tabs;
const setCapturing = (tabs) => chrome.storage.session.set({ tabs });

async function startTab(tabId) {
  const s = await S.load();
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (!open.length) {
    await chrome.offscreen.createDocument({
      url: 'pages/listener.html', reasons: ['USER_MEDIA'], justification: 'Evens out the sound of the tab you chose.',
    });
  }
  const r = await chrome.runtime.sendMessage({ to: 'listener', type: 'start', tabId, streamId, params: S.engineParams(s) });
  if (!r || !r.ok) throw new Error((r && r.error) || 'The tab\'s sound could not be opened.');
  const tabs = await capturing();
  if (!tabs.includes(tabId)) await setCapturing([...tabs, tabId]);
  chrome.tabs.sendMessage(tabId, { type: 'tabmode', on: true }).catch(() => {});
  badge(tabId, 'on');
}
async function stopTab(tabId, gone) {
  if (!gone) await chrome.runtime.sendMessage({ to: 'listener', type: 'stop', tabId }).catch(() => {});
  const left = (await capturing()).filter((t) => t !== tabId);
  await setCapturing(left);
  if (!left.length) chrome.offscreen.closeDocument().catch(() => {});
  chrome.tabs.sendMessage(tabId, { type: 'tabmode', on: false }).catch(() => {});
  badge(tabId, 'idle');
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.to === 'listener') return false;
  if (msg.type === 'badge') {
    const id = msg.tabId || (sender.tab && sender.tab.id);
    if (id !== undefined) badge(id, msg.state);
    return false;
  }
  if (msg.type === 'whereami') {
    (async () => {
      const t = sender.tab;
      if (!t) return reply(null);
      let u = null;
      try { u = new URL(t.url); } catch (e) { /* no address */ }
      reply({ host: u ? u.hostname : '', path: u ? u.pathname : '', title: t.title || '', tabMode: (await capturing()).includes(t.id) });
    })();
    return true;
  }
  if (msg.type === 'tab.start' || msg.type === 'tab.stop') {
    (msg.type === 'tab.start' ? startTab(msg.tabId) : stopTab(msg.tabId))
      .then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'tab.ended') stopTab(msg.tabId, true);
  if (msg.type === 'tab.list') { capturing().then(reply); return true; }
  return false;
});

S.watch(async (s) => {
  if ((await capturing()).length) {
    chrome.runtime.sendMessage({ to: 'listener', type: 'params', params: S.engineParams(s) }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (c) => {
  if (c === 'toggle') S.save({ enabled: !(await S.load()).enabled });
});

chrome.runtime.onInstalled.addListener((e) => {
  if (e.reason !== 'install') return;
  setTimeout(async () => { // unless it's open already
    const open = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
    if (!open.some((c) => (c.documentUrl || '').includes('home.html'))) chrome.tabs.create({ url: chrome.runtime.getURL('pages/home.html'), active: true });
  }, 4000);
});
