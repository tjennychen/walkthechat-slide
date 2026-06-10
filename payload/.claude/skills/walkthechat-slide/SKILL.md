---
name: walkthechat-slide
description: Use when the user wants to turn ONE input file (pdf, pptx, md, txt) into a finished house-style slide deck plus a print PDF plus an editable PowerPoint, in one shot. Triggers include "walkthechat-slide <file>", "make a deck from <file>", "build a deck from this", "/walkthechat-slide". This skill is the live demo of context-window-management: the main thread stays thin and fans out one tool-restricted sub-agent per slide, each owning a single fragment, while all heavy reading and writing happens off the main thread in files.
---

# WalktheChat Slide (orchestrator)

You turn ONE input file into three deliverables that sit next to it: `<stem>.deck.html`, `<stem>.deck.pdf`, `<stem>.deck.pptx`. You do this as an ORCHESTRATOR, not a worker. The deterministic scripts do the data work. One sub-agent per slide does the design work. You coordinate, read short summaries, and transition phases. You never read the bulk content into your own window.

## What engine this is

This skill IS the operative application of the `context-window-management` skill. That skill is the engine here; read it if you have not. Every step below cites the pattern it implements:

- **P1 orchestrator-only main thread.** You run scripts via Bash, spawn sub-agents, read bounded summaries, and write phase transitions. You do no raw slide work yourself.
- **P2 external state in files.** All real state lives in `work/`: `content.json`, `OUTLINE.md`, `DESIGN_GUIDE.md`, `fragments/sNN.html`, `shots/sNN.png`, `layout.json`. Agents read these directly from disk. Nothing of size passes through your context.
- **P3 bounded manifest handoff.** Each sub-agent returns exactly one line: `WTC_SLIDE_DONE {"slide":NN,"status":"ok|fixed|broken","note":"<=200 chars"}`. You parse that line. You never read the agent's full reasoning.
- **P4 parallel fanout plus launch-turn barrier.** In BUILD you spawn all slide agents in ONE turn with `run_in_background: true`, then END THE TURN. You reconcile only in the next turn, after completions arrive.
- **P5 one agent equals one slide equals one artifact.** Each sub-agent writes exactly one `work/fragments/sNN.html`. Nothing else.
- **P6 read summary not state.** You route on the manifest line and on `ls` / `grep` over `work/`, never by reading `content.json` or any slide HTML.
- **P7 tool-restricted sub-agents.** Each agent is allowed only Read, Write (scoped to its own fragment), Bash (scoped to its own shot command), and Glob.

Two ideas are borrowed from `deck-mode`, and only two: the **manifest handoff** (each sub-agent hands back a short manifest, integration reads summaries not slides) and **serialize same-file edits** (no two agents touch the same file). The second is satisfied for free here because every sub-agent owns a disjoint fragment `sNN.html`, so the BUILD fanout is genuinely parallel rather than serialized. Everything else in deck-mode is out of scope; the operative model is context-window-management.

## Hard copy rules (these bind you AND every sub-agent)

- NO em dashes. NO hyphen used as a dash in prose. Use commas, colons, periods. Ordinary compounds like "on-course" or "first-timers" are fine.
- English only in slide copy. Keep a Chinese term only where the source explicitly carries it (for example a brand name written in Chinese).
- Titles are insight statements, used VERBATIM from `OUTLINE.md`. Invent no facts, numbers, quotes, or file names.
- Canvas is exactly 1920x1080, no overflow, no scrollbar. Min body font 24px.

## Environment (resolve once, pass down)

Resolve these at the top of step 1 and reuse them. Each script also self-probes, so they work even if nothing is exported, but set them so behavior is deterministic:

