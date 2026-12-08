// Works out a whole clip for the Try it page, away from the page itself. The voice model hears a
// clip once; after that its answers are replayed, so moving a slider stays quick.
'use strict';
importScripts('../core/voice.js', '../core/leveller.js');
const Voice = self.BaluaudioVoice;
const B = 128, BIN = 0.04;
let clip = null, log = null, model = null;

const toDb = (p) => (p > 1e-9 ? 10 * Math.log10(p) : -90);
async function bytes() {
  if (!model) {
    try {
      const r = await fetch('../model/silero_vad_16k.safetensors');
      model = r.ok ? await r.arrayBuffer() : null;
    } catch (e) { model = null; }
  }
  return model;
}

async function work(params) {
  const mine = clip;
  const { left: L, right: R, rate } = mine;
  const n = L.length;
  let ears = null;
  if (params.ai) {
    if (log) ears = new Voice.Replay(log);
    else {
      const b = await bytes();
      try { if (b) ears = new Voice.Recorder(new Voice(b, rate)); } catch (e) { ears = null; }
    }
  }
  const lv = new self.BaluaudioLeveller(rate, Object.assign({}, params, { enabled: true }));
  if (ears) lv.hearWith(ears);
  const total = Math.ceil((n + lv.delay) / B) * B;
  const oL = new Float32Array(total), oR = new Float32Array(total);
  const bin = Math.round(rate * BIN);
  const bins = Math.ceil(n / bin);
  const kind = new Uint8Array(bins);
  let up = 0, down = 0, thought = false;
  const pad = (a, i) => {
    if (i + B <= n) return a.subarray(i, i + B);
    const z = new Float32Array(B);
    if (i < n) z.set(a.subarray(i, n));
    return z;
  };
  for (let i = 0; i < total; i += B) {
    lv.process([pad(L, i), pad(R, i)], [oL.subarray(i, i + B), oR.subarray(i, i + B)], B);
    const b = Math.floor((i - lv.delay) / bin);
    if (b >= 0 && b < bins) {
      kind[b] = lv.duck > 2.5 ? 2 : lv.boost > 1 ? 1 : 0;
      if (lv.boost > up) up = lv.boost;
      if (lv.duck > down) down = lv.duck;
    }
  }
  thought = lv.thinking;
  if (ears && ears.model && thought && clip === mine) log = ears.log;
  const left = oL.slice(lv.delay, lv.delay + n), right = oR.slice(lv.delay, lv.delay + n);
  const inDb = new Float32Array(bins), outDb = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    let p = 0, q = 0, k = 0;
    for (let i = b * bin; i < Math.min(n, (b + 1) * bin); i++, k++) {
      p += L[i] ** 2 + R[i] ** 2;
      q += left[i] ** 2 + right[i] ** 2;
    }
    inDb[b] = toDb(p / (2 * k));
    outDb[b] = toDb(q / (2 * k));
  }
  return { left, right, inDb, outDb, kind, bins, up, down, thought };
}

self.onmessage = async (e) => {
  if (e.data.clip) { clip = e.data.clip; log = null; return; }
  const r = await work(e.data.params);
  r.job = e.data.job;
  self.postMessage(r, [r.left.buffer, r.right.buffer, r.inDb.buffer, r.outDb.buffer, r.kind.buffer]);
};
