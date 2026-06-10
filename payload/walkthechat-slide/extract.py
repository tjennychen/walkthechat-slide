#!/usr/bin/env python3
"""
walkthechat-slide extract.py -- multi-format extractor.

Auto-detects input type by extension (.pdf / .pptx / .md / .txt) and emits
work/content.json (the shared CONTENT.JSON SCHEMA) plus work/assets/ images.

CLI:
  python3 extract.py INPUT.{pdf,pptx,md,txt} --out work/content.json --assets work/assets

Prints ONE line:
  walkthechat-slide: N slides, M images, roles=[...]

Targets /usr/bin/python3 (has fitz/PyMuPDF + python-pptx). The .pdf path needs
fitz; the .pptx path needs python-pptx; .md/.txt need neither. Imports are done
lazily inside each handler so a missing optional dep never breaks an unrelated
format.
"""
import os
import re
import sys
import json
import math
import argparse
import shutil

# Output canvas is a fixed 1920x1080 (16:9) px stage. Every bbox is scaled into it.
CANVAS_W = 1920
CANVAS_H = 1080

# Tokens that, near the end of a deck, signal a closing / sign-off slide.
CLOSING_TOKENS = (
    "thank you", "thanks", "thank-you", "questions?", "q&a", "q & a",
    "get in touch", "let's talk", "lets talk", "contact us", "reach out",
    "see you", "the end", "fin", "to be continued", "appendix",
)


