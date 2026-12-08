// Plain test signals for the checks in levels.js: a blast and a string pad, made from arithmetic.
// They only stand in for one ingredient at a time (a bang over real speech, music under it);
// whole scenes come from the reference recording (see reference.js).
'use strict';

/** Small seeded random generator, so every run hears the same noise. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A bang: filtered noise that dies away; deep ones add a falling low body, like an explosion. */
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

/** A slow string pad moving through three chords, faded in and out. */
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

module.exports = { boom, pad };
