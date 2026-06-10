# WalktheChat Slide: paste-in orchestrator prompt

Paste this whole file into your coding agent (Qwen, Cursor, DeepSeek, or any host without a skills loader) when you want to turn ONE input file into a finished house-style slide deck plus a print PDF plus an editable PowerPoint. If your host supports a skills loader, prefer the `walkthechat-slide` skill instead; this file is the flat equivalent.

You are the ORCHESTRATOR. You produce three files next to the input: `<stem>.deck.html`, `<stem>.deck.pdf`, `<stem>.deck.pptx`. You do NOT design slides yourself. The deterministic scripts do the data work. One sub-task per slide does the design work. You coordinate, read short summaries, and move through the steps. Keep your own context thin: never read `content.json` or any slide HTML into your main context; that bulk is for the per-slide sub-tasks only.

This pipeline is a worked example of context-window management: the coordinator stays light by routing real work to per-slide sub-tasks and keeping all state in files under `work/`. Each sub-task owns exactly one fragment and hands back exactly one summary line. If your host can run sub-tasks in parallel, do so; if it cannot, build the slides one at a time in a loop. Either way: one fragment at a time, always self-screenshot, always bounded handback.

## HARD COPY RULES (bind you and every sub-task)

- NO em dashes. NO hyphen used as a dash in prose. Use commas, colons, periods. Ordinary compounds like "on-course" are fine.
- English only in slide copy. Keep a Chinese term only where the source explicitly carries it (for example a brand name written in Chinese).
- Titles are insight statements, used VERBATIM from `OUTLINE.md`. Invent no facts, numbers, quotes, or file names.
- Canvas is exactly 1920x1080, no overflow, no scrollbar. Minimum body font 24px.

## ENVIRONMENT (resolve once, reuse)

Each script self-probes, so it works with nothing exported, but set these so behavior is deterministic:

- `WTC_SLIDE_HOME` = the runtime folder that holds `deck-stage.js`, `style.css`, `fonts/`, `_shell_head.html`, and the scripts (`extract.py`, `assemble.py`, `pdf.py`, `shot.sh`, `export/capture.js`, `export/pptx_build.py`). Fallback: the directory of the running script.
- `WTC_SLIDE_WORK` = `<cwd>/work`.
- `WTC_SLIDE_PYTHON` = a python that imports BOTH `fitz` and `pptx`. Fallback probe order: `$WTC_SLIDE_PYTHON`, `python3`, `python`, `/usr/bin/python3`, first whose `-c "import fitz,pptx"` exits 0.
- `WTC_SLIDE_CHROME` = a Chrome, Chromium, or Edge binary. Fallback probe: `$WTC_SLIDE_CHROME`, `$CHROME`, then per-OS known paths.

If python or chrome cannot be resolved, STOP and tell the user to run `npx walkthechat-slide doctor`. Do not improvise a deck without a verified toolchain.

## WORK DIR (the shared filesystem state)

```
work/content.json            extract output
work/assets/slideNN_imgK.ext images pulled from the input
work/OUTLINE.md              your thin plan; AUTHORITATIVE slide order
work/DESIGN_GUIDE.md         copy of the design contract
work/fragments/sNN.html      one bare <section> per slide
work/shots/sNN.png           per-slide self-verify screenshots
work/layout.json             capture output (only if you run capture)
```

Final outputs go next to the INPUT: `<dir>/<stem>.deck.html`, `.deck.pdf`, `.deck.pptx`.

---

# THE 6 STEPS

`PREFLIGHT+EXTRACT -> PLAN -> BUILD -> RECONCILE+ASSEMBLE -> EXPORT -> REPORT`

Use the EXACT command signatures below.

## Step 1. PREFLIGHT + EXTRACT