# --------------------------------------------------------------------------- #
# shared helpers
# --------------------------------------------------------------------------- #
def gcd_ratio(w, h):
    """'16:9' style integer ratio, or None if either side is missing/zero."""
    try:
        w = int(round(w))
        h = int(round(h))
    except (TypeError, ValueError):
        return None
    if not w or not h:
        return None
    g = math.gcd(w, h)
    return "%d:%d" % (w // g, h // g)


def aspect_decimal(w, h):
    try:
        if not h:
            return None
        return round(float(w) / float(h), 3)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def word_count(text):
    return len(re.findall(r"\S+", text or ""))


def is_whitespace(s):
    return (s or "").strip() == ""


def safe_ext(ext, default="png"):
    """Sanitize an image extension to a short bare token like 'png'/'jpg'."""
    ext = (ext or "").lower().lstrip(".")
    ext = re.sub(r"[^a-z0-9]+", "", ext)
    if not ext:
        return default
    if ext == "jpeg":
        ext = "jpg"
    return ext


def looks_like_quote(text):
    """True if a block reads like a pulled quotation."""
    t = (text or "").strip()
    if not t:
        return False
    # straight or curly quote pair, or a leading dash/quote mark with quote chars present.
    quote_pairs = (('"', '"'), ('“', '”'), ('‘', '’'),
                   ('「', '」'), ('『', '』'))
    for a, b in quote_pairs:
        if t.startswith(a) and b in t[len(a):]:
            return True
    if (t.startswith('"') or t.startswith('“')) and ('"' in t[1:] or '”' in t[1:]):
        return True
    return False


def attribution_like(text):
    """Short line that reads like '- Name, Title' / 'Name, Company'."""
    t = (text or "").strip()
    if not t or word_count(t) > 10:
        return False
    if t[0] in ("-", "—", "–", "―") or t.lower().startswith("by "):
        return True
    # 'Name, Title' style: a comma with short fragments on each side, capitalized.
    if "," in t and word_count(t) <= 8 and t[0].isupper():
        return True
    return False


# --------------------------------------------------------------------------- #
# slide_role classifier (deterministic, first match wins)
# --------------------------------------------------------------------------- #
def classify_role(slide, slide_number, slide_count, has_table=False):
    """
    Deterministic role guess. Order matters; first match wins:
      cover -> closing -> divider -> quote -> data-chart -> content
    `slide` is the partially built dict with raw_text_blocks + images.
    """
    blocks = slide.get("raw_text_blocks", []) or []
    images = slide.get("images", []) or []
    real_images = [im for im in images if (im.get("role") != "decorative")]
    texts = [b.get("text", "") for b in blocks]
    all_text = " ".join(texts).strip()
    wc = word_count(all_text)

    fonts = [b.get("font_pt") for b in blocks if b.get("font_pt")]
    max_font = max(fonts) if fonts else 0

    # numeric-heavy block count: a block whose stripped text is mostly digits/%/separators.
    numeric_blocks = 0
    for t in texts:
        ts = t.strip()
        if not ts:
            continue
        digits = sum(c.isdigit() for c in ts)
        if digits and digits >= max(1, int(len(ts) * 0.4)):
            numeric_blocks += 1

    # 1. cover
    if slide_number == 1:
        return "cover"

    is_last = (slide_number == slide_count)

    # 2. closing
    if is_last:
        low = all_text.lower()
        if wc <= 25 or any(tok in low for tok in CLOSING_TOKENS):
            return "closing"

    # 3. divider: very few blocks, a large headline, very few words, no real image.
    if len(blocks) <= 3 and wc <= 12 and max_font >= 44 and not real_images:
        return "divider"

    # 4. quote: one dominant quoted block + a short attribution.
    nonempty = [t for t in texts if t.strip()]
    quote_blocks = [t for t in nonempty if looks_like_quote(t)]
    if quote_blocks:
        # the rest should be short / attribution-like (allow a couple of small labels).
        others = [t for t in nonempty if not looks_like_quote(t)]
        if len(quote_blocks) >= 1 and all(attribution_like(o) or word_count(o) <= 6 for o in others) and len(others) <= 3:
            return "quote"

    # 5. data-chart: a table OR >=2 real images OR >=4 numeric blocks.
    if has_table or len(real_images) >= 2 or numeric_blocks >= 4:
        return "data-chart"

    # 6. default
    return "content"


# --------------------------------------------------------------------------- #
# PDF path (fitz / PyMuPDF)
# --------------------------------------------------------------------------- #
def extract_pdf(path, assets_dir):
    import fitz  # noqa: late import so non-pdf inputs never require PyMuPDF

    os.makedirs(assets_dir, exist_ok=True)
    doc = fitz.open(path)
    slides = []
    src_w = None
    src_h = None

    for pidx, page in enumerate(doc):
        slide_no = pidx + 1
        rect = page.rect
        pw, ph = rect.width, rect.height
        if src_w is None:
            src_w, src_h = pw, ph
        scale = (CANVAS_W / pw) if pw else 1.0

        def scale_bbox(b):
            return [round(b[0] * scale, 2), round(b[1] * scale, 2),
                    round(b[2] * scale, 2), round(b[3] * scale, 2)]

        raw_blocks = []
        td = page.get_text("dict")
        for block in td.get("blocks", []):
            if block.get("type") != 0:  # 0 == text block; skip image blocks here
                continue
            for line in block.get("lines", []):
                spans = line.get("spans", [])
                if not spans:
                    continue
                # Merge consecutive spans sharing a style into one raw_text_block so
                # sentences are not shattered. Letterspacing whitespace spans (which
                # carry a different color) merge transparently because the merge key
                # ignores color; the block color is taken from the first non-ws span.
                merged = _merge_pdf_spans(spans)
                for m in merged:
                    text = m["text"]
                    if text.strip() == "":
                        continue
                    raw_blocks.append({
                        "text": text,
                        "bbox": scale_bbox(m["bbox"]),
                        "bbox_src": [round(c, 2) for c in m["bbox"]],
                        "font_pt": round(m["size"] * scale, 2),
                        "font_pt_src": round(m["size"], 2),
                        "bold": m["bold"],
                        "italic": m["italic"],
                        "color": m["color"],
                        "align": None,
                        "level": 0,
                    })

        # images
        images = []
        counter = 0
        seen_xref = set()
        for img in page.get_images(full=True):
            xref = img[0]
            if xref in seen_xref:
                continue
            seen_xref.add(xref)
            try:
                rects = page.get_image_rects(xref)
            except Exception:
                rects = []
            # placement rect (first instance); fall back to full page if unknown.
            if rects:
                r = rects[0]
                ib = [r.x0, r.y0, r.x1, r.y1]
            else:
                ib = [0, 0, pw, ph]

            native_px, ext, blob = _pdf_image_bytes(doc, xref)
            if blob is None:
                continue
            counter += 1
            fname = "slide%02d_img%d.%s" % (slide_no, counter, ext)
            with open(os.path.join(assets_dir, fname), "wb") as f:
                f.write(blob)
            images.append({
                "file": "assets/%s" % fname,
                "bbox": scale_bbox(ib),
                "bbox_src": [round(c, 2) for c in ib],
                "native_px": list(native_px) if native_px else None,
                "aspect": gcd_ratio(*native_px) if native_px else None,
                "aspect_decimal": aspect_decimal(*native_px) if native_px else None,
                "role": "content",
            })

        slide = {
            "slide_number": slide_no,
            "slide_role": None,
            "title": _guess_title(raw_blocks),
            "text_hierarchy": [],
            "raw_text_blocks": raw_blocks,
            "images": images,
            "notes": None,
        }
        slide["slide_role"] = classify_role(slide, slide_no, doc.page_count, has_table=False)
        slides.append(slide)

    content = _make_content(path, "pdf", slides,
                            src_width=round(src_w, 2) if src_w else CANVAS_W,
                            src_height=round(src_h, 2) if src_h else CANVAS_H,
                            src_unit="pt")
    return content


def _merge_pdf_spans(spans):
    """
    Collapse consecutive same-style spans of a line into merged runs.
    Returns a list of dicts: {text,bbox,size,bold,italic,color}.
    Style key = (round(size,1), bold, italic, font). Color is intentionally NOT
    part of the key (letterspacing whitespace spans differ only in color); the
    merged color is taken from the first non-whitespace span in the run.
    """
    out = []
    cur = None
    for s in spans:
        size = s.get("size", 0.0)
        font = s.get("font", "") or ""
        flags = s.get("flags", 0)
        fl = font.lower()
        bold = bool(flags & 16) or "bold" in fl or "black" in fl or "heavy" in fl
        italic = bool(flags & 2) or "italic" in fl or "oblique" in fl
        key = (round(size, 1), bold, italic, font)
        text = s.get("text", "")
        bbox = list(s.get("bbox", [0, 0, 0, 0]))
        color = "#%06x" % (s.get("color", 0) & 0xFFFFFF)

        if cur is not None and cur["key"] == key:
            cur["text"] += text
            cb = cur["bbox"]
            cur["bbox"] = [min(cb[0], bbox[0]), min(cb[1], bbox[1]),
                           max(cb[2], bbox[2]), max(cb[3], bbox[3])]
            if cur["color"] is None and not is_whitespace(text):
                cur["color"] = color
        else:
            cur = {
                "key": key,
                "text": text,
                "bbox": bbox,
                "size": size,
                "bold": bold,
                "italic": italic,
                "color": None if is_whitespace(text) else color,
            }
            out.append(cur)
    for m in out:
        if m["color"] is None:
            m["color"] = "#000000"
        del m["key"]
    return out


def _pdf_image_bytes(doc, xref):
    """
    Return (native_px=(w,h), ext, blob). Prefer doc.extract_image to keep the
    original bytes + extension; fall back to a fitz.Pixmap (converting CMYK/alpha
    to RGB PNG) when extraction fails.
    """
    try:
        info = doc.extract_image(xref)
        blob = info.get("image")
        if blob:
            ext = safe_ext(info.get("ext"), "png")
            w = info.get("width")
            h = info.get("height")
            if not (w and h):
                try:
                    import fitz
                    pm = fitz.Pixmap(blob)
                    w, h = pm.width, pm.height
                except Exception:
                    w, h = None, None
            return (w, h) if (w and h) else None, ext, blob
    except Exception:
        pass
    # fallback: rasterize the xref into a clean RGB PNG.
    try:
        import fitz
        pm = fitz.Pixmap(doc, xref)
        if pm.n - pm.alpha >= 4:  # CMYK or other >3-channel -> convert to RGB
            pm = fitz.Pixmap(fitz.csRGB, pm)
        w, h = pm.width, pm.height
        blob = pm.tobytes("png")
        return (w, h), "png", blob
    except Exception:
        return None, "png", None


def _guess_title(raw_blocks):
    """Title = text of the largest-font non-empty block (ties -> earliest)."""
    best = None
    best_font = -1.0
    for b in raw_blocks:
        t = (b.get("text") or "").strip()
        if not t:
            continue
        fp = b.get("font_pt") or 0.0
        if fp > best_font:
            best_font = fp
            best = t
    return best


# --------------------------------------------------------------------------- #
# PPTX path (python-pptx) -- reuses the proven python-pptx walk/handle_picture logic
# --------------------------------------------------------------------------- #
def extract_pptx(path, assets_dir):
    os.makedirs(assets_dir, exist_ok=True)
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    try:
        from pptx.enum.text import PP_ALIGN
    except Exception:
        PP_ALIGN = None

    EMU_PER_IN = 914400.0
    prs = Presentation(path)
    slide_w_emu = prs.slide_width
    slide_h_emu = prs.slide_height
    slide_w_in = slide_w_emu / EMU_PER_IN
    slide_h_in = slide_h_emu / EMU_PER_IN
    # px-per-inch so display inches map onto the 1920px canvas.
    scale = (CANVAS_W / slide_w_in) if slide_w_in else 1.0
    # point-size scale: native pt is measured on the original slide (slide_w_in*72
    # points wide); multiply to express font_pt in the 1920px canvas space, matching
    # the PDF path's font_pt = size * (1920/page_width_pt).
    pt_scale = (CANVAS_W / (slide_w_in * 72.0)) if slide_w_in else 1.0

    align_map = {}
    if PP_ALIGN is not None:
        align_map = {
            PP_ALIGN.LEFT: "left", PP_ALIGN.CENTER: "center",
            PP_ALIGN.RIGHT: "right", PP_ALIGN.JUSTIFY: "justify",
        }

    def in_to_px_bbox(left_in, top_in, w_in, h_in):
        if None in (left_in, top_in, w_in, h_in):
            return None
        x0 = left_in * scale
        y0 = top_in * scale
        return [round(x0, 2), round(y0, 2),
                round((left_in + w_in) * scale, 2), round((top_in + h_in) * scale, 2)]

    def shape_in(shape):
        try:
            return (shape.left / EMU_PER_IN if shape.left is not None else None,
                    shape.top / EMU_PER_IN if shape.top is not None else None,
                    shape.width / EMU_PER_IN if shape.width is not None else None,
                    shape.height / EMU_PER_IN if shape.height is not None else None)
        except Exception:
            return (None, None, None, None)

    def handle_picture(shape, slide_no, counter, out_blocks):
        img = shape.image
        ext = safe_ext(img.ext, "png")
        px_w, px_h = img.size
        fname = "slide%02d_img%d.%s" % (slide_no, counter, ext)
        with open(os.path.join(assets_dir, fname), "wb") as f:
            f.write(img.blob)
        li, ti, wi, hi = shape_in(shape)
        bbox = in_to_px_bbox(li, ti, wi, hi)
        out_blocks["images"].append({
            "file": "assets/%s" % fname,
            "bbox": bbox,
            "bbox_src": [round(v, 3) if v is not None else None for v in (li, ti, wi, hi)],
            "native_px": [px_w, px_h],
            "aspect": gcd_ratio(px_w, px_h),
            "aspect_decimal": aspect_decimal(px_w, px_h),
            "role": "content",
        })

    def extract_text_frame(tf, shape, slide_no, out_blocks):
        li, ti, wi, hi = shape_in(shape)
        bbox = in_to_px_bbox(li, ti, wi, hi)
        bbox_src = [round(v, 3) if v is not None else None for v in (li, ti, wi, hi)]
        for p in tf.paragraphs:
            text = "".join(r.text for r in p.runs)
            if not text and p.text:
                text = p.text
            if (text or "").strip() == "":
                continue
            bold = any(r.font.bold for r in p.runs if r.font.bold is not None)
            italic = any(r.font.italic for r in p.runs if r.font.italic is not None)
            sizes = [r.font.size.pt for r in p.runs if r.font.size is not None]
            font_pt_src = max(sizes) if sizes else None
            colors = []
            for r in p.runs:
                try:
                    if r.font.color and r.font.color.type is not None and r.font.color.rgb is not None:
                        colors.append("#%s" % str(r.font.color.rgb).lower())
                except Exception:
                    pass
            align = None
            try:
                align = align_map.get(p.alignment)
            except Exception:
                align = None
            out_blocks["raw_text_blocks"].append({
                "text": text,
                "bbox": bbox,
                "bbox_src": bbox_src,
                "font_pt": round(font_pt_src * pt_scale, 2) if font_pt_src else None,
                "font_pt_src": round(font_pt_src, 2) if font_pt_src else None,
                "bold": bool(bold),
                "italic": bool(italic),
                "color": colors[0] if colors else None,
                "align": align,
                "level": int(p.level) if p.level is not None else 0,
            })

    def walk(shape, slide_no, out_blocks):
        """Flatten the shape tree into out_blocks['raw_text_blocks'/'images'];
        returns whether a table was seen anywhere under this shape."""
        saw_table = False
        st = shape.shape_type
        if st == MSO_SHAPE_TYPE.GROUP:
            for sub in shape.shapes:
                saw_table = walk(sub, slide_no, out_blocks) or saw_table
            return saw_table
        if st == MSO_SHAPE_TYPE.PICTURE or (hasattr(shape, "image") and st == 13):
            try:
                out_blocks["_imgN"] += 1
                handle_picture(shape, slide_no, out_blocks["_imgN"], out_blocks)
            except Exception:
                pass
            return saw_table
        if getattr(shape, "has_table", False):
            saw_table = True
            tbl = shape.table
            li, ti, wi, hi = shape_in(shape)
            bbox = in_to_px_bbox(li, ti, wi, hi)
            for r in tbl.rows:
                row_txt = " | ".join(c.text for c in r.cells)
                if row_txt.strip() == "":
                    continue
                out_blocks["raw_text_blocks"].append({
                    "text": row_txt,
                    "bbox": bbox,
                    "bbox_src": [round(v, 3) if v is not None else None for v in (li, ti, wi, hi)],
                    "font_pt": None,
                    "font_pt_src": None,
                    "bold": False,
                    "italic": False,
                    "color": None,
                    "align": None,
                    "level": 0,
                })
            return saw_table
        if getattr(shape, "has_text_frame", False):
            extract_text_frame(shape.text_frame, shape, slide_no, out_blocks)
            return saw_table
        # last-ditch picture fallback (some embeds report no PICTURE type)
        try:
            if hasattr(shape, "image"):
                out_blocks["_imgN"] += 1
                handle_picture(shape, slide_no, out_blocks["_imgN"], out_blocks)
        except Exception:
            pass
        return saw_table

    slides = []
    slide_count = len(prs.slides)
    for i, slide_obj in enumerate(prs.slides, start=1):
        out_blocks = {"raw_text_blocks": [], "images": [], "_imgN": 0}
        saw_table = False
        for shape in slide_obj.shapes:
            saw_table = walk(shape, i, out_blocks) or saw_table

        notes = None
        try:
            if slide_obj.has_notes_slide:
                nt = slide_obj.notes_slide.notes_text_frame.text
                if nt and nt.strip():
                    notes = nt
        except Exception:
            notes = None

        out_blocks.pop("_imgN", None)
        slide = {
            "slide_number": i,
            "slide_role": None,
            "title": _guess_title(out_blocks["raw_text_blocks"]),
            "text_hierarchy": [],
            "raw_text_blocks": out_blocks["raw_text_blocks"],
            "images": out_blocks["images"],
            "notes": notes,
        }
        slide["slide_role"] = classify_role(slide, i, slide_count, has_table=saw_table)
        slides.append(slide)

    content = _make_content(path, "pptx", slides,
                            src_width=round(slide_w_in, 3),
                            src_height=round(slide_h_in, 3),
                            src_unit="in")
    return content


# --------------------------------------------------------------------------- #
# Markdown / TXT path
# --------------------------------------------------------------------------- #
def extract_markdown(path, assets_dir):
    os.makedirs(assets_dir, exist_ok=True)
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        lines = f.read().split("\n")

    src_dir = os.path.dirname(os.path.abspath(path))
    img_re = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")
    heading_re = re.compile(r"^(#{1,2})\s+(.*\S)\s*$")
    list_re = re.compile(r"^(\s*)([-*+]|\d+[.)])\s+(.*)$")

    # Group lines into slides, splitting on H1/H2 headings.
    groups = []  # each: {"title": str|None, "level": int, "lines": [str]}
    cur = None
    for ln in lines:
        m = heading_re.match(ln)
        if m:
            if cur is not None:
                groups.append(cur)
            cur = {"title": m.group(2).strip(), "hlevel": len(m.group(1)), "lines": []}
        else:
            if cur is None:
                # preamble before any heading; only start a slide if it has real content.
                if ln.strip() == "":
                    continue
                cur = {"title": None, "hlevel": 0, "lines": []}
            cur["lines"].append(ln)
    if cur is not None:
        groups.append(cur)

    slides = []
    slide_count = len(groups)
    img_counter_by_slide = {}
    for i, g in enumerate(groups, start=1):
        raw_blocks = []
        if g["title"]:
            raw_blocks.append({
                "text": g["title"],
                "bbox": None,
                "bbox_src": None,
                "font_pt": None,
                "font_pt_src": None,
                "bold": True,           # heading line is the only bold block
                "italic": False,
                "color": None,
                "align": None,
                "level": 0,
            })
        images = []
        for ln in g["lines"]:
            # pull any inline images out first (a line may be image-only or mixed).
            imgs = img_re.findall(ln)
            text_only = img_re.sub("", ln).strip()
            for src in imgs:
                copied = _copy_md_image(src, src_dir, assets_dir, i,
                                        img_counter_by_slide)
                if copied:
                    images.append(copied)
            if text_only == "":
                continue
            lm = list_re.match(ln)
            if lm:
                indent = len(lm.group(1).replace("\t", "  "))
                level = indent // 2  # 2 spaces per nesting level
                body = lm.group(3).strip()
                level += 1  # list items sit one level under the heading body
            else:
                level = 1
                body = text_only
            raw_blocks.append({
                "text": body,
                "bbox": None,
                "bbox_src": None,
                "font_pt": None,
                "font_pt_src": None,
                "bold": False,
                "italic": False,
                "color": None,
                "align": None,
                "level": level,
            })

        slide = {
            "slide_number": i,
            "slide_role": None,
            "title": g["title"] if g["title"] else _guess_title(raw_blocks),
            "text_hierarchy": [],
            "raw_text_blocks": raw_blocks,
            "images": images,
            "notes": None,
        }
        slide["slide_role"] = classify_role(slide, i, slide_count, has_table=False)
        slides.append(slide)

    src_type = "markdown"
    content = _make_content(path, src_type, slides,
                            src_width=CANVAS_W, src_height=CANVAS_H, src_unit="px")
    return content


def _copy_md_image(src, src_dir, assets_dir, slide_no, counter_map):
    """Copy a LOCAL markdown image into assets/; skip remote URLs and data URIs."""
    if re.match(r"^[a-z]+://", src, re.I) or src.startswith("//") or src.startswith("data:"):
        return None
    src = src.strip().strip('"').strip("'")
    # strip a trailing markdown title:  ![](path "title")
    if " " in src and not os.path.exists(os.path.join(src_dir, src)):
        src = src.split(" ", 1)[0]
    abspath = src if os.path.isabs(src) else os.path.join(src_dir, src)
    if not os.path.isfile(abspath):
        return None
    counter_map[slide_no] = counter_map.get(slide_no, 0) + 1
    k = counter_map[slide_no]
    ext = safe_ext(os.path.splitext(abspath)[1], "png")
    fname = "slide%02d_img%d.%s" % (slide_no, k, ext)
    try:
        shutil.copyfile(abspath, os.path.join(assets_dir, fname))
    except Exception:
        return None
    native = None
    try:
        import fitz
        pm = fitz.Pixmap(os.path.join(assets_dir, fname))
        native = [pm.width, pm.height]
    except Exception:
        native = None
    return {
        "file": "assets/%s" % fname,
        "bbox": None,
        "bbox_src": None,
        "native_px": native,
        "aspect": gcd_ratio(*native) if native else None,
        "aspect_decimal": aspect_decimal(*native) if native else None,
        "role": "content",
    }


# --------------------------------------------------------------------------- #
# content.json assembly
# --------------------------------------------------------------------------- #
def _make_content(path, src_type, slides, src_width, src_height, src_unit):
    return {
        "source_file": os.path.basename(path),
        "source_type": src_type,
        "slide_size": {
            "width": CANVAS_W,
            "height": CANVAS_H,
            "unit": "px",
            "src_width": src_width,
            "src_height": src_height,
            "src_unit": src_unit,
            "aspect_ratio": gcd_ratio(CANVAS_W, CANVAS_H),
        },
        "slide_count": len(slides),
        "assets_dir": "assets",
        "slides": slides,
    }


def detect_type(path):
    ext = os.path.splitext(path)[1].lower().lstrip(".")
    if ext == "pdf":
        return "pdf"
    if ext == "pptx":
        return "pptx"
    if ext in ("md", "markdown", "mdown", "mkd"):
        return "markdown"
    if ext in ("txt", "text"):
        return "txt"
    return ext or "unknown"


def main(argv=None):
    ap = argparse.ArgumentParser(description="walkthechat-slide multi-format extractor")
    ap.add_argument("input", help="input file (.pdf/.pptx/.md/.txt)")
    ap.add_argument("--out", required=True, help="path to write content.json")
    ap.add_argument("--assets", required=True, help="directory for extracted images")
    args = ap.parse_args(argv)

    inp = args.input
    if not os.path.isfile(inp):
        sys.stderr.write("walkthechat-slide: input not found: %s\n" % inp)
        return 2

    os.makedirs(args.assets, exist_ok=True)
    out_dir = os.path.dirname(os.path.abspath(args.out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    kind = detect_type(inp)
    try:
        if kind == "pdf":
            content = extract_pdf(inp, args.assets)
        elif kind == "pptx":
            content = extract_pptx(inp, args.assets)
        elif kind in ("markdown", "txt"):
            content = extract_markdown(inp, args.assets)
        else:
            sys.stderr.write("walkthechat-slide: unsupported extension '.%s' (need pdf/pptx/md/txt)\n" % kind)
            return 2
    except ImportError as e:
        sys.stderr.write("walkthechat-slide: missing dependency for .%s: %s\n" % (kind, e))
        return 3

    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(content, f, indent=2, ensure_ascii=False)

    n = content["slide_count"]
    m = sum(len(s.get("images", []) or []) for s in content["slides"])
    roles = [s.get("slide_role") for s in content["slides"]]
    print("walkthechat-slide: %d slides, %d images, roles=%s" % (n, m, roles))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
