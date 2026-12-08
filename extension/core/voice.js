// Runs the Silero voice model (see ../model) in plain JavaScript: 32 ms of 16 kHz sound in, the
// chance that somebody is talking out. No browser APIs. The work for one answer is split over
// several small ticks, so it fits between audio blocks.
(function (root) {
  'use strict';
  const FRAME = 512, CONTEXT = 64, PAD = 64, IN = CONTEXT + FRAME + PAD;

  // The model file: an 8-byte length, a JSON table of contents, then raw 32-bit floats.
  function parse(buffer) {
    const n = Number(new DataView(buffer).getBigUint64(0, true));
    if (!(n > 0 && n < 100000)) throw new Error('not a model file');
    const toc = JSON.parse(String.fromCharCode(...new Uint8Array(buffer, 8, n)));
    const w = {};
    for (const [name, t] of Object.entries(toc)) {
      if (!t.data_offsets) continue;
      if (t.dtype !== 'F32') throw new Error('unexpected numbers in the model');
      w[name] = new Float32Array(buffer.slice(8 + n + t.data_offsets[0], 8 + n + t.data_offsets[1]));
    }
    const want = {
      'stft_conv.weight': 258 * 256, 'conv1.weight': 128 * 129 * 3, 'conv1.bias': 128, 'conv2.weight': 64 * 128 * 3, 'conv2.bias': 64,
      'conv3.weight': 64 * 64 * 3, 'conv3.bias': 64, 'conv4.weight': 128 * 64 * 3, 'conv4.bias': 128,
      'lstm_cell.weight_ih': 512 * 128, 'lstm_cell.weight_hh': 512 * 128, 'lstm_cell.bias_ih': 512, 'lstm_cell.bias_hh': 512,
      'final_conv.weight': 128, 'final_conv.bias': 1,
    };
    for (const k of Object.keys(want)) if (!w[k] || w[k].length !== want[k]) throw new Error('the model file is not complete');
    return w;
  }

  // x: n frames of ci values; kernel 3, one zero each side, ReLU; makes output frames f0..f1.
  function conv(x, ci, n, weight, bias, co, stride, out, f, c0, c1) {
    const at = f * stride - 1;
    for (let c = c0; c < c1; c++) {
      let s = bias[c];
      const base = c * ci * 3;
      for (let k = 0; k < 3; k++) {
        const p = at + k;
        if (p < 0 || p >= n) continue;
        const xo = p * ci;
        for (let i = 0, j = base + k; i < ci; i++, j += 3) s += weight[j] * x[xo + i];
      }
      out[f * co + c] = s > 0 ? s : 0;
    }
  }
  const sigmoid = (x) => 1 / (1 + Math.exp(-x));
  const chunks = (n, size) => Array.from({ length: Math.ceil(n / size) }, (_, i) => [i * size, Math.min(n, (i + 1) * size)]);

  class VoiceModel {
    constructor(buffer, fs) {
      this.w = parse(buffer);
      this.x = new Float32Array(IN);
      this.mag = new Float32Array(4 * 129); // everything is laid out frame by frame
      this.a1 = new Float32Array(4 * 128);
      this.a2 = new Float32Array(2 * 64);
      this.a3 = new Float32Array(64);
      this.a4 = new Float32Array(128);
      this.h = new Float32Array(128);
      this.c = new Float32Array(128);
      this.gates = new Float32Array(512);
      this.context = new Float32Array(CONTEXT);
      this.frame = new Float32Array(FRAME);
      this.fill = 0;
      this.stage = -1;
      this.p = 0;
      this.answers = 0;
      this.broken = false;
      this.level = 0;
      this.gain = 1;
      if (fs) this._resampler(fs);
      this._plan();
    }

    // Everything one answer takes, cut into small pieces.
    _plan() {
      const w = this.w, t = [];
      for (let f = 0; f < 4; f++) for (const [a, b] of chunks(129, 16)) t.push(() => this._spectrum(f, a, b));
      const layer = (x, ci, n, name, co, stride, out, frames) => {
        for (let f = 0; f < frames; f++) {
          for (const [a, b] of chunks(co, 16)) t.push(() => conv(x, ci, n, w[name + '.weight'], w[name + '.bias'], co, stride, out, f, a, b));
        }
      };
      layer(this.mag, 129, 4, 'conv1', 128, 1, this.a1, 4);
      layer(this.a1, 128, 4, 'conv2', 64, 2, this.a2, 2);
      layer(this.a2, 64, 2, 'conv3', 64, 2, this.a3, 1);
      layer(this.a3, 64, 1, 'conv4', 128, 1, this.a4, 1);
      for (const [a, b] of chunks(512, 32)) t.push(() => this._gates(a, b));
      t.push(() => this._answer());
      this.plan = t;
      this.perTick = Math.ceil(t.length / 6);
    }

    _resampler(fs) {
      // Band-limited resampling to 16 kHz with a table of fractional delays.
      this.step = fs / 16000;
      this.taps = Math.max(24, Math.round(16 * this.step));
      this.phases = 48;
      const cut = Math.min(0.46, 7300 / fs);
      const N = this.taps;
      this.table = new Float32Array(N * (this.phases + 1));
      for (let ph = 0; ph <= this.phases; ph++) {
        let sum = 0;
        for (let k = 0; k < N; k++) {
          const d = k - N / 2 + 0.5 - ph / this.phases;
          const sinc = Math.abs(d) < 1e-9 ? 2 * cut : Math.sin(2 * Math.PI * cut * d) / (Math.PI * d);
          const u = Math.min(1, Math.abs(d) / (N / 2 + 1));
          const v = sinc * (0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u));
          this.table[ph * N + k] = v;
          sum += v;
        }
        for (let k = 0; k < N; k++) this.table[ph * N + k] /= sum;
      }
      this.ring = new Float32Array(N * 2); // written twice, so a run never wraps
      this.ringPos = 0;
      this.until = 1;
    }

    // One sample at the player's own rate.
    push(x) {
      const N = this.taps;
      this.ring[this.ringPos] = x;
      this.ring[this.ringPos + N] = x;
      if (++this.ringPos === N) this.ringPos = 0;
      this.until -= 1;
      if (this.until > 0) return;
      // The wanted moment lies -until samples before this one.
      const o = Math.round(-this.until * this.phases) * N, b = this.ringPos + N - 1;
      this.until += this.step;
      let s = 0;
      for (let k = 0; k < N; k++) s += this.table[o + k] * this.ring[b - k];
      this.push16(s);
    }

    // One sample at 16 kHz. Quiet sound is raised first: whispers sit far below the level the
    // model was taught on.
    push16(x) {
      const e = x * x;
      this.level += (e - this.level) * (e > this.level ? 1 / 800 : 1 / 6000);
      this.frame[this.fill++] = x;
      if (this.fill < FRAME) return;
      this.fill = 0;
      if (this.stage >= 0 && this.answers < 8) return; // still warming up: let this one go by
      while (this.stage >= 0) this.tick();
      const loud = Math.sqrt(this.level);
      const want = loud > 1e-4 ? Math.min(6, Math.max(1, 0.045 / loud)) : 1;
      this.gain += (want - this.gain) * 0.3;
      this.begin(this.gain);
    }

    begin(gain) {
      const x = this.x;
      x.set(this.context, 0);
      for (let i = 0; i < FRAME; i++) {
        const v = this.frame[i] * gain;
        x[CONTEXT + i] = v > 1 ? 1 : v < -1 ? -1 : v;
      }
      for (let i = 0; i < PAD; i++) x[CONTEXT + FRAME + i] = x[CONTEXT + FRAME - 2 - i];
      for (let i = 0; i < CONTEXT; i++) this.context[i] = x[FRAME + i];
      this.stage = 0;
    }

    _spectrum(f, k0, k1) {
      const w = this.w['stft_conv.weight'], x = this.x, at = f * 128;
      for (let k = k0; k < k1; k++) {
        let a = 0, b = 0;
        const ra = k * 256, rb = (k + 129) * 256;
        for (let i = 0; i < 256; i++) {
          const v = x[at + i];
          a += w[ra + i] * v;
          b += w[rb + i] * v;
        }
        this.mag[f * 129 + k] = Math.sqrt(a * a + b * b);
      }
    }

    _gates(r0, r1) {
      const w = this.w, g = this.gates, wi = w['lstm_cell.weight_ih'], wh = w['lstm_cell.weight_hh'];
      const bi = w['lstm_cell.bias_ih'], bh = w['lstm_cell.bias_hh'], x = this.a4, h = this.h;
      for (let r = r0; r < r1; r++) {
        let s = bi[r] + bh[r];
        const o = r * 128;
        for (let i = 0; i < 128; i++) s += wi[o + i] * x[i] + wh[o + i] * h[i];
        g[r] = s;
      }
    }

    _answer() {
      const w = this.w, g = this.gates, h = this.h, c = this.c;
      const f =w['final_conv.weight'];
      let y = w['final_conv.bias'][0];
      for (let i = 0; i < 128; i++) {
        c[i] = sigmoid(g[128 + i]) * c[i] + sigmoid(g[i]) * Math.tanh(g[256 + i]);
        h[i] = sigmoid(g[384 + i]) * Math.tanh(c[i]);
        if (h[i] > 0) y += f[i] * h[i];
      }
      const p = sigmoid(y);
      if (!(p >= 0 && p <= 1)) { this.broken = true; return; }
      this.p = p;
      this.answers++;
    }

    // Do the next small piece of work, if there is any.
    tick() {
      if (this.stage < 0) return;
      // Tiny steps until the browser has compiled the code, so starting up can't disturb the sound.
      let n = this.answers < 8 ? 4 : this.perTick;
      while (n-- > 0) {
        this.plan[this.stage++]();
        if (this.stage === this.plan.length) { this.stage = -1; return; }
      }
    }
  }

  // Keeps the model's answers for one clip, so changing a slider needn't run it again.
  class Recorder {
    constructor(model) { this.model = model; this.log = []; }
    push(x) { this.model.push(x); }
    tick() { this.model.tick(); this.log.push(this.model.answers > 3 ? this.model.p : -1); }
    get p() { return this.model.p; }
    get answers() { return this.model.answers; }
    get broken() { return this.model.broken; }
  }
  class Replay {
    constructor(log) { this.log = log; this.i = 0; this.p = 0; this.answers = 0; this.broken = false; }
    push() {}
    tick() {
      const p = this.i < this.log.length ? this.log[this.i++] : 0;
      if (p < 0) return; // the model hadn't settled yet
      this.p = p;
      this.answers = 9;
    }
  }

  VoiceModel.Recorder = Recorder;
  VoiceModel.Replay = Replay;
  root.BaluaudioVoice = VoiceModel;
  if (typeof module !== 'undefined' && module.exports) module.exports = VoiceModel;
})(typeof globalThis !== 'undefined' ? globalThis : self);
