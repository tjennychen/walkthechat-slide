#!/usr/bin/env node
/* ===========================================================================
 * walkthechat-slide / export / capture.js
 *
 * Input : an assembled deck.html (deck-stage > section, LIGHT DOM via <slot>).
 * Output: work/layout.json per the LAYOUT.JSON schema.
 *
 * Strategy (low-risk, matches build/shot.sh):
 *   1. Launch headless Chrome once with the DevTools Protocol over Node 24's
 *      built-in global WebSocket. ZERO npm dependencies.
 *   2. Load the deck once, read each section's outerHTML.
 *   3. For EACH section, write a temp shell file (_shell_head + section +
 *      _shell_foot) INSIDE $WTC_SLIDE_HOME so its relative style.css /
 *      fonts/fonts.css resolve, navigate Chrome to it at 1920x1080 (the
 *      section is pinned at 0,0 by _shell_head), then Runtime.evaluate a
 *      capture walker that emits layout elements with trivial coordinates.
 *
 * No external geometry library: getBoundingClientRect inside the page does the
 * math, and the section sits at the origin so boxes are already section-local.
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

/* ----------------------------------------------------------------- args ---- */
function parseArgs(argv) {
  const a = { _: [], out: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--out') a.out = argv[++i];
    else if (t.startsWith('--out=')) a.out = t.slice(6);
    else if (t === '--home') a.home = argv[++i];
    else if (t.startsWith('--home=')) a.home = t.slice(7);
    else a._.push(t);
  }
  return a;
}

/* --------------------------------------------------- environment probes ---- */
function resolveHome(cliHome) {
  // WTC_SLIDE_HOME holds deck-stage.js/style.css/fonts/_shell_head.html.
  // This script lives in <home>/export/, so the fallback is its parent dir.
  const candidates = [
    cliHome,
    process.env.WTC_SLIDE_HOME,
    path.resolve(__dirname, '..'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, '_shell_head.html'))) return path.resolve(c);
  }
  // last resort: parent of this script
  return path.resolve(__dirname, '..');
}

function resolveChrome() {
  const probes = [process.env.WTC_SLIDE_CHROME, process.env.CHROME];
  if (process.platform === 'darwin') {
    probes.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    probes.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
    probes.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const lad = process.env['LocalAppData'] || '';
    probes.push(path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'));
    probes.push(path.join(pfx86, 'Google\\Chrome\\Application\\chrome.exe'));
    if (lad) probes.push(path.join(lad, 'Google\\Chrome\\Application\\chrome.exe'));
    probes.push(path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'));
    probes.push(path.join(pfx86, 'Microsoft\\Edge\\Application\\msedge.exe'));
  } else {
    probes.push('/usr/bin/google-chrome');
    probes.push('/usr/bin/google-chrome-stable');
    probes.push('/usr/bin/chromium');
    probes.push('/usr/bin/chromium-browser');
    probes.push('/snap/bin/chromium');
    probes.push('/usr/bin/microsoft-edge');
  }
  for (const p of probes) {
    if (p && fs.existsSync(p)) return p;
  }
  // trust the first env var even if not stat-able (PATH name)
  return process.env.WTC_SLIDE_CHROME || process.env.CHROME || 'google-chrome';
}

/* ----------------------------------------------------- tiny CDP client ----- */
// Minimal DevTools Protocol client over the global WebSocket. We talk to a
// single page target. Each method returns a promise resolved by id match.
class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map(); // event name -> [cb]
    this.ws = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const onErr = (e) => reject(new Error('WS error: ' + (e && e.message || e)));
      ws.addEventListener('open', () => { ws.removeEventListener('error', onErr); resolve(); });
      ws.addEventListener('error', onErr);
      ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const cbs = this.handlers.get(msg.method);
          if (cbs) for (const cb of cbs) cb(msg.params);
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) rej(new Error('WS closed'));
        this.pending.clear();
      });
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  on(method, cb) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(cb);
  }
  close() { try { this.ws && this.ws.close(); } catch {} }
}

/* ------------------------------------------------------- http helpers ------ */
function httpGetJSON(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForDevTools(port, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await httpGetJSON(`http://127.0.0.1:${port}/json/version`);
      if (v && v.webSocketDebuggerUrl) return v;
    } catch {}
    await sleep(150);
  }
  throw new Error('Chrome DevTools endpoint did not come up on port ' + port);
}

