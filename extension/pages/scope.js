// Rolling picture of the last ten seconds: the grey outline is the sound as it arrives, the filled
// shape is what you hear, coloured while a voice is lifted or a loud sound is softened.
(function (root) {
  'use strict';
  const C = { voice: '#57c4b0', loud: '#f08c3c', calm: '#8d9aab', before: '#64738a' };
  class Scope {
    constructor(canvas) {
      this.c = canvas;
      this.g = canvas.getContext('2d');
      this.n = 250;
      this.rows = [];
      this.draw();
    }
    push(d) {
      const kind = d.duck > 2.5 ? 'loud' : d.boost > 1 ? 'voice' : 'calm';
      this.rows.push([d.inDb, d.outDb, kind]);
      if (this.rows.length > this.n) this.rows.shift();
      if (!this.due) this.due = requestAnimationFrame(() => { this.due = 0; this.draw(); });
    }
    draw() {
      const { c, g } = this;
      const w = c.width, h = c.height, mid = h / 2;
      g.clearRect(0, 0, w, h);
      const y = (db) => Math.max(1, Math.min(1, Math.max(0, (db + 58) / 56)) ** 1.15 * (mid - 8));
      const step = w / this.n;
      const x0 = w - this.rows.length * step;
      this.rows.forEach((r, i) => {
        const a = y(r[1]);
        g.fillStyle = C[r[2]];
        g.fillRect(x0 + i * step, mid - a, step + 0.6, a * 2);
      });
      g.strokeStyle = C.before;
      g.lineWidth = 2;
      for (const s of [-1, 1]) {
        g.beginPath();
        this.rows.forEach((r, i) => g.lineTo(x0 + i * step, mid + s * y(r[0])));
        g.stroke();
      }
      if (!this.rows.length) { g.fillStyle = '#2b3543'; g.fillRect(0, mid - 1, w, 2); }
    }
  }
  root.BaluaudioScope = Scope;
})(globalThis);
