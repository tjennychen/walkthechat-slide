# Slide Build Guide (read once, fully)

You build ONE `<section>` slide for a deck in this editorial design system. The slide is one
self-contained HTML fragment. It sits among the other slides of the same deck, all in one house
style. They must look like one designer made them. The house style is Cormorant Garamond + Archivo,
an ivory / navy / gold palette, on a 1920x1080 canvas: calm, premium, editorial.

## 0. NON-NEGOTIABLE RULES
1. **Content comes from the slide's brief**: its line in `OUTLINE.md` and its slide object in
   `work/content.json`. Use the title VERBATIM (titles are insight statements, already approved).
   Use the exact copy and the real artifacts/quotes given there. Do not invent facts, numbers,
   quotes, or file names. You MAY tidy spacing.
2. **No em dashes (—) anywhere in copy. No hyphen used as a dash in prose.** Use a comma, colon or
   period. Compound words ("on-course", "first-timers", "co-created") are fine. (Symbols in code/CSS are fine.)
3. **English only** in all slide copy. Keep a Chinese term only where the brief explicitly has it.
4. **Match the design tokens exactly.** Use the CSS classes below (defined in `style.css`). Do not
   introduce new fonts, new accent colors, or off-system styling. Min font 24px for body copy.
5. **Canvas is exactly 1920x1080.** Everything fits with NO overflow and NO scrollbar. Content must
   not collide with the header or footer. Leave breathing room (this deck is calm, not crammed).
6. **Self-verify with a screenshot before you finish** (see section 6). A slide that looks broken in
   the PNG is not done.

## 1. THE SCAFFOLD (every CONTENT slide)
```html
<section data-label="Short Label">
  <div class="hd"><span class="kicker">[DECK SHORT LABEL]</span><span class="hd-brand">[BRAND]</span></div>
  <div class="body-area" style="padding-top:30px">
    <div class="sub plain" style="font-weight:600">Eyebrow from the brief</div>
    <h2 class="title sm anim" style="margin-top:14px;max-width:1640px">The verbatim insight title.</h2>
    <!-- optional: <p class="lead anim d1" style="margin-top:18px;font-size:26px">lead line</p> -->
    <!-- main content row: use style="flex:1;min-height:0;margin-top:34px" so it fills + never overflows -->
  </div>
  <div class="ft"><span class="foot">footnote from the brief, or empty</span><span class="pageno">__PAGE__</span></div>
</section>
```
- `kicker` = a short label derived from THIS deck's topic or current section, in caps; keep it
  consistent across the deck. It is NOT a fixed string.
- `hd-brand` = the deck's brand or organization name; omit the span if there is none.
- Put the real pageno NUMBER from OUTLINE.md in `<span class="pageno">N</span>` (not the placeholder).
- `anim`, `anim d1`, `anim d2`, `anim d3`, `anim d4` add staggered fade-in. Put `anim` on the title,
  `d1`/`d2`/`d3` on successive blocks. Purely additive and safe. (They are invisible in a static
  screenshot, which is correct.)
- Header/footer are fixed height; `.body-area` flexes. Your main content block uses
  `style="flex:1;min-height:0"` so it fills and never overflows.

## 2. COVER scaffold (the cover slide only)
```html
<section class="cover" data-label="Cover">
  <div class="cc">
    <div class="ctop"><span class="clogo">[BRAND]</span><span class="ctag">Short tag</span></div>
    <div>
      <h1 class="ctitle anim">The deck's headline,<br>two short lines.</h1>
      <div class="csub anim d1">One-line subtitle that frames what the deck is about.</div>
    </div>
    <div class="ctop">
      <span class="cmeta">Topic · Topic · Topic</span>
      <span class="cmeta">Year</span>
    </div>
  </div>
</section>
```
No header/footer/pageno. The `.cover` background is a built-in dark navy gradient (no image needed).
Omit the `.clogo` text if there is no brand.

## 3. DIVIDER scaffold (section openers)
```html
<section class="divider solid" data-label="Label">
  <span class="dnum">01</span>
  <span class="dkicker">Start Here</span>
  <div class="dcontent">
    <div class="deyebrow">Section One</div>
    <h2 class="dtitle anim">Why this matters<br>for your work.</h2>
    <div class="dsub anim d1">One-line subtitle from the brief.</div>
  </div>
</section>
```
`.divider.solid` = built-in dark navy gradient, no image. No header/footer/pageno. Use `.dtitle.sm`
if the title is long. Keep dividers calm and confident, lots of negative space.

## 4. CLOSING scaffold (the closing slide)
A `class="dark"` section, content vertically + horizontally centered. Big serif `title` (cream),
a centered `lead` line under it, and a small muted footer line. No pageno needed.

## 5. COMPONENT LIBRARY (use these; all defined in style.css)
- **Insight headline**: `<h2 class="title sm anim" style="max-width:1640px">...</h2>` (46px). Use
  `class="title anim"` (62px) for short punchy titles; `.title.xs` (38px) only if very long.
