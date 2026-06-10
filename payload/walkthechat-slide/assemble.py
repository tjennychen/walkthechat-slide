#!/usr/bin/env python3
"""Assemble per-slide HTML fragments into one standalone deck-stage deck.

Generalizes the original build/assemble.sh for an arbitrary deck:
  1. Resolve slide ORDER: --outline work/OUTLINE.md (NN tokens at line starts,
     in order) if given and present, else a stdlib natural-sort glob of
     <fragments>/s*.html (s01 < s02 < s08 < s08b < s09 < s25 < s25b).
  2. Renumber the fragments in place via that order (unless --no-renumber).
  3. Concatenate the bare <section>...</section> fragments inside the exact
     deck-stage shell (the width/height attrs drive the deck's @page print size).
  4. Write --out <stem>.deck.html, then STAGE THE RUNTIME beside it for a
     standalone render: copy style.css + deck-stage.js, copytree fonts/, and an
     assets/ dir if work/assets exists. Copies (not symlinks) so Windows works.

CLI:
  assemble.py --fragments work/fragments --out <stem>.deck.html
              [--outline work/OUTLINE.md] [--runtime "$WTC_SLIDE_HOME"]
              [--title "..."] [--no-renumber] [--screenshot] [--assets DIR]

Prints one line:  walkthechat-slide: assembled N slides -> <out>
"""
import os
import re
import sys
import shutil
import pathlib
import argparse
import subprocess

# Ensure the sibling renumber.py resolves no matter the cwd from which we're run.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import renumber as _renumber  # noqa: E402


# The deck-stage shell. The width/height attributes are REQUIRED: deck-stage.js
# reads them to set the @page print size. fonts.css + style.css + deck-stage.js
# are referenced RELATIVE so they resolve against the staged copies beside <out>.
HEAD = (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width, initial-scale=1">'
    "<title>{title}</title>"
    "<style>deck-stage:not(:defined){{visibility:hidden}}</style>"
    '<link rel="stylesheet" href="fonts/fonts.css">'
    '<link rel="stylesheet" href="style.css">'
    '</head><body><deck-stage width="1920" height="1080">'
)
FOOT = '</deck-stage><script src="deck-stage.js"></script></body></html>'

CHROME_FLAGS = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--virtual-time-budget=3500",
    "--run-all-compositor-stages-before-draw",
    "--window-size=1920,1080",
]


def resolve_runtime(runtime):
    """WTC_SLIDE_HOME default; fallback to the directory of this script."""
    if runtime:
        return pathlib.Path(runtime).resolve()
    env = os.environ.get("WTC_SLIDE_HOME")
    if env:
        return pathlib.Path(env).resolve()
    return pathlib.Path(__file__).resolve().parent


