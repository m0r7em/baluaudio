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

## Preview window

`main.py` opens a Chromium window of its own with the extension already loaded:

```sh
python main.py                                   # open the preview window
python main.py --screenshot shot.png             # save a picture and quit
python main.py --screenshot shot.png --show fine # pick a page section: where, fine, add
```

Set `BALUAUDIO_BROWSER` to the path of a browser binary if none is found.

## Tests

The core tests run in Node.js 20 or newer and need no dependencies:

```sh
npm test               # runs all three below
npm run test:spot      # which videos count as movies or shows
npm run test:levels    # levelling on synthetic and recorded sound (-v for a trace)
npm run test:voice     # the voice model: switching, fallback, levels
```

`tests/levels.js` also uses the ALSA sample recordings in `/usr/share/sounds/alsa`
when the machine has them, and skips that part otherwise.

The end-to-end check loads the extension into a headless Chromium and plays test
pages to it. It needs a folder with two test videos, `long.webm` and `short.webm`
(not part of the repository), and optionally a folder for screenshots:

```sh
npm run test:browser -- <media folder> [screenshot folder]
```

It starts `chromium` by default; set `BALUAUDIO_BROWSER` to use another binary.

## Layout

```
extension/
  manifest.json
  background/service.js   badge, keyboard shortcut, tab capture via offscreen document
  content/watch.js        finds videos on the page and hooks them up
  core/                   leveller, voice model, spotter (movie/show detection),
                          engine, settings, test scene, audio worklet
  model/                  Silero VAD weights (MIT, see model/LICENSE.txt)
  pages/                  popup, settings/home page, listener
  icons/
main.py                   preview launcher
tests/                    Node tests and the browser check
```

## Credits

Voice model: [Silero VAD](https://github.com/snakers4/silero-vad) by the Silero
Team, MIT licence (see `extension/model/LICENSE.txt`).
