"""Convert the 24GB OpenAlex paper_table.csv to parquet once (fast reuse)."""
import duckdb, sys
src = "/data2/datasets/openalex/preprocessed/paper_table.csv"
out = sys.argv[1]
con = duckdb.connect(config={"threads": 64, "memory_limit": "300GB"})
con.execute(f"""
COPY (SELECT * FROM read_csv('{src}', header=true, quote='"', escape='"',
      types={{'paper_id':'BIGINT','openalex_id':'BIGINT','year':'INTEGER','cited_by_count':'BIGINT','source_id':'BIGINT'}},
      ignore_errors=true, parallel=true))
TO '{out}' (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 1000000)
""")
print(con.execute(f"SELECT count(*), max(paper_id) FROM '{out}'").fetchall())
