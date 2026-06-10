# WalktheChat Slide

Made by [WalktheChat](https://walkthechat.com).

Turn one file into a house-style slide deck, a print PDF, and an editable PowerPoint. In one shot.

WalktheChat Slide is agent-native. You install it once, then run it from inside your own AI coding agent (Claude Code, Cursor, Qwen, DeepSeek). The agent reads your file, plans the deck, builds one slide at a time, and writes three outputs next to your input.

```
proposal.pdf  ->  proposal.deck.html   (animated, self-contained web deck)
                  proposal.deck.pdf    (1920x1080 print PDF)
                  proposal.deck.pptx   (editable PowerPoint, real text boxes)
```

## No API. Uses your own subscription.

WalktheChat Slide ships no model and calls no LLM service. The thinking happens in the agent you already pay for. WalktheChat Slide is the toolkit that agent drives: a Python extractor, an HTML assembler, a PDF and a PPTX exporter, plus the house-style assets (fonts, CSS, the deck runtime). Your agent subscription does the reasoning. WalktheChat Slide does the mechanics. Nothing leaves your machine.

## Install

From GitHub, into the current project:

```bash
npx github:tjennychen/walkthechat-slide install .
```

Or, if you have the repo checked out and want to run it locally:

```bash
node bin/walkthechat-slide.js install .
```

Install copies the runtime into your project and registers the `/walkthechat-slide` command for your agent. The CLI is exposed as `walkthechat-slide`, with `wtc-slide` as a short alias. Then check your toolchain:

```bash
walkthechat-slide doctor
```

`doctor` finds the right Python and Chrome and tells you if anything is missing. Run it once before your first deck.

## Run

Inside Claude Code, point the slash command at a file:

```
/walkthechat-slide proposal.pdf
```

You get `proposal.deck.html`, `proposal.deck.pdf`, and `proposal.deck.pptx` in the same folder.

In an agent without slash commands (Qwen, Cursor, DeepSeek, and others), paste the contents of `PROMPT.md` into the chat, then give it your file. Same pipeline, same three outputs.

## Supported inputs

| Input | What WalktheChat Slide reads |
|-------|------------------------------|
| PDF   | text, layout boxes, embedded images, page geometry |
| PPTX  | slides, text runs, pictures, slide size |
| Markdown / text | headings, body, lists, image links |

One file in. A deck out.

## How it works (6 steps)

1. **Extract.** Python pulls text, images, and geometry from your file into `work/content.json`. Images land in `work/assets/`.
2. **Plan.** Your agent writes a thin `OUTLINE.md`: one line per slide, with the slide order and a verbatim title. This is the authoritative running order.
3. **One sub-agent per slide.** The agent spawns a focused sub-agent for each slide. Each one builds a single bare `<section>` fragment, screenshots it to self-verify, and hands back. Slides build in parallel, isolated from each other.
4. **Assemble.** The fragments are stitched into one deck HTML in outline order. The house-style CSS, the deck runtime, and the fonts are copied next to it.
5. **PDF.** Headless Chrome renders the deck to a 1920x1080 print PDF.
6. **PPTX.** Chrome captures the exact on-screen geometry of every slide, then Python rebuilds each one as native PowerPoint shapes and text boxes. The result is editable, not a screenshot.

This is the same context-window-management method the workshop teaches, dogfooded. The main agent stays light: it coordinates and holds the plan. The heavy per-slide work runs in sub-agents, and the shared state lives on disk in `work/`, not in the conversation. That is how one agent can build a 36 slide deck without drowning its own context.

## Requirements

- **Node 18 or newer.** Zero npm dependencies. (Node 24 ships a global WebSocket, which the exporter uses.)
- **A Python with PyMuPDF and python-pptx.** Same interpreter, both libraries. See the gotcha below.
- **Chrome, Chromium, or Edge.** Used headless for rendering, PDF, and the PPTX geometry capture.

### The interpreter gotcha

WalktheChat Slide needs ONE Python that can import both `fitz` (PyMuPDF) and `pptx` (python-pptx). On a Mac that is almost always `/usr/bin/python3`, the system Python, NOT the homebrew `python3`. Homebrew installs often lack `fitz`. If extract or pptx export fails with an import error, this is why.

```bash
walkthechat-slide doctor
```

`doctor` probes your candidate Pythons and reports the first one that imports both. If none qualify, install the two libraries into your system Python, or set `WTC_SLIDE_PYTHON` to one that has them.

## Fidelity, plainly

The HTML deck and the PDF are pixel-faithful. They embed the real fonts, so they look identical everywhere, including in mainland China (the fonts are self-hosted, no CDN, no Google Fonts call).

The **PPTX** is a real, editable PowerPoint. Every text box, color, and position is preserved exactly. But PowerPoint files reference fonts by name, they do not embed them by default. WalktheChat Slide names the fonts Cormorant Garamond (the serif) and Archivo (the sans). If the machine opening the file has those fonts, it looks exactly like the deck. If it does not, PowerPoint substitutes the nearest serif and sans. Layout, sizing, and color stay put. The exact letterforms do not. Install the two fonts on the presenting machine if letter-perfect type matters. Both are free from Google Fonts.

## Troubleshooting

Everything below is self-service. You should never need to contact anyone.

- **Chrome not found.** Set `WTC_SLIDE_CHROME` to your Chrome, Chromium, or Edge binary, or pass `--chrome /path/to/chrome` to `pdf.py`. On a Mac the usual path is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
- **Import error on extract or pptx.** This is the interpreter gotcha above: one Python must import both `fitz` and `pptx`. Run `walkthechat-slide doctor` to see which interpreter qualifies, install `pymupdf` and `python-pptx` into your system Python, or set `WTC_SLIDE_PYTHON` to a Python that already has them.
- **PPTX fonts look wrong.** PowerPoint substitutes fonts it cannot find. Install Cormorant Garamond and Archivo on the presenting machine (both are free from Google Fonts). Layout, sizing, and color are correct either way; only the letterforms change.
- **Blank deck, or a fallback font in the PDF.** Rare. The renderer waits for `document.fonts.ready` before it paints, so a cold load almost always resolves. If you hit it, rerun the PDF step: it is deterministic and the second pass clears it.

## File map

After install, your project has a `walkthechat-slide/` runtime folder:

```
walkthechat-slide/
  extract.py              file  -> work/content.json (+ assets)
  assemble.py             fragments -> <stem>.deck.html (+ assets next to it)
  pdf.py                  deck HTML -> <stem>.deck.pdf
  export/
    capture.js            deck HTML -> work/layout.json (on-screen geometry)
    pptx_build.py         deck HTML or layout.json -> <stem>.deck.pptx
  shot.sh / shot.js       one fragment -> a verification PNG
  deck-stage.js           the in-browser deck runtime (nav, animation)
  style.css               the house-style design tokens
  DESIGN_GUIDE.md         the slide-build contract every sub-agent reads
  fonts/                  Cormorant Garamond + Archivo, self-hosted woff2
  _shell_head.html        render shell for standalone fragment screenshots
  _shell_foot.html
```

The `walkthechat-slide` CLI itself (install, doctor, update, uninstall) lives in `bin/walkthechat-slide.js`, with the install plumbing and the `/walkthechat-slide` command source under `scripts/` and `payload/`.

Your work scratch lives in `work/` (gitignored). The three deck outputs land next to your input file.

## China-loadable

The web deck self-hosts every font and asset. No CDN, no Google Fonts request, nothing that the GFW blocks or that hangs the page on a cold load. The deck opens in mainland China without a VPN.

## License

MIT. Built by WalktheChat.
