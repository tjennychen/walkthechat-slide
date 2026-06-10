#!/usr/bin/env python3
# ===========================================================================
# walkthechat-slide / export / pptx_build.py
#
# Build an EDITABLE-NATIVE .pptx from a layout.json (capture.js output) OR
# directly from a deck.html (in which case we subprocess capture.js first).
#
#   "$WTC_SLIDE_PYTHON" export/pptx_build.py <layout.json|deck.html> <out.pptx>
#
# Coordinate contract (EXACT, both axes):
#   slide   = 12192000 x 6858000 EMU  (13.333in x 7.5in, 16:9)
#   EMU/px  = 6350  exactly
#   px->pt  = px * 0.75
#
# Each layout slide:
#   bg.hex     -> slide background solid fill
#   elements   -> drawn back-to-front by z
#     rect     -> autoshape (ROUNDED_RECTANGLE if radius else RECTANGLE)
#     picture  -> add_picture (placeholder rect on failure)
#     text     -> textbox, word_wrap on, margins 0, runs styled individually
# ===========================================================================
import os
import sys
import json
import subprocess
import tempfile

from pptx import Presentation
from pptx.util import Emu, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.enum.text import MSO_AUTO_SIZE
from pptx.oxml.ns import qn

# ----------------------------------------------------------------- geometry --
EMU_PER_PX = 6350  # exact on both axes


def X(px):
    """authored px -> EMU."""
    return Emu(int(round(px * EMU_PER_PX)))


def PTS(px):
    return Pt(px * 0.75)


CANVAS_W = 1920
CANVAS_H = 1080
SLIDE_W_EMU = 12192000
SLIDE_H_EMU = 6858000


