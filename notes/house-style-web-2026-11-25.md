# House style for Idea Atlas (map UI + How it works)

Source: the owner's slide skill (~/.claude/skills/slide/HOUSE_STYLE.md "Update 2026-10-17"
and later, house/theme-house.css override block ~line 1105, FIGURE_GUIDE.md,
TALK_PLAYBOOK.md, house/sketch_kit.py). The owner asked that both the map UI and the How
it works page follow these principles. Below: the rules, then how each maps to the web app.

## Rules (from the skill)
Typography
- Libre Baskerville for titles, body, labels, captions (Georgia fallback). Caveat (500/600)
  for handwriting: asides, labels inside drawings, call-outs. Google Fonts:
  `Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=Caveat:wght@500;600`.
- Three voices: upright Baskerville = the author stating; Caveat = the author thinking
  aloud (asides); Baskerville italic = quotation.
- Titles bold, line-height ~1.18, letter-spacing -0.01em, text-wrap: balance. Body
  line-height ~1.42. Caveat reads small: set ~1.35x larger than surrounding text.
- Sentence case. Wide tracking (0.12-0.26em) only for tiny labels.

Colour tokens (use only these; "not new hexes")
- ink #000000 (text, outlines, edges); muted #6B6B6B (anything not the point);
  pale #D9D9D9 / faint #EEEEEE (de-emphasised fills);
  hot #B14434 brick red = THE point (the answer, the current target, key term);
  cool #3959A6 = second emphasis, high end of a value scale;
  light blue #8FA3D6, light red #D98A7C = 3rd/4th categories, sparingly;
  deep #22336B = outlines of boxes/nodes;
  paper cream #FDFBF7 (pure white #ffffff is retired); text halo #FBF9F4.
- No orange, gold, green. "The whole palette is muted. Only the point is saturated."
  One meaning per colour throughout. Key terms: red with a brush underline.

Figures
- Hand-drawn look: inline SVG with sketch_kit.py's ROUGH filter (feTurbulence
  baseFrequency 0.035 -> feDisplacementMap scale 5, plus pencil grain). Labels in Caveat.
  Arrows = line + open polyline head, round linecap. No clip-art. He dislikes clean vector
  figures.
- The object of the figure in red (or largest); everything else grey/ink.
- No frames, boxes, tinted panels or separator lines around figures (at most a short dotted
  divider). No white box behind a figure; images blend into the paper with
  mix-blend-mode: multiply. Shadows only on photographs/screenshots, never on drawings.
- Direct labels at the thing (or a thin straight arrow); values next to their node, never on
  an edge midpoint. Text over drawings gets a halo (paint-order: stroke; stroke #FBF9F4;
  stroke-width ~9px), not a chip.
- Call-out: grey ring + 1-3 short Caveat lines (<= ~5 words) + arrow to the ring. Red only
  for the figure's own claim. Asides: Caveat, muted, <= ~8 words, thin curved arrow.
- No sentences inside figures: numbers and 2-5 word labels only. One idea per figure; a
  figure that needs a legend does too much. No bar charts. Highlight by fading the rest.
- Same concept = same picture, same colour throughout.

Prose
- Literal, direct, brief; no figures of speech, no thematic/poetic titles, no metaphors,
  no verbs of life/war/commerce for mathematical objects, no "A, not B" antithesis,
  NO EM-DASH anywhere (use colon, semicolon, full stop). Headings state the claim or the
  question literally with the technical term ("The title is the message as a sentence").
- One idea per sentence; delete clauses with no fact, cause, number or instruction. Show a
  concrete instance. A bold takeaway line (one hot keyword) may close a section.

Layout
- Centred on the vertical axis by default; big figures; alternate light and heavy blocks.
- Emphasis hierarchy: saturation, then size, then brush underline. Muted = context.

## Mapping to the web app
- Fonts: load both families (index.html <link>); Libre Baskerville for all UI text (header,
  chips, windows, legend, cards, How page), tabular-nums where numbers align; Caveat for
  asides/hints (the first-visit hint line, the loader's step text may stay Baskerville),
  for figure labels in How it works, and optionally region labels on the map? NO: region
  names are statements; keep them Baskerville bold with a cream halo.
- Surfaces: page and map background cream #FDFBF7 (canvas fill too; check the density
  backdrop and veil colours use the cream, e.g. rgba(253,251,247,a)). Floating panels
  (Inspector, legend, year pill, author card, gear popover, loader card) are cream, not white;
  they float over the map so they need separation: a thin #D9D9D9 hairline and at most a
  very soft shadow. Keep chrome minimal: no tinted badges/boxes; badges become small-caps
  muted labels; dotted dividers instead of solid lines.
- Accent: replace navy #1f3a5f / accent-soft with the tokens: primary controls (selected
  chip, Ask button, selected tab underline, slider fill) in deep #22336B or cool #3959A6;
  the CURRENT TARGET (ring around point/paper, box outline, its pulse) in hot #B14434,
  because it is "the point". Warnings in hot too (they are rare). Links cool.
- Map field colours: 8 field groups still need 8 distinguishable hues on the dots. Keep
  them categorical but muted toward the house palette (no green/orange/gold per the rules
  is impossible with 8 groups; use the house hues first: cool #3959A6, light blue #8FA3D6,
  hot-ish #D98A7C, deep #22336B, muted grey, plus muted teal/olive/plum only as needed),
  then VALIDATE with the dataviz skill's validator:
  `node ~/.claude/skills/dataviz/scripts/validate_palette.js "<hex,...>" --mode light --surface "#FDFBF7"`
  and fix FAILs. Do not use #B14434 for a field (it is reserved for the target).
- Year colouring stays cividis (the owner asked for cividis explicitly; that overrides the
  house faint->cool scale).
- How it works:
  - Headings as literal claims (e.g. "3. The map places similar papers close together"),
    no em-dashes, short sentences, one idea per sentence; keep facts as they are now.
  - Figures without white cards/frames; images with mix-blend-mode: multiply; app
    screenshots may keep a soft shadow (they are "photographs").
  - Redraw the custom SVGs (the blank-point decoding diagram and the corpus funnel) in the
    hand-drawn style: ROUGH filter, Caveat labels, ink/grey lines, the point of each figure
    in hot red (blank point: the click and the mixed latent; funnel: the final 668k set),
    halos on labels, no boxes (or rough-edged ones only where a box IS the object), direct
    labels, no sentences inside.
  - Fix figure numbering (currently "Fig. 2" twice): number in order of appearance.
