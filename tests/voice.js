// The voice model inside the listening core: switching, falling back to the rules, and levels.
'use strict';
const fs = require('fs');
const path = require('path');
globalThis.BaluaudioVoice = require('../extension/core/voice.js');
const Leveller = require('../extension/core/leveller.js');
const Reference = require('./reference.js');
// Two stretches of the reference keep this quick: a blast followed by music, and quiet talk.
const LOUD = { from: 60, to: 90 }, PART = { from: 225, to: 251 };
const b = fs.readFileSync(path.join(__dirname, '../extension/model/silero_vad_16k.safetensors'));
const model = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
let failed = 0;
const check = (n, ok, info = '') => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', n, info); };
const db = (a, x, y) => { let t = 0; for (let i = Math.round(x); i < y; i++) t += a[i] * a[i]; return 10 * Math.log10(t / (y - x) + 1e-12); };
function run(L, params, rate, each) {
  const lv = new Leveller(rate, params), o = new Float32Array(L.length), r = new Float32Array(L.length);
  for (let i = 0; i + 128 <= L.length; i += 128) {
    const s = L.subarray(i, i + 128);
    lv.process([s, s], [o.subarray(i, i + 128), r.subarray(i, i + 128)], 128);
    if (each) each(lv, i / rate);
  }
  return { lv, o };
}
for (const rate of [44100, 48000, 96000]) {
  const gain = (part, kind) => {
    const ref = Reference.load(rate, part), s = ref.left, m = ref.marks.find((x) => x.kind === kind);
    const { lv, o } = run(s, { ai: true, model }, rate);
    const d = lv.delay, a = Math.round(m.t * rate), b = Math.round(m.end * rate);
    return { lv, g: db(o, a + d, b + d) - db(s, a, b) };
  };
  const { lv, g: talk } = gain(PART, 'quiet');
  const blast = gain(LOUD, 'loud').g, music = gain(LOUD, 'steady').g;
  check(`${rate} Hz: the model is deciding`, lv.thinking && lv.telemetry().ears === 'ai');
  check(`${rate} Hz: talk up, blast down, music alone`, talk > 1.5 && blast < -4 && Math.abs(music) < 3, `${talk.toFixed(1)} ${blast.toFixed(1)} ${music.toFixed(1)} dB`);
}
const s = Reference.load(48000, PART).left;
const SPEECH = 14; // seconds into PART where quiet talk is going on
const plain = run(s, {}, 48000).o;
const same = (x) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - plain[i])); return m; };
check('switch off: exactly the standard listening', same(run(s, { ai: false, model }, 48000).o) === 0);
check('no model yet: the rules decide', same(run(s, { ai: true }, 48000).o) === 0);
const bad = run(s, { ai: true, model: new ArrayBuffer(5000) }, 48000);
check('damaged model: the rules decide and it says so', same(bad.o) === 0 && bad.lv.telemetry().earsError !== '', bad.lv.telemetry().earsError);
const cut = run(s, { ai: true, model: model.slice(0, 600000) }, 48000);
check('half a model: the rules decide', same(cut.o) === 0 && !cut.lv.thinking);
let jump = 0, last = null;
const sw = run(s, { ai: true, model }, 48000, (lv, t) => {
  if (Math.abs(t - SPEECH) < 0.002 || Math.abs(t - SPEECH - 1) < 0.002) lv.set({ ai: t < SPEECH + 0.5 ? false : true });
  if (last !== null && t > SPEECH - 0.1 && t < SPEECH + 1.5) jump = Math.max(jump, Math.abs(lv.gainTo - last));
  last = lv.gainTo;
});
check('switching mid-sentence is smooth', sw.lv.thinking && jump < 0.12, 'largest step ' + jump.toFixed(3));
let same2 = 0;
const rec = new globalThis.BaluaudioVoice.Recorder(new globalThis.BaluaudioVoice(model, 48000));
const r1 = run(s, { ai: true, model: rec }, 48000).o;
const r2 = run(s, { ai: true, model: new globalThis.BaluaudioVoice.Replay(rec.log) }, 48000).o;
for (let i = 0; i < r1.length; i++) same2 = Math.max(same2, Math.abs(r1[i] - r2[i]));
check('replaying the answers gives the same sound', same2 < 0.02, same2.toFixed(4));
let worst = 0;
run(s.subarray(0, 48000 * 4), { ai: true, model }, 48000, () => { const n = performance.now(); if (worst.t) worst.m = Math.max(worst.m || 0, n - worst.t); worst = { t: n, m: worst.m || 0 }; });
console.log('     longest single block', worst.m.toFixed(2), 'ms of 2.67');
const t0 = Date.now();
run(s, { ai: true, model }, 48000);
console.log('     cost', ((Date.now() - t0) / (s.length / 48000) / 10).toFixed(1) + '% of one core');
process.exit(failed ? 1 : 0);
