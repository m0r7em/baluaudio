// Makes the test videos that tests/browser.js plays: long.webm, short.webm and mse.mp4.
// The sound is the plugin's own 24 s sample scene (talk, blasts, whispering, music),
// so every check in browser.js has something to hear. Needs ffmpeg (libvpx, libopus, libx264).
// Usage: node tests/media.js <folder> [minutes of the long film, default 20]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Scene = require('../extension/core/scene.js');

const OUT = path.resolve(process.argv[2] || 'media');
const MINUTES = Number(process.argv[3] || 20); // must stay above settings.minMinutes (18) to count as a show
const FS = 48000;

/** Writes interleaved stereo float samples as a 16-bit PCM WAV file. */
function writeWav(file, left, right, rate) {
  const n = left.length, data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), i * 4 + 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

/** Runs ffmpeg quietly; the scene WAV is looped to the wanted length. */
function ffmpeg(wav, seconds, args, out) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=0x202830:s=320x180:r=5:d=${seconds}`,
    '-stream_loop', '-1', '-i', wav, '-t', String(seconds), '-shortest', ...args, path.join(OUT, out)], { stdio: 'inherit' });
}

fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baluaudio-media-'));
const wav = path.join(tmp, 'scene.wav');
const s = Scene.buildScene(FS);
writeWav(wav, s.left, s.right, FS);

const webm = ['-c:v', 'libvpx', '-b:v', '20k', '-g', '50', '-c:a', 'libopus', '-b:a', '64k'];
ffmpeg(wav, MINUTES * 60, webm, 'long.webm');  // a "show": long enough to be picked up by itself
ffmpeg(wav, 30, webm, 'short.webm');           // a clip under 8 minutes: must be left alone
// Fragmented MP4 for the Media Source page (H.264 + AAC, as streaming services send it).
ffmpeg(wav, 120, ['-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
  '-movflags', 'frag_keyframe+empty_moov+default_base_moof'], 'mse.mp4');

fs.rmSync(tmp, { recursive: true, force: true });
for (const f of ['long.webm', 'short.webm', 'mse.mp4']) console.log(`${f}  ${(fs.statSync(path.join(OUT, f)).size / 1e6).toFixed(1)} MB`);
