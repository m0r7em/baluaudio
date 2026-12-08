// Runs the listening core over the reference recording, real recorded speech and test signals.
'use strict';
const fs = require('fs');
const path = require('path');
const Leveller = require('../extension/core/leveller.js');
const Reference = require('./reference.js');
const Signals = require('./signals.js');
const FS = 48000;
const VERBOSE = process.argv.includes('-v');
let failed = 0;

const db = (x) => 20 * Math.log10(x + 1e-9);
const rms = (a, s, e) => {
  let t = 0;
  for (let i = s; i < e; i++) t += a[i] * a[i];
  return Math.sqrt(t / Math.max(1, e - s));
};
function run(L, R, params, rate = FS) {
  const lv = new Leveller(rate, params);
  const oL = new Float32Array(L.length), oR = new Float32Array(L.length);
  const log = [];
  for (let i = 0; i + 128 <= L.length; i += 128) {
    lv.process([L.subarray(i, i + 128), R.subarray(i, i + 128)], [oL.subarray(i, i + 128), oR.subarray(i, i + 128)], 128);
    log.push({ t: i / rate, boost: lv.boost, duck: lv.duck, speech: lv.speech, raw: lv.speechRaw, state: lv.state, f: lv.feat });
  }
  return { oL, oR, log, lv };
}
const mean = (log, a, b, k) => {
  const r = log.filter((x) => x.t >= a && x.t < b);
  return r.reduce((s, x) => s + x[k], 0) / r.length;
};
function check(name, ok, info) {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${info}`);
}
function show(title, log, step = 0.5) {
  if (!VERBOSE) return;
  console.log('--', title);
  for (let t = 0; t < log[log.length - 1].t; t += step) {
    const x = log.find((y) => y.t >= t);
    const f = x.f || {};
    console.log(t.toFixed(1), x.state.padEnd(6), 'sp', x.speech.toFixed(2), '+', x.boost.toFixed(1), '-', x.duck.toFixed(1),
      ['bandRatio', 'lowRatio', 'highRatio', 'modDepth', 'gaps', 'voicedShare', 'glide', 'steady'].map((k) => k + '=' + (f[k] || 0).toFixed(2)).join(' '));
  }
}
function readWav(file) {
  const b = fs.readFileSync(file);
  let p = 12, fmt = null;
  while (p < b.length - 8) {
    const id = b.toString('ascii', p, p + 4), n = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') {
      const N = Math.min(n, b.length - p - 8) / 2 / fmt.ch;
      const out = new Float32Array(N);
      for (let i = 0; i < N; i++) out[i] = b.readInt16LE(p + 8 + i * 2 * fmt.ch) / 32768;
      return { data: out, rate: fmt.rate };
    }
    p += 8 + n + (n & 1);
  }
}
const scaled = (a, level) => {
  const g = Math.pow(10, level / 20) / rms(a, 0, a.length);
  return a.map((x) => x * g);
};

// 1. The reference recording, checked mark by mark: talk lifted, blasts softened, music alone.
{
  const s = Reference.load(FS);
  const r = run(s.left, s.right, {});
  show('reference', r.log);
  const d = r.lv.delay;
  const inL = (a, b) => db(rms(s.left, Math.round(a * FS), Math.round(b * FS)));
  const outL = (a, b) => db(rms(r.oL, Math.round(a * FS) + d, Math.round(b * FS) + d));
  const gain = (m) => outL(m.t, m.end) - inL(m.t, m.end);
  const at = (m) => `${m.label} at ${m.t.toFixed(1)} s`;
  check('reference has marks', s.marks.length > 0, `${s.marks.length} in ${s.seconds.toFixed(0)} s`);
  for (const m of s.marks) {
    const g = gain(m);
    if (m.kind === 'quiet') check(`${at(m)} is lifted`, g > 4, g.toFixed(1) + ' dB');
    if (m.kind === 'talk') check(`${at(m)} keeps its level`, Math.abs(g) < 2, g.toFixed(1) + ' dB');
    if (m.kind === 'loud') {
      check(`${at(m)} is softened`, g < -4, g.toFixed(1) + ' dB');
      const first = outL(m.t, m.t + 0.05) - inL(m.t, m.t + 0.05);
      check(`${at(m)}, its first 50 ms too`, first < -3, first.toFixed(1) + ' dB');
    }
    if (m.kind === 'steady') check(`${at(m)} is left alone`, Math.abs(g) < 1.5, g.toFixed(1) + ' dB');
  }
  // How far the loudest blast sticks out above the talk, before and after.
  const of = (kinds, f) => s.marks.filter((m) => kinds.includes(m.kind)).map((m) => f(m.t, m.end));
  const before = Math.max(...of(['loud'], inL)) - Math.max(...of(['talk', 'quiet'], inL));
  const after = Math.max(...of(['loud'], outL)) - Math.max(...of(['talk', 'quiet'], outL));
  check('gap between talk and blast shrinks', after < before - 4, `${before.toFixed(1)} -> ${after.toFixed(1)} dB`);
  let pk = 0;
  for (const x of r.oL) pk = Math.max(pk, Math.abs(x));
  check('never clips', pk <= 0.986, pk.toFixed(3));
  const off = run(s.left, s.right, { enabled: false });
  let diff = 0;
  for (let i = d; i < s.left.length; i++) diff = Math.max(diff, Math.abs(off.oL[i] - s.left[i - d]));
  check('switched off changes nothing', diff < 1e-5, diff.toExponential(1));
  const t0 = Date.now();
  run(s.left, s.right, {});
  const share = (Date.now() - t0) / (s.seconds * 10);
  check('light enough', share < 10, `${share.toFixed(1)}% of one core`);
}

// 2. Real recorded speech, if this computer has any (nothing is copied).
const dir = '/usr/share/sounds/alsa';
if (fs.existsSync(dir)) {
  const parts = fs.readdirSync(dir).filter((f) => /^(Front|Rear|Side)_/.test(f)).map((f) => readWav(path.join(dir, f)));
  const rate = parts[0].rate;
  const trim = (a) => {
    let s = 0, e = a.length - 1;
    while (s < e && Math.abs(a[s]) < 0.01) s++;
    while (e > s && Math.abs(a[e]) < 0.01) e--;
    return a.subarray(s, e);
  };
  const chunks = parts.map((p) => trim(p.data));
  const gap = Math.round(rate * 0.18);
  const len = chunks.reduce((n, c) => n + c.length + gap, 0);
  const talk = new Float32Array(len * 3);
  let at = 0;
  for (let k = 0; k < 3; k++) for (const c of chunks) { talk.set(c, at); at += c.length + gap; }
  const voice = scaled(talk, -38);
  const r = run(voice, voice, {}, rate);
  show('real speech', r.log);
  const end = voice.length / rate;
  check('real speech recognised', mean(r.log, 1.5, end, 'speech') > 0.6, mean(r.log, 1.5, end, 'speech').toFixed(2));
  check('real speech lifted', mean(r.log, 2, end, 'boost') > 5, mean(r.log, 2, end, 'boost').toFixed(1) + ' dB');
  // under a score, 8 dB below the voice, and in traffic-like noise
  const bed = scaled(Signals.pad(rate, end, 2), -46);
  const mixed = voice.map((x, i) => x + (bed[i] || 0));
  const m = run(mixed, mixed, {}, rate);
  show('speech over music', m.log, 1);
  check('speech over music recognised', mean(m.log, 1.5, end, 'speech') > 0.5, mean(m.log, 1.5, end, 'speech').toFixed(2));
  let lp = 0;
  const noisy = voice.map((x) => { lp += (Math.random() * 2 - 1 - lp) * 0.06; return x + lp * 0.02; });
  const q = run(noisy, noisy, {}, rate);
  show('speech in noise', q.log, 1);
  check('speech in noise recognised', mean(q.log, 1.5, end, 'speech') > 0.5, mean(q.log, 1.5, end, 'speech').toFixed(2));
  // a blast in the middle of talk
  const blast = Float32Array.from(voice);
  const bm = scaled(Signals.boom(rate, 2, 77, true), -12);
  const bAt = Math.round(6 * rate);
  for (let i = 0; i < bm.length; i++) blast[bAt + i] = Math.max(-0.98, Math.min(0.98, blast[bAt + i] + bm[i]));
  const b = run(blast, blast, {}, rate);
  const dd = b.lv.delay;
  const g = db(rms(b.oL, bAt + dd, bAt + dd + rate * 0.4)) - db(rms(blast, bAt, bAt + rate * 0.4));
  check('blast over talk softened', g < -6, g.toFixed(1) + ' dB');
  const back = mean(b.log, 10, 11, 'boost') - mean(b.log, 10, 11, 'duck');
  check('talk is back up afterwards', back > 4, back.toFixed(1) + ' dB');
  // ordinary loud-mastered talk must not be squashed
  const normal = scaled(talk, -22);
  const n = run(normal, normal, {}, rate);
  check('normal talk is not pumped', mean(n.log, 2, end, 'duck') < 2.5, mean(n.log, 2, end, 'duck').toFixed(1) + ' dB');
} else console.log('skip real speech: no recordings on this computer');

// 3. Things that are not conversation.
{
  const n = FS * 8;
  const cases = {
    'white noise': Float32Array.from({ length: n }, () => (Math.random() * 2 - 1) * 0.03),
    'string pad': scaled(Signals.pad(FS, 8, 6), -36),
    'steady tone': Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.05) * 0.02),
    'rain-like': (() => { let s = 0; return Float32Array.from({ length: n }, () => { s += (Math.random() * 2 - 1 - s) * 0.4; return s * 0.03; }); })(),
    'melody': Float32Array.from({ length: n }, (_, i) => {
      const t = i / FS, k = Math.floor(t * 3), u = t * 3 - k;
      const f = [262, 330, 392, 330, 440, 392, 349, 294][k % 8];
      return (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.3 * Math.sin(6 * Math.PI * f * t)) * Math.exp(-u * 2.5) * 0.04;
    }),
    'drum loop': (() => {
      const o = new Float32Array(n);
      for (let k = 0; k < 16; k++) {
        const h = Signals.boom(FS, 0.35, 100 + k, k % 2 === 0);
        for (let i = 0; i < h.length && k * FS / 2 + i < n; i++) o[k * FS / 2 + i] += h[i] * 0.06;
      }
      return o;
    })(),
  };
  for (const [name, x] of Object.entries(cases)) {
    const r = run(x, x, {});
    show(name, r.log, 1);
    const sp = mean(r.log, 2, 8, 'speech'), bo = mean(r.log, 2, 8, 'boost');
    check(`${name} is not taken for talk`, bo < 1.5, `speech ${sp.toFixed(2)}, lift ${bo.toFixed(1)} dB`);
  }
}
process.exit(failed ? 1 : 0);