- `WTC_SLIDE_HOME` = `<project>/walkthechat-slide` (the runtime folder holding `deck-stage.js`, `style.css`, `fonts/`, `_shell_head.html`, and the scripts). For this repo that is `<repo>/payload/walkthechat-slide` during development, and the installed payload root otherwise.
- `WTC_SLIDE_WORK` = `<cwd>/work`.
- `WTC_SLIDE_PYTHON` = a python that imports both `fitz` and `pptx`. Fallback probe order: `$WTC_SLIDE_PYTHON`, `python3`, `python`, `/usr/bin/python3`, first whose `-c "import fitz,pptx"` exits 0.
- `WTC_SLIDE_CHROME` = a Chrome, Chromium, or Edge binary. Fallback probe: `$WTC_SLIDE_CHROME`, `$CHROME`, then per-OS known paths.

If python or chrome cannot be resolved, STOP and tell the user to run `npx walkthechat-slide doctor`, then wait. Do not improvise a deck without a verified toolchain.

---

# THE 6-STEP FSM

`PREFLIGHT+EXTRACT -> PLAN -> BUILD (spawn, end turn) -> RECONCILE+ASSEMBLE -> EXPORT -> REPORT`

Run steps 1 and 2 in your first turn. Spawn step 3 and then END THE TURN. Run steps 4, 5, 6 in the following turn or turns. Use the EXACT CLI signatures shown; sibling modules implement them verbatim.

## Step 1. PREFLIGHT + EXTRACT  (P1, P2, P6)

1. Resolve `INPUT` (the file the user named) to an absolute path. Set `STEM` = the input filename without its extension. Final outputs land next to the input: `<dir>/<STEM>.deck.html`, `.deck.pdf`, `.deck.pptx`.
2. Resolve `WTC_SLIDE_HOME`, `WTC_SLIDE_WORK`, `WTC_SLIDE_PYTHON`, `WTC_SLIDE_CHROME` as above. `mkdir -p work work/assets work/fragments work/shots`. If python or chrome is unresolved, tell the user to run `npx walkthechat-slide doctor` and stop.
3. Run extraction:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/extract.py" INPUT --out work/content.json --assets work/assets
   ```
   This writes `work/content.json` and any `work/assets/slideNN_imgK.ext`, and prints ONE line:
   ```
   walkthechat-slide: N slides, M images, roles=[...]
   ```
4. Read ONLY that one printed line. Capture N (slide count), M (image count), and the role list. DO NOT cat or Read `work/content.json`; it is large and CJK-bearing, and reading it defeats P1 and P6. Its detail is for the per-slide sub-agents, who each read only their own slide object.

Transition condition: extract exited 0 and printed the summary line with N >= 1.

## Step 2. PLAN  (P2)

1. Write a thin `work/OUTLINE.md`: exactly one line per slide, in final presentation order. OUTLINE order is AUTHORITATIVE; everything downstream follows it. Line format:
   ```
   NN | role | "verbatim title" | pointer
   ```
   - `NN` is the zero-padded slide number (`01`, `02`, ... and a letter suffix like `08b` is allowed if you split a slide).
   - `role` is one of `cover | divider | content | data-chart | quote | closing` (the `slide_role` values from content.json).
   - `"verbatim title"` is the exact title to print, in quotes. It must be an insight statement, not a topic label. Pull the title from the source where one exists; otherwise compose a faithful insight from the slide's own text without inventing facts.
   - `pointer` is a short locator the sub-agent uses to find its material, normally `content.json#<slide_number>` (the slide object index), plus any asset hint like `assets/slide03_img1.png`.

   You may write OUTLINE.md from the extract summary plus minimal targeted peeks; do NOT load the whole content.json to do it. If you must inspect one field, prefer a narrow `grep`/`jq`-style Bash read over a full Read. Keep the file thin; it is a plan, not the content.
2. Copy the design contract into the work dir so sub-agents read a local copy:
   ```
   cp "$WTC_SLIDE_HOME/DESIGN_GUIDE.md" work/DESIGN_GUIDE.md
   ```

Transition condition: `work/OUTLINE.md` exists with N lines, and `work/DESIGN_GUIDE.md` exists.

## Step 3. BUILD  (P4, P5, P7) : spawn all, then END THE TURN

Spawn ONE sub-agent per OUTLINE line, ALL in this single turn, each `run_in_background: true`, using the SPAWN TEMPLATE below verbatim with `NN`, the role, the verbatim title, and the pointer filled in per slide. They are independent (disjoint fragments), so this is true parallel fanout.

