# Planner LoRA v2: training plan (final)

2026-11-27. Built from `PLAN_v2_draft.md` (d4888ef) and the Fable review of it (summary below). This file is
the plan the agents follow; the draft stays as the record of the pilots.

## Why the draft was not run as written

Fable's review found three blocking problems (numbers recomputed from the files):

- **B1. The map/words/nothing and control steps cannot see the message.** `railControl` passes only the part
  (`railShots(part, [], ...)`; `whole` is unused). After alignment v2, 66 of 778 gold `nothing` parts in train are
  command-shaped ("all years", "start over", "select them"), correct only given the whole message. The model is
  taught "all years" = nothing; the test then asks "bak to all yrs". The 19/20 check covers only the changed
  alignments (Wilson 76-99%).
- **B2. Half of the dev error is unreachable by any LoRA from this pipeline.** 15 of 221 dev messages have no
  oracle path and fail in every run (15 of 28 failures). On the reachable 206 the model is at 93.7%. Train drops
  147 of 1,998 the same way, and they are exactly the test-failure class ("all yrs bak pls", "dots 3k",
  "get rid of the highlights"). Many are writer label errors.
- **B3. The evaluation cannot show v2 beats v1.** Test n=96 (v1 80.2%, 95% CI 71-87). The v2 writer styles were
  informed by the test failures, so `test.jsonl` is no longer clean for v2. Dev is split by message, not by
  writer (33 dev messages have a train near-twin at difflib >= 0.85). The "weak spot" data was easier for v1
  (92.5%) than the old data (86.2%), which is why it did not move dev.

## Decisions on the open questions (Fable defaults; the user is away)

| # | Question | Decision now | User? |
|---|---|---|---|
| 1 | Time cut before 1999 | Clamp to 1999 and say so ("the time slider starts at 1999"), offer "highlight the papers up to 1985" via `askBack`. Labels keep intent. Applies to `years` and `compare ... to=Y`. | confirm later |
| 2 | "by Newman and Strogatz" | Out of this round: not trained, not tested (test2 items get an `alt`). | **yes**: either vs joint |
| 3 | Two sets of the same kind in one message | Union inside one message (an `act()` rule); replace across messages. Keep such labels. | no |
| 4 | Merge find and select | Keep both (they differ when a window is open). | no |
| 5 | Chat conditions stack | Keep the app's behaviour, say it in the reply ("on top of: papers by Newman") with a button "only percolation". | **yes**: should a plain "highlight X" start fresh? |
| 6 | Dev label errors | Fix, logged (id, old, new, reason), decided without looking at which model benefits; re-score all earlier runs. | no |

## Steps

Owner in brackets. Nothing in `web/` is committed from the shared tree while it has someone else's uncommitted
edits: work in a private worktree, deploy from a clean checkout.

### A. Pipeline fixes, no GPU [rails-lora]
1. Aligner: in-order fallback when #acts = #non-pleasantry, non-question parts; vocabulary ("yrs", "forget",
   "get rid", ...).
2. Splitter: can't-do verbs (export, save, share, undo, sort, ...) in the VERB list; split "and ask / n tell /
   and say" so a question gets its own part; keep the separator for each part (for the gate); merge a part
   whose only object is a pronoun ("select them", "highlight it") into the previous part.
3. `numsSaid`: "3k", "5k", "n=5k".
4. Negation (patch 4) only when it governs the span (S3).
5. Label lint: every set regex must match a stretch of its message; fix (logged) or drop.
6. **B1(a): context in the prompt.** The map/words/nothing and control steps get `Message: "<whole>"`,
   `This part: "<part>"`, `Already done for the earlier parts: ...` in the last turn. Keep variant C (no context)
   runnable by a flag for the ablation.
7. App-side fixes that need no training (patch scripts, applied with the model at the end): order years/dots acts
   after the set acts of the same message (S2); same-kind union inside a message (Q3); early-year reply (Q1);
   "on top of" line (Q5); "I did not act on: ..." line when an ignored part has a control word or imperative
   verb and is not a pleasantry (S6); loop wording in `members` errors (N2); prefix cache in `choose` (and the
   first step of `extract`), LRU capped at 8-12 heads, memory measured, cleared on adapter reload (S8).
8. Fix dev labels (decision 6). Re-collect train/dev. **Gate: oracle reach >= 97% on train and dev**; report
   the rest by cause. From now on the unreachable rate is a headline number.

### B. Clean data, written blind [test2-writer, a fresh agent that has not read any failure list]
9. **test2**: 6 new Haiku writers x 50, brief in user terms for the current UI (loop, conditions chain, OR,
   years from 1999), own topic and people lists; labels checked by a second independent labeller before any
   model output exists. Frozen: md5 committed before training starts.
10. **Mining pool**: ~1,500 messages from other new writers under the same blind brief, plus one round of
    in-part combined conditions with negatives. 2 whole writers form **dev-hard** (never train).
11. [rails-lora] Run deployed v1 on the pool (train part); keep verified failures plus an equal number of passes
    for training; "weak spot" = v1 failure, not style name.

### C. Training and test [trainer, a new agent]
12. Ablation on dev and dev-hard, one seed each, r16 / alpha 32 / lr 2e-4 / 3 epochs fixed a priori (S7):
    A = deployed v1; B = new data + context prompts; C = new data, no context. Paired discordant counts,
    browser end to end. Optional N1 (softmax loss over options) only if time allows, on dev.
13. If B does not beat A on dev-hard by a paired margin: stop, report, do not spend the tests.
14. Final: recipe B, seeds 0, 1, 2. Ship seed 0 (decided now); seeds 1-2 measure training noise on dev only.
    Replace seed 0 by the median seed only if seed 0 is worst by more than 2 SE.
15. `export.py` check vs peft; browser dev with the prefix cache.
16. Pre-registration committed before any test run: code commit, adapter hash, md5 of `test.jsonl` and test2,
    scorer flags; primary = strict on original labels; secondary = `--fs`, equivalent, best. Any test label
    believed wrong is listed there and scored both ways. The 14 proposed `test.jsonl` relabels are not applied.
17. Test once, one session: v2 on `test.jsonl` and test2; deployed v1 on test2 for the paired comparison
    (v1 on `test.jsonl` is known: 80.2%). Wilson intervals and paired counts. No change of any kind after it.
18. Deploy only if v2 is not worse than v1 on test2: upload `tool_lora.bin` (bump `?v=2`), redeploy the Space
    from a clean checkout, hosted check as in v1.
19. Write-up (NOTE.md): test categories informed v2 data (contamination of `test.jsonl`), dev is
    in-distribution, the unreachable rate, test2 as the clean number.
