import './voice.js';
import './leveller.js';

class BaluaudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.core = new globalThis.BaluaudioLeveller(sampleRate, options.processorOptions || {});
    this.port.onmessage = (e) => {
      if (e.data === 'stop') this.done = true;
      else this.core.set(e.data);
    };
    this.next = 0;
    this.empty = [];
  }
  process(inputs, outputs) {
    let input = inputs[0];
    const output = outputs[0];
    const n = output[0].length;
    if (!input.length) { // paused: feed silence so the delayed tail still plays out
      while (this.empty.length < output.length) this.empty.push(new Float32Array(n));
      input = this.empty;
    }
    this.core.process(input, output, n);
    if (currentTime >= this.next) {
      this.next = currentTime + 0.04;
      this.port.postMessage(this.core.telemetry());
    }
    return !this.done;
  }
}
registerProcessor('baluaudio', BaluaudioProcessor);