/* --------------------------------------------- launch / target plumbing ---- */
async function launchChrome(chromeBin, port, userDataDir) {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,MediaRouter',
    '--mute-audio',
    '--window-size=1920,1080',
    'about:blank',
  ];
  const child = spawn(chromeBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 8000) stderr = stderr.slice(-8000); });
  child.on('error', (e) => { console.error('chrome spawn error:', e.message); });
  return { child, getStderr: () => stderr };
}

// Open a fresh page target and return a CDP client attached to it.
async function openPage(port) {
  const tab = await httpGetJSON(`http://127.0.0.1:${port}/json/new`).catch(() => null)
    || await (async () => {
      // /json/new can 405 on newer Chrome via GET; fall back to PUT
      return await new Promise((resolve, reject) => {
        const req = http.request(`http://127.0.0.1:${port}/json/new`, { method: 'PUT' }, (res) => {
          let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
        });
        req.on('error', reject); req.end();
      });
    })();
  if (!tab || !tab.webSocketDebuggerUrl) throw new Error('could not open a page target');
  const cdp = new CDP(tab.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { cdp, targetId: tab.id };
}

// Navigate and wait for load + a settle delay (fonts / layout).
async function navigateAndSettle(cdp, fileUrl, settleMs) {
  let loaded = false;
  cdp.on('Page.loadEventFired', () => { loaded = true; });
  await cdp.send('Page.navigate', { url: fileUrl });
  const deadline = Date.now() + 12000;
  while (!loaded && Date.now() < deadline) await sleep(40);
  // settle: fonts + compositor. virtual-time budget analog.
  await cdp.send('Runtime.evaluate', {
    expression: 'document.fonts && document.fonts.ready ? document.fonts.ready.then(()=>1) : 1',
    awaitPromise: true,
  }).catch(() => {});
  await sleep(settleMs);
}

async function evalInPage(cdp, expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (r.exceptionDetails) {
    const ex = r.exceptionDetails;
    throw new Error('page eval threw: ' + (ex.exception && ex.exception.description || ex.text));
  }
  return r.result && r.result.value;
}

/* ------------------------------------------- the in-page capture walker ---- */
// Returned as a string and Runtime.evaluate'd inside the standalone section
// render. It walks the section subtree and emits layout elements. Kept as a
// pure function of (sectionBg) so it works for any section class.
function captureScriptSource() {
  return `(() => {
  const SECTION = document.querySelector('.stage > section');
  if (!SECTION) return { error: 'no section in shell' };

  // ---- helpers ----------------------------------------------------------
  const NAMED = { transparent: [0,0,0,0] };
  function parseColor(str) {
    if (!str) return null;
    str = str.trim();
    if (str === 'transparent') return [0,0,0,0];
    let m = str.match(/^rgba?\\(([^)]+)\\)$/i);
    if (m) {
      const p = m[1].split(',').map(s => parseFloat(s.trim()));
      return [p[0]||0, p[1]||0, p[2]||0, (p.length>3?p[3]:1)];
    }
    m = str.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      let h = m[1];
      if (h.length === 3) h = h.split('').map(c=>c+c).join('');
      if (h.length === 4) h = h.split('').map(c=>c+c).join('');
      const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
      const a = h.length>=8 ? parseInt(h.slice(6,8),16)/255 : 1;
      return [r,g,b,a];
    }
    return null;
  }
  function toHex(rgb) {
    const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2,'0');
    return '#' + c(rgb[0]) + c(rgb[1]) + c(rgb[2]);
  }
  // alpha-blend a (possibly translucent) color OVER an opaque backdrop
  function blendOver(fg, bgRGB) {
    if (!fg) return null;
    const a = fg[3];
    if (a >= 0.999) return [fg[0], fg[1], fg[2]];
    if (a <= 0.001) return null;
    return [
      fg[0]*a + bgRGB[0]*(1-a),
      fg[1]*a + bgRGB[1]*(1-a),
      fg[2]*a + bgRGB[2]*(1-a),
    ];
  }

  // section background hex by class (matches style.css)
  function sectionBgHex(sec) {
    const cl = sec.classList;
    if (cl.contains('green')) return '#2C3D2E';
    if (cl.contains('cover') || cl.contains('divider') || cl.contains('dark')) return '#1E2A3C';
    return '#F2EDE3'; // ivory
  }
  function sectionType(sec) {
    const cl = sec.classList;
    if (cl.contains('cover')) return 'cover';
    if (cl.contains('divider')) return 'divider';
    if (cl.contains('green')) return 'green';
    if (cl.contains('dark')) return 'dark';
    return 'content';
  }

  const SECBG_HEX = sectionBgHex(SECTION);
  const SECBG_RGB = parseColor(SECBG_HEX).slice(0,3);
  const SEC_TYPE = sectionType(SECTION);

  // gradient stops for cover/divider (approximate the radial as a 2-stop)
  function sectionGradient() {
    if (SEC_TYPE === 'cover')   return { kind:'linear', angle:115, stops:[{color:'#2C3D54',pos:0},{color:'#141D29',pos:100}] };
    if (SEC_TYPE === 'divider') return { kind:'linear', angle:115, stops:[{color:'#2A3A4F',pos:0},{color:'#161F2C',pos:100}] };
    return null;
  }

  const SEC_RECT = SECTION.getBoundingClientRect();
  const OX = SEC_RECT.left, OY = SEC_RECT.top;

  function box(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left - OX, y: r.top - OY, w: r.width, h: r.height };
  }

  function isHidden(el, cs) {
    if (cs.display === 'none') return true;
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    if (parseFloat(cs.opacity) === 0) return true;
    if (el.classList && (el.classList.contains('export-hidden'))) return true;
    return false;
  }

  // does a background actually paint?
  function bgPaints(cs, blendedFill, hasGradient, hasBgImage) {
    if (hasGradient) return true;
    if (hasBgImage) return true;
    return !!blendedFill;
  }

  // extract gradient stops from a linear-gradient backgroundImage
  function parseLinearGradient(bgImage) {
    if (!bgImage || bgImage === 'none') return null;
    const idx = bgImage.indexOf('linear-gradient');
    if (idx < 0) return null;
    // grab the first linear-gradient(...) group, balancing parens
    let i = bgImage.indexOf('(', idx), depth = 0, start = i, end = -1;
    for (; i < bgImage.length; i++) {
      if (bgImage[i] === '(') depth++;
      else if (bgImage[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return null;
    const inner = bgImage.slice(start+1, end);
    // split on top-level commas
    const parts = []; let buf = '', d = 0;
    for (const ch of inner) {
      if (ch === '(') d++;
      if (ch === ')') d--;
      if (ch === ',' && d === 0) { parts.push(buf.trim()); buf=''; }
      else buf += ch;
    }
    if (buf.trim()) parts.push(buf.trim());
    let angle = 180, sIdx = 0;
    if (parts.length && /deg|to\\s|turn|rad/.test(parts[0]) && !/^(rgb|#|[a-z]+\\s+\\d)/.test(parts[0])) {
      const am = parts[0].match(/(-?\\d+(?:\\.\\d+)?)deg/);
      if (am) angle = parseFloat(am[1]);
      else if (/to right/.test(parts[0])) angle = 90;
      else if (/to left/.test(parts[0])) angle = 270;
      else if (/to bottom/.test(parts[0])) angle = 180;
      else if (/to top/.test(parts[0])) angle = 0;
      sIdx = 1;
    }
    const stops = [];
    for (let k = sIdx; k < parts.length; k++) {
      const seg = parts[k];
      const pm = seg.match(/(\\d+(?:\\.\\d+)?)%\\s*$/);
      const colStr = seg.replace(/\\s+\\d+(?:\\.\\d+)?%\\s*$/, '').trim();
      const c = parseColor(colStr);
      if (!c) continue;
      const blended = blendOver(c, SECBG_RGB) || c.slice(0,3);
      stops.push({ color: toHex(blended), pos: pm ? parseFloat(pm[1]) : null });
    }
    if (stops.length < 2) return null;
    // fill in null positions evenly
    if (stops[0].pos == null) stops[0].pos = 0;
    if (stops[stops.length-1].pos == null) stops[stops.length-1].pos = 100;
    for (let k = 0; k < stops.length; k++) {
      if (stops[k].pos == null) stops[k].pos = Math.round(k/(stops.length-1)*100);
    }
    return { kind:'linear', angle, stops };
  }

  function borderOf(cs) {
    const w = parseFloat(cs.borderTopWidth) || 0;
    if (w < 0.5) return null;
    const c = parseColor(cs.borderTopColor);
    if (!c || c[3] < 0.05) return null;
    const blended = blendOver(c, SECBG_RGB) || c.slice(0,3);
    return { width: Math.round(w), color: toHex(blended) };
  }

  // ---- run collection ---------------------------------------------------
  // For a text-owning element, build runs from its inline content.
  const INLINE_TAGS = new Set(['SPAN','B','I','EM','STRONG','CODE','A','U','SMALL','SUP','SUB','MARK','BR']);
  function fontShort(family) {
    // pick first family token, strip quotes
    const first = (family || '').split(',')[0].replace(/['"]/g,'').trim();
    return first || 'Archivo';
  }
  function runFromComputed(text, cs) {
    return {
      text,
      font: fontShort(cs.fontFamily),
      pt: +( (parseFloat(cs.fontSize)||0) * 0.75 ).toFixed(2),
      bold: (parseInt(cs.fontWeight,10) >= 600) || cs.fontWeight === 'bold',
      italic: cs.fontStyle === 'italic' || cs.fontStyle === 'oblique',
      color: (() => { const c = parseColor(cs.color); const b = c ? (blendOver(c, SECBG_RGB) || c.slice(0,3)) : [27,26,23]; return toHex(b); })(),
    };
  }

  // Build runs by walking child nodes of a text-owning element. Preserve
  // <pre> newlines as break runs. Inline element children contribute their own
  // computed style.
  function buildRuns(el, isPre) {
    const runs = [];
    function pushText(txt, cs) {
      if (txt === '') return;
      if (isPre) {
        // split on newlines, inserting break markers
        const segs = txt.split('\\n');
        for (let i = 0; i < segs.length; i++) {
          if (i > 0) runs.push({ text:'', break:true });
          if (segs[i].length) { const r = runFromComputed(segs[i], cs); runs.push(r); }
        }
      } else {
        const collapsed = txt.replace(/\\s+/g, ' ');
        if (collapsed === ' ' && runs.length === 0) return;
        const r = runFromComputed(collapsed, cs);
        runs.push(r);
      }
    }
    function walk(node, inheritCS) {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { // text
          pushText(isPre ? child.nodeValue : child.nodeValue, inheritCS);
        } else if (child.nodeType === 1) {
          if (child.tagName === 'BR') { runs.push({ text:'', break:true }); continue; }
          const ccs = getComputedStyle(child);
          if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
          // recurse into inline children with their own style
          walk(child, ccs);
        }
      }
    }
    walk(el, getComputedStyle(el));
    // trim leading/trailing empty
    while (runs.length && runs[0].text === '' && !runs[0].break) runs.shift();
    return runs;
  }

  function alignOf(cs) {
    const ta = cs.textAlign;
    if (ta === 'center') return 'center';
    if (ta === 'right' || ta === 'end') return 'right';
    if (ta === 'justify') return 'justify';
    return 'left';
  }
  function valignOf(el, cs) {
    // middle if a flex container centers its content vertically
    if (cs.display.includes('flex')) {
      const col = cs.flexDirection.startsWith('column');
      const main = col ? cs.justifyContent : cs.alignItems;
      const cross = col ? cs.alignItems : cs.justifyContent;
      if (col && (main === 'center')) return 'middle';
      if (!col && (main === 'center')) return 'middle';
      if (cross === 'center') return 'middle';
    }
    return 'top';
  }

  // Does this element DIRECTLY own a non-empty text node (deepest text leaf)?
  function ownsDirectText(el) {
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.nodeValue && n.nodeValue.replace(/\\s+/g,'') !== '') return true;
      if (n.nodeType === 1 && INLINE_TAGS.has(n.tagName)) {
        // inline child carrying text counts toward this element owning the line,
        // but ONLY if there is no block-level child also carrying text.
      }
    }
    return false;
  }
  // True if any descendant is a block element that itself owns text (=> don't
  // emit this element as a text box; let the descendant emit).
  function hasBlockTextDescendant(el) {
    for (const child of el.children) {
      const ccs = getComputedStyle(child);
      const disp = ccs.display;
      const inline = (disp === 'inline' || disp === 'inline-block') && INLINE_TAGS.has(child.tagName);
      if (!inline) {
        if (elementTextLen(child) > 0) return true;
      }
    }
    return false;
  }
  function elementTextLen(el) {
    return (el.textContent || '').replace(/\\s+/g,'').length;
  }

  // ---- DOM walk ---------------------------------------------------------
  const out = [];
  let z = 0;
  // pre-set: section bg
  const elements = [];

  function visit(el, depth) {
    const cs = getComputedStyle(el);
    if (isHidden(el, cs)) return;
    const b = box(el);
    const tag = el.tagName;

    // skip deck chrome we never want in the pptx
    const cl = el.classList;
    const isDeckChrome = cl.contains('export-hidden');
    if (isDeckChrome) return;

    const tooSmall = b.w < 1 || b.h < 1;

    // ---- pictures -------------------------------------------------------
    if (tag === 'IMG') {
      const src = el.currentSrc || el.src || '';
      if (src && !tooSmall) {
        elements.push({ kind:'picture', x:b.x, y:b.y, w:b.w, h:b.h, src, z: z++ });
      }
      return; // images have no element children worth walking
    }

    // ---- background rect ------------------------------------------------
    if (!tooSmall && el !== SECTION) {
      const bgImage = cs.backgroundImage;
      const hasGradient = /gradient/.test(bgImage);
      const hasBgImage = bgImage && bgImage !== 'none' && !hasGradient;
      const rawBg = parseColor(cs.backgroundColor);
      const blendedFill = rawBg && rawBg[3] > 0.01 ? blendOver(rawBg, SECBG_RGB) : null;
      let gradient = null;
      if (hasGradient) gradient = parseLinearGradient(bgImage);
      const border = borderOf(cs);
      if (bgPaints(cs, blendedFill, !!gradient, false) || border) {
        const rect = {
          kind:'rect', x:b.x, y:b.y, w:b.w, h:b.h,
          fill: blendedFill ? toHex(blendedFill) : (gradient ? null : null),
          radius: parseFloat(cs.borderTopLeftRadius) || 0,
          z: z++,
        };
        if (gradient) rect.gradient = gradient;
        if (border) rect.border = border;
        // a rect with neither fill nor gradient nor border is pointless
        if (rect.fill || rect.gradient || rect.border) elements.push(rect);
      }
    }

    // ---- text box -------------------------------------------------------
    // Emit IFF this element directly owns text AND no block child also owns
    // text (so we attach to the deepest text leaf, not a wrapping parent).
    const isPre = (tag === 'PRE');
    if (!tooSmall) {
      const directText = ownsDirectText(el) || (isPre && elementTextLen(el) > 0);
      const blockChildOwnsText = hasBlockTextDescendant(el);
      if (directText && !blockChildOwnsText) {
        const runs = buildRuns(el, isPre);
        const hasContent = runs.some(r => r.text && r.text.trim() !== '');
        if (hasContent) {
          elements.push({
            kind:'text', x:b.x, y:b.y, w:b.w, h:b.h,
            align: alignOf(cs),
            valign: valignOf(el, cs),
            runs,
            z: z++,
          });
          // a leaf text element: do not descend into inline children again
          return;
        }
      }
    }

    // recurse
    for (const child of el.children) visit(child, depth + 1);
  }

  for (const child of SECTION.children) visit(child, 1);

  // sort back-to-front by z (DOM depth order already increasing)
  elements.sort((a,b) => a.z - b.z);

  return {
    type: SEC_TYPE,
    bg: { mode: (SEC_TYPE==='cover'||SEC_TYPE==='divider') ? 'gradient' : 'solid', hex: SECBG_HEX, gradient: sectionGradient() },
    elements,
  };
})()`;
}

/* ----------------------------------------------------- src resolution ------ */
// currentSrc inside the page is a file:// URL (or data:). Convert to an
// absolute filesystem path the python builder can open. Leave data: and http(s)
// untouched (python add_picture handles file paths; for remote we leave as-is
// and let the builder try/except).
function resolveSrc(src) {
  if (!src) return src;
  if (src.startsWith('file://')) {
    try {
      const u = new URL(src);
      return decodeURIComponent(u.pathname);
    } catch { return src; }
  }
  return src; // data: / http(s): handled (or gracefully failed) by builder
}

/* --------------------------------------------------------------- main ------ */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deckPath = args._[0];
  if (!deckPath) {
    console.error('usage: node capture.js <deck.html> --out <layout.json>');
    process.exit(2);
  }
  const deckAbs = path.resolve(deckPath);
  if (!fs.existsSync(deckAbs)) {
    console.error('deck not found: ' + deckAbs);
    process.exit(2);
  }
  const HOME = resolveHome(args.home);
  const shellHead = fs.readFileSync(path.join(HOME, '_shell_head.html'), 'utf8');
  const shellFoot = fs.readFileSync(path.join(HOME, '_shell_foot.html'), 'utf8');

  const outPath = args.out
    ? path.resolve(args.out)
    : path.resolve(process.env.WTC_SLIDE_WORK || path.join(process.cwd(), 'work'), 'layout.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const chromeBin = resolveChrome();
  const port = 9000 + Math.floor(Math.random() * 1000);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthechat-slide-cap-'));

  // temp shell file lives INSIDE $WTC_SLIDE_HOME so relative assets resolve
  const tmpShell = path.join(HOME, `.__capture_${process.pid}_${Date.now()}.html`);

  const cleanupFiles = () => {
    try { fs.existsSync(tmpShell) && fs.unlinkSync(tmpShell); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };

  let launched = null, page = null;
  const hardExit = (code) => { try { launched && launched.child.kill('SIGKILL'); } catch {} cleanupFiles(); process.exit(code); };
  process.on('SIGINT', () => hardExit(130));
  process.on('SIGTERM', () => hardExit(143));

  try {
    launched = await launchChrome(chromeBin, port, userDataDir);
    await waitForDevTools(port);
    page = await openPage(port);
    const cdp = page.cdp;

    // ---- 1. load the deck, read each section's outerHTML --------------
    const deckUrl = 'file://' + deckAbs.split(path.sep).map(encodeURIComponent).join('/');
    await navigateAndSettle(cdp, deckUrl, 600);
    // deck-stage uses <slot> light DOM; sections are direct light children
    const sectionsHTML = await evalInPage(cdp, `(() => {
      const ds = document.querySelector('deck-stage');
      let secs = ds ? [...ds.querySelectorAll(':scope > section')] : [];
      if (secs.length === 0) secs = [...document.querySelectorAll('deck-stage > section')];
      if (secs.length === 0) secs = [...document.querySelectorAll('section')];
      return secs.map(s => ({ html: s.outerHTML, label: s.getAttribute('data-label') || '' }));
    })()`);

    if (!sectionsHTML || sectionsHTML.length === 0) {
      throw new Error('no <section> slides found in deck');
    }

    const captureSrc = captureScriptSource();
    const slides = [];

    // ---- 2. per-section standalone render + capture ------------------
    for (let i = 0; i < sectionsHTML.length; i++) {
      const { html, label } = sectionsHTML[i];
      const doc = shellHead + '\n' + html + '\n' + shellFoot;
      fs.writeFileSync(tmpShell, doc, 'utf8');
      const shellUrl = 'file://' + tmpShell.split(path.sep).map(encodeURIComponent).join('/');
      await navigateAndSettle(cdp, shellUrl, 350);

      let res;
      try {
        res = await evalInPage(cdp, captureSrc, false);
      } catch (e) {
        console.error(`walkthechat-slide: capture failed on slide ${i + 1}: ${e.message}`);
        res = { type: 'content', bg: { mode: 'solid', hex: '#F2EDE3', gradient: null }, elements: [] };
      }
      if (res && res.error) {
        console.error(`walkthechat-slide: slide ${i + 1} capture note: ${res.error}`);
      }

      // resolve picture srcs to absolute fs paths
      const elements = (res && res.elements) || [];
      for (const el of elements) {
        if (el.kind === 'picture') el.src = resolveSrc(el.src);
      }

      slides.push({
        index: i,
        label: label || `Slide ${i + 1}`,
        type: (res && res.type) || 'content',
        bg: (res && res.bg) || { mode: 'solid', hex: '#F2EDE3', gradient: null },
        elements,
        fallback_png: null,
      });
    }

    // ---- 3. write layout.json ----------------------------------------
    const layout = {
      meta: { canvas_px: [1920, 1080], slide_emu: [12192000, 6858000] },
      slides,
    };
    fs.writeFileSync(outPath, JSON.stringify(layout, null, 2), 'utf8');

    const totalEls = slides.reduce((n, s) => n + s.elements.length, 0);
    console.log(`walkthechat-slide: captured ${slides.length} slides, ${totalEls} elements -> ${outPath}`);

    cdp.close();
  } catch (err) {
    console.error('walkthechat-slide: capture.js failed:', err && err.message || err);
    if (launched) {
      const se = launched.getStderr();
      if (se && /error|fail|fatal/i.test(se)) console.error('chrome stderr tail:\n' + se.slice(-1200));
    }
    try { launched && launched.child.kill('SIGKILL'); } catch {}
    cleanupFiles();
    process.exit(1);
  }

  try { launched && launched.child.kill('SIGKILL'); } catch {}
  cleanupFiles();
  process.exit(0);
}

main();
