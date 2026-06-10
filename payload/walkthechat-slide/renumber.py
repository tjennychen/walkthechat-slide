#!/usr/bin/env python3
"""Stamp every slide's footer number to its absolute position in the deck.

Deck order comes from (in priority): an explicit ordered list of NN passed on
the command line, OR a work/OUTLINE.md (the NN tokens at line starts, in order),
OR a natural-sort glob of <fragments>/s*.html. The slides are operated on in
place as <fragments>/sNN.html.

Rules (kept verbatim from the original build/renumber.py):
- Content slides (have a <span class="pageno">) get their position number.
- Dividers and the closing (no pageno) get an injected <span class="slideno">.
- The cover is skipped (it already shows the year in that corner).
Idempotent: re-running produces identical files.

Usage:
  renumber.py --fragments DIR [--outline FILE] [--order 01 02 08b 09 ...]
  # legacy positional form still works:
  renumber.py DIR 01 02 08b 09 ...

Importable: renumber(fragments_dir, order) -> (n_slides, n_changed).
"""
import re
import sys
import pathlib


def natural_order(fragments_dir):
    """Natural-sort the sNN.html fragments so s01 < s02 < s08 < s08b < s09 < s25 < s25b."""
    frag = pathlib.Path(fragments_dir)

    def key(p):
        stem = p.stem[1:] if p.stem.startswith("s") else p.stem
        return [int(t) if t.isdigit() else t for t in re.findall(r"\d+|\D+", stem)]

    files = sorted(frag.glob("s*.html"), key=key)
    return [p.stem[1:] for p in files]


def order_from_outline(outline_path):
    """Pull the leading NN token from each OUTLINE.md row, preserving order.

    A row looks like:  08b | content | "verbatim title" | pointer
    We take the first whitespace/pipe-delimited token that looks like a slide id
    (digits optionally followed by a letter suffix). Comment/blank lines skipped.
    """
    order = []
    for line in pathlib.Path(outline_path).read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or s.startswith("|---") or s.startswith("---"):
            continue
        m = re.match(r"\|?\s*(\d+[a-zA-Z]?)\b", s)
        if m:
            order.append(m.group(1))
    return order


def renumber(fragments_dir, order):
    """Apply the footer-number rules over the ordered fragments. Returns (n, changed)."""
    frag = pathlib.Path(fragments_dir)
    changed = 0
    for i, n in enumerate(order, 1):
        f = frag / f"s{n}.html"
        if not f.exists():
            print(f"renumber: !! missing s{n}.html")
            continue
        s0 = f.read_text(encoding="utf-8")
        # strip any previously injected slideno so the pass is idempotent
        s = re.sub(r'\s*<span class="slideno">\d+</span>', "", s0)
        is_cover = 'class="cover"' in s.split(">", 1)[0] or n == "01"
        if 'class="pageno"' in s:
            s = re.sub(r'(class="pageno"[^>]*>)[^<]*(</span>)', rf"\g<1>{i}\g<2>", s, count=1)
        elif not is_cover:
            s = re.sub(r"(<section\b[^>]*>)", rf'\g<1>\n  <span class="slideno">{i}</span>', s, count=1)
        if s != s0:
            f.write_text(s, encoding="utf-8")
            changed += 1
    print(f"renumber: {len(order)} slides, {changed} updated")
    return len(order), changed


def _parse_argv(argv):
    """Tiny stdlib arg parse: --fragments DIR, --outline FILE, --order N..., or positional."""
    fragments = None
    outline = None
    order = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--fragments":
            i += 1
            fragments = argv[i]
        elif a == "--outline":
            i += 1
            outline = argv[i]
        elif a == "--order":
            i += 1
            while i < len(argv) and not argv[i].startswith("--"):
                order.append(argv[i])
                i += 1
            continue
        elif fragments is None and not a.startswith("--"):
            # legacy positional: first bare token = fragments dir, rest = order
            fragments = a
        elif not a.startswith("--"):
            order.append(a)
        i += 1
    return fragments, outline, order


def main(argv):
    fragments, outline, order = _parse_argv(argv)
    if not fragments:
        sys.exit("renumber: need --fragments DIR (or a positional fragments dir)")
    if not order:
        if outline and pathlib.Path(outline).exists():
            order = order_from_outline(outline)
        else:
            order = natural_order(fragments)
    renumber(fragments, order)


if __name__ == "__main__":
    main(sys.argv[1:])
