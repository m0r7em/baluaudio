// Shared settings: defaults, the three presets and reading/writing them.
(function (root) {
  'use strict';
  const DEFAULTS = {
    enabled: true,
    soften: 0.6,
    lift: 0.6,
    clarity: true,
    ai: true,         // the voice model decides who's talking; off = the built-in rules
    target: -23,
    where: 'films',   // films = movies and shows only, all = every video
    minMinutes: 18,   // shortest unknown video that counts as a show
    sites: {},        // host -> 'always' | 'never'
    hints: true,      // brief note on the video when it starts listening
  };
  const PRESETS = {
    gentle: { soften: 0.35, lift: 0.35 },
    balanced: { soften: 0.6, lift: 0.6 },
    night: { soften: 0.95, lift: 0.85 },
  };
  const clean = (host) => String(host || '').toLowerCase().replace(/^www\./, '');
  async function load() {
    const got = await chrome.storage.local.get(DEFAULTS);
    return Object.assign({}, DEFAULTS, got);
  }
  const save = (patch) => chrome.storage.local.set(patch);
  function watch(fn) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      load().then(fn);
    });
  }
  const presetOf = (s) => Object.keys(PRESETS).find((k) =>
    Math.abs(PRESETS[k].soften - s.soften) < 0.005 && Math.abs(PRESETS[k].lift - s.lift) < 0.005) || null;
  const engineParams = (s) => ({ enabled: s.enabled, soften: s.soften, lift: s.lift, clarity: s.clarity, target: s.target, ai: s.ai });
  // The site list with one host's rule changed; 'auto' takes it off the list.
  const ruled = (sites, host, rule) => Object.fromEntries(
    Object.entries(sites).filter(([h]) => h !== host).concat(rule === 'auto' ? [] : [[host, rule]]));
  root.BaluaudioSettings = { ruled,DEFAULTS, PRESETS, load, save, watch, presetOf, engineParams, clean };
})(globalThis);