# ----------------------------------------------------------------- colors ----
def hex_to_rgb(h):
    if not h:
        return None
    h = h.strip().lstrip('#')
    if len(h) == 3:
        h = ''.join(c * 2 for c in h)
    if len(h) < 6:
        return None
    try:
        return RGBColor(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
    except ValueError:
        return None


# ------------------------------------------------------------- font mapping --
# Map captured font-family first-token to a name PowerPoint can render.
# Keep the two house faces; route any monospace family to Consolas.
MONO_TOKENS = (
    'mono', 'consolas', 'menlo', 'courier', 'sf mono', 'jetbrains',
    'liberation mono', 'ui-monospace',
)


def map_font(name):
    if not name:
        return 'Archivo'
    low = name.lower()
    if 'cormorant' in low:
        return 'Cormorant Garamond'
    if 'archivo' in low:
        return 'Archivo'
    if any(tok in low for tok in MONO_TOKENS):
        return 'Consolas'
    if low in ('georgia', 'serif'):
        return 'Cormorant Garamond'
    if low in ('-apple-system', 'sans-serif', 'system-ui'):
        return 'Archivo'
    # otherwise trust the captured family name verbatim
    return name


# --------------------------------------------------------- low-level XML -----
def _set_shadow_off(shape):
    """python-pptx adds an inherited shadow on autoshapes; turn it off."""
    try:
        sp = shape._element.spPr
        # remove any existing effectLst, add an empty one (= no effects)
        for tag in ('a:effectLst', 'a:effectDag'):
            for el in sp.findall(qn(tag)):
                sp.remove(el)
        sp.append(sp.makeelement(qn('a:effectLst'), {}))
    except Exception:
        pass


def _set_run_color(run, rgb):
    if rgb is not None:
        run.font.color.rgb = rgb


def _no_textbox_margins(tf):
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0


def _gradient_fill(shape, gradient, fallback_rgb):
    """Apply a linear gradient to a shape via raw XML (python-pptx has no
    clean public API for arbitrary multi-stop gradients). Falls back to a
    solid fill of the first stop on any failure."""
    stops = gradient.get('stops') if gradient else None
    if not stops or len(stops) < 2:
        return False
    try:
        spPr = shape._element.spPr
        # strip existing fills
        for tag in ('a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill',
                    'a:pattFill', 'a:grpFill'):
            for el in spPr.findall(qn(tag)):
                spPr.remove(el)
        grad = spPr.makeelement(qn('a:gradFill'), {'flip': 'none', 'rotWithShape': '1'})
        gsLst = grad.makeelement(qn('a:gsLst'), {})
        for st in stops:
            rgb = hex_to_rgb(st.get('color'))
            if rgb is None:
                rgb = fallback_rgb or RGBColor(0x1E, 0x2A, 0x3C)
            pos = st.get('pos')
            if pos is None:
                pos = 0
            pos = max(0, min(100, float(pos)))
            gs = grad.makeelement(qn('a:gs'), {'pos': str(int(round(pos * 1000)))})
            srgb = grad.makeelement(qn('a:srgbClr'), {'val': '%02X%02X%02X' % (rgb[0], rgb[1], rgb[2])})
            gs.append(srgb)
            gsLst.append(gs)
        grad.append(gsLst)
        ang = gradient.get('angle', 90)
        # CSS angle: 0deg = to top; PPT lin ang: 0 = to right, clockwise in 60000ths.
        # CSS 'angle' is the direction the gradient points (0=up,90=right,180=down).
        # PPT measures from +x axis clockwise. Map: ppt = (css - 90) mod 360.
        ppt_ang = (float(ang) - 90.0) % 360.0
        lin = grad.makeelement(qn('a:lin'), {'ang': str(int(round(ppt_ang * 60000))), 'scaled': '1'})
        grad.append(lin)
        # insert right after prstGeom/custGeom (before line) to be safe: append works for fills
        spPr.append(grad)
        return True
    except Exception:
        return False


# ---------------------------------------------------------- slide bg fill ----
def _slide_bg_gradient(slide, gradient, fallback_rgb):
    """Apply a linear gradient to the slide background via raw XML."""
    stops = gradient.get('stops') if gradient else None
    if not stops or len(stops) < 2:
        return False
    try:
        cSld = slide._element.find(qn('p:cSld'))
        # remove any pre-existing p:bg
        for el in cSld.findall(qn('p:bg')):
            cSld.remove(el)
        bgEl = cSld.makeelement(qn('p:bg'), {})
        bgPr = bgEl.makeelement(qn('p:bgPr'), {})
        grad = bgPr.makeelement(qn('a:gradFill'), {'flip': 'none', 'rotWithShape': '1'})
        gsLst = grad.makeelement(qn('a:gsLst'), {})
        for st in stops:
            rgb = hex_to_rgb(st.get('color')) or fallback_rgb or RGBColor(0x1E, 0x2A, 0x3C)
            pos = st.get('pos')
            pos = 0 if pos is None else max(0, min(100, float(pos)))
            gs = grad.makeelement(qn('a:gs'), {'pos': str(int(round(pos * 1000)))})
            gs.append(grad.makeelement(qn('a:srgbClr'),
                                       {'val': '%02X%02X%02X' % (rgb[0], rgb[1], rgb[2])}))
            gsLst.append(gs)
        grad.append(gsLst)
        ppt_ang = (float(gradient.get('angle', 90)) - 90.0) % 360.0
        grad.append(grad.makeelement(qn('a:lin'),
                                     {'ang': str(int(round(ppt_ang * 60000))), 'scaled': '1'}))
        bgPr.append(grad)
        bgPr.append(bgPr.makeelement(qn('a:effectLst'), {}))
        bgEl.append(bgPr)
        cSld.insert(0, bgEl)
        return True
    except Exception:
        return False


def set_slide_bg(slide, bg):
    """bg = {mode, hex, gradient}. Gradient background for cover/divider,
    solid otherwise. Falls back to solid hex on any gradient failure."""
    if not isinstance(bg, dict):
        bg = {'hex': bg}
    hex_color = bg.get('hex')
    rgb = hex_to_rgb(hex_color) or RGBColor(0xF2, 0xED, 0xE3)
    gradient = bg.get('gradient') if bg.get('mode') == 'gradient' else None
    if gradient and _slide_bg_gradient(slide, gradient, rgb):
        return
    try:
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = rgb
    except Exception:
        # raw fallback
        try:
            cSld = slide._element.find(qn('p:cSld'))
            bgEl = cSld.makeelement(qn('p:bg'), {})
            bgPr = bgEl.makeelement(qn('p:bgPr'), {})
            solid = bgPr.makeelement(qn('a:solidFill'), {})
            srgb = bgPr.makeelement(qn('a:srgbClr'), {'val': '%02X%02X%02X' % (rgb[0], rgb[1], rgb[2])})
            solid.append(srgb)
            bgPr.append(solid)
            bgPr.append(bgPr.makeelement(qn('a:effectLst'), {}))
            bgEl.append(bgPr)
            cSld.insert(0, bgEl)
        except Exception:
            pass


# --------------------------------------------------------------- builders ----
def clamp_box(x, y, w, h):
    """Keep geometry inside the slide; never emit zero/negative size."""
    x = max(0, min(CANVAS_W - 1, x))
    y = max(0, min(CANVAS_H - 1, y))
    w = max(1, min(CANVAS_W - x, w))
    h = max(1, min(CANVAS_H - y, h))
    return x, y, w, h


def add_rect(slide, el):
    x, y, w, h = clamp_box(el['x'], el['y'], el['w'], el['h'])
    radius = el.get('radius') or 0
    shape_type = MSO_SHAPE.ROUNDED_RECTANGLE if radius and radius > 0.5 else MSO_SHAPE.RECTANGLE
    shp = slide.shapes.add_shape(shape_type, X(x), X(y), X(w), X(h))
    # rounding adjustment: fraction of the SHORTER side, capped at 0.5
    if shape_type == MSO_SHAPE.ROUNDED_RECTANGLE:
        try:
            frac = min(0.5, radius / max(1.0, min(w, h)))
            shp.adjustments[0] = frac
        except Exception:
            pass

    fill_hex = el.get('fill')
    gradient = el.get('gradient')
    fallback_rgb = hex_to_rgb(fill_hex) if fill_hex else None

    applied_gradient = False
    if gradient:
        applied_gradient = _gradient_fill(shp, gradient, fallback_rgb)

    if not applied_gradient:
        if fill_hex:
            rgb = hex_to_rgb(fill_hex)
            if rgb is not None:
                shp.fill.solid()
                shp.fill.fore_color.rgb = rgb
            else:
                shp.fill.background()
        else:
            # no fill (border-only rect)
            shp.fill.background()

    # border
    border = el.get('border')
    if border:
        bc = hex_to_rgb(border.get('color'))
        if bc is not None:
            shp.line.color.rgb = bc
        shp.line.width = PTS(border.get('width', 1))
    else:
        shp.line.fill.background()

    # no inherited shadow on flat design rects
    _set_shadow_off(shp)
    # rects never carry text
    try:
        shp.text_frame.word_wrap = True
    except Exception:
        pass
    return shp


def add_picture(slide, el, base_dir):
    x, y, w, h = clamp_box(el['x'], el['y'], el['w'], el['h'])
    src = el.get('src') or ''
    # resolve relative path against the layout/base dir
    path = src
    if src and not (src.startswith('data:') or src.startswith('http://') or src.startswith('https://')):
        if not os.path.isabs(src):
            path = os.path.normpath(os.path.join(base_dir, src))
    try:
        if src.startswith('data:'):
            # decode data URI to a temp file
            import base64
            header, _, b64 = src.partition(',')
            ext = '.png'
            if 'jpeg' in header or 'jpg' in header:
                ext = '.jpg'
            elif 'gif' in header:
                ext = '.gif'
            data = base64.b64decode(b64) if ';base64' in header else b64.encode()
            tf = tempfile.NamedTemporaryFile(delete=False, suffix=ext)
            tf.write(data)
            tf.close()
            slide.shapes.add_picture(tf.name, X(x), X(y), X(w), X(h))
            try:
                os.unlink(tf.name)
            except OSError:
                pass
            return
        if not os.path.exists(path):
            raise FileNotFoundError(path)
        slide.shapes.add_picture(path, X(x), X(y), X(w), X(h))
    except Exception as e:
        # placeholder rect so the slot is visible and editable
        shp = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, X(x), X(y), X(w), X(h))
        shp.fill.solid()
        shp.fill.fore_color.rgb = RGBColor(0xDD, 0xD6, 0xC8)
        shp.line.color.rgb = RGBColor(0xB8, 0x89, 0x3B)
        shp.line.width = Pt(1)
        _set_shadow_off(shp)
        tf = shp.text_frame
        _no_textbox_margins(tf)
        tf.word_wrap = True
        p = tf.paragraphs[0]
        p.alignment = PP_ALIGN.CENTER
        r = p.add_run()
        name = os.path.basename(path) if path else 'image'
        r.text = '[image: %s]' % name
        r.font.size = Pt(10)
        r.font.color.rgb = RGBColor(0x8A, 0x84, 0x75)
        r.font.name = 'Archivo'
        sys.stderr.write('walkthechat-slide: picture missing, placeholder used: %s (%s)\n' % (src, e))


