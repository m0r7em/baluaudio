// A 24-second sample scene made entirely from arithmetic: two people murmuring, a string
// pad, a door slam, an explosion, and quiet talk again. Used by the Try it page and tests.
(function (root) {
  'use strict';

  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const VOWELS = [
    [730, 1090, 2440], [270, 2290, 3010], [570, 840, 2410], [530, 1840, 2480],
    [300, 870, 2240], [660, 1720, 2410], [440, 1020, 2240], [390, 1990, 2550],
  ];

  function resonator(fs) {
    let y1 = 0, y2 = 0;
    return (x, f, bw) => {
      const r = Math.exp((-Math.PI * bw) / fs);
      const b = 2 * r * Math.cos((2 * Math.PI * f) / fs);
      const c = -r * r;
      const y = (1 - b - c) * x + b * y1 + c * y2;
      y2 = y1; y1 = y;
      return y;
    };
  }

  // Wordless murmured speech: glottal pulses through moving vowel shapes, with breathy consonants.
  function murmur(fs, seconds, pitch, scale, seed) {
    const out = new Float32Array(Math.round(fs * seconds));
    const rand = rng(seed);
    const r1 = resonator(fs), r2 = resonator(fs), r3 = resonator(fs), rc = resonator(fs);
    const syl = [];
    let t = 0.05;
    let word = 0;
    while (t < seconds - 0.3) {
      const len = 0.13 + rand() * 0.12;
      syl.push({ t, len, v: VOWELS[(rand() * VOWELS.length) | 0], cons: rand(), accent: rand() });
      t += len + 0.02;
      if (++word > 2 + rand() * 3) { word = 0; t += rand() < 0.3 ? 0.28 : 0.07; }
    }
    let phase = 0, si = 0, f1 = 500, f2 = 1500, f3 = 2400, env = 0;
    for (let i = 0; i < out.length; i++) {
      const now = i / fs;
      while (si < syl.length - 1 && now >= syl[si].t + syl[si].len) si++;
      const s = syl[si];
      const u = (now - s.t) / s.len;
      const inside = u >= 0 && u < 1;
      const phrase = 1 + 0.14 * Math.sin(now * 1.9 + seed) - 0.05 * (u > 0 ? u : 0) + (s.accent > 0.6 ? 0.12 * Math.sin(Math.PI * Math.min(1, Math.max(0, u))) : 0);
      const f0 = pitch * phrase * (1 + 0.008 * Math.sin(now * 31));
      phase += f0 / fs;
      if (phase >= 1) phase -= 1;
      const glottal = phase < 0.6 ? Math.sin((Math.PI * phase) / 0.6) ** 2 : 0;
      const dg = glottal - 0.3;
      const noise = rand() * 2 - 1;
      const target = inside ? Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.6 : 0;
      env += ((target || 0) - env) * (1 / (fs * 0.012));
      const k = 1 / (fs * 0.025);
      f1 += (s.v[0] * scale - f1) * k; f2 += (s.v[1] * scale - f2) * k; f3 += (s.v[2] * scale - f3) * k;
      const src = (dg + noise * 0.04) * env;
      let y = r1(src, f1, 80) + 0.55 * r2(src, f2, 110) + 0.3 * r3(src, f3, 160);
      if (inside && u < 0.22 && s.cons > 0.35) y += rc(noise, 3200 + 1800 * s.cons, 1600) * 0.35;
      out[i] = y;
    }
    return out;
  }

  function boom(fs, seconds, seed, deep) {
    const out = new Float32Array(Math.round(fs * seconds));
    const rand = rng(seed);
    let lp1 = 0, lp2 = 0, hp = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / fs;
      const n = rand() * 2 - 1;
      const cut = (deep ? 2600 : 5200) * Math.exp(-t * (deep ? 2.2 : 9)) + (deep ? 130 : 260);
      const k = 1 - Math.exp((-2 * Math.PI * cut) / fs);
      lp1 += (n - lp1) * k; lp2 += (lp1 - lp2) * k;
      hp += (lp2 - hp) * (2 * Math.PI * 25) / fs;
      const att = Math.min(1, t / 0.004);
      const body = deep ? Math.sin(2 * Math.PI * (38 + 30 * Math.exp(-t * 6)) * t) * Math.exp(-t * 1.7) * 0.5 : 0;
      const crackle = deep && rand() < 0.0009 * Math.exp(-t) ? n * 0.8 : 0;
      out[i] = Math.tanh(((lp2 - hp) * (deep ? 3.2 : 2.6) * Math.exp(-t * (deep ? 1.25 : 7)) + body + crackle) * att * 1.5);
    }
    return out;
  }

  function pad(fs, seconds, seed) {
    const out = new Float32Array(Math.round(fs * seconds));
    const chords = [[110, 164.8, 220, 261.6], [98, 146.8, 196, 246.9], [87.3, 130.8, 174.6, 220]];
    const rand = rng(seed);
    const det = Array.from({ length: 24 }, () => [1 + (rand() - 0.5) * 0.006, rand()]);
    for (let i = 0; i < out.length; i++) {
      const t = i / fs;
      const ci = Math.min(chords.length - 1, Math.floor((t / seconds) * chords.length));
      let y = 0, d = 0;
      for (const f of chords[ci]) {
        for (let h = 1; h <= 3; h++) {
          const [m, p] = det[d++ % det.length];
          y += Math.sin(2 * Math.PI * (f * h * m * t + p)) / (h * h);
        }
      }
      out[i] = (y / 5) * Math.min(1, t / 1.2) * Math.min(1, (seconds - t) / 1.2);
    }
    return out;
  }

  const rms = (a) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * a[i];
    return Math.sqrt(s / a.length) || 1e-9;
  };
  const mix = (to, what, at, gain, from) => {
    for (let i = 0; i < what.length && at + i < to.length; i++) to[at + i] += what[i] * gain;
  };
  const dB = (x) => Math.pow(10, x / 20);

  const MARKS = [
    { t: 0.4, end: 5.4, kind: 'voice', label: 'Quiet talk' },
    { t: 5.6, end: 8.2, kind: 'loud', label: 'Explosion' },
    { t: 9.0, end: 13.0, kind: 'voice', label: 'Whispering' },
    { t: 13.2, end: 14.0, kind: 'loud', label: 'Door slam' },
    { t: 15.6, end: 18.4, kind: 'steady', label: 'Music' },
    { t: 18.6, end: 20.6, kind: 'voice', label: 'Talk again' },
    { t: 20.6, end: 23.4, kind: 'loud', label: 'Two blasts' },
  ];

  function buildScene(fs) {
    const seconds = 24;
    const L = new Float32Array(Math.round(fs * seconds));
    const R = new Float32Array(L.length);
    const rand = rng(7);
    let air = 0;
    for (let i = 0; i < L.length; i++) { air += ((rand() * 2 - 1) - air) * 0.05; L[i] = air * 0.004; R[i] = air * 0.004; }
    const put = (src, at, level, pan) => {
      const g = dB(level) / rms(src);
      mix(L, src, Math.round(at * fs), g * Math.cos(pan * Math.PI / 2) * 1.414);
      mix(R, src, Math.round(at * fs), g * Math.sin(pan * Math.PI / 2) * 1.414);
    };
    const peakPut = (src, at, peak, pan) => {
      let m = 1e-9;
      for (const x of src) m = Math.max(m, Math.abs(x));
      mix(L, src, Math.round(at * fs), (dB(peak) / m) * Math.min(1, 1.5 - pan));
      mix(R, src, Math.round(at * fs), (dB(peak) / m) * Math.min(1, 0.5 + pan));
    };
    put(murmur(fs, 2.6, 112, 1, 3), 0.4, -36, 0.5);
    put(murmur(fs, 2.2, 196, 1.15, 11), 3.2, -37, 0.5);
    peakPut(boom(fs, 3.2, 5, true), 5.6, -0.6, 0.45);
    put(murmur(fs, 2, 190, 1.15, 23), 9.0, -42, 0.5);
    put(murmur(fs, 2, 108, 1, 31), 11.1, -41, 0.5);
    peakPut(boom(fs, 0.8, 9, false), 13.2, -1.5, 0.6);
    put(pad(fs, 4.2, 4), 14.3, -27, 0.5);
    put(murmur(fs, 2.1, 190, 1.15, 31), 18.5, -35, 0.5);
    peakPut(boom(fs, 1.5, 15, true), 20.7, -1, 0.3);
    peakPut(boom(fs, 2.4, 16, true), 21.4, -0.6, 0.7);
    for (let i = 0; i < L.length; i++) {
      L[i] = Math.max(-0.98, Math.min(0.98, L[i]));
      R[i] = Math.max(-0.98, Math.min(0.98, R[i]));
    }
    return { left: L, right: R, seconds, marks: MARKS };
  }

  root.BaluaudioScene = { buildScene, murmur, boom, pad, MARKS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.BaluaudioScene;
})(typeof globalThis !== 'undefined' ? globalThis : self);
