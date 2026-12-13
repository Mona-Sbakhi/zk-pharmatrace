"""Compare a Query Builder extract against ARCOS-2 to recover the original filter.

Usage: analysis/.venv/bin/python -I analysis/compare_arcos2.py <delivered.csv>

Prints the row count, how many ARCOS-2 rows are found in the delivered file
(matched on the 6 shared fields), and, for each categorical column, whether
restricting to one value reproduces ARCOS-2 exactly. Only aggregate counts are
printed; no record-level data leaves the machine.
"""
import sys
import pandas as pd

KEY = ["transaction_id", "reporter_dea_no", "ndc_no", "transaction_date", "buyer_dea_no", "quantity"]


def norm(df):
    out = df[KEY].astype(str).copy()
    out["transaction_id"] = out["transaction_id"].str.replace(r"\.0$", "", regex=True)
    out["quantity"] = out["quantity"].str.replace(r"\.0$", "", regex=True)
    out["ndc_no"] = out["ndc_no"].str.zfill(11)
    out["transaction_date"] = out["transaction_date"].str.slice(0, 10)
    return out.apply(tuple, axis=1)


a2 = pd.read_csv("data/arcos_sample2_hydrocodone_wv.csv", dtype=str)
nd = pd.read_csv(sys.argv[1], dtype=str)
ka, kn = norm(a2), norm(nd)
nd["_in_a2"] = kn.isin(set(ka))
print(f"ARCOS-2 rows {len(a2)}; delivered rows {len(nd)}; delivered rows matching ARCOS-2 {int(nd['_in_a2'].sum())}")
print(f"ARCOS-2 rows found in delivered file: {int(ka.isin(set(kn)).sum())} / {len(a2)}")
print(f"buyers: delivered {nd['buyer_dea_no'].nunique()}, ARCOS-2 {a2['buyer_dea_no'].nunique()}")
print(f"dates: delivered {nd['transaction_date'].min()[:10]}..{nd['transaction_date'].max()[:10]}")

extra = nd[~nd["_in_a2"]]
if len(extra):
    print(f"\n{len(extra)} delivered rows are not in ARCOS-2. Columns that separate them:")
    for c in nd.columns:
        if c.startswith("_") or nd[c].nunique() > 60:
            continue
        inside = set(nd.loc[nd["_in_a2"], c].dropna())
        outside = set(extra[c].dropna())
        if inside and outside and not (inside & outside):
            print(f"  {c}: ARCOS-2 values {sorted(inside)[:8]} vs others {sorted(outside)[:8]}")
