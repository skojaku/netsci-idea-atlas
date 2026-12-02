# Network-science people corpus

**Question.** Build a paper corpus that maps the *people* of network science, not
the topic. Network science is spread across physics, sociology, CS and biology, so
deciding paper by paper whether something "is network science" does not work.
Instead we define the field by who works in it, and keep everything those people
publish (including non-network papers), so the map shows where the field imports
ideas from and exports methods to.

**Pipeline.**
1. ~100 milestone papers, hand-picked, spread across eras and origins (pre-history,
   physics era, CS/data, recent: multilayer, higher-order, science of science).
2. Periphery = papers citing >= 2 milestones (one passing citation of BA is noise).
3. Active authors = authors with >= k periphery papers (count, not share: share would
   drop people with broad non-network work, which is exactly who we want).
   Hyper-authored papers (>100 authors) are ignored when counting.
4. Corpus = all publications of the active authors.

**Risks.** OpenAlex author disambiguation (merged homonyms bring thousands of
unrelated papers) -> flag authors with extreme paper counts; era bias in milestones.

**Data.** OpenAlex March 2026 snapshot, `/data2/datasets/openalex/preprocessed/`
(paper_table, citation_net CSR, paper_author_net CSR, abstracts.parquet).

**Output.** `data/` side: `paper_text.parquet` in the same schema as
`workflow/scripts/prepare_field_text.py`, plus author table.

## Result (2026-11-25)

Outputs in `data/netsci_people/` (not tracked): `paper_text.parquet` (corpus),
`authors.parquet` (selected authors + signals), `paper_author_selected.parquet`,
`milestones_matched.tsv`, `selection_validation.tsv`, `selection_bands.tsv`, `build_report.md`.
Run order: `scripts/00` → `05`, each takes `data/netsci_people` (see script headers).

- **Milestones:** 128 (114 original + 14 social-network-analysis classics, era `sna`),
  all matched in the snapshot; "On random graphs I" (1959) is absent and dropped.
  Manual record fixes in `overrides.tsv`.
- **Periphery:** 132k papers cite >= 2 milestones (323k cite >= 1).
- **Author rule** (from an advisor consult): F = sum of 1/n_authors over periphery papers
  >= 2, >= 8 distinct milestones cited, periphery papers in >= 3 years, >= 5 periphery
  papers → **8,346 authors**. A plain count (k >= 3/5) was dominated by co-authors of large
  genomics/neuroimaging papers; fractional counting removes them.
- **Validation (no human labels):** authors with >= 3 papers in Network Science / J Complex
  Networks / Applied Network Science: 89% selected. Authors with >= 3 papers in *Social
  Networks*: 61%; sociological SNA stays under-covered even with the SNA milestones. Authors of
  post-1990 milestones: 73%; the misses are mostly non-network co-authors. Jaccard of the selected
  set when all thresholds move ±20%: about 0.75.
- **Merged homonyms:** 1,147 author IDs keep < 50% of papers in co-author/self-citation
  components that touch the periphery → only those papers are kept (212k → 61k). Real
  people keep everything (Newman 244, Havlin 847, Masuda 383).
- **Corpus:** **1,054,942 papers** (after title+year dedup), 66% with abstract, 6.9%
  periphery; median year 2016. Primary fields: CS 32%, Engineering 13%, Physics 8%,
  Medicine 8%, Biochem/Genetics 8%, Social Sciences 6%, Neuroscience 5%.
- **Known residue:** some homonym noise in IDs with a >= 50% connected share; 3,360
  papers with > 100 authors (`n_authors` column lets you filter them out).
