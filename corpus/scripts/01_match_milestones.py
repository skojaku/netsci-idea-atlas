"""Match hand-picked milestone papers to OpenAlex paper_ids by normalised title + year (+-1).
Among duplicates (preprint, errata, reprints) keep the most cited record."""
import duckdb, pandas as pd, re, sys
ms_path, pt_path, out, ov_path = sys.argv[1:5]
ms = pd.read_csv(ms_path, sep="\t")
norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
ms["nt"] = ms.title.map(norm)
con = duckdb.connect(config={"threads": 64})
con.register("ms", ms[["nt", "year"]].rename(columns={"year": "my"}))
cand = con.execute(f"""
WITH p AS (SELECT paper_id, title, year, cited_by_count, type, doi,
           regexp_replace(lower(title), '[^a-z0-9]', '', 'g') AS nt FROM '{pt_path}')
SELECT p.*, ms.my FROM p JOIN ms ON p.nt = ms.nt AND abs(p.year - ms.my) <= 1
""").df()
best = cand.sort_values("cited_by_count", ascending=False).drop_duplicates("nt")
res = ms.merge(best[["nt", "paper_id", "cited_by_count", "type", "doi", "year"]].rename(columns={"year": "oa_year"}),
               on="nt", how="left")
# all duplicate records of the same milestone (citations may point to any of them)
dups = cand.groupby("nt").paper_id.apply(lambda s: ";".join(map(str, s))).rename("all_paper_ids")
res = res.merge(dups, on="nt", how="left")
ov = pd.read_csv(ov_path, sep="\t")
for _, r in ov.iterrows():
    ids = [int(x) for x in str(r.paper_ids).split(";")]
    i = res.index[res.title == r.title][0]
    meta = con.execute(f"SELECT paper_id, cited_by_count, type, doi, year FROM '{pt_path}' WHERE paper_id IN ({','.join(map(str, ids))}) ORDER BY cited_by_count DESC").df()
    res.loc[i, ["paper_id", "cited_by_count", "type", "doi", "oa_year"]] = meta.iloc[0].values
    res.loc[i, "all_paper_ids"] = ";".join(map(str, ids))
res.drop(columns="nt").to_csv(out, sep="\t", index=False)
print("matched", res.paper_id.notna().sum(), "/", len(res))
print(res[res.paper_id.isna()][["first_author", "year", "title"]].to_string())
print(res[res.paper_id.notna()].sort_values("cited_by_count")[["first_author", "year", "cited_by_count", "type"]].head(15).to_string())