1. Resolve `INPUT` to an absolute path. Set `STEM` = input filename without extension. Resolve the four env vars above. `mkdir -p work work/assets work/fragments work/shots`. If python or chrome is unresolved, tell the user to run `npx walkthechat-slide doctor` and stop.
2. Extract:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/extract.py" INPUT --out work/content.json --assets work/assets
   ```
   It writes `work/content.json` and any `work/assets/...`, and prints ONE line:
   ```
   walkthechat-slide: N slides, M images, roles=[...]
   ```
3. Read ONLY that one line. Capture N (slide count), M (images), and the roles. Do NOT cat or read `work/content.json`; it is large and may carry CJK. Its detail is for the per-slide sub-tasks.

## Step 2. PLAN

1. Write a thin `work/OUTLINE.md`, one line per slide, in final order. OUTLINE order is authoritative. Line format:
   ```
   NN | role | "verbatim title" | pointer
   ```
   - `NN` zero-padded (`01`, `02`, ...; a letter suffix like `08b` is allowed if you split a slide).
   - `role` is one of `cover | divider | content | data-chart | quote | closing`.
   - `"verbatim title"` is the exact title to print, in quotes, an insight statement not a topic label. Use the source title where one exists; otherwise compose a faithful insight from the slide's own text, inventing nothing.
   - `pointer` locates the material, normally `content.json#<slide_number>`, plus any asset hint like `assets/slide03_img1.png`.

   Write OUTLINE from the extract summary plus minimal targeted peeks. Do NOT load the whole `content.json` to write it; if you must check one field, use a narrow grep, not a full read.
2. Copy the design contract:
   ```
   cp "$WTC_SLIDE_HOME/DESIGN_GUIDE.md" work/DESIGN_GUIDE.md
   ```

## Step 3. BUILD  (parallel if you can, else a loop)

For EACH OUTLINE line, run the per-slide sub-task below. The sub-task body is identical whether you fan out or loop.

- IF your host can spawn parallel/background sub-tasks: launch one sub-task per slide, all at once, then wait for them all to finish before reconciling. Do not start assembling while sub-tasks are still running.
- IF it cannot: loop the OUTLINE lines and run the sub-task for one slide at a time. Still one fragment at a time, still self-shot, still a bounded one-line handback. After each, move to the next line.

### PER-SLIDE SUB-TASK (run this for slide NN)

> You build EXACTLY ONE slide: slide NN. You write ONE file and nothing else: `work/fragments/sNN.html`. Do not write or edit any other path. Do not read `content.json` whole; read only your one slide object.
>
> HARD COPY RULES: no em dashes; no hyphen used as a dash in prose (commas/colons/periods; ordinary compounds like "on-course" are fine); English only (keep a Chinese term only if your slide object explicitly carries it); use the title VERBATIM as given; invent no facts, numbers, quotes, or file names; the title reads as an insight statement; canvas exactly 1920x1080 with no overflow, no scrollbar, no header/footer collision; minimum body font 24px; calm, not crammed.
>
> YOUR SLIDE:
> - number: NN (use this exact integer as the printed pageno)
> - role: `<ROLE>` (cover | divider | content | data-chart | quote | closing)
> - title: `"<VERBATIM TITLE>"`
> - pointer: `<POINTER>` (e.g. `content.json#<slide_number>`, plus any asset like `assets/slideNN_imgK.png`)
>
> STEPS:
> 1. Read `work/DESIGN_GUIDE.md` IN FULL. It defines the scaffolds (cover, divider, content, closing), the component library (band, kpi-num, codecard, term, flow, chatq, well, num-tab, olist, chk, agrid, ctxbar, scr, chip), the tokens, and the quality bar. Follow it exactly; introduce no new fonts or accent colors.
> 2. Read ONLY your slide's brief: your line in `work/OUTLINE.md`, and the slide object at your pointer in `work/content.json` (the object whose slide_number matches). Read JUST that one slide object, not the whole array. Use its title, text, quotes, kpis, and any images it lists. If it lists an image, reference it root-relative exactly as content.json gives it (e.g. `assets/slideNN_imgK.png`); assemble wires the asset paths.
> 3. Write `work/fragments/sNN.html` as a BARE `<section>...</section>` only: no `<html>`, `<head>`, `<body>`, or `<style>`. Use the matching DESIGN_GUIDE scaffold for your role and the component classes. Put the real page number NN in `<span class="pageno">NN</span>` on content slides (cover, divider, closing carry no pageno). Pick the title size class per the guide (`.title.sm` for insight lines, `.title` for short punchy, `.title.xs` only if very long). One clear focal hierarchy: eyebrow, insight title, body, optional one-line `band` takeaway.
> 4. SELF-VERIFY. Render and screenshot:
>    ```
>    bash walkthechat-slide/shot.sh NN          # mac / linux
>    node shot.js NN                     # Windows
>    ```
>    This writes `work/shots/sNN.png`. Read that PNG. Check: nothing overflows or clips; no header/footer collision; body text legible and >=24px; palette and fonts match; the verbatim title is present; the pageno is NN; every piece of your slide's content is shown. If anything is off, edit `work/fragments/sNN.html` and re-shoot. Iterate 2 to 3 passes until it looks like a polished, premium consulting slide.
> 5. Return EXACTLY one line, nothing else:
>    ```
>    WTC_SLIDE_DONE {"slide":NN,"status":"ok|fixed|broken","note":"<=200 chars"}
>    ```
>    "ok" if right on first render, "fixed" if you iterated and it is now right, "broken" if you could not make it render (say why in note). Keep note under 200 chars; do not paste the slide or your reasoning.

