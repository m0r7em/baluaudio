# baluaudio

baluaudio is a Chrome extension (Manifest V3) that keeps movie and TV sound even:
it softens explosions and other sudden loud scenes and lifts dialogue, so you no
longer ride the volume knob while streaming.

Everything runs locally in the browser. The audio is processed by a Web Audio
worklet, and speech is detected by the Silero VAD model running in plain
JavaScript. No sound leaves the computer.

## Features

- Automatic loudness levelling that lifts dialogue and turns down loud scenes.
- Speech detection with the Silero VAD voice model, with a rule-based fallback.
- Detects movies and episodes on known streaming sites (Netflix, Prime Video,
  ZDF, ARD Mediathek, ...) and on unknown sites by duration and player size,
  while leaving trailers, clips, live streams and video calls alone.
- Per-site rules (always / never) and fine tuning on the settings page.
- Toolbar popup with a live sound scope; toggle with `Alt+Shift+E`.
- Falls back to tab capture for players whose audio cannot be tapped directly.

## Install (unpacked)

1. Open `chrome://extensions` and switch on **Developer mode**.
2. Click **Load unpacked** and pick the `extension/` folder.

Requires Chrome 119 or newer (or another Chromium-based browser).

## Build for the Chrome Web Store

```sh
npm run build          # python3 build.py: writes dist/baluaudio-<version>.zip and prints its SHA-256
```

The zip is reproducible (same sources, same bytes) and leaves out the manifest's
`key`, which the store refuses. See [STORE.md](STORE.md) for the store listing notes.

## Preview window

`main.py` opens a Chromium window of its own with the extension already loaded:

```sh
python main.py                                   # open the preview window
python main.py --screenshot shot.png             # save a picture and quit
python main.py --screenshot shot.png --show fine # pick a page section: where, fine, add
```

Set `BALUAUDIO_BROWSER` to the path of a browser binary if none is found.

## Tests

The tests run in Node.js 20 or newer and need no npm dependencies. `test:levels`,
`test:voice` and `test:media` read the reference recording with `ffmpeg`, and
`test:build` also needs `python3`:

```sh
npm test               # runs all four below
npm run test:spot      # which videos count as movies or shows
npm run test:levels    # levelling on the reference recording, recorded speech and test signals (-v for a trace)
npm run test:voice     # the voice model: switching, fallback, levels
npm run test:build     # the store zip is reproducible, has no "key", holds every file
```

The reference recording is `extension/media/reference.ogg`, the first four minutes of
*Tears of Steel*. `extension/media/reference.marks.json` says where its quiet talk,
normal talk, blasts and music are, and the checks hold the leveller to those marks.
Set `BALUAUDIO_REFERENCE` to run them on another recording; its marks go next to it
as `<name>.marks.json`. The Try it page plays the same recording.

`tests/levels.js` also uses the ALSA sample recordings in `/usr/share/sounds/alsa`
when the machine has them, and skips that part otherwise.

The end-to-end check loads the extension into a headless Chromium and plays test
pages to it. Make the test videos first (needs `ffmpeg` with libvpx, libopus and
libx264). Their sound is cut from the reference recording. Then run the check on that folder, optionally with a folder for screenshots:

```sh
npm run test:media                      # writes media/long.webm, short.webm, mse.mp4
npm run test:browser -- media [shots]
```

It starts `chromium` by default; set `BALUAUDIO_BROWSER` to use another binary.
Extra browser switches go in `BALUAUDIO_BROWSER_FLAGS`, e.g. `--no-sandbox` where
the sandbox cannot start (root, CI).

GitHub Actions (`.github/workflows/tests.yml`) runs the core tests and the browser
check on every pull request and on pushes to main. The browser check runs in three
parallel shards (`ONLY=...`); speech samples, test videos (keyed on `tests/media.js`
and its sources) and Chrome for Testing are cached between runs.

## Layout

```
extension/
  manifest.json
  background/service.js   badge, keyboard shortcut, tab capture via offscreen document
  content/watch.js        finds videos on the page and hooks them up
  core/                   leveller, voice model, spotter (movie/show detection),
                          engine, settings, audio worklet
  media/                  reference recording for the Try it page and the tests
                          (Tears of Steel, CC BY 3.0, see media/README.txt)
  model/                  Silero VAD weights (MIT, see model/LICENSE.txt)
  pages/                  popup, settings/home page, listener
  icons/
build.py                  store zip builder
main.py                   preview launcher
tests/                    Node tests, test video maker and the browser check
```

## Credits

Reference recording: *Tears of Steel*, (CC) Blender Foundation |
[mango.blender.org](https://mango.blender.org/), licensed under
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/); shortened and re-encoded.

Voice model: [Silero VAD](https://github.com/snakers4/silero-vad) by the Silero
Team, MIT licence (see `extension/model/LICENSE.txt`).
