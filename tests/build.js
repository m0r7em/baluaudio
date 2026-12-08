// The store zip: built twice it is byte-identical, the manifest sits at its root without "key",
// and every file of extension/ is in it.
'use strict';
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baluaudio-build-'));
let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', name); };

const build = (file, env) => {
  const out = path.join(dir, file);
  execFileSync('python3', [path.join(ROOT, 'build.py'), '--out', out], { env: Object.assign({}, process.env, env), stdio: 'pipe' });
  return fs.readFileSync(out);
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// A tiny reader for the zip's central directory: entry names only.
function names(zip) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const n = zip.readUInt16LE(at + 28), x = zip.readUInt16LE(at + 30), c = zip.readUInt16LE(at + 32);
    out.push(zip.toString('utf8', at + 46, at + 46 + n));
    at += 46 + n + x + c;
  }
  return out;
}
function walk(d, base = '') {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.')) return [];
    const rel = base ? `${base}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(d, e.name), rel) : [rel];
  });
}

try {
  const a = build('a.zip', { SOURCE_DATE_EPOCH: '1764460800' });
  const b = build('b.zip', { SOURCE_DATE_EPOCH: '1764460800' });
  check('two builds are byte-identical', sha(a) === sha(b));
  const c = build('c.zip', { SOURCE_DATE_EPOCH: '1764547200' });
  check('SOURCE_DATE_EPOCH sets the timestamps', sha(a) !== sha(c));

  const list = names(a);
  check('manifest.json is at the root', list.includes('manifest.json'));
  check('no folder prefix', list.every((n) => !n.startsWith('extension/')));
  check('entries are sorted', list.join('\n') === [...list].sort().join('\n'));
  check('every file of extension/ is packed', walk(path.join(ROOT, 'extension')).sort().join('\n') === [...list].sort().join('\n'));

  const unzip = execFileSync('python3', ['-c', 'import sys,zipfile;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read("manifest.json").decode())', path.join(dir, 'a.zip')]).toString();
  const m = JSON.parse(unzip);
  check('packed manifest has no "key"', !('key' in m));
  check('source manifest still has its "key" for local runs', 'key' in JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'))));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