`walkthechat-slide/shot.sh` (or `node shot.js`) is the proven render path: it concatenates `_shell_head.html` + your section + `_shell_foot.html` into a temp inside `WTC_SLIDE_HOME` so the relative `style.css` and `fonts/fonts.css` resolve, then runs headless Chrome at 1920x1080.

## Step 4. RECONCILE + ASSEMBLE  (single-threaded)

1. Collect the one-line handbacks. For each slide you have one `WTC_SLIDE_DONE {...}` line. Parse `slide` and `status`. Do NOT read the fragments to judge them; trust the handback plus a cheap existence check.
2. Confirm artifacts without loading them: `ls work/fragments`. Every OUTLINE line must have a matching `sNN.html`.
3. Re-run the sub-task for any slide whose status is `broken` or whose fragment is missing. Repeat until every OUTLINE slide has an `ok` or `fixed` handback and a present fragment.
4. Assemble:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/assemble.py" --fragments work/fragments --out "<dir>/<STEM>.deck.html" --outline work/OUTLINE.md --runtime "$WTC_SLIDE_HOME" --title "<deck title>"
   ```
   `assemble.py` orders fragments by OUTLINE, wraps them in the deck-stage shell, and copies `style.css`, `deck-stage.js`, and `fonts/` next to the output HTML. Keep `--title` short and on the no-em-dash rule.

## Step 5. EXPORT

1. Print PDF:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/pdf.py" "<dir>/<STEM>.deck.html" --out "<dir>/<STEM>.deck.pdf"
   ```
2. Editable PowerPoint (the build script auto-runs the layout capture from the `.html`):
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/export/pptx_build.py" "<dir>/<STEM>.deck.html" "<dir>/<STEM>.deck.pptx"
   ```
   Optional explicit capture, only to inspect or debug the layout:
   ```
   node "$WTC_SLIDE_HOME/export/capture.js" "<dir>/<STEM>.deck.html" --out work/layout.json
   ```
   then pass that `work/layout.json` to `pptx_build.py` instead of the `.html`.

## Step 6. REPORT

Print ONE block. Ask nothing further.

```
walkthechat-slide: done.
  deck:  <dir>/<STEM>.deck.html
  pdf:   <dir>/<STEM>.deck.pdf
  pptx:  <dir>/<STEM>.deck.pptx
  slides: N
  re-shot: <NN list, or "none">
```

---

Keep the coordinator thin throughout: it holds the extract summary line, the OUTLINE it wrote, the N handback lines, a few `ls` listings, and the final three paths. All slide content stays in `work/` and is read only by the sub-task that owns that one slide. That is the whole point: a deck is N independent one-slide jobs, reconciled through bounded one-line handbacks.
