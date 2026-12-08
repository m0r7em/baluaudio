// Loads the reference recording that the checks listen to, instead of a made-up scene.
// The recording is decoded with ffmpeg into plain float samples at the rate a check asks for.
// Its marks (where talk, blasts and music are) sit next to it in <name>.marks.json.
// Where the file lives: BALUAUDIO_REFERENCE, otherwise extension/media/reference.ogg (the Try it page plays the same file).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE = path.resolve(process.env.BALUAUDIO_REFERENCE || path.join(__dirname, '..', 'extension', 'media', 'reference.ogg'));

/** Path of the marks file that belongs to a recording: same name, .marks.json instead of the extension. */
const marksFile = (file) => file.replace(/\.[^./\\]+$/, '') + '.marks.json';

/** True when the reference recording is on this computer. */
const present = () => fs.existsSync(FILE);

/**
 * Decodes the reference into two channels at `rate` Hz.
 * @param {number} rate  sample rate wanted
 * @param {{from?: number, to?: number}} [part]  only this stretch (seconds), to keep a check quick;
 *   marks are then counted from its start, and only those wholly inside it are kept
 * @returns {{left: Float32Array, right: Float32Array, rate: number, seconds: number, marks: object[], file: string}}
 */
function load(rate, part = {}) {
  const from = part.from || 0;
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (from) args.push('-ss', String(from));
  args.push('-i', FILE);
  if (part.to) args.push('-t', String(part.to - from));
  args.push('-ac', '2', '-ar', String(rate), '-f', 'f32le', '-');
  if (!present()) throw new Error(`reference recording not found: ${FILE}`);
  let raw;
  try {
    raw = execFileSync('ffmpeg', args, { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (e) {
    throw new Error(e.code === 'ENOENT' ? 'ffmpeg is needed to read the reference recording' : `ffmpeg could not read ${FILE}`);
  }
  const all = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2);
  const n = all.length >> 1, left = new Float32Array(n), right = new Float32Array(n);
  for (let i = 0; i < n; i++) { left[i] = all[2 * i]; right[i] = all[2 * i + 1]; }
  const mf = marksFile(FILE);
  const listed = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, 'utf8')).marks : [];
  const seconds = n / rate;
  const marks = listed.filter((m) => m.t >= from && m.end - from <= seconds)
    .map((m) => Object.assign({}, m, { t: m.t - from, end: m.end - from }));
  return { left, right, rate, seconds, marks, file: FILE };
}

/**
 * The sound of the test videos (media.js): stretches of the reference, in this order, looped.
 * Quiet talk (229–247 s), then a blast (at 63.94 s) and music. `blast` is where the blast falls
 * in the clip, in seconds; browser.js waits for it.
 */
const CLIP = { parts: [[229, 247], [62, 80]], seconds: 36, blast: 18 + 1.94 };

module.exports = { FILE, present, load, marksFile, CLIP };
