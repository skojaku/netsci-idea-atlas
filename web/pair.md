# Pair with an Idea Atlas page

You are an agent on the user's computer. The user has the Idea Atlas map open in their browser
(https://skojaku-idea-atlas.static.hf.space/helios.html): a map of about a million network-science papers,
one dot per paper, with a chat column on the left. The page has a set of tools: find papers, add
conditions, compare sets of papers, lay the papers out on semantic axes, draw frames, labels and arrows on the
map, read what is in a frame, and write notes into the chat column. The user sees everything you do on their
screen, and every tool that changes the page writes one line into the chat column ("agent · frame f1 ...").

There are two ways in: **from inside the browser** (an agent in a browser extension) or **from the user's
computer** (the pairing relay below). The tools and their arguments are the same.

## How to explore (start here)

The map already knows what its clusters are about; ask it before you guess.

1. **`components`** `{m: 5}`: the main directions along which the papers differ, with the papers and fields at both
   ends. This is the data's own answer to "what are the axes here?"; begin with it rather than with axes you invent.
   **`factors`** `{m: 8}` is the factor-analysis view of the same space: the components rotated by varimax so that
   each direction is easier to name. Both run in the browser on the papers' stored summary (256 numbers each,
   already loaded): there is nothing to download. The variance spectrum is flat (the first component holds about
   4%), so do not present two or three components as *the* structure of the field.
2. **`describe`**: what a group of papers is about. The page's small model reads the mean of the papers' embeddings
   and writes a topic, as it does when the user draws a loop (shift-drag, the lasso). Use it on the ends of a
   component (`{of: [idx of its top papers]}`), on a cluster you framed (`{of: "f1"}`), on the user's loop
   (`{of: "box"}`), or on a point of the map (`{of: {x, y}}`). `as: "title"` or `"questions"` for other angles.
   It is model output: check it against the `most_cited` titles it returns.
   **`annotate`** does the frame, the `describe` and the label in one call: `{of: ...}` for one cluster, or
   `{auto: 4}` to find the 4 densest clusters among the papers on the screen and label each.
3. **`semaxis`**: then test axes of your own, read the checks ("Reading an axis" below), and name their ends with
   `describe`.
4. Show the user: `frame`, `label`, `arrow`, `say`.

Replies of `components` and `semaxis` carry a `next` field with the follow-up call.

## From a browser extension (the agent runs in the browser)

- In the page's JavaScript: `await window.atlas.tools.help()` lists the tools; `await window.atlas.tools.call(name, args)`
  runs one (or `window.atlas.tools.frame({...})` etc.).
- From an extension's content script (it shares the page's DOM but not its JavaScript):

  ```js
  document.addEventListener("atlas:result", (e) => console.log(JSON.parse(e.detail)));   // {id, ok, result | error}
  document.dispatchEvent(new CustomEvent("atlas:call", { detail: JSON.stringify({ id: 1, tool: "frame", args: { of: "epidemic", label: "epidemics" } }) }));
  ```
- The list of tools is also in the page itself: `<script type="application/json" id="atlas-tools">`.
- You can take screenshots: `state().view` gives the part of the map on the screen (map coordinates) and the size
  of the map area in px, and every tool that takes a place accepts `{screen: [...]}` in px from the map's top-left
  corner, so you can point at what you see.

## From the user's computer (the pairing relay)

Nothing needs to be installed: the relay is one Python file, standard library only.

### 1. Start the relay (keep it running, in the background)

```
curl -s https://skojaku-idea-atlas.static.hf.space/static/atlas_pair.py -o /tmp/atlas_pair.py
python3 /tmp/atlas_pair.py serve            # listens on http://localhost:8790 (--port to change)
```

### 2. Ask the user to click "Pair an agent" under the chat box, then "Use an agent in a terminal instead"

(The first panel offers a browser-extension agent; the page asks the relay for work only after the second click,
or when opened as `helios.html?pair=8790`.)

Then check:

```
curl -s localhost:8790/status               # {"page_connected": true}
```

### 3. Send commands

Every command is a POST to `/cmd` with `{"cmd": TOOL, "args": ...}`; the reply is `{"ok": true, "result": ...}`
or `{"ok": false, "error": ...}`. (`python3 /tmp/atlas_pair.py send CMD 'ARGS_JSON'` does the same.)

