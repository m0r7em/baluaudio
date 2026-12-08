// baluaudio's listening core: no browser APIs, so it runs in the audio worklet, in the
// script-processor fallback and in Node tests alike.
//
// Sound is delayed by a short look-ahead. While it waits, each ~5 ms hop is measured and
// turned into a gain: voices are lifted slowly toward a comfortable level, loud sounds are
// turned down along a ramp that finishes before they reach the ear.
(function (root) {
  'use strict';

  const DB_FLOOR = -100;
  const toDb = (power) => (power > 1e-10 ? 10 * Math.log10(power) : DB_FLOOR);
  const fromDb = (db) => Math.pow(10, db / 20);
  const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const ramp = (x, lo, hi) => {
    const t = clamp((x - lo) / (hi - lo), 0, 1);
    return t * t * (3 - 2 * t);
  };

  class Biquad {
    constructor(type, freq, q, fs) {
      const w = (2 * Math.PI * Math.min(freq, fs * 0.45)) / fs;
      const c = Math.cos(w);
      const alpha = Math.sin(w) / (2 * q);
      let b0, b1, b2;
      if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; }
      else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
      else { b0 = alpha; b1 = 0; b2 = -alpha; } // band-pass, 0 dB at its centre
      const a0 = 1 + alpha;
      this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
      this.a1 = (-2 * c) / a0; this.a2 = (1 - alpha) / a0;
      this.z1 = 0; this.z2 = 0;
    }
    run(x) {
      const y = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * y + this.z2 + 1e-20;
      this.z2 = this.b2 * x - this.a2 * y;
      return y;
    }
  }

  const DEFAULTS = {
    enabled: true,
    soften: 0.6,     // 0..1 how firmly loud sounds are turned down
    lift: 0.6,       // 0..1 how far conversation is turned up
    clarity: true,   // a little extra presence while someone speaks
    target: -23,     // where conversation should sit, dBFS
    volume: 1,       // the player's own volume, so levels are judged before it
    ai: false,       // let the voice model decide who's talking, once it's loaded
  };

  class Leveller {
    constructor(fs, params) {
      this.fs = fs;
      this.params = Object.assign({}, DEFAULTS);
      this.ears = null;       // the voice model, or null for the built-in rules
      this.earsError = '';
      this.earsStep = 0;
      this.aiRaw = 0;
      this.ruleRaw = 0;
      this.set(params || {});
      this.hopSize = Math.round(fs * 0.00533 / 16) * 16;
      this.hopRate = fs / this.hopSize;
      this.lookHops = Math.max(4, Math.round(0.06 * this.hopRate));
      // Level measured over hop k is known at the end of k; the ramp needs lookHops more.
      this.delay = this.hopSize * (this.lookHops + 1);
      this.latency = this.delay / fs;
      this.lines = [];
      this.presence = [];
      this.delayPos = 0;

      this.fHp = new Biquad('hp', 40, 0.707, fs);
      this.fV1 = new Biquad('hp', 250, 0.707, fs);
      this.fV2 = new Biquad('lp', 3800, 0.707, fs);
      this.fLow = new Biquad('lp', 160, 0.707, fs);
      this.fHigh = new Biquad('hp', 5200, 0.707, fs);
      this.fP1 = new Biquad('lp', 1100, 0.707, fs);
      this.fP2 = new Biquad('hp', 70, 0.707, fs);

      this.acc = { all: 0, voice: 0, low: 0, high: 0, peak: 0, n: 0 };

      // Pitch listener: ~8 kHz copy of the voice, checked every ~32 ms.
      this.pDec = Math.max(1, Math.round(fs / 8000));
      this.pFs = fs / this.pDec;
      this.pCount = 0;
      this.pLen = Math.round(this.pFs * 0.04);
      this.pMaxLag = Math.round(this.pFs / 75);
      this.pMinLag = Math.round(this.pFs / 420);
      this.pBuf = new Float32Array(this.pLen + this.pMaxLag);
      this.pFrame = new Float32Array(this.pLen + this.pMaxLag);
      this.pPos = 0;
      this.pHop = Math.round(this.pFs * 0.032);
      this.pSince = 0;

      // One second of hop envelope and pitch frames.
      this.envLen = Math.round(this.hopRate);
      this.envDb = new Float32Array(this.envLen).fill(DB_FLOOR);
      this.envPos = 0;
      this.pitLen = 32;
      this.pitch = new Float32Array(this.pitLen); // semitones, 0 = none
      this.pitR = new Float32Array(this.pitLen);
      this.pitDb = new Float32Array(this.pitLen).fill(DB_FLOOR);
      this.pitPos = 0;
      this.mFast = 0; this.mSlow = 0; this.mMod = 0; this.mMean = 1e-9;
      this.sumAll = 0; this.sumVoice = 0; this.sumLow = 0; this.sumHigh = 0;

      this.speech = 0;        // smoothed 0..1
      this.speechRaw = 0;
      this.voiceHold = 0;
      this.voiceDb = DB_FLOOR; // level of the voice right now
      this.unheard = 0;
      this.sinceBlast = 99;
      this.sinceVoice = 99;
      this.fresh = 0;
      this.anchor = this.params.target; // slow level of conversation in this title
      this.heard = this.params.target; // the same, after lifting
      this.anchorSeen = 0;
      this.fastDb = DB_FLOOR;
      this.slowDb = -45;
      this.boost = 0;
      this.duckNeed = new Float32Array(this.lookHops + 1);
      this.duckPos = 0;
      this.duckEnv = 0;
      this.loudHold = 0;
      this.box = new Float32Array(this.lookHops);
      this.boxPos = 0;
      this.boxSum = 0;
      this.duck = 0;
      this.gainFrom = 1; this.gainTo = 1; this.gainI = 0;
      this.presFrom = 0; this.presTo = 0;
      this.blend = this.params.enabled ? 1 : 0;
      this.hopI = 0;

      this.state = 'quiet';
      this.silence = 0;
      this.deepest = 0;
      this.stats = { loud: 0, voice: 0, deepest: 0 };
      this._inLoud = false; this._inVoice = false; this._clear = 0; this._mute = 0;
      this.inPow = 0; this.outPow = 0; this.mtIn = 0; this.mtOut = 0; this.mtN = 0;
    }

    set(params) {
      for (const k of Object.keys(params)) if (k !== 'model') this.params[k] = params[k];
      if (params.model && !this.ears) this.hearWith(params.model);
    }

    // model: the model file's bytes, or anything that answers like core/voice.js.
    hearWith(model) {
      try {
        this.ears = model.push ? model : new root.BaluaudioVoice(model, this.fs);
        this.earsError = '';
      } catch (e) {
        this.ears = null;
        this.earsError = String(e.message || e);
      }
    }

    // The model decides only while it's wanted, loaded and answering sensibly.
    get thinking() { return !!(this.params.ai && this.ears && !this.ears.broken && this.ears.answers > 3); }

    _channels(n) {
      while (this.lines.length < n) {
        this.lines.push(new Float32Array(this.delay));
        this.presence.push(new Biquad('bp', 2600, 0.8, this.fs));
      }
    }

    // input/output: arrays of Float32Array channels, n samples.
    process(input, output, n) {
      const nc = Math.min(input.length, output.length);
      this._channels(nc);
      const acc = this.acc;
      const size = this.hopSize;
      const ears = this.params.ai ? this.ears : null;
      const level = 1 / Math.max(this.params.volume, 0.02);
      for (let i = 0; i < n; i++) {
        // --- listen ---
        let sum = 0, pk = 0, voice = 0;
        for (let c = 0; c < nc; c++) {
          const x = input[c][i];
          sum += x * x;
          const ax = x < 0 ? -x : x;
          if (ax > pk) pk = ax;
        }
        if (nc >= 6) voice = input[2][i] + 0.35 * (input[0][i] + input[1][i]); // centre carries dialogue
        else if (nc === 2) voice = 0.5 * (input[0][i] + input[1][i]);
        else if (nc) voice = input[0][i];
        const h = this.fHp.run(voice);
        if (ears) {
          ears.push(h * level);
          if (++this.earsStep >= 128) { this.earsStep = 0; ears.tick(); }
        }
        const v = this.fV2.run(this.fV1.run(h));
        const lo = this.fLow.run(h);
        const hi = this.fHigh.run(h);
        acc.all += nc === 2 ? sum * 0.5 : nc >= 6 ? sum * 0.7 : sum;
        acc.voice += v * v;
        acc.low += lo * lo;
        acc.high += hi * hi;
        if (pk > acc.peak) acc.peak = pk;

        const p = this.fP2.run(this.fP1.run(h));
        if (++this.pCount >= this.pDec) {
          this.pCount = 0;
          this.pBuf[this.pPos] = p;
          this.pPos = (this.pPos + 1) % this.pBuf.length;
          this.pSince++;
        }

        // --- play, late by the look-ahead ---
        const t = this.gainI / size;
        const g = this.gainFrom + (this.gainTo - this.gainFrom) * t;
        const pr = this.presFrom + (this.presTo - this.presFrom) * t;
        let so = 0;
        for (let c = 0; c < nc; c++) {
          const line = this.lines[c];
          const d = line[this.delayPos];
          line[this.delayPos] = input[c][i];
          let y = d * g;
          const b = this.presence[c].run(d);
          if (pr > 1e-4) y += b * g * pr;
          if (this.blend > 0) y = y > 0.985 ? 0.985 : y < -0.985 ? -0.985 : y;
          output[c][i] = y;
          so += y * y;
        }
        this.mtOut += nc === 2 ? so * 0.5 : so;
        this.delayPos++;
        if (this.delayPos >= this.delay) this.delayPos = 0;
        this.gainI++;

        if (++acc.n >= size) this._hop();
      }
    }

    _hop() {
      const a = this.acc;
      const vol = Math.max(this.params.volume, 0.02);
      const comp = 1 / (vol * vol);
      const all = (a.all / a.n) * comp;
      const voice = (a.voice / a.n) * comp;
      const low = (a.low / a.n) * comp;
      const high = (a.high / a.n) * comp;
      const peakDb = a.peak > 1e-6 ? 20 * Math.log10(a.peak / vol) : DB_FLOOR;
      this.mtIn += a.all;
      this.mtN += a.n;
      this.silence = a.peak < 1e-7 ? this.silence + 1 / this.hopRate : 0;
      a.all = a.voice = a.low = a.high = a.peak = a.n = 0;

      const db = toDb(all);
      const vdb = toDb(voice);
      const hr = this.hopRate;

      // Levels over several spans.
      this.fastDb = db > this.fastDb ? db : this.fastDb + (db - this.fastDb) * 0.16;
      const k1 = 1 / hr;                       // ~1 s
      this.sumAll += (all - this.sumAll) * k1;
      this.sumVoice += (voice - this.sumVoice) * k1;
      this.sumLow += (low - this.sumLow) * k1;
      this.sumHigh += (high - this.sumHigh) * k1;
      this.slowDb += (Math.max(db, -60) - this.slowDb) * (1 / (hr * 3));

      this.envDb[this.envPos] = vdb;
      this.envPos = (this.envPos + 1) % this.envLen;

      // Syllables: how strongly the voice band swells 2-9 times a second.
      const amp = Math.sqrt(voice);
      this.mFast += (amp - this.mFast) * Math.min(1, (2 * Math.PI * 9) / hr);
      this.mSlow += (amp - this.mSlow) * Math.min(1, (2 * Math.PI * 2) / hr);
      const mod = this.mFast - this.mSlow;
      this.mMod += (mod * mod - this.mMod) * k1;
      this.mMean += (amp - this.mMean) * k1;

      if (this.pSince >= this.pHop) { this.pSince = 0; this._pitch(vdb); this._judge(vdb); }

      // Speech confidence: in quickly, out slowly, so pauses between words don't count.
      const ai = this.thinking;
      if (ai) {
        // The model answers every 32 ms; hold each yes briefly so gaps between words don't flicker.
        this.aiRaw = Math.max(this.ears.p, this.aiRaw - 2.2 / hr);
        this.speechRaw = this.aiRaw;
      } else {
        this.aiRaw = 0;
        this.speechRaw = this.ruleRaw;
      }
      const target = this.speechRaw;
      const rise = ai ? 0.1 : 0.16, fall = ai ? 0.4 : 0.7;
      this.speech += (target - this.speech) * (target > this.speech ? 1 / (hr * rise) : 1 / (hr * fall));

      const isVoice = this.speech > 0.5;
      // Someone starts talking after a pause: judge this voice afresh, not by the last one.
      if (isVoice && this.speechRaw > 0.4) {
        if (this.sinceVoice > 1) { this.voiceDb = DB_FLOOR; this.fresh = 0.5; }
        this.sinceVoice = 0;
      } else this.sinceVoice += 1 / hr;
      this.fresh = Math.max(0, this.fresh - 1 / hr);
      const lively = vdb > Math.max(-58, this.voiceDb - 14);
      const over = db - this.voiceDb;
      const blastNow = this.voiceDb > DB_FLOOR + 1 && over > 9 && db > -32;
      if (isVoice && !lively) {
        // Talk carried on far below the level we remembered: let go of it.
        this.unheard += 1 / hr;
        if (this.unheard > 0.5 && vdb > -62) this.voiceDb = Math.max(vdb, this.voiceDb - 30 / hr);
      } else if (lively) this.unheard = 0;
      if (isVoice && this.speechRaw > 0.4 && lively) {
        // Voice level: energy over roughly half a second of actual sound. A blast over the
        // talk isn't the talk, so it barely counts.
        if (this.voiceDb <= DB_FLOOR + 1) this.voiceDb = db;
        const p = Math.pow(10, this.voiceDb / 10);
        this.voiceDb = toDb(p + (Math.min(all, voice * 4) - p) * (1 / (hr * (blastNow ? 12 : this.fresh > 0 ? 0.2 : 0.5))));
        const w = this.anchorSeen < 4 ? 1 / (hr * 2) : 1 / (hr * 20);
        this.anchor = clamp(this.anchor + (this.voiceDb - this.anchor) * w, -45, -14);
        this.heard += (this.voiceDb + this.boost - this.heard) * w;
        this.anchorSeen += 1 / hr;
      }

      // --- conversation up ---
      const P = this.params;
      const maxBoost = 15 * P.lift;
      let want = 0;
      if (isVoice && this.speechRaw > 0.3) this.voiceHold = 1.2;
      else this.voiceHold = Math.max(0, this.voiceHold - (this.speechRaw < 0.1 && this.sinceBlast < 2.5 ? 4 : 1) / hr);
      this.sinceBlast = blastNow ? 0 : this.sinceBlast + 1 / hr;
      if (this.voiceHold > 0 && this.voiceDb > -62) {
        want = clamp((P.target - this.voiceDb) * Math.min(1, 0.55 + 0.5 * P.lift), 0, maxBoost);
        if (isVoice) want *= ramp(this.speech, 0.35, 0.7);
      }
      const voiceOn = this.voiceHold > 0;
      if (!blastNow) {
        // Only fresh evidence of a voice may push the lift up; memory alone just holds it.
        const up = this.speechRaw > 0.4 ? 14 / hr : 0;
        const down = (this.speechRaw < 0.3 && this.duckEnv < 6 && this.sinceBlast < 2.5 ? 26 : this.speechRaw < 0.15 ? 9 : 5) / hr;
        const step = want > this.boost ? up : down;
        this.boost += clamp(want - this.boost, -step, step);
      } // a blast in mid-sentence: hold the lift still, the softening below allows for it

      // --- loud sounds down ---
      let need = 0;
      // Loud is judged against how loud conversation really comes out in this title.
      const ref = this.anchorSeen > 2 ? clamp(this.heard, P.target - 4.5, -14) : P.target;
      const headroom = lerp(16, 2.5, Math.pow(P.soften, 0.8));
      // Steady music may play a little louder than something sudden.
      const ceiling = ref + headroom + 3 * (1 - ramp(this.fastDb - this.slowDb, 3, 9));
      const level = this.fastDb + this.boost;
      const burst = this.fastDb - Math.max(this.slowDb, this.anchorSeen > 2 ? this.anchor : -60);
      if (P.soften > 0.01) {
        const speechLike = this.speech * (1 - ramp(over, 5, 10));
        const slope = lerp(lerp(0.6, 0.96, Math.pow(P.soften, 0.8)), 0.4, speechLike);
        if (level > ceiling) need = (level - ceiling) * slope;
        // Sudden jumps well above what's been playing get an extra pull.
        const sudden = ramp(burst, 8, 18) * (1 - speechLike) * 5 * P.soften;
        need += sudden * ramp(this.fastDb - ref, 3, 11);
        need = Math.min(need, lerp(8, 26, P.soften));
      }
      // A softened bang may come down to the conversation, never underneath it.
      need = Math.min(need, Math.max(0, level - ref - 1.5));
      const peakOver = peakDb + this.boost + (P.clarity ? 1.2 * this.speech : 0) + 20 * Math.log10(vol) - need + 1;
      if (peakOver > 0) need += peakOver;

      this.duckNeed[this.duckPos] = need;
      this.duckPos = (this.duckPos + 1) % this.duckNeed.length;
      let held = 0;
      for (let i = 0; i < this.duckNeed.length; i++) if (this.duckNeed[i] > held) held = this.duckNeed[i];
      if (held >= this.duckEnv) { this.duckEnv = held; this.loudHold = 0.12; }
      else if (this.loudHold > 0) this.loudHold -= 1 / hr;
      else {
        // Come back faster when somebody is already talking again.
        const rate = (isVoice && level < ceiling ? 26 : 13) + 2 * (this.duckEnv - held);
        this.duckEnv = Math.max(held, this.duckEnv - rate / hr);
      }
      this.boxSum += this.duckEnv - this.box[this.boxPos];
      this.box[this.boxPos] = this.duckEnv;
      this.boxPos = (this.boxPos + 1) % this.box.length;
      if (this.boxPos === 0) { // keep rounding errors from piling up
        this.boxSum = 0;
        for (let i = 0; i < this.box.length; i++) this.boxSum += this.box[i];
      }
      this.duck = Math.max(0, this.boxSum / this.box.length);

      this.blend += clamp((P.enabled ? 1 : 0) - this.blend, -3 / hr, 3 / hr);
      const total = (this.boost - this.duck) * this.blend;
      this.gainFrom = this.gainTo;
      this.gainTo = fromDb(total);
      this.presFrom = this.presTo;
      const presWant = P.clarity ? (fromDb(3) - 1) * ramp(this.speech, 0.4, 0.8) * this.blend * Math.min(1, P.lift * 1.6) : 0;
      this.presTo += clamp(presWant - this.presTo, -2 / hr, 2 / hr);
      this.gainI = 0;
      this.total = total;

      // --- what to tell the person ---
      const loud = this.duck > 2.5;
      if (loud) this.state = 'loud';
      else if (voiceOn && this.speech > 0.35) this.state = 'voice';
      else this.state = this.slowDb < -52 ? 'quiet' : 'steady';
      if (loud && !this._inLoud) { this._inLoud = true; if (P.enabled) this.stats.loud++; }
      this._clear = loud ? 0 : this._clear + 1 / hr;
      if (this._clear > 0.6) this._inLoud = false;
      const lifted = this.boost > 1.5 && voiceOn;
      if (lifted && !this._inVoice) { this._inVoice = true; if (P.enabled) this.stats.voice++; }
      this._mute = lifted ? 0 : this._mute + 1 / hr;
      if (this._mute > 2.5) this._inVoice = false;
      if (P.enabled && this.duck > this.stats.deepest) this.stats.deepest = this.duck;
    }

    _pitch(vdb) {
      const N = this.pBuf.length, f = this.pFrame, L = this.pLen;
      for (let i = 0, j = this.pPos; i < N; i++) { f[i] = this.pBuf[j]; if (++j === N) j = 0; }
      const off = this.pMaxLag;
      let e0 = 1e-12;
      for (let i = 0; i < L; i++) e0 += f[off + i] * f[off + i];
      let best = 0, lag = 0, prev = 0, prev2 = 0;
      const global = { r: 0, l: 0 };
      for (let k = this.pMinLag; k <= this.pMaxLag; k++) {
        let s = 0, e = 1e-12;
        for (let i = 0; i < L; i += 1) {
          const y = f[off + i - k];
          s += f[off + i] * y;
          e += y * y;
        }
        const r = s / Math.sqrt(e0 * e);
        if (prev > prev2 && prev >= r) { // a local peak at k-1
          if (prev > global.r) { global.r = prev; global.l = k - 1; }
          if (best === 0 || prev > best * 1.08) { best = prev; lag = k - 1; } // prefer short lags
        }
        prev2 = prev; prev = r;
      }
      const voiced = best > 0.45 && e0 / L > 1e-9;
      this.pitR[this.pitPos] = clamp(best, 0, 1);
      this.pitch[this.pitPos] = voiced ? 12 * Math.log2(this.pFs / lag) : 0;
      this.pitDb[this.pitPos] = vdb;
      this.pitPos = (this.pitPos + 1) % this.pitLen;
    }

    // Is somebody talking? Judged on about a second of sound.
    _judge(vdb) {
      const bandRatio = this.sumVoice / (this.sumAll + 1e-12);
      const lowRatio = this.sumLow / (this.sumAll + 1e-12);
      const highRatio = this.sumHigh / (this.sumAll + 1e-12);
      const modDepth = Math.sqrt(this.mMod) / (this.mMean + 1e-9);

      // Gaps: share of the second that sits well under its own average.
      let mean = 0, quiet = 0, n = 0, top = DB_FLOOR;
      for (let i = 0; i < this.envLen; i++) { mean += this.envDb[i]; if (this.envDb[i] > top) top = this.envDb[i]; }
      mean /= this.envLen;
      const thr = top - 13;
      for (let i = 0; i < this.envLen; i += 2) { n++; if (this.envDb[i] < thr) quiet++; }
      const gaps = quiet / n;

      let voiced = 0, moves = 0, pairs = 0, jump = 0, still = 0, rSum = 0, counted = 0;
      let p1 = 0;
      for (let i = 0; i < this.pitLen; i++) {
        const j = (this.pitPos + i) % this.pitLen;
        const p = this.pitch[j];
        rSum += this.pitR[j];
        if (this.pitDb[j] < top - 25) { p1 = 0; continue; }
        counted++;
        if (p > 0) {
          voiced++;
          if (p1 > 0) {
            const d = Math.abs(p - p1);
            pairs++;
            if (d < 0.12) still++;
            else if (d < 2.5) moves += 1;
            else jump++;
          }
        }
        p1 = p;
      }
      const voicedShare = counted ? voiced / counted : 0;
      const glide = pairs ? moves / pairs : 0;
      const steady = pairs ? still / pairs : 0;

      this.feat = { bandRatio, lowRatio, highRatio, modDepth, gaps, voicedShare, glide, steady, mean, top };

      if (top < -62) { this.ruleRaw = 0; return; }
      // Each trait votes; voices need several at once.
      let s = -2.6;
      s += 2.0 * ramp(bandRatio, 0.12, 0.5);
      s += 2.2 * ramp(modDepth, 0.16, 0.42);
      s += 2.2 * ramp(voicedShare, 0.12, 0.42);
      s += 2.0 * ramp(glide, 0.2, 0.6);
      s += 1.0 * ramp(gaps, 0.08, 0.35);
      s -= 2.6 * ramp(lowRatio, 0.5, 0.85);
      s -= 1.6 * ramp(highRatio, 0.35, 0.7);
      s -= 4.2 * ramp(steady, 0.42, 0.75); // held or stepped notes: music
      s -= 1.6 * (1 - ramp(glide, 0.06, 0.25));
      s -= 1.6 * (1 - ramp(voicedShare, 0.05, 0.2));
      s -= 2.0 * (1 - ramp(modDepth, 0.08, 0.2));
      this.ruleRaw = 1 / (1 + Math.exp(-1.5 * (s - 1.6)));
    }

    // Numbers for the meters; call about 20-30 times a second.
    telemetry() {
      const n = Math.max(1, this.mtN);
      const vol = Math.max(this.params.volume, 0.02);
      const t = {
        inDb: clamp(toDb(this.mtIn / n / (vol * vol)), DB_FLOOR, 6),
        outDb: clamp(toDb(this.mtOut / n / (vol * vol)), DB_FLOOR, 6),
        gain: this.total || 0,
        boost: this.boost * this.blend,
        duck: this.duck * this.blend,
        speech: this.speech,
        state: this.params.enabled ? this.state : 'off',
        silence: this.silence,
        ears: this.thinking ? 'ai' : 'rules',
        earsError: this.earsError || (this.ears && this.ears.broken ? 'the model stopped making sense' : ''),
        stats: { loud: this.stats.loud, voice: this.stats.voice, deepest: this.stats.deepest },
      };
      this.mtIn = this.mtOut = 0;
      this.mtN = 0;
      return t;
    }
  }

  Leveller.DEFAULTS = DEFAULTS;
  root.BaluaudioLeveller = Leveller;
  if (typeof module !== 'undefined' && module.exports) module.exports = Leveller;
})(typeof globalThis !== 'undefined' ? globalThis : self);
