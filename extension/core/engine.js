// Puts the listening core into a Web Audio graph. The worklet is used wherever the page allows
// it; otherwise the same core runs in a script processor.
(function (root) {
  'use strict';
  const loaded = new WeakMap();

  async function prepare(ctx) {
    if (!loaded.has(ctx)) {
      loaded.set(ctx, (async () => {
        try {
          await ctx.audioWorklet.addModule(chrome.runtime.getURL('core/worklet.js'));
          return 'worklet';
        } catch (e) {
          return 'script';
        }
      })());
    }
    return loaded.get(ctx);
  }

  // The voice model's bytes, read from the plugin's own folder once. Null when that fails.
  let fetched = null;
  function model() {
    if (!fetched) {
      fetched = fetch(chrome.runtime.getURL('model/silero_vad_16k.safetensors'))
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null)
        .then((b) => { if (!b) fetched = null; return b; });
    }
    return fetched;
  }

  // Must be called after prepare(); synchronous, so no sound is lost while wiring up. The voice
  // model joins in when it has been read; until then, and without it, the rules decide.
  function build(ctx, mode, params, onData) {
    const engine = make(ctx, mode, params, onData);
    const set = engine.set;
    let asked = false, gone = false, tries = 0;
    const learn = (p) => {
      if (!p.ai || asked || tries > 4) return;
      asked = true;
      tries++;
      model().then((b) => { if (!gone && b) set({ model: b }); else asked = false; });
    };
    engine.set = (p) => { set(p); learn(p); };
    const stop = engine.stop;
    engine.stop = () => { gone = true; stop(); };
    learn(params);
    return engine;
  }

  function make(ctx, mode, params, onData) {
    if (mode === 'worklet') {
      const node = new AudioWorkletNode(ctx, 'baluaudio', {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'max', processorOptions: params,
      });
      node.port.onmessage = (e) => onData(e.data);
      return { node, mode, set: (p) => node.port.postMessage(p), stop() { node.port.postMessage('stop'); node.disconnect(); } };
    }
    const core = new root.BaluaudioLeveller(ctx.sampleRate, params);
    const node = ctx.createScriptProcessor(1024, 2, 2);
    let next = 0;
    node.onaudioprocess = (e) => {
      const a = e.inputBuffer, b = e.outputBuffer;
      core.process([a.getChannelData(0), a.getChannelData(1)], [b.getChannelData(0), b.getChannelData(1)], a.length);
      if (ctx.currentTime >= next) { next = ctx.currentTime + 0.04; onData(core.telemetry()); }
    };
    return { node, mode, set: (p) => core.set(p), stop() { node.onaudioprocess = null; node.disconnect(); } };
  }

  root.BaluaudioEngine = { prepare, build };
})(globalThis);