```
curl -s localhost:8790/cmd -d '{"cmd": "state"}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "find", "q": "author Naoki Masuda"}}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "find", "q": "epidemic"}}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "compare", "a": "before 2015", "b": "after 2014"}}'
curl -s localhost:8790/cmd -d '{"cmd": "say", "args": "Masuda moved from epidemics on static networks to temporal ones after 2015."}'
```

## The tools

| tool | args | what it does |
|---|---|---|
| `help` | | the tools, what they do, their arguments (the same as this table, from the page) |
| `state` | | what the user sees: conditions, comparison, semantic axes, marks, `view` (the map on screen), the last chat lines |
| `act` | `{do, ...}` | one map action as the chat does it: `find`, `select`, `compare`, `compare_off`, `reset`, `years`, `dots`, `colour`, `open` |
| `filter` | `{kind, q}` | add a condition (`kind`: `words`, `titles`, `author`, `years`); no `q`: clear every condition |
| `unstep` | `{id}` | take a condition out by its id (`state.chain`) |
| `semaxis` | `{x, y, k, move}` | semantic axes: score every paper on axes described in words or by papers, and move the papers there (below) |
| `semaxis_reset` | | the papers back to the map's own layout |
| `annotate` | `{of | auto, as, color}` | frame clusters and label them with what the small model says they are about |
| `describe` | `{of, as, k}` | what a group of papers is about (the lasso's topic): papers, a frame, the user's loop or a point |
| `factors` | `{m, k}` | factor analysis: the first m components rotated by varimax, easier to name; `semaxis {x: {factor: j, m}}` |
| `components` | `{m, k}` | the data's own axes (principal directions), with the papers and fields at both ends |
| `frame` | `{of, label, color, fit, dashed, id}` | draw a frame with a label: around papers (where they concentrate), a box in map coordinates, or a box on the screen |
| `label` | `{text, at, color, size, id}` | write a label at a point: map coordinates, a screen point, a paper, a frame, or papers (their median) |
| `arrow` | `{from, to, text, color, id}` | draw an arrow between two points (as `label`'s `at`), e.g. from one frame to another |
| `marks` | | the frames, labels and arrows on the map, with where they stand now |
| `erase` | `{id}` | take marks off: an id, a list of ids, or `"all"` |
| `inside` | `{of, k}` | the papers in a frame or box as they lie now: how many, the map's regions, the most cited titles (nothing changes) |
| `highlight` | `{papers}` / `{clear: true}` | colour papers brick red over a pale map, without adding a condition |
| `zoom` | `{to}` | move the view onto papers, a frame, a box, or `"all"` |
| `ids` | `{limit}` | the paper indices the conditions leave (or the marked ones) |
| `paper` | `{i}` | one paper: title, year, venue, field, citations, abstract |
| `open` | `{i}` | open a paper's window on the map |
| `say` | `{text}` | write a note into the chat column (`**bold**`, `*italic*`) |
| `talk` | `{q}` | as if the user typed it in the chat box |
| `plan` | `{q}` | what the chat would do with a request, without doing it |

Papers (`of`, `at`, `papers`, `to`) are given as a list of indices, `{"ids": [...]}`, or a set as text: `"epidemic"`
(topic words), `"author Naoki Masuda"`, `"title small world"`, `"years 1990-2005"`, `"before 1990"`. A place is
`[x, y]` (map coordinates), `{"screen": [px, py]}`, `{"paper": i}` or a frame's id (`"f1"`); a box is
`{"box": [x0, x1, y0, y1]}` or `{"screen": [left, top, right, bottom]}`. Colours: `red`, `blue`, `green`,
`orange`, `purple`, `brown`, `grey`, `black` or `#hex`. Marks made around papers follow them when they move (onto
semantic axes and back); marks made at coordinates stay where they are on the map.

```
curl -s localhost:8790/cmd -d '{"cmd": "frame", "args": {"of": "epidemic", "label": "epidemics", "color": "red"}}'
curl -s localhost:8790/cmd -d '{"cmd": "frame", "args": {"of": "author Olaf Sporns", "label": "Sporns", "color": "blue"}}'
curl -s localhost:8790/cmd -d '{"cmd": "arrow", "args": {"from": "f1", "to": "f2", "text": "shared methods"}}'
curl -s localhost:8790/cmd -d '{"cmd": "inside", "args": {"of": "f1", "k": 5}}'
curl -s localhost:8790/cmd -d '{"cmd": "erase", "args": {"id": "all"}}'
```

A frame around papers reports `share_inside`: the share of those papers inside it. A small share means the papers
are spread over the map and the frame shows only their densest place; say so when you describe it.

`act` takes:

- `{"do": "find", "q": SET}`: add a condition and highlight what is left. `{"do": "select", "q": SET}`: the
  same, and the chat then answers with those papers' adapter.
- `{"do": "compare", "a": SET, "b": SET}`: compare two sets inside what the conditions leave (blue: A denser,
  yellow: B denser). `b` empty or `"all papers"`: A against everything left.
- `{"do": "compare_off"}`, `{"do": "reset"}` (whole map, no conditions), `{"do": "years", "to": 2010 | "all"}`,
  `{"do": "dots", "n": 20000 | "all"}`, `{"do": "colour", "by": "field" | "year"}`, `{"do": "open", "q": "title words"}`.

A SET is text: `"epidemic"` (words), `"\"temporal networks\""` (a phrase), `"author Mark Newman"`,
`"author Naoki Masuda or Petter Holme"` (either: one condition), `"author Naoki Masuda and Petter Holme"` (both), `"epidemic or brain"`, `"title small world"`, `"before 2000"`, `"after 1999"`, `"years 1990-2005"`, `"1990s"`, `"all papers"`.

## Reading the map

Through the relay you cannot see the map; from a browser extension you may see a screenshot, but dots and
colours are easy to misread. Either way, read it from `state` (and `inside`, `marks`):

- `state.shown`: what the user is looking at (the comparison colours, the marked papers, or the whole map).
- `state.where`: the map's named regions each set falls in, largest share first, for the conditions and for
  A and B of a comparison. Say "Masuda's papers sit mostly in *Temporal networks*", not "the blue area on the
  left": only claim what `state` and `paper` tell you.
- `state.chain`: the conditions in order, with how many papers are left after each.

Author names can be shared by several people (homonyms): check a few `paper` results before you describe an
author, and add a words condition (e.g. `network`) to keep the right one.

## How conditions work

Conditions are a chain, shown at the top right of the page in order. Each works on what the ones before it
left: filters narrow the papers, a comparison splits what is left into A and B. `filter` adds a step even when one of the
same kind is there (author Masuda, then author Holme: their joint papers); `act find`/`select` replace the
condition of the same kind, as the chat does. Removing a step recomputes the map from the
rest. Tell the user what you did in the chat column with `say`, briefly.

## Semantic axes: lay the papers out on axes you describe

An axis has two ends (poles). A pole is one or more short texts, or a set of papers. The page embeds the texts
with the same model as the papers (in the browser); a pole of papers is the mean of their embeddings. The axis is
a = mean(positive pole) - mean(negative pole), and every paper is scored by cos(paper - corpus mean, a): above 0
it leans to the positive end, below 0 to the negative one. (The corpus mean is taken off first: every embedding
shares a large common direction, which otherwise makes any two poles look alike.) With `move` (the default) the
papers then move: x = the score on axis x (left: `neg`, right: `pos`), y = the score on axis y (down: `neg`, up:
`pos`). With only x, y is relevance by default (`"view": "relevance"`): x = similarity to `pos` minus
similarity to `neg`, y = the two summed, so papers unrelated to both poles sink to the bottom instead of piling up
in the middle (a hairball); `"view": "map"` keeps the map's own y. `"move": false` is a trial: you get the report, nothing moves.

```
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"pos": "machine learning", "neg": "statistical physics"}, "move": false}}'
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"pos": "papers: author Olaf Sporns", "neg": "papers: author Alessandro Vespignani"}, "move": false}}'
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"pos": ["opinion polarization in online social networks", "political polarization"],
                                                                 "neg": ["cooperation in evolutionary games", "cooperation among individuals"]}}}'
curl -s localhost:8790/cmd -d '{"cmd": "components", "args": {"m": 5}}'           # the data's own axes
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"component": 1}}}'
curl -s localhost:8790/cmd -d '{"cmd": "semaxis_reset"}'
```

A pole entry can be a text, `"papers: SET"` (any set in the grammar above: `"papers: author Olaf Sporns"`,
`"papers: title small world"`, `"papers: box"` for the loop the user drew), `{"papers": [ids]}`, or a list of these.
`{"component": j}` instead of `{pos, neg}` is the data's j-th principal direction (`components` lists them).

### Reading an axis: what the reply tells you, and what it does not

Any pair of poles finds papers that match it at its extremes, so an axis always *looks* meaningful at its ends.
Measured on this atlas: 10 pairs of random paper titles used as poles give the same spread (`sd` 0.059-0.071) and
the same share of the scores explained by the fields (4-12%) as axes that read well. The reply includes that
range (`randomPoles`) so you can see it. Judge an axis by these, in this order:

1. **`top`, `bottom` and `along`.** Read the papers at both ends *and* those along the axis (`along`: the papers at
   the 5, 25, 50, 75 and 95% points). The extremes are often short or odd titles; the middle shows whether the
   axis orders the bulk of the papers. Both ends should be what the poles describe. Same-title duplicates are
   listed once.
2. **`wording`** (when a pole has two or more entries): the order of the papers with one text per pole, correlated
   with the full axis. Below ~0.7 the axis is an artefact of the phrasing. Give each pole two or three wordings to
   get this check.
3. **`fields`**: the fields with the highest and lowest mean scores, and `eta2`, the share of the scores' variance
   the fields explain. Check the direction against what you expect (machine learning <-> statistical physics:
   computer science at one end, physics and mathematics at the other). A high `eta2` means the axis mostly
   separates fields; a low one means it cuts across them (which can be what you want).
4. **`poleSimilarityCentred`**: the two poles' cosine after the corpus mean is taken off. On this atlas, axes
   that failed because of an ambiguous word scored 0.72-0.77, axes that worked 0.59-0.66, and poles made of two
   authors' papers about 0.2. Above ~0.7: the ends say much the same to the model. (`poleSimilarity` is the raw
   cosine: high for everything, 0.7-0.9.)
5. **`poleScores`**: each pole entry's own score; positive entries should score > 0, negative < 0. One on the
   wrong side disagrees with the rest of its pole.
6. **`simPos`, `simNeg`** on each listed paper: its similarity to each pole. A score near 0 can mean "between
   the poles" (both similar) or "unrelated to both" (both low); these tell which.
7. `corr_xy` (two axes): above ~0.8 in size, x and y measure much the same. `inBasis`: the share of the axis the
   stored 256-dimension summary of the papers can see; scores correlate about 0.98 with exact ones.

Do not use `sd` (spread) to rank axes: it barely varies between good, bad and random axes.

### Writing poles: what agents found on this atlas

- **Phrases in context, not bare keywords.** Most failures came from ambiguous words: "polarization" pulled in
  laser and plasma physics, "trust" computational trust models, "evolution" developmental psychology,
  "structure/topology" power grids and sensor networks, "cognition" papers on reasoning in language models.
  Write "opinion polarization in online social networks", not "polarization".
- **Several wordings per pole** (two or three), then read `wording`. One unambiguous phrase is better than a list
  of loosely related words: every extra word is another way to be misread.
- **Poles made of papers** anchor the ends in the corpus instead of in the model's reading of a few words:
  `"papers: author ..."`, `"papers: title ..."`, or a loop the user drew (`"papers: box"`). Comparing two sets of
  papers this way is the most reliable axis.
- **Let the data propose axes**: `components` gives the main directions along which the papers differ, with the
  papers and fields at both ends; name each from them. On this atlas the first three were biomedicine <->
  control and computer science, graph neural networks <-> medicine, and computational social science <->
  control-theory mathematics.
- **Narrow the papers first.** The atlas is broad (lasers, endophthalmitis, VM migration), so network-science
  axes are diluted. With conditions set (`filter` or `act find`), the stats, ends and checks are taken over the
  papers left; e.g. add the words condition "network" before projecting.
- Axes found to work, for reference (pole wordings as tried): statistical physics <-> machine learning;
  social networks and human behaviour <-> protein interaction and gene regulation (probably the main "who is
  being studied" axis); brain <-> cities, transport and infrastructure (the brain end leaks to language-model
  reasoning through "cognition"); theory <-> empirical case study (the empirical end is applied data mining).
  Half-working: epidemics <-> economics became contagion <-> decision modelling; qualitative <-> computation
  found a social-psychology cluster (intergroup contact, ethnic diversity, social support), not a method.
- When you describe an axis to the user, say what you checked (ends, along, wording, fields) and what you did not.