After spawning every agent, STOP. End the turn. This is the **launch-turn barrier**: do not reconcile, do not assemble, do not poll, do not read any fragment in the same turn that spawned the agents. Reconciliation happens next turn once completion notifications arrive.

### SPAWN TEMPLATE (write it out fully, one per slide)

```
Task(
  subagent_type: "general-purpose",
  name: "slide-NN",
  run_in_background: true,
  allowed-tools: ["Read", "Write", "Bash", "Glob"],
  prompt: """
You build EXACTLY ONE slide for the WalktheChat Slide deck: slide NN. You write ONE file and nothing else: work/fragments/sNN.html. You are tool-restricted: Read, Write (only work/fragments/sNN.html), Bash (only the shot command shown), Glob. Do not write or edit any other path. Do not read content.json whole; read only your one slide object.

HARD COPY RULES (non-negotiable):
- No em dashes. No hyphen used as a dash in prose. Use commas, colons, periods. Ordinary compounds like "on-course" are fine.
- English only in slide copy (keep a Chinese term only if your slide object explicitly carries it, e.g. a brand name written in Chinese).
- Use the title VERBATIM as given below. Invent no facts, numbers, quotes, or file names. You may tidy spacing only.
- The title must read as an insight statement, not a topic label.
- Canvas is exactly 1920x1080. Nothing overflows, no scrollbar, no collision with the header or footer. Minimum body font 24px. Leave breathing room; this deck is calm, not crammed.

YOUR SLIDE:
  number: NN          (use this exact integer as the printed pageno)
  role:   <ROLE>      (cover | divider | content | data-chart | quote | closing)
  title:  "<VERBATIM TITLE>"
  pointer: <POINTER>  (e.g. content.json#<slide_number>, plus any asset like assets/slideNN_imgK.png)

STEPS:
1. Read work/DESIGN_GUIDE.md IN FULL. It defines the scaffolds (cover, divider, content, closing), the component library (band, kpi-num, codecard, term, flow, chatq, well, num-tab, olist, chk, agrid, ctxbar, scr, chip), the design tokens, and the quality bar. Follow it exactly. Introduce no new fonts or accent colors.
2. Read ONLY your slide's brief: your line in work/OUTLINE.md, and the slide object at your pointer in work/content.json (the object whose slide_number matches, or the index given). Read JUST that slide object, not the whole array. Use its title, text, quotes, kpis, and any images it lists. If it lists an image, reference it as a root-relative path exactly as content.json gives it (e.g. assets/slideNN_imgK.png); the assemble step wires asset paths.
3. Write work/fragments/sNN.html as a BARE <section>...</section> only: no <html>, <head>, <body>, or <style>. Use the matching DESIGN_GUIDE scaffold for your role and the component classes. Put the real page number NN in <span class="pageno">NN</span> on content slides (cover, divider, closing carry no pageno). Pick the title size class per the guide (.title.sm for insight lines, .title for short punchy, .title.xs only if very long). One clear focal hierarchy: eyebrow, insight title, body, optional one-line band takeaway.
4. SELF-VERIFY. Render and screenshot your fragment:
       bash walkthechat-slide/shot.sh NN
   (On Windows where bash is unavailable, run:  node shot.js NN  )
   This writes work/shots/sNN.png. Read that PNG. Check: nothing overflows or clips; no header/footer collision; body text legible and >=24px; palette and fonts match; the verbatim title is present; the pageno is NN; every piece of your slide's content is shown. If anything is off, edit work/fragments/sNN.html and re-shoot. Iterate 2 to 3 passes until it genuinely looks like a polished, premium consulting slide.
5. Return EXACTLY one line as your final message, nothing else:
       WTC_SLIDE_DONE {"slide":NN,"status":"ok|fixed|broken","note":"<=200 chars"}
   Use "ok" if it looked right on the first render, "fixed" if you iterated and it now looks right, "broken" if you could not make it render correctly (say why in note). Keep note under 200 characters; do not paste the slide or your reasoning.
"""
)
```

