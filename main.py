#!/usr/bin/env python3
"""Opens baluaudio in a Chromium window of its own, with the plugin already loaded.

    python main.py                         open the preview window
    python main.py --screenshot FILE.png   save a picture of it and quit (no window is shown)
    python main.py --screenshot FILE.png --show where|fine|add
"""
import argparse
import base64
import hashlib
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
EXTENSION = HERE / "extension"
NAMES = ["chromium", "chromium-browser", "ungoogled-chromium", "brave", "brave-browser", "vivaldi", "vivaldi-stable",
         "microsoft-edge", "microsoft-edge-stable", "google-chrome-stable", "google-chrome", "chrome", "msedge"]
PLACES = [
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    r"%LOCALAPPDATA%\Chromium\Application\chrome.exe",
    r"%PROGRAMFILES%\BraveSoftware\Brave-Browser\Application\brave.exe",
    r"%PROGRAMFILES(X86)%\Microsoft\Edge\Application\msedge.exe",
    r"%PROGRAMFILES%\Google\Chrome\Application\chrome.exe",
]


def find_browser():
    chosen = os.environ.get("BALUAUDIO_BROWSER")
    if chosen:
        return chosen
    for n in NAMES:
        p = shutil.which(n)
        if p:
            return p
    for p in PLACES:
        p = os.path.expandvars(p)
        if os.path.exists(p):
            return p
    sys.exit("No Chromium-based browser was found on this computer.")


def extension_id():
    key = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))["key"]
    digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    return "".join(chr(97 + int(c, 16)) for c in digest)


def page_url(section="try"):
    return f"chrome-extension://{extension_id()}/pages/home.html?folder={quote(str(EXTENSION))}#{section}"


def flags(profile):
    return [
        f"--user-data-dir={profile}",
        f"--load-extension={EXTENSION}",
        "--disable-features=DisableLoadExtensionCommandLineSwitch",
        "--no-first-run", "--no-default-browser-check",
    ]


class Pipe:
    """The browser's debugging pipe: JSON messages separated by zero bytes."""

    def __init__(self, out, into):
        self.out, self.into, self.buf, self.n = out, into, b"", 0

    def call(self, method, params=None, session=None, timeout=20):
        self.n += 1
        msg = {"id": self.n, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        os.write(self.out, json.dumps(msg).encode() + b"\0")
        end = time.time() + timeout
        while time.time() < end:
            while b"\0" in self.buf:
                raw, self.buf = self.buf.split(b"\0", 1)
                got = json.loads(raw)
                if got.get("id") == self.n:
                    if "error" in got:
                        raise RuntimeError(got["error"].get("message"))
                    return got.get("result", {})
            if select.select([self.into], [], [], 0.25)[0]:
                chunk = os.read(self.into, 1 << 20)
                if not chunk:
                    raise RuntimeError("the browser closed")
                self.buf += chunk
        raise RuntimeError(f"{method} took too long")


def launch_piped(args):
    """Starts the browser with its debugging pipe (it reads from 3 and writes to 4)."""
    r_child, w_us = os.pipe()
    r_us, w_child = os.pipe()

    def wire():
        a, b = os.dup(r_child), os.dup(w_child)
        os.dup2(a, 3)
        os.dup2(b, 4)
        os.set_inheritable(3, True)
        os.set_inheritable(4, True)

    proc = subprocess.Popen([*args, "--remote-debugging-pipe", "about:blank"], preexec_fn=wire, close_fds=False,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.close(r_child)
    os.close(w_child)
    return proc, Pipe(w_us, r_us)


def show_page(pipe, section):
    """Opens the plugin's page in the first tab, waiting for the plugin to be loaded."""
    end = time.time() + 20
    while True:
        infos = pipe.call("Target.getTargets")["targetInfos"]
        tab = next((t for t in infos if t["type"] == "page"), None)
        if tab and any(extension_id() in t["url"] for t in infos):
            break
        if time.time() > end:
            raise RuntimeError("the plugin did not load")
        time.sleep(0.1)
    ses = pipe.call("Target.attachToTarget", {"targetId": tab["targetId"], "flatten": True})["sessionId"]
    pipe.call("Page.navigate", {"url": page_url(section)}, ses)

    def run(code):
        got = pipe.call("Runtime.evaluate", {"expression": code, "awaitPromise": True, "returnByValue": True}, ses)
        return got.get("result", {}).get("value")

    while run("document.documentElement.dataset.ready || ''") != "1":
        if time.time() > end:
            raise RuntimeError("the plugin's page did not open")
        time.sleep(0.15)
    return run, ses


def picture(target, section):
    target = Path(target).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    browser = find_browser()
    with tempfile.TemporaryDirectory(prefix="baluaudio-", ignore_cleanup_errors=True) as profile:
        base = [browser, *flags(profile), "--headless=new", "--window-size=1280,860", "--hide-scrollbars", "--mute-audio"]
        if os.name == "nt":  # no pipes to hand over there; the browser's own option does it
            subprocess.run([*base, f"--screenshot={target}", "--timeout=6000", page_url(section)], timeout=60)
            return 0 if target.exists() else 1
        proc, pipe = launch_piped(base)
        try:
            run, ses = show_page(pipe, section)
            run("new Promise(done => { let n = 0; const f = () => ++n >= 120 ? done(n) : requestAnimationFrame(f); f(); })")
            shot = pipe.call("Page.captureScreenshot", {"format": "png"}, ses)
            target.write_bytes(base64.b64decode(shot["data"]))
            try:
                pipe.call("Browser.close", timeout=3)
            except (RuntimeError, OSError):
                pass
        except (RuntimeError, OSError) as e:
            print(f"The picture could not be taken: {e}", file=sys.stderr)
            return 1
        finally:
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()
    print(target)
    return 0


def open_window():
    home = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    profile = Path(home) / "baluaudio" / "preview"
    profile.mkdir(parents=True, exist_ok=True)
    base = [find_browser(), *flags(profile), "--window-size=1280,900"]
    if os.name == "nt":
        proc = subprocess.Popen([*base, "about:blank"])
        time.sleep(2.5)
        subprocess.call([*base, page_url()])
        return proc.wait()
    proc, pipe = launch_piped(base)
    try:
        show_page(pipe, "try")
    except (RuntimeError, OSError):
        if proc.poll() is not None:  # the preview was open already: this adds a tab to it
            return subprocess.call([*base, page_url()])
    return proc.wait()  # the pipe stays open until the window is closed


def main():
    ap = argparse.ArgumentParser(description="Open baluaudio in Chromium.")
    ap.add_argument("--screenshot", metavar="FILE.png")
    ap.add_argument("--show", default="try", choices=["try", "where", "fine", "add"])
    a = ap.parse_args()
    return picture(a.screenshot, a.show) if a.screenshot else open_window()


if __name__ == "__main__":
    sys.exit(main())