ALIGN_MAP = {
    'left': PP_ALIGN.LEFT,
    'right': PP_ALIGN.RIGHT,
    'center': PP_ALIGN.CENTER,
    'justify': PP_ALIGN.JUSTIFY,
}
ANCHOR_MAP = {
    'top': MSO_ANCHOR.TOP,
    'middle': MSO_ANCHOR.MIDDLE,
    'bottom': MSO_ANCHOR.BOTTOM,
}


def add_text(slide, el):
    x, y, w, h = clamp_box(el['x'], el['y'], el['w'], el['h'])
    box = slide.shapes.add_textbox(X(x), X(y), X(w), X(h))
    tf = box.text_frame
    tf.word_wrap = True
    try:
        tf.auto_size = MSO_AUTO_SIZE.NONE
    except Exception:
        pass
    _no_textbox_margins(tf)
    box.fill.background()
    box.line.fill.background()
    # vertical anchor
    anchor = ANCHOR_MAP.get(el.get('valign', 'top'), MSO_ANCHOR.TOP)
    try:
        tf.vertical_anchor = anchor
    except Exception:
        pass

    align = ALIGN_MAP.get(el.get('align', 'left'), PP_ALIGN.LEFT)

    runs = el.get('runs') or []
    # split runs into paragraphs on break markers
    paras = [[]]
    for r in runs:
        if r.get('break'):
            paras.append([])
        else:
            paras[-1].append(r)

    first_para = True
    for prun in paras:
        if first_para:
            p = tf.paragraphs[0]
            first_para = False
        else:
            p = tf.add_paragraph()
        p.alignment = align
        # tighten paragraph spacing so multi-line text keeps its authored box
        try:
            p.space_before = Pt(0)
            p.space_after = Pt(0)
        except Exception:
            pass
        if not prun:
            # empty paragraph from a blank line: keep it as a spacer with a
            # zero-width run so line height is preserved
            continue
        for rspec in prun:
            run = p.add_run()
            run.text = rspec.get('text', '')
            f = run.font
            f.name = map_font(rspec.get('font'))
            pt = rspec.get('pt')
            if pt:
                f.size = Pt(pt)
            f.bold = bool(rspec.get('bold'))
            f.italic = bool(rspec.get('italic'))
            _set_run_color(run, hex_to_rgb(rspec.get('color')))
    return box