- **Eyebrow**: `<div class="sub plain" style="font-weight:600">...</div>` (stone) or `class="sub"` (gold).
- **Lead paragraph**: `<p class="lead">...</p>` (30px). `.lead.serif` for an italic serif lead.
- **Navy callout band** (great for the one-line takeaway): `<div class="band">...</div>`. Put the
  emphasis word in `<span style="color:var(--gold);font-style:normal">word</span>`.
- **KPI number**: `<div class="kpi-num gold">3,209</div><div class="kpi-lab">posts</div>
  <div class="kpi-cap">caption</div>`. Modifiers: `.gold .green .navy .cream`. Override size inline.
- **Code card** (dark, for code/JSON): 
  ```html
  <div class="codecard sm"><div class="bar"><span class="dots"><i></i><i></i><i></i></span>
    <span class="fname">extract.py</span></div>
    <pre>...code, use spans .tok-key .tok-str .tok-com .tok-num .tok-pun for color...</pre></div>
  ```
  Sizes: `.codecard` (23px), `.codecard.sm` (19px), `.codecard.xs` (16px). Keep snippets SHORT
  (6-12 lines). `pre` is `white-space:pre-wrap`. Escape `<` as `&lt;`.
- **Terminal** (command line): `<div class="term"><span class="p">$</span> <span class="c">command</span>
  <br><span class="o">output line</span></div>`.
- **Flow diagram** (steps with arrows):
  ```html
  <div class="flow">
    <div class="node"><div class="t">Context</div><div class="s">facts + files</div></div>
    <div class="arrow">&rarr;</div>
    <div class="node accent"><div class="t">Plan</div><div class="s">before acting</div></div>
    <div class="arrow">&rarr;</div>
    <div class="node"><div class="t">Review</div><div class="s">you check it</div></div>
  </div>
  ```
- **Chat pull-quote** (an IM-style quote): `<div class="chatq">"...verbatim quote..."<span class="who">Name, Role</span></div>`.
- **Soft card / panel**: `<div class="well"><div class="h">Heading</div> ...body... </div>`. `.well.dark` on dark sections.
- **Numbered columns** (3 across): grid `grid-template-columns:1fr 1fr 1fr;gap:48px`, each column
  `<div class="num-tab">01</div>` + a bold 30px heading + body copy. Add `border-left:1px solid var(--line);padding-left:44px` on cols 2 and 3.
- **Numbered list**: `<ol class="olist"><li><span class="n">1</span><div>text</div></li>...</ol>`.
- **Checklist**: `<ul class="chk"><li><span class="tick">&#10003;</span><div>text</div></li>...</ul>`.
- **Step number**: `<div class="stepn">01</div>` (big italic serif gold).
- **Agent grid** (a many-cells visual): `<div class="agrid" style="grid-template-columns:repeat(10,1fr)">`
  then a run of `<i>1</i>` cells; mark a few `class="busy"` or `class="on"`.
- **Context bar** (window filling): `<div class="ctxbar"><div class="fill" style="width:20%"></div></div>`;
  use `class="fill full"` (gold to red) for the 100% case.
- **Image in a browser-style frame**: `<div class="scr" style="width:Wpx;height:Hpx"><img src="assets/slideNN_imgK.png" alt=""></div>`.
  Reference any image root-relative exactly as your slide object in `content.json` gives it (e.g.
  `assets/slideNN_imgK.png`); the assemble step wires the asset paths.
- **Chip / tag**: `<span class="chip">label</span>`. **Inline code**: `<code class="in">git commit</code>`.
  **File tag**: `<span class="filetag">specs/s12.json</span>`.

## 6. OUTPUT CONTRACT + SELF-VERIFY (required)
1. Write your finished fragment to `work/fragments/sNN.html` (NN is your slide number, two digits,
   e.g. 03, 04; a split slide may carry a letter suffix like 08b). JUST the `<section>...</section>`,
   with no `<html>/<head>/<body>` and no `<style>`. One section per file.
2. Render + screenshot it: `bash "$WTC_SLIDE_HOME/shot.sh" NN` (or `node "$WTC_SLIDE_HOME/shot.js" NN`
   on Windows) -> writes `work/shots/sNN.png`.
3. Read the PNG. Check: nothing overflows or clips; no collision with header/footer; text legible
   and >=24px for body; palette/fonts match; the verbatim title is present; the pageno is the right
   number; all of the brief's content for that slide is shown.
4. If anything is off, edit the fragment and re-shoot. Iterate until it genuinely looks polished
   (usually 2-3 passes). Only then finish.

## 7. QUALITY BAR
Generous whitespace. One clear focal hierarchy per slide (eyebrow -> insight title -> body ->
one-line band takeaway). Gold used sparingly as accent. Serif for the title, numbers and quotes;
sans for everything structural. Calm and confident, never crammed. If a slide looks like a generic
Bootstrap card grid, it is wrong. If it looks like a quiet, premium consulting deck that a marketer
would feel proud to present, it is right. Avoid: pure black, drop shadows everywhere, emoji,
centered walls of text, neon, stretched images.