def resolve_chrome():
    """Probe the Chrome/Chromium/Edge binary per the env contract."""
    cands = [os.environ.get("WTC_SLIDE_CHROME"), os.environ.get("CHROME")]
    if sys.platform == "darwin":
        cands += [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
    elif os.name == "nt":
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        pfx86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        lad = os.environ.get("LocalAppData", "")
        cands += [
            rf"{pf}\Google\Chrome\Application\chrome.exe",
            rf"{pfx86}\Google\Chrome\Application\chrome.exe",
            rf"{lad}\Google\Chrome\Application\chrome.exe",
            rf"{pf}\Microsoft\Edge\Application\msedge.exe",
            rf"{pfx86}\Microsoft\Edge\Application\msedge.exe",
        ]
    else:
        cands += [
            shutil.which("google-chrome"),
            shutil.which("google-chrome-stable"),
            shutil.which("chromium"),
            shutil.which("chromium-browser"),
            shutil.which("microsoft-edge"),
        ]
    for c in cands:
        if c and pathlib.Path(c).exists():
            return c
    return None


def read_fragment(path):
    """Return the fragment text, trimmed. Tolerate fragments that accidentally
    carry a full document by extracting just the <section>...</section> body."""
    txt = path.read_text(encoding="utf-8").strip()
    if not txt.lower().startswith("<section"):
        m = re.search(r"<section\b.*</section>", txt, re.DOTALL | re.IGNORECASE)
        if m:
            txt = m.group(0)
    return txt


def stage_runtime(runtime, out_dir, assets_src=None):
    """Copy style.css + deck-stage.js + fonts/ (and assets/) beside the output."""
    runtime = pathlib.Path(runtime)
    out_dir = pathlib.Path(out_dir)
    staged = []
    for name in ("style.css", "deck-stage.js"):
        src = runtime / name
        if src.exists():
            dst = out_dir / name
            if src.resolve() != dst.resolve():
                shutil.copy(src, dst)
            staged.append(name)
        else:
            print(f"walkthechat-slide: !! runtime missing {name} (looked in {runtime})")
    fonts_src = runtime / "fonts"
    if fonts_src.is_dir():
        dst = out_dir / "fonts"
        if fonts_src.resolve() != dst.resolve():
            shutil.copytree(fonts_src, dst, dirs_exist_ok=True)
        staged.append("fonts/")
    else:
        print(f"walkthechat-slide: !! runtime missing fonts/ (looked in {fonts_src})")

    # Resolve an assets/ dir beside the output: explicit --assets, else work/assets.
    if assets_src is None:
        cand = pathlib.Path(os.environ.get("WTC_SLIDE_WORK", pathlib.Path.cwd() / "work")) / "assets"
        assets_src = cand if cand.is_dir() else None
    else:
        assets_src = pathlib.Path(assets_src)
        if not assets_src.is_dir():
            assets_src = None
    if assets_src is not None:
        dst = out_dir / "assets"
        if assets_src.resolve() != dst.resolve():
            shutil.copytree(assets_src, dst, dirs_exist_ok=True)
        staged.append("assets/")
    return staged


def screenshot(html_path, runtime):
    """Headless-Chrome screenshot the assembled deck to <html>.png. Returns the
    PNG path or None. Used by --screenshot for self-test; not part of the pipeline."""
    chrome = resolve_chrome()
    if not chrome:
        print("walkthechat-slide: !! no Chrome found for --screenshot")
        return None
    html_path = pathlib.Path(html_path).resolve()
    png = html_path.with_suffix(".png")
    url = html_path.as_uri()
    cmd = [chrome] + CHROME_FLAGS + [f"--screenshot={png}", url]
    subprocess.run(cmd, capture_output=True, timeout=90)
    return png if png.exists() else None


def assemble(fragments, out, outline=None, runtime=None, title=None,
             do_renumber=True, assets=None):
    fragments = pathlib.Path(fragments).resolve()
    out = pathlib.Path(out).resolve()
    runtime = resolve_runtime(runtime)
    out.parent.mkdir(parents=True, exist_ok=True)

    # 1. ORDER
    if outline and pathlib.Path(outline).exists():
        order = _renumber.order_from_outline(outline)
        # keep only ids that actually have a fragment on disk
        order = [n for n in order if (fragments / f"s{n}.html").exists()]
        if not order:
            print("walkthechat-slide: outline yielded no on-disk fragments; falling back to glob")
            order = _renumber.natural_order(fragments)
    else:
        order = _renumber.natural_order(fragments)
    if not order:
        sys.exit(f"walkthechat-slide: no s*.html fragments found in {fragments}")

    # 2. RENUMBER (in place, idempotent)
    if do_renumber:
        _renumber.renumber(fragments, order)

    # 3. CONCATENATE inside the deck-stage shell
    if title is None:
        title = out.name.replace(".deck.html", "").replace(".html", "")
    parts = [HEAD.format(title=title)]
    for n in order:
        f = fragments / f"s{n}.html"
        if not f.exists():
            print(f"walkthechat-slide: !! missing s{n}.html, skipped")
            continue
        parts.append(read_fragment(f))
    parts.append(FOOT)
    out.write_text("\n".join(parts) + "\n", encoding="utf-8")

    # 4. STAGE RUNTIME beside the output
    staged = stage_runtime(runtime, out.parent, assets_src=assets)

    print(f"walkthechat-slide: assembled {len(order)} slides -> {out}")
    return out, order, staged


def main():
    ap = argparse.ArgumentParser(description="Assemble fragments into a deck-stage deck.")
    ap.add_argument("--fragments", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--outline")
    ap.add_argument("--runtime")
    ap.add_argument("--title")
    ap.add_argument("--assets")
    ap.add_argument("--no-renumber", action="store_true")
    ap.add_argument("--screenshot", action="store_true",
                    help="also write a headless-Chrome PNG beside the deck (self-test)")
    args = ap.parse_args()

    out, order, staged = assemble(
        args.fragments, args.out,
        outline=args.outline, runtime=args.runtime, title=args.title,
        do_renumber=not args.no_renumber, assets=args.assets,
    )

    if args.screenshot:
        png = screenshot(out, resolve_runtime(args.runtime))
        if png:
            print(f"walkthechat-slide: screenshot -> {png} ({png.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
