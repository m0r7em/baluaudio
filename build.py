#!/usr/bin/env python3
"""Packs extension/ into the zip that is uploaded to the Chrome Web Store.

    python build.py                 write dist/baluaudio-<version>.zip and print its SHA-256
    python build.py --out FILE.zip  write it somewhere else

The zip is reproducible: the same sources give the same bytes on every run and machine
(same Python/zlib). To get there it
  - lists files in sorted order, with "/" separators and manifest.json at the root of the zip,
  - gives every entry one fixed timestamp (SOURCE_DATE_EPOCH, else the last git commit, else 1980-01-01),
  - gives every entry the same permissions (0644) and leaves out extra fields,
  - drops the manifest's "key": the store refuses uploads that carry one, and the item
    gets its ID from the store instead. Local runs (main.py, tests/browser.js) keep the key.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXTENSION = HERE / "extension"
SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
EARLIEST = 315532800  # 1980-01-01 00:00 UTC, the oldest time a zip entry can hold


def source_time():
    """One timestamp for every entry, so the zip doesn't depend on when files were touched."""
    env = os.environ.get("SOURCE_DATE_EPOCH")
    if env:
        return max(int(env), EARLIEST)
    try:
        out = subprocess.run(["git", "-C", str(HERE), "log", "-1", "--format=%ct"],
                             capture_output=True, text=True, check=True).stdout.strip()
        return max(int(out), EARLIEST)
    except (OSError, subprocess.CalledProcessError, ValueError):
        return EARLIEST


def store_manifest():
    """The manifest as the store gets it: without "key", written the same way every time."""
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    manifest.pop("key", None)
    return manifest, (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def files():
    """Every file to pack, as (name in the zip, path on disk), in a fixed order."""
    found = []
    for path in EXTENSION.rglob("*"):
        rel = path.relative_to(EXTENSION)
        if any(part.startswith(".") or part in SKIP_NAMES or part == "__pycache__" for part in rel.parts):
            continue
        if path.is_file():
            found.append((rel.as_posix(), path))
    return sorted(found)


def referenced(manifest):
    """Files the manifest points at, so a missing one fails the build instead of the review."""
    names = list(manifest.get("icons", {}).values())
    names += list(manifest.get("action", {}).get("default_icon", {}).values())
    names += [manifest.get("action", {}).get("default_popup"), manifest.get("background", {}).get("service_worker")]
    for cs in manifest.get("content_scripts", []):
        names += cs.get("js", []) + cs.get("css", [])
    for war in manifest.get("web_accessible_resources", []):
        names += war.get("resources", [])
    return [n for n in names if n]


def check(manifest, names):
    problems = []
    if manifest.get("manifest_version") != 3:
        problems.append("manifest_version must be 3")
    version = str(manifest.get("version", ""))
    parts = version.split(".")
    if not (1 <= len(parts) <= 4 and all(p.isdigit() and 0 <= int(p) <= 65535 for p in parts)):
        problems.append(f"version {version!r} is not 1-4 dot-separated numbers")
    if len(manifest.get("description", "")) > 132:
        problems.append("description is longer than the store's 132 characters")
    if "128" not in manifest.get("icons", {}):
        problems.append("the store needs a 128px icon")
    for name in referenced(manifest):
        if name not in names:
            problems.append(f"manifest points at {name}, which isn't there")
    return problems


def build(out):
    manifest, manifest_bytes = store_manifest()
    entries = files()
    names = {name for name, _ in entries}
    problems = check(manifest, names)
    if problems:
        sys.exit("Not packed:\n  " + "\n  ".join(problems))

    stamp = time.gmtime(source_time())[:6]
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".part")
    with zipfile.ZipFile(tmp, "w") as z:
        for name, path in entries:
            info = zipfile.ZipInfo(name, date_time=stamp)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3                 # Unix, so the mode below is honoured everywhere
            info.external_attr = 0o100644 << 16    # regular file, rw-r--r--
            data = manifest_bytes if name == "manifest.json" else path.read_bytes()
            z.writestr(info, data, compresslevel=9)
    tmp.replace(out)
    return manifest["version"], len(entries), hashlib.sha256(out.read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", type=Path, help="where to write the zip (default: dist/baluaudio-<version>.zip)")
    args = ap.parse_args()
    out = args.out or HERE / "dist" / f"baluaudio-{store_manifest()[0]['version']}.zip"
    version, count, digest = build(out.resolve())
    print(f"{out}  version {version}, {count} files\nsha256 {digest}")


if __name__ == "__main__":
    main()
