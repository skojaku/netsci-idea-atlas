# Pair with an Idea Atlas page

You are an agent on the user's computer. The user has the Idea Atlas map open in their browser
(https://skojaku-idea-atlas.static.hf.space/helios.html): a map of about a million network-science papers,
one dot per paper, with a chat column on the left. The page has a set of tools: find papers, add
conditions, compare sets of papers, lay the papers out on semantic axes, draw frames, labels and arrows on the
map, read what is in a frame, and write notes into the chat column. The user sees everything you do on their
screen, and every tool that changes the page writes one line into the chat column ("agent · frame f1 ...").

There are two ways in: **from inside the browser** (an agent in a browser extension) or **from the user's
computer** (the pairing relay below). The tools and their arguments are the same.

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

### 2. Ask the user to click "Pair an agent" under the chat box on the page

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
| `semaxis` | `{x, y, k, move}` | semantic axes: score every paper on axes described in words, and move the papers there (below) |
| `semaxis_reset` | | the papers back to the map's own layout |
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

## Semantic axes: lay the papers out on axes you describe in words

An axis is two ends (poles), each one or more short texts. The page embeds the texts with the same model as the
papers (in the browser), takes a = mean(positive texts) - mean(negative texts), and scores every paper by
cos(paper, a): above 0 leans to the positive end, below 0 to the negative one. With `move` (the default) the
papers then move: x = the score on axis x (left: `neg`, right: `pos`), y = the score on axis y (down: `neg`, up:
`pos`), or the map's own y when there is only x. `"move": false` is a trial: you get the report, nothing moves.

```
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"pos": "empirical analysis of real data", "neg": "mathematical theory and proofs"}, "move": false}}'
curl -s localhost:8790/cmd -d '{"cmd": "semaxis", "args": {"x": {"pos": "empirical analysis of real data", "neg": "mathematical theory and proofs"},
                                                            "y": {"pos": ["biology", "medicine"], "neg": ["social media", "online communities"]}}}'
curl -s localhost:8790/cmd -d '{"cmd": "semaxis_reset"}'
```

The reply, per axis, tells you whether the axis is any good. Read it before you move the papers or describe them:

- `poleScores`: each pole text's own score on the axis. A positive text should score > 0 and a negative one < 0;
  one on the wrong side means the texts of that pole disagree.
- `poleSimilarity`: cosine of the two poles' mean embeddings. Close to 1 (above ~0.97): the two ends say almost
  the same thing to the model, and the axis is mostly noise.
- `stats`: the papers' scores (`sd`, percentiles). A small `sd` next to other candidate axes: the papers do not
  spread along this axis.
- `top`, `bottom`: the `k` papers (default 8) most toward each end, with title, year and score. Open some with
  `paper` and check that they are what the pole texts describe; if not, rephrase the poles (more concrete words,
  several texts per pole) and try again.
- `corr_xy` (two axes): above ~0.8 in size, x and y measure much the same.
- `inBasis`: the share of the axis the papers' stored embeddings can see (they are a 256-dimension summary);
  scores correlate about 0.98 with exact ones.

Short noun phrases in the papers' own vocabulary work best ("random graph models", not "papers that are about
models of random graphs"). With conditions set (`filter`), the stats and ends are taken over the papers left.
