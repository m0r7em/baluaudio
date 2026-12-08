// Makes the test videos that tests/browser.js plays: long.webm, short.webm and mse.mp4.
// The sound is cut from the reference recording (extension/media/reference.ogg, see reference.js):
// quiet talk first, then a blast and music, looped. browser.js relies on that order (CLIP).
// Needs ffmpeg (libvpx, libopus, libx264).
// Usage: node tests/media.js <folder> [minutes of the long film, default 20]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Reference = require('./reference.js');

const OUT = path.resolve(process.argv[2] || 'media');
const MINUTES = Number(process.argv[3] || 20); // must stay above settings.minMinutes (18) to count as a show

/** Runs ffmpeg quietly. */
const ffmpeg = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

/** Puts a still picture under the looped sound for `seconds` and encodes it. */
function video(sound, seconds, codecs, out) {
  ffmpeg(['-f', 'lavfi', '-i', `color=c=0x202830:s=320x180:r=5:d=${seconds}`,
    '-stream_loop', '-1', '-i', sound, '-t', String(seconds), '-shortest', ...codecs, path.join(OUT, out)]);
}

if (!Reference.present()) {
  console.error(`reference recording not found: ${Reference.FILE}`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baluaudio-media-'));
const sound = path.join(tmp, 'clip.wav');
// The parts of the reference, one after the other, as 48 kHz stereo PCM.
const parts = Reference.CLIP.parts;
const cuts = parts.map(([a, b], i) => `[0:a]atrim=${a}:${b},asetpts=PTS-STARTPTS[p${i}]`).join(';');
ffmpeg(['-i', Reference.FILE, '-filter_complex', `${cuts};${parts.map((_, i) => `[p${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[out]`,
  '-map', '[out]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', sound]);

const webm = ['-c:v', 'libvpx', '-b:v', '20k', '-g', '50', '-c:a', 'libopus', '-b:a', '64k'];
video(sound, MINUTES * 60, webm, 'long.webm');  // a "show": long enough to be picked up by itself
video(sound, 30, webm, 'short.webm');           // a clip under 8 minutes: must be left alone
// Fragmented MP4 for the Media Source page (H.264 + AAC, as streaming services send it).
video(sound, 120, ['-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
  '-movflags', 'frag_keyframe+empty_moov+default_base_moof'], 'mse.mp4');

fs.rmSync(tmp, { recursive: true, force: true });
for (const f of ['long.webm', 'short.webm', 'mse.mp4']) console.log(`${f}  ${(fs.statSync(path.join(OUT, f)).size / 1e6).toFixed(1)} MB`);