# ------------------------------------------------------------- main build ----
def build_pptx(layout, out_path, base_dir):
    prs = Presentation()
    prs.slide_width = Emu(SLIDE_W_EMU)
    prs.slide_height = Emu(SLIDE_H_EMU)
    blank = prs.slide_layouts[6]  # blank

    slides = layout.get('slides', [])
    for sl in slides:
        slide = prs.slides.add_slide(blank)
        bg = sl.get('bg') or {}
        set_slide_bg(slide, bg)

        # draw elements back-to-front by z (already sorted, but be safe)
        elements = sorted(sl.get('elements', []), key=lambda e: e.get('z', 0))
        for el in elements:
            kind = el.get('kind')
            try:
                if kind == 'rect':
                    add_rect(slide, el)
                elif kind == 'picture':
                    add_picture(slide, el, base_dir)
                elif kind == 'text':
                    add_text(slide, el)
            except Exception as e:
                sys.stderr.write('walkthechat-slide: element build error (%s): %s\n' % (kind, e))

    prs.save(out_path)
    return len(slides)


def ensure_layout(in_path):
    """Return (layout_dict, base_dir). If given a .html, run capture.js."""
    ext = os.path.splitext(in_path)[1].lower()
    if ext == '.json':
        with open(in_path, 'r', encoding='utf-8') as f:
            layout = json.load(f)
        return layout, os.path.dirname(os.path.abspath(in_path))

    if ext in ('.html', '.htm'):
        here = os.path.dirname(os.path.abspath(__file__))
        capture_js = os.path.join(here, 'capture.js')
        if not os.path.exists(capture_js):
            sys.stderr.write('walkthechat-slide: capture.js not found next to pptx_build.py\n')
            sys.exit(2)
        tmp_json = tempfile.NamedTemporaryFile(delete=False, suffix='.layout.json')
        tmp_json.close()
        node = os.environ.get('WTC_SLIDE_NODE', 'node')
        cmd = [node, capture_js, os.path.abspath(in_path), '--out', tmp_json.name]
        env = dict(os.environ)
        # capture.js needs WTC_SLIDE_HOME (the payload dir = parent of export/)
        env.setdefault('WTC_SLIDE_HOME', os.path.dirname(here))
        try:
            res = subprocess.run(cmd, env=env, capture_output=True, text=True)
        except FileNotFoundError:
            sys.stderr.write('walkthechat-slide: node not found on PATH (set WTC_SLIDE_NODE)\n')
            sys.exit(2)
        if res.returncode != 0:
            sys.stderr.write(res.stdout)
            sys.stderr.write(res.stderr)
            sys.stderr.write('walkthechat-slide: capture.js failed (rc=%d)\n' % res.returncode)
            sys.exit(1)
        # capture.js prints a status line to stdout; surface it
        if res.stdout.strip():
            sys.stderr.write(res.stdout)
        with open(tmp_json.name, 'r', encoding='utf-8') as f:
            layout = json.load(f)
        try:
            os.unlink(tmp_json.name)
        except OSError:
            pass
        # picture srcs in layout.json are already absolute fs paths from capture.js
        return layout, os.path.dirname(os.path.abspath(in_path))

    sys.stderr.write('walkthechat-slide: input must be a .json layout or a .html deck\n')
    sys.exit(2)


def main():
    if len(sys.argv) < 3:
        sys.stderr.write('usage: pptx_build.py <layout.json|deck.html> <out.pptx>\n')
        sys.exit(2)
    in_path = sys.argv[1]
    out_path = sys.argv[2]
    if not os.path.exists(in_path):
        sys.stderr.write('walkthechat-slide: input not found: %s\n' % in_path)
        sys.exit(2)

    layout, base_dir = ensure_layout(in_path)
    n = build_pptx(layout, out_path, base_dir)
    total = sum(len(s.get('elements', [])) for s in layout.get('slides', []))
    print('walkthechat-slide: pptx written, %d slides, %d shapes -> %s' % (n, total, out_path))


if __name__ == '__main__':
    main()