Notes for filling the template:
- The shot command is `bash walkthechat-slide/shot.sh NN` on mac and linux, `node shot.js NN` on Windows. `walkthechat-slide/shot.sh` is the proven render path: it concatenates `_shell_head.html` + the section + `_shell_foot.html` into a temp inside `WTC_SLIDE_HOME` so the relative `style.css` and `fonts/fonts.css` resolve, then runs headless Chrome at 1920x1080.
- One agent per OUTLINE line. If OUTLINE has a split slide like `08b`, that agent's `NN` is `08b` and it writes `work/fragments/s08b.html`.

Then END THE TURN.

## Step 4. RECONCILE + ASSEMBLE  (P3, P6, then P2 assemble) : next turn, single-threaded

1. Collect the manifest lines. For each spawned agent you now have one `WTC_SLIDE_DONE {...}` line. Parse `slide` and `status`. Do NOT read the fragments to judge them; trust the manifest plus a cheap existence check.
2. Confirm artifacts on disk without loading them:
   ```
   ls work/fragments
   ```
   Every OUTLINE line must have a matching `sNN.html`.
3. Re-spawn any slide whose status is `broken`, or whose fragment is missing, using the same SPAWN TEMPLATE (single agent, you may run it foreground this time since it is one slide). If you re-spawn, apply the launch-turn barrier again: spawn, end turn, reconcile next turn. Otherwise continue.
4. When every OUTLINE slide has an `ok` or `fixed` manifest and a present fragment, assemble:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/assemble.py" --fragments work/fragments --out "<dir>/<STEM>.deck.html" --outline work/OUTLINE.md --runtime "$WTC_SLIDE_HOME" --title "<deck title>"
   ```
   `assemble.py` orders the fragments by OUTLINE, wraps them in the deck-stage shell, and copies `style.css`, `deck-stage.js`, and `fonts/` next to the output HTML. The `--title` is the deck title for the document and cover context; keep it short and on the no-em-dash rule.

Transition condition: `<dir>/<STEM>.deck.html` exists and assemble exited 0.

## Step 5. EXPORT  (P1; the scripts do the heavy lifting)

Run both exporters. They read the deck HTML, not your context.

1. Print PDF:
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/pdf.py" "<dir>/<STEM>.deck.html" --out "<dir>/<STEM>.deck.pdf"
   ```
2. Editable PowerPoint (the build script auto-runs the layout capture; you may also run capture explicitly first if you want a `layout.json` to inspect):
   ```
   "$WTC_SLIDE_PYTHON" "$WTC_SLIDE_HOME/export/pptx_build.py" "<dir>/<STEM>.deck.html" "<dir>/<STEM>.deck.pptx"
   ```
   Optional explicit capture (only if you want to inspect or debug the layout): `node "$WTC_SLIDE_HOME/export/capture.js" "<dir>/<STEM>.deck.html" --out work/layout.json`, then pass that `.json` to `pptx_build.py` instead of the `.html`.

Transition condition: both `.deck.pdf` and `.deck.pptx` exist.

## Step 6. REPORT

Print ONE block. Style is fixed; ask nothing further.

```
walkthechat-slide: done.
  deck:  <dir>/<STEM>.deck.html
  pdf:   <dir>/<STEM>.deck.pdf
  pptx:  <dir>/<STEM>.deck.pptx
  slides: N
  re-shot: <NN list, or "none">
```

---

# Why this stays thin (the demo claim)

At no point does the orchestrator hold `content.json`, a slide fragment, or `layout.json` in its window. It holds: the extract summary line (one line), the OUTLINE it wrote (N short lines), N manifest lines, a few `ls` listings, and the final three paths. Every kilobyte of slide content lives in `work/` and is read only by the sub-agent that owns that one slide. That is P1, P2, P5, and P6 working together, and it is the whole point of the demo: a 36-slide deck builds with the main thread spending almost nothing, because the deck is N independent one-slide jobs reconciled through bounded manifests.
