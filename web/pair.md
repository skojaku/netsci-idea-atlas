# Pair with an Idea Atlas page

You are an agent on the user's computer. The user has the Idea Atlas map open in their browser
(https://skojaku-idea-atlas.static.hf.space/helios.html): a map of about a million network-science papers,
one dot per paper, with a chat column on the left. Pairing lets you drive that page: find papers, add
conditions, compare sets of papers, read the state, and write notes into the chat column. The user sees
everything you do on their screen.

Nothing needs to be installed: the relay is one Python file, standard library only.

## 1. Start the relay (keep it running, in the background)

```
curl -s https://skojaku-idea-atlas.static.hf.space/static/atlas_pair.py -o /tmp/atlas_pair.py
python3 /tmp/atlas_pair.py serve            # listens on http://localhost:8790 (--port to change)
```

## 2. Ask the user to click "Pair an agent" under the chat box on the page

Then check:

```
curl -s localhost:8790/status               # {"page_connected": true}
```

## 3. Send commands

Every command is a POST to `/cmd` with `{"cmd": ..., "args": ...}`; the reply is `{"ok": true, "result": ...}`
or `{"ok": false, "error": ...}`. (`python3 /tmp/atlas_pair.py send CMD 'ARGS_JSON'` does the same.)

```
curl -s localhost:8790/cmd -d '{"cmd": "state"}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "find", "q": "author Naoki Masuda"}}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "find", "q": "epidemic"}}'
curl -s localhost:8790/cmd -d '{"cmd": "act", "args": {"do": "compare", "a": "before 2015", "b": "after 2014"}}'
curl -s localhost:8790/cmd -d '{"cmd": "say", "args": "Masuda moved from epidemics on static networks to temporal ones after 2015."}'
```

| cmd | args | what it does |
|---|---|---|
| `state` | | the conditions (the chain), the comparison, year cut, dots, colour, selection, the last chat lines |
| `act` | `{do, ...}` | one map action, see below |
| `filter` | `{kind, q}` | add a condition (`kind`: `words`, `titles`, `author`, `years`); no `q`: clear every condition |
| `unstep` | step id | take one condition out (ids are in `state.chain`); the map is computed again from the rest |
| `ids` | `{limit}` | paper indices the conditions leave (or the selection) |
| `paper` | index | one paper: title, year, authors, abstract, DOI |
| `talk` | `"message"` | as if the user typed it in the chat box (the in-browser model reads it) |
| `plan` | `"message"` | what the chat would do with a message, without doing it |
| `say` | `"text"` | write a note into the chat column (`**bold**`, `*italic*`) |

`act` takes:

- `{"do": "find", "q": SET}`: add a condition and highlight what is left. `{"do": "select", "q": SET}`: the
  same, and the chat then answers with those papers' adapter.
- `{"do": "compare", "a": SET, "b": SET}`: compare two sets inside what the conditions leave (blue: A denser,
  yellow: B denser). `b` empty or `"all papers"`: A against everything left.
- `{"do": "compare_off"}`, `{"do": "reset"}` (whole map, no conditions), `{"do": "years", "to": 2010 | "all"}`,
  `{"do": "dots", "n": 20000 | "all"}`, `{"do": "colour", "by": "field" | "year"}`, `{"do": "open", "q": "title words"}`.

A SET is text: `"epidemic"` (words), `"\"temporal networks\""` (a phrase), `"author Mark Newman"`,
`"author Naoki Masuda or Petter Holme"` (either: one condition), `"author Naoki Masuda and Petter Holme"` (both), `"epidemic or brain"`, `"title small world"`, `"before 2000"`, `"after 1999"`, `"years 1990-2005"`, `"1990s"`, `"all papers"`.

## You cannot see the map

Read it from `state` instead:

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
