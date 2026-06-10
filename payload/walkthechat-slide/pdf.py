#!/usr/bin/env python3
"""walkthechat-slide pdf.py — assembled deck.html -> one-page-per-slide print PDF.

The deck engine (deck-stage.js) already injects, into the document <head>:
    @page { size: <W>px <H>px; margin: 0 }
    @media print { ... lays every <section> out one-per-page at authored
                   size, animations frozen via the beforeprint handler ... }
so this script does NOT compute geometry or paginate. It just shells a
headless Chrome on an ABSOLUTE file:// URL with --print-to-pdf and lets the
deck's own @page / @media print rules govern the output.

CLI:
    pdf.py <deck.html> --out <out.pdf> [--chrome PATH]

Chrome is resolved per the walkthechat-slide env contract:
    WTC_SLIDE_CHROME, then $CHROME, then per-OS known install paths.

Exits nonzero with a clear message if Chrome cannot be found or the PDF was
not produced.
"""

import argparse
import os
import subprocess
import sys
import tempfile
import time


# --------------------------------------------------------------------------
# Chrome resolution (walkthechat-slide env contract)
# --------------------------------------------------------------------------
def _candidate_chrome_paths():
    """Per-OS known Chrome/Chromium/Edge locations, most-preferred first.

    Order inside each OS: stable Chrome, then Chromium, then Edge as a last
    resort (all speak the same --headless --print-to-pdf surface)."""
    plat = sys.platform
    if plat == "darwin":
        return [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
    if plat.startswith("win"):
        out = []
        for var in ("ProgramFiles", "ProgramFiles(x86)", "LocalAppData"):
            base = os.environ.get(var)
            if base:
                out.append(os.path.join(base, "Google", "Chrome",
                                        "Application", "chrome.exe"))
        for var in ("ProgramFiles", "ProgramFiles(x86)", "LocalAppData"):
            base = os.environ.get(var)
            if base:
                out.append(os.path.join(base, "Microsoft", "Edge",
                                        "Application", "msedge.exe"))
        return out
    # linux / other unix
    return [
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/opt/google/chrome/chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/snap/bin/chromium",
        "/usr/bin/microsoft-edge",
    ]


def resolve_chrome(cli_chrome=None):
    """Probe order: --chrome flag, $WTC_SLIDE_CHROME, $CHROME, known paths.

    A candidate is accepted only if it exists and is executable (or, for an
    explicitly supplied bare command name with no path separator, if it is
    resolvable on PATH). Returns the path string or None."""
    probes = []
    if cli_chrome:
        probes.append(cli_chrome)
    for var in ("WTC_SLIDE_CHROME", "CHROME"):
        val = os.environ.get(var)
        if val:
            probes.append(val)
    probes.extend(_candidate_chrome_paths())

    for cand in probes:
        if not cand:
            continue
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
        # Allow a bare command name (no separator) to be found on PATH.
        if os.sep not in cand and (os.altsep is None or os.altsep not in cand):
            from shutil import which
            found = which(cand)
            if found:
                return found
    return None


# --------------------------------------------------------------------------
# PDF generation
# --------------------------------------------------------------------------
def deck_to_pdf(deck_html, out_pdf, chrome=None):
    """Render an assembled deck.html to a one-page-per-slide PDF.

    Returns the absolute path of the written PDF. Raises RuntimeError on any
    failure (Chrome missing, Chrome nonzero, or no/empty PDF on disk)."""
    deck_html_abs = os.path.abspath(os.path.expanduser(deck_html))
    if not os.path.isfile(deck_html_abs):
        raise RuntimeError(
            "walkthechat-slide pdf: deck HTML not found: %s" % deck_html_abs)

    out_pdf_abs = os.path.abspath(os.path.expanduser(out_pdf))
    out_dir = os.path.dirname(out_pdf_abs)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    chrome_bin = resolve_chrome(chrome)
    if not chrome_bin:
        tried = []
        if chrome:
            tried.append("--chrome=%s" % chrome)
        for var in ("WTC_SLIDE_CHROME", "CHROME"):
            if os.environ.get(var):
                tried.append("$%s=%s" % (var, os.environ[var]))
        hint = (" (tried: %s)" % ", ".join(tried)) if tried else ""
        raise RuntimeError(
            "walkthechat-slide pdf: could not find Chrome/Chromium/Edge%s. "
            "Set WTC_SLIDE_CHROME to a Chrome binary or pass --chrome PATH."
            % hint)

    # Chrome's --print-to-pdf cannot be told to overwrite vs append; it just
    # writes the path. Remove any stale file first so a post-run existence
    # check actually proves THIS run produced output.
    if os.path.exists(out_pdf_abs):
        try:
            os.remove(out_pdf_abs)
        except OSError:
            pass

    # file:// URL from an ABSOLUTE path. as_uri() handles spaces/CJK in the
    # path (the repo lives under "Dropbox (Personal)") and the per-OS drive
    # prefix on Windows.
    try:
        from pathlib import Path
        deck_url = Path(deck_html_abs).as_uri()
    except Exception:
        deck_url = "file://" + deck_html_abs

    # A throwaway, writable user-data-dir keeps this run from colliding with
    # a real Chrome profile (singleton lock) and from polluting it. It also
    # makes the run hermetic on CI where $HOME may be read-only.
    #
    # --headless=new with --print-to-pdf is known to write a valid PDF and
    # then NOT exit on some Chrome builds (it idles waiting for more work).
    # So we do not wait for Chrome to self-exit. We poll for the PDF to
    # appear and stop growing, then terminate Chrome. The file on disk is the
    # source of truth.
    with tempfile.TemporaryDirectory(prefix="walkthechat-slide-chrome-") as udd:
        cmd = [
            chrome_bin,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-pdf-header-footer",
            # REQUIRED: the deck holds the stage hidden until document.fonts
            # .ready (capped ~2s) so the first paint has real typography, not
            # fallback. 4000ms clears that cap and lets print layout settle.
            "--virtual-time-budget=4000",
            "--run-all-compositor-stages-before-draw",
            "--force-device-scale-factor=1",
            "--no-first-run",
            "--no-default-browser-check",
            "--user-data-dir=" + udd,
            "--print-to-pdf=" + out_pdf_abs,
            deck_url,
        ]
        errf = tempfile.TemporaryFile()
        try:
            proc = subprocess.Popen(
                cmd, stdout=subprocess.DEVNULL, stderr=errf)
        except FileNotFoundError:
            errf.close()
            raise RuntimeError(
                "walkthechat-slide pdf: Chrome binary not executable: %s"
                % chrome_bin)

        deadline = time.time() + 90      # hard cap; a render is normally a few seconds
        last_size = -1
        stable = 0
        try:
            while True:
                if proc.poll() is not None:
                    break                # Chrome exited on its own
                if os.path.isfile(out_pdf_abs):
                    sz = os.path.getsize(out_pdf_abs)
                    if sz > 0 and sz == last_size:
                        stable += 1
                        if stable >= 2:  # ~0.5s of no growth -> fully written
                            break
                    else:
                        stable = 0
                    last_size = sz
                if time.time() > deadline:
                    break
                time.sleep(0.25)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        pass
        errf.seek(0)
        err = errf.read().decode("utf-8", "replace").strip()
        errf.close()

    # Treat the file on disk as the source of truth: we may have terminated
    # Chrome ourselves, or it may have exited nonzero, while still writing a
    # valid PDF. Only surface Chrome's stderr when no usable PDF landed.
    if not os.path.isfile(out_pdf_abs) or os.path.getsize(out_pdf_abs) == 0:
        tail = ("\n" + "\n".join(err.splitlines()[-8:])) if err else ""
        raise RuntimeError(
            "walkthechat-slide pdf: Chrome did not write a PDF to %s%s"
            % (out_pdf_abs, tail))

    return out_pdf_abs


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="pdf.py",
        description="Render an assembled walkthechat-slide deck.html to a "
                    "one-page-per-slide print PDF via headless Chrome.")
    ap.add_argument("deck_html", help="path to the assembled <stem>.deck.html")
    ap.add_argument("--out", required=True, help="output PDF path")
    ap.add_argument("--chrome", default=None,
                    help="explicit Chrome/Chromium/Edge binary "
                         "(overrides WTC_SLIDE_CHROME / CHROME)")
    args = ap.parse_args(argv)

    try:
        out_path = deck_to_pdf(args.deck_html, args.out, chrome=args.chrome)
    except RuntimeError as e:
        sys.stderr.write(str(e) + "\n")
        return 1

    size = os.path.getsize(out_path)
    sys.stdout.write("walkthechat-slide: pdf %s (%d bytes)\n" % (out_path, size))
    return 0


if __name__ == "__main__":
    sys.exit(main())
