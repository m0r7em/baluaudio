# Chrome Web Store release

## Build the upload

```sh
python3 build.py          # -> dist/baluaudio-<version>.zip, prints its SHA-256
node tests/build.js       # checks the zip is reproducible and store-ready
```

`build.py` packs `extension/` with `manifest.json` at the root of the zip, in sorted order, with one
fixed timestamp (`SOURCE_DATE_EPOCH`, else the last commit) and fixed permissions, so the same commit
always gives the same SHA-256. It drops the manifest's `key`: the store refuses uploads that carry one.
The key stays in the source manifest so `main.py` and `tests/browser.js` keep a fixed local ID.

Before each release: raise `version` in `extension/manifest.json`, run the tests, build, note the SHA-256.

## Screenshots

```sh
npm run test:media        # once: media/long.webm etc.
BALUAUDIO_BROWSER=/path/to/chromium npm run shots   # -> store-shots/1-popup.png ... 4-fine-tuning.png
```

Four 1280 x 800 PNGs (no alpha), as the store asks: the popup over a playing episode on a neutral
demo page (`videos.example`, mapped to localhost), Try it after playing the sample scene, Where it works
with two example rules, and Fine tuning. Add `BALUAUDIO_BROWSER_FLAGS=--no-sandbox` as root.

## Dashboard texts

Copy these into the "Privacy practices" tab.

**Single purpose**

> baluaudio evens out the sound of movies and TV shows in the browser: it softens sudden loud
> scenes and lifts dialogue, on the streaming site the user is watching.

**Host permissions and content script on `http://*/*`, `https://*/*` (with `all_frames`)**

> baluaudio has to reach the video element wherever a movie or show plays, to route its sound
> through the local leveller. That is not a fixed list of sites: it covers 40+ streaming services,
> broadcaster libraries (ARD, ZDF, ORF, BBC iPlayer, ...), self-hosted media servers on the user's own
> address (Jellyfin, Plex, Emby on e.g. 192.168.x.x), and any site where the user turns on
> "every video" or "always on here". Players are often embedded in iframes from another origin or in
> about:blank / blob frames, hence `all_frames` and `match_origin_as_fallback`.
> The script only looks for `<video>` elements, reads the page's address and title to tell a film
> from a short clip, and processes audio on the device. Apart from a brief note over the video, it does not read or
> change page text, forms or cookies, and it sends nothing anywhere. Users can turn it off per site.

**storage**

> Saves the user's settings (strength, presets, per-site on/off) on the device.

**tabCapture**

> For players that won't hand their sound to a page script, the user can choose "whole tab" in the
> popup; baluaudio then captures that tab's audio, evens it out locally and plays it back.

**offscreen**

> The captured tab audio is processed in an offscreen document (reason USER_MEDIA), because a
> service worker can't run Web Audio.

**activeTab**

> Grants access to the tab the user is on when they open the popup, which is what "whole tab" capture needs.

**Remote code**

> No. All code and the voice model (Silero VAD, MIT, `model/`) ship in the package; nothing is
> downloaded or evaluated at run time.

**Data usage**

> Nothing is collected. Audio, page addresses and titles are processed on the device and never leave
> it; there are no servers, analytics or third parties. Leave every data category unchecked and tick
> the three certifications.

## Expect

Because of the broad host access the first review is an in-depth one and usually takes longer
(often several days). Narrowing to fixed sites would break unknown sites, home servers and the
"every video" mode, so the texts above justify the access instead.

## Third-party content in the zip

- `media/reference.ogg`: sound from *Tears of Steel*, (CC) Blender Foundation | mango.blender.org,
  CC BY 3.0. The Try it page credits it under the player; `media/README.txt` says what was changed.
- `model/silero_vad_16k.safetensors`: Silero VAD, MIT (`model/LICENSE.txt`).
