"""Statistics added in the second revision of the ZK-PharmaTrace paper.

Recomputes, from the raw v2 trial logs only:
  - round- or session-stratified permutation tests (mid-ranks, exact where the
    relabellings can be enumerated, otherwise Monte Carlo with a fixed seed),
    Holm-adjusted within each family of comparisons;
  - Hodges-Lehmann shifts with exact-index 90% intervals for the extract
    comparison, with leave-one-session-out and resume-exclusion sensitivity;
  - per-round and pooled Gaussian AIC for the step, domain and rows models;
  - security-suite outcomes by the stage at which each execution ended.
analyze_v2.py and its outputs are not changed.

  analysis/.venv/bin/python -I analysis/revision_diagnostics.py

Output: analysis/out/revision_diagnostics.json, analysis/out/revision_diagnostics.md,
        paper/generated/numbers_rev2.tex, tab_abc_tests_rev2.tex, tab_security_rev2.tex
"""
import glob
import itertools
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from scipy import stats

ROOT = Path(__file__).resolve().parents[1]
RES = ROOT / "results/v2"
OUT = ROOT / "analysis/out"
OUT.mkdir(parents=True, exist_ok=True)
RNG = np.random.default_rng(20261220)
B_PERM = 200_000

R = {}          # json report
MD = []         # markdown report


def jl(p):
    return [json.loads(l) for l in open(p) if l.strip()]


def med(x):
    return float(np.median(x))


def cv(x):
    x = np.asarray(x, float)
    return float(100 * x.std(ddof=1) / x.mean())


def holm(ps):
    ps = np.asarray(ps, float); m = len(ps); order = np.argsort(ps)
    adj = np.empty(m); run = 0.0
    for rank, i in enumerate(order):
        run = max(run, min(1.0, (m - rank) * ps[i])); adj[i] = run
    return adj.tolist()


def n_ties(*groups):
    v = np.concatenate([np.asarray(g, float) for g in groups])
    c = Counter(v.tolist())
    return int(sum(k for k in c.values() if k > 1))


# ------------------------------------------------------------------ tests
def mwu_exact_notie(x, y):
    """SciPy 'exact' MWU: exact only in the absence of ties."""
    r = stats.mannwhitneyu(x, y, alternative="two-sided", method="exact")
    return float(r.pvalue)


def ranksum_perm_full(x, y):
    """Exact permutation test of the midrank sum (tie-aware), full enumeration.
    Feasible for n1 + n2 <= 20."""
    v = np.concatenate([x, y]); rk = stats.rankdata(v); n1 = len(x); N = len(v)
    obs = rk[:n1].sum(); mu = n1 * (N + 1) / 2
    cnt = tot = 0
    for idx in itertools.combinations(range(N), n1):
        s = rk[list(idx)].sum(); tot += 1
        if abs(s - mu) >= abs(obs - mu) - 1e-9:
            cnt += 1
    return cnt / tot


def strat_stat(groups_x, groups_y):
    """Sum over strata of within-stratum midrank sums of x, centred."""
    s = 0.0
    for x, y in zip(groups_x, groups_y):
        v = np.concatenate([x, y]); rk = stats.rankdata(v)
        s += rk[:len(x)].sum() - len(x) * (len(v) + 1) / 2
    return s


def strat_perm(groups_x, groups_y, exact_limit=300_000):
    """Tie-aware permutation test with labels permuted only within strata
    (rounds or sessions). Exact if the number of relabellings is small,
    otherwise Monte Carlo with B_PERM draws (p = (b+1)/(B+1))."""
    obs = abs(strat_stat(groups_x, groups_y))
    sizes = [(len(x), len(y)) for x, y in zip(groups_x, groups_y)]
    total = 1
    for a, b in sizes:
        total *= math.comb(a + b, a)
    pools = [np.concatenate([x, y]) for x, y in zip(groups_x, groups_y)]
    ranks = [stats.rankdata(p) for p in pools]
    centres = [a * (a + b + 1) / 2 for a, b in sizes]
    if total <= exact_limit:
        per = []
        for (a, b), rk, c in zip(sizes, ranks, centres):
            per.append([rk[list(i)].sum() - c for i in itertools.combinations(range(a + b), a)])
        cnt = 0
        for combo in itertools.product(*per):
            if abs(sum(combo)) >= obs - 1e-9:
                cnt += 1
        return cnt / total, "exact", total
    sims = np.zeros(B_PERM)
    for (a, b), rk, c in zip(sizes, ranks, centres):
        n = a + b
        keys = RNG.random((B_PERM, n))
        pick = np.argsort(keys, axis=1)[:, :a]
        sims += rk[pick].sum(axis=1) - c
    b_ = int((np.abs(sims) >= obs - 1e-9).sum())
    return (b_ + 1) / (B_PERM + 1), "monte-carlo", B_PERM


def pooled_perm(x, y):
    return strat_perm([np.asarray(x, float)], [np.asarray(y, float)])


# ------------------------------------------------------------------ Hodges-Lehmann
def u_null_counts(m, n):
    """Exact null distribution of U (no ties): coefficients of the Gaussian
    binomial [m+n choose m]_q, as Python integers."""
    poly = [1]
    for i in range(1, m + 1):
        # multiply by (1 - q^(n+i))
        k = n + i
        new = poly + [0] * k
        for j, c in enumerate(poly):
            new[j + k] -= c
        poly = new
        # divide by (1 - q^i): synthetic division, p(q) = (1 - q^i) s(q)
        s = poly[:]
        for j in range(i, len(s)):
            s[j] += s[j - i]
        poly = s[:len(s) - i]
    return poly  # length m*n + 1


def hl_ci(x, y, conf=0.90):
    """HL shift (y - x) with two CIs: the normal-approximation index used by
    analyze_v2.py, and the index from the exact (no-ties) null distribution."""
    x = np.asarray(x, float); y = np.asarray(y, float)
    d = np.sort((y[:, None] - x[None, :]).ravel()); N = len(d); n1, n2 = len(x), len(y)
    alpha = 1 - conf
    # analyze_v2.py (0-indexed d[k], d[N-k-1])
    z = stats.norm.ppf(1 - alpha / 2)
    k_norm = max(int(math.floor(n1 * n2 / 2 - z * math.sqrt(n1 * n2 * (n1 + n2 + 1) / 12))), 0)
    # exact: largest k (1-indexed) with 2 P(U <= k-1) <= alpha
    cnt = u_null_counts(n1, n2); tot = sum(cnt); cum = 0; k_ex = 0
    for u, c in enumerate(cnt):
        if 2 * (cum + c) / tot <= alpha:
            cum += c; k_ex = u + 1
        else:
            break
    cover_exact = 1 - 2 * cum / tot
    return dict(hl=float(np.median(d)),
                ci_script=[float(d[k_norm]), float(d[N - k_norm - 1])], k_script_0idx=k_norm,
                ci_exact=[float(d[k_ex - 1]), float(d[N - k_ex])], k_exact_1idx=k_ex,
                exact_coverage=float(cover_exact))


# ================================================================== 1. ladder D
lad = defaultdict(list)
for f in glob.glob(str(RES / "ladder/*__r*.json")):
    j = json.load(open(f)); lad[j["name"]].append(j)
lad = {k: sorted(v, key=lambda r: r["round"]) for k, v in lad.items()}


def L(name):
    return np.concatenate([r["proveMs"] for r in lad[name]])


rowsC = lad["C"][0]["rows"]; rowsD = lad["D"][0]["rows"]
D = L("D")
R["ladder_D"] = dict(
    rows_D=rowsD, rows_C=rowsC, reduction_vs_C_pct=100 * (1 - rowsD / rowsC),
    n=int(len(D)), rounds=[dict(round=r["round"], n=len(r["proveMs"]), median_ms=med(r["proveMs"]), seed=r["seed"],
                               compile_s=r["compileMs"] / 1000) for r in lad["D"]],
    median_ms=med(D), cv_pct=cv(D),
    note="LadderContracts D configuration: no access control on setState, a counter write, no event; "
         "lastCt aliases lastFlag. Not the reportEvent method of PharmaTraceContractV2.")
full = json.load(open(RES / "full-dataset/full_dataset_summary.json"))
nrec = full["reportedEventsOnChain"]
R["ladder_D"]["sequential_prove_hours_if_D_median_applied"] = nrec * med(D) / 1000 / 3600
MD.append("## 1. Circuit D component benchmark\n")
MD.append(f"- D rows {rowsD:,}; C rows {rowsC:,}; reduction relative to ladder C = {R['ladder_D']['reduction_vs_C_pct']:.2f}%.")
MD.append(f"- D: n = {len(D)} timed proofs in {len(lad['D'])} fresh processes (rounds); median {med(D):,.1f} ms; "
          f"round medians {', '.join(f'{r['median_ms']:,.1f}' for r in R['ladder_D']['rounds'])} ms.")
MD.append(f"- {nrec:,} records x D median, proved one after another, prove() only: "
          f"{R['ladder_D']['sequential_prove_hours_if_D_median_applied']:.1f} h (extrapolation, not measured).\n")

# ladder vs T, Holm over the 10 comparisons: no-tie exact vs stratified (by round) permutation
order = ["A", "B", "C_auth", "C_null", "C", "D_B", "D_auth", "D_reg", "D_thr", "D"]
T = lad["T"]
rows = []
for k in order:
    gx = [np.asarray(r["proveMs"], float) for r in lad[k]]; gy = [np.asarray(r["proveMs"], float) for r in T]
    p_ex = mwu_exact_notie(np.concatenate(gx), np.concatenate(gy))
    p_st, how, nperm = strat_perm(gx, gy)
    rows.append(dict(config=k, rows=lad[k][0]["rows"], median_ms=med(np.concatenate(gx)),
                     ties=n_ties(np.concatenate(gx), np.concatenate(gy)), p_exact_notie=p_ex,
                     p_strat_perm=p_st, perm=how))
for key in ("p_exact_notie", "p_strat_perm"):
    for r, h in zip(rows, holm([r[key] for r in rows])):
        r[key + "_holm"] = h
R["ladder_vs_T"] = dict(T_median_ms=med(L("T")), comparisons=rows,
                        family="10 ladder configurations vs trivial T (Holm)")
MD.append("### Ladder configurations vs trivial contract (Holm family of 10)\n")
MD.append("| config | rows | median ms | ties | exact (no-tie) p, Holm | round-stratified perm p, Holm |")
MD.append("|---|---:|---:|---:|---:|---:|")
for r in rows:
    MD.append(f"| {r['config']} | {r['rows']:,} | {r['median_ms']:,.0f} | {r['ties']} | {r['p_exact_notie_holm']:.3g} | {r['p_strat_perm_holm']:.3g} |")
MD.append("")

# ================================================================== 2. sweep
pos = sorted([k for k in lad if k.startswith("pos")], key=lambda k: lad[k][0]["rows"])
pts = []
for k in pos:
    rr = lad[k]
    pts.append(dict(name=k, hashes=rr[0]["params"]["hashes"], rows=rr[0]["rows"], exp=rr[0]["nominalDomainLog2"],
                    exp_check=int(math.ceil(math.log2(rr[0]["rows"]))),
                    round_medians_ms=[med(r["proveMs"]) for r in rr], median_ms=med(L(k)), n=int(len(L(k)))))
R["sweep_points"] = pts
pairs = [(15, 16), (55, 59), (140, 144), (300, 315), (640, 656), (1300, 1339), (2660, 2704)]
pr = []
for lo, hi in pairs:
    a, b = f"pos{lo}", f"pos{hi}"
    xa, xb = L(a), L(b)
    ra, rb = lad[a][0]["rows"], lad[b][0]["rows"]
    pr.append(dict(below=a, above=b, rows=[ra, rb], exps=[lad[a][0]["nominalDomainLog2"], lad[b][0]["nominalDomainLog2"]],
                   boundary=f"2^{int(math.ceil(math.log2(ra)))}", straddles=bool(ra <= 2 ** math.ceil(math.log2(ra)) < rb),
                   medians_ms=[med(xa), med(xb)], jump_pct=100 * (med(xb) / med(xa) - 1),
                   round_jump_pct=[100 * (med(r2["proveMs"]) / med(r1["proveMs"]) - 1) for r1, r2 in zip(lad[a], lad[b])],
                   ties=n_ties(xa, xb), p_exact_notie=mwu_exact_notie(xa, xb), p_perm_pooled_exact=ranksum_perm_full(xa, xb),
                   p_perm_round_strat=strat_perm([np.asarray(r["proveMs"], float) for r in lad[a]],
                                                 [np.asarray(r["proveMs"], float) for r in lad[b]])[0]))
for key in ("p_exact_notie", "p_perm_pooled_exact", "p_perm_round_strat"):
    for r, h in zip(pr, holm([r[key] for r in pr])):
        r[key + "_holm"] = h
R["sweep_pairs"] = pr
MD.append("## 2. Poseidon-chain sweep: the seven boundary pairs (n = 10 each: 5 per round x 2 rounds)\n")
MD.append("| pair | rows | nominal exp | boundary | median ms | change | per-round change | exact no-tie p (Holm) | pooled perm p (Holm) | round-stratified perm p (Holm) |")
MD.append("|---|---|---|---|---|---:|---|---|---|---|")
for r in pr:
    MD.append(f"| {r['below']}/{r['above']} | {r['rows'][0]:,} / {r['rows'][1]:,} | {r['exps'][0]}/{r['exps'][1]} | {r['boundary']} | "
              f"{r['medians_ms'][0]:,.0f} / {r['medians_ms'][1]:,.0f} | {r['jump_pct']:+.1f}% | "
              f"{', '.join(f'{v:+.1f}%' for v in r['round_jump_pct'])} | {r['p_exact_notie']:.4f} ({r['p_exact_notie_holm']:.4f}) | "
              f"{r['p_perm_pooled_exact']:.4f} ({r['p_perm_pooled_exact_holm']:.4f}) | {r['p_perm_round_strat']:.4f} ({r['p_perm_round_strat_holm']:.4f}) |")
MD.append(f"\nAll {len(pts)} sweep points (rows, nominal exponent): " + "; ".join(f"{p['rows']:,} ({p['exp']})" for p in pts))
MD.append("The seven pairs are fixed by POSEIDON_K in experiments/v2/ladder-driver.js; the analysis code and the data "
          "were committed together (83215d0), so the choice of tests and of the reported pair cannot be shown to be prespecified.\n")


# AIC, pooled and per round
def fits(sel_round=None):
    r_, y_ = [], []
    for k in pos:
        for r in lad[k]:
            if sel_round is None or r["round"] == sel_round:
                r_ += [r["rows"]] * len(r["proveMs"]); y_ += list(r["proveMs"])
    r_ = np.asarray(r_, float); y = np.asarray(y_, float) / 1000; n = len(y)
    dom = 2.0 ** np.ceil(np.log2(r_))
    out = {}
    for nm, X in (("rows_linear", r_ / 1000), ("domain_linear", dom / 1000)):
        Xm = np.column_stack([np.ones_like(X), X]); beta, *_ = np.linalg.lstsq(Xm, y, rcond=None)
        rss = float(((y - Xm @ beta) ** 2).sum()); out[nm] = dict(k=3, rss=rss, aic=n * math.log(rss / n) + 2 * 3)
    lv = np.ceil(np.log2(r_)).astype(int); u = np.unique(lv)
    rss = float(sum(((y[lv == l] - y[lv == l].mean()) ** 2).sum() for l in u))
    out["domain_step"] = dict(k=len(u) + 1, rss=rss, aic=n * math.log(rss / n) + 2 * (len(u) + 1))
    # same Gaussian AIC convention for all three (k counts the variance); ranks
    rank = sorted(out, key=lambda m: out[m]["aic"])
    return dict(n=n, models=out, ranking=rank)


R["sweep_aic"] = {"pooled": fits(), "round1": fits(1), "round2": fits(2)}
MD.append("### Model comparison on trial-level sweep data (Gaussian AIC, k includes the variance)\n")
MD.append("| data | n | rows-linear | domain-linear | step by nominal domain | ranking |")
MD.append("|---|---:|---:|---:|---:|---|")
for key, f in R["sweep_aic"].items():
    m = f["models"]
    MD.append(f"| {key} | {f['n']} | {m['rows_linear']['aic']:.1f} | {m['domain_linear']['aic']:.1f} | {m['domain_step']['aic']:.1f} | {' < '.join(f['ranking'])} |")
MD.append("Note: analyze_v2.py used +4 for both linear models and 2 x (levels) for the step model; the ranking is the same.\n")

# auth sweep incl. height-6 rerun
auth = sorted([k for k in lad if k.startswith("authH")], key=lambda k: lad[k][0]["params"]["authHeight"])
R["auth_sweep"] = [dict(name=k, height=lad[k][0]["params"]["authHeight"], rows=lad[k][0]["rows"],
                        round_medians_ms=[med(r["proveMs"]) for r in lad[k]], median_ms=med(L(k)),
                        seeds=[r["seed"] for r in lad[k]]) for k in auth]
MD.append("### Authorization-height sweep\n")
for a in R["auth_sweep"]:
    MD.append(f"- h = {a['height']}: {a['rows']:,} rows, median {a['median_ms']:,.0f} ms (rounds {', '.join(f'{v:,.0f}' for v in a['round_medians_ms'])})")
MD.append("- authH6 failed in both scheduled rounds (exit 7: 'index 32 is out of range for 32 leaves') and was rerun "
          "after the campaign (campaign.log, 18:35 UTC), in a separate invocation; its trials are therefore not interleaved with the other configurations.\n")

# ================================================================== 3. A/B/C sessions
abc = []
for f in sorted(glob.glob(str(RES / "abc/trials_session*.jsonl"))):
    abc += jl(f)
timed = [t for t in abc if not t["warmup"]]
sess = {}
for f in sorted(glob.glob(str(RES / "abc/session*.json"))):
    s = json.load(open(f)); sess[s["session"]] = s
seg_after = defaultdict(int)
for t in timed:
    if t.get("segment") == 2:
        seg_after[t["session"]] += 1
wd = jl(RES / "watchdog.jsonl")
R["abc_design"] = dict(
    sessions={k: dict(seed=v["seed"], nPerCell=v["nPerCell"], segments=v["segments"], resumedAtOrder=v["resumedAtOrder"],
                      timed=sum(1 for t in timed if t["session"] == k),
                      warmup=sum(1 for t in abc if t["session"] == k and t["warmup"]),
                      timed_after_resume=seg_after[k]) for k, v in sess.items()},
    total_timed=len(timed), per_cell=dict(Counter(f"{t['circuit']}_D{t['dataset']}" for t in timed)),
    watchdog_restarts=[w for w in wd if w["event"] == "restart"],
    note="Session 1 resumed at 14:27 UTC after the campaign was restarted; no watchdog stall is recorded for it.")
MD.append("## 3. Interleaved A/B/C sessions\n")
for k, v in R["abc_design"]["sessions"].items():
    MD.append(f"- Session {k}: seed {v['seed']}, {v['timed']} timed + {v['warmup']} warm-up proofs, resumed at order {v['resumedAtOrder']}, "
              f"{v['timed_after_resume']} timed proofs after the resume.")
MD.append(f"- Total timed proofs {len(timed)}; per cell {R['abc_design']['per_cell']}.")
MD.append(f"- Watchdog restarts recorded: {len(R['abc_design']['watchdog_restarts'])} (sessions 2 and 3). Session 1 was resumed without a recorded stall.\n")


def cell(c, d=None, s=None, drop_resumed=False):
    return np.asarray([t["proveMs"] for t in timed if t["circuit"] == c and (d is None or t["dataset"] == d)
                       and (s is None or t["session"] == s) and not (drop_resumed and t.get("segment") == 2)], float)


S = sorted(sess)
R["abc_session_medians"] = {c: {f"S{s}": med(cell(c, s=s)) for s in S} for c in "ABC"}
R["abc_session_cell_medians"] = {f"{c}_D{d}": {f"S{s}": med(cell(c, d, s)) for s in S} for c in "ABC" for d in (1, 2)}
MD.append("| circuit | " + " | ".join(f"S{s} median ms" for s in S) + " | pooled median ms | pooled CV % |")
MD.append("|---|" + "---:|" * (len(S) + 2))
for c in "ABC":
    MD.append(f"| {c} | " + " | ".join(f"{R['abc_session_medians'][c][f'S{s}']:,.0f}" for s in S) +
              f" | {med(cell(c)):,.0f} | {cv(cell(c)):.2f} |")
MD.append("")

# circuit pairs: family of 3
cp = []
for a, b in (("A", "B"), ("B", "C"), ("A", "C")):
    x, y = cell(a), cell(b)
    p_st, how, _ = strat_perm([cell(a, s=s) for s in S], [cell(b, s=s) for s in S])
    p_nr, _, _ = strat_perm([cell(a, s=s, drop_resumed=True) for s in S], [cell(b, s=s, drop_resumed=True) for s in S])
    loso = {}
    for drop in S:
        keep = [s for s in S if s != drop]
        loso[f"without_S{drop}"] = strat_perm([cell(a, s=s) for s in keep], [cell(b, s=s) for s in keep])[0]
    cp.append(dict(pair=f"{a} vs {b}", ties=n_ties(x, y), p_exact_notie=mwu_exact_notie(x, y),
                   p_perm_pooled=pooled_perm(x, y)[0], p_perm_session_strat=p_st, p_session_strat_no_resumed=p_nr,
                   loso_session_strat=loso, method=how))
for key in ("p_exact_notie", "p_perm_pooled", "p_perm_session_strat", "p_session_strat_no_resumed"):
    for r, h in zip(cp, holm([r[key] for r in cp])):
        r[key + "_holm"] = h
R["abc_circuit_pairs"] = dict(family="3 circuit pairs, pooled over extracts (Holm)", rows=cp)
MD.append("### Circuit pairs (Holm family of 3)\n")
MD.append("| pair | ties | exact no-tie p (Holm) | pooled perm p (Holm) | session-stratified perm p (Holm) | same, resumed trials excluded (Holm) | leave-one-session-out (raw p) |")
MD.append("|---|---:|---|---|---|---|---|")
for r in cp:
    MD.append(f"| {r['pair']} | {r['ties']} | {r['p_exact_notie']:.3g} ({r['p_exact_notie_holm']:.3g}) | {r['p_perm_pooled']:.3g} ({r['p_perm_pooled_holm']:.3g}) | "
              f"{r['p_perm_session_strat']:.3g} ({r['p_perm_session_strat_holm']:.3g}) | {r['p_session_strat_no_resumed']:.3g} ({r['p_session_strat_no_resumed_holm']:.3g}) | "
              + ", ".join(f"{k}: {v:.3g}" for k, v in r["loso_session_strat"].items()) + " |")
MD.append("")

# extract effect: family of 3, HL intervals
ee = []
for c in "ABC":
    x, y = cell(c, 1), cell(c, 2); ref = med(x)
    h = hl_ci(x, y)
    p_st = strat_perm([cell(c, 1, s) for s in S], [cell(c, 2, s) for s in S])[0]
    loso = {}
    for drop in S:
        keep = [s for s in S if s != drop]
        xx = np.concatenate([cell(c, 1, s) for s in keep]); yy = np.concatenate([cell(c, 2, s) for s in keep])
        hh = hl_ci(xx, yy); loso[f"without_S{drop}"] = [100 * v / med(xx) for v in hh["ci_exact"]]
    xr, yr = cell(c, 1, drop_resumed=True), cell(c, 2, drop_resumed=True); hr = hl_ci(xr, yr)
    ee.append(dict(circuit=c, n=[len(x), len(y)], ties=n_ties(x, y), ref_median_ms=ref,
                   hl_pct=100 * h["hl"] / ref,
                   ci90_script_pct=[100 * v / ref for v in h["ci_script"]], k_script=h["k_script_0idx"],
                   ci90_exact_pct=[100 * v / ref for v in h["ci_exact"]], k_exact=h["k_exact_1idx"], exact_cov=h["exact_coverage"],
                   ci90_exact_pct_no_resumed=[100 * v / med(xr) for v in hr["ci_exact"]],
                   loso_ci90_exact_pct=loso,
                   p_exact_notie=mwu_exact_notie(x, y), p_perm_session_strat=p_st))
for key in ("p_exact_notie", "p_perm_session_strat"):
    for r, h in zip(ee, holm([r[key] for r in ee])):
        r[key + "_holm"] = h
R["abc_extract_effect"] = dict(family="3 extract comparisons, one per circuit (Holm)", margin="+-5% of ARCOS-1 median", rows=ee)
MD.append("### Extract effect (ARCOS-2 minus ARCOS-1), Hodges-Lehmann shift as % of the ARCOS-1 median\n")
MD.append("| circuit | HL % | 90% CI, script (normal index) | 90% CI, exact index | exact CI, resumed excluded | leave-one-session-out exact CIs | session-strat perm p (Holm) |")
MD.append("|---|---:|---|---|---|---|---|")
for r in ee:
    f2 = lambda v: f"[{v[0]:+.2f}, {v[1]:+.2f}]"
    MD.append(f"| {r['circuit']} | {r['hl_pct']:+.2f} | {f2(r['ci90_script_pct'])} (k={r['k_script']}, 0-idx) | {f2(r['ci90_exact_pct'])} (k={r['k_exact']}, 1-idx; cover {r['exact_cov']:.4f}) | "
              f"{f2(r['ci90_exact_pct_no_resumed'])} | " + "; ".join(f"{k}: {f2(v)}" for k, v in r["loso_ci90_exact_pct"].items()) +
              f" | {r['p_perm_session_strat']:.3g} ({r['p_perm_session_strat_holm']:.3g}) |")
maxabs = max(max(abs(v) for v in r["ci90_exact_pct"]) for r in ee)
maxabs_loso = max(max(abs(v) for vv in r["loso_ci90_exact_pct"].values() for v in vv) for r in ee)
R["abc_extract_effect"]["max_abs_ci_pct_exact"] = maxabs
R["abc_extract_effect"]["max_abs_ci_pct_loso"] = maxabs_loso
MD.append(f"\nLargest |CI bound|: {maxabs:.2f}% (all sessions, exact index); {maxabs_loso:.2f}% (leave-one-session-out). "
          "The exact index assumes no ties; the timings contain a few tied values (column 'ties' above), so the intervals are approximate to that extent.\n")

# ================================================================== 4. HP machine (historical, different protocol)
hp = {}
for d, key in ((1, "arcos1_oxycodone_vt"), (2, "arcos2_hydrocodone_wv")):
    for c, f in (("A", "contract_expA_commitment"), ("B", "contract_expB_commitment_expiry"), ("C", "contract_expC_full")):
        j = json.load(open(ROOT / f"results/paper/{key}/{f}.json"))
        s = j["proof_generation_time_ms_samples"]
        hp[f"{c}_D{d}"] = dict(n=len(s), median_ms=med(s), cv_pct=cv(s), rows=j.get("constraints_rows"))
t = json.load(open(ROOT / "results/paper/proof_decomposition1.json"))["proof_generation_time_ms"]["samples"]
hp["T"] = dict(n=len(t), median_ms=med(t), cv_pct=cv(t))
R["hp_historical"] = hp
MD.append("## 4. HP 250 G7 measurements (historical; separate sessions per circuit and dataset, not interleaved)\n")
MD.append("| cell | n | rows | median ms | CV % |")
MD.append("|---|---:|---:|---:|---:|")
for k, v in hp.items():
    MD.append(f"| {k} | {v['n']} | {v.get('rows') or ''} | {v['median_ms']:,.1f} | {v['cv_pct']:.2f} |")
MD.append("")
m5cv = {f"{c}_D{d}": cv(cell(c, d)) for c in "ABC" for d in (1, 2)}
R["m5_cell_cv"] = m5cv
MD.append("M5 Pro interleaved cells, CV %: " + ", ".join(f"{k} {v:.2f}" for k, v in m5cv.items()) + "\n")

# ================================================================== 5. security suite
sec = jl(RES / "security/security_trials.jsonl")
by = defaultdict(Counter)
for r in sec:
    by[r["scenario"]][r["stage"]] += 1
stage_tot = Counter(r["stage"] for r in sec)
s17 = sum(1 for r in sec if r["scenario"].startswith("S17"))
R["security"] = dict(executions=len(sec), scenarios=len(by), stages=dict(stage_tot),
                     construct_without_S17=stage_tot["construct"] - s17, S17_client_side=s17,
                     prove_stage=stage_tot.get("prove", 0), all_pass=all(r["pass"] for r in sec),
                     per_scenario={k: dict(v) for k, v in by.items()},
                     multi_transaction_scenarios={
                         "S02": "valid report accepted first, then duplicate with fresh nonce fails at construction",
                         "S03": "valid report accepted, then the same signed transaction resent: rejected at send",
                         "S13": "valid report accepted; substituted ciphertext detected by digest mismatch (local check)",
                         "S16": "two honest proofs on the same root: first accepted, second rejected at send, re-proved and accepted"})
MD.append("## 5. Proof-enabled security suite (results/v2/security/security_trials.jsonl)\n")
MD.append(f"- {len(sec)} scenario executions ({len(by)} scenarios x 5), all with pass = {R['security']['all_pass']}.")
MD.append(f"- Stages: construct {stage_tot['construct']} = {stage_tot['construct'] - s17} constraint/witness failures + {s17} S17 client-side "
          f"UInt64 range errors before any transaction is built; prove {stage_tot.get('prove', 0)}; send {stage_tot['send']}; "
          f"detected {stage_tot['detected']}; accepted {stage_tot['accepted']}.")
for k, v in by.items():
    MD.append(f"  - {k}: {dict(v)}")
MD.append("")

# ================================================================== 6. baseline
b = json.load(open(RES / "baseline/baseline_signature.json")); tr = [t for t in b["trials"] if not t["warmup"]]
R["baseline"] = dict(n=len(tr), total_median_ms=med([t["totalMs"] for t in tr]), construct_median_ms=med([t["constructMs"] for t in tr]),
                     signsend_median_ms=med([t["signSendMs"] for t in tr]),
                     fields="six record fields (drug, batch, reporter, buyer, event id, quantity) in clear + Poseidon hash of them",
                     boundary="construction + no-op prove() + local sign/send, on Mina.LocalBlockchain")
MD.append("## 6. Signature baseline\n")
MD.append(f"- n = {len(tr)}; total median {R['baseline']['total_median_ms']:.1f} ms (construction {R['baseline']['construct_median_ms']:.1f}, sign+send {R['baseline']['signsend_median_ms']:.1f}).")
MD.append("- Exposes six fields in clear plus their Poseidon hash; timing boundary differs from D's isolated prove() interval, "
          "so the ratio of the two medians is not a matched comparison.\n")

json.dump(R, open(OUT / "revision_diagnostics.json", "w"), indent=1, default=float)
(OUT / "revision_diagnostics.md").write_text("# Revision diagnostics (generated by analysis/revision_diagnostics.py)\n\n" + "\n".join(MD) + "\n")
print("\n".join(MD))

# ================================================================== 7. LaTeX outputs for the second revision
GEN = ROOT / "paper/generated"


def fp(p):
    if p < 1e-4:  # Monte Carlo resolution: 2e5 relabellings, times up to 10 for Holm
        return r"\ensuremath{<10^{-4}}"
    if p < 1e-3:
        e = int(math.floor(math.log10(p))); m = p / 10 ** e
        return rf"\ensuremath{{{m:.1f}\times10^{{{e}}}}}"
    return f"{p:.3f}" if p < 0.995 else "1.000"


def fu(u):
    return f"{u:.1f}" if abs(u - round(u)) > 1e-9 else f"{u:.0f}"


pooled = {c: cell(c) for c in "ABC"}
lines = [r"\begin{tabular}{l r c c c}", r"\toprule",
         r"Comparison & $U$ & Perm.\ $p$ & Holm $p$ & Cliff's $\delta$ \\", r"\midrule"]
for r in cp:
    a, b = r["pair"].split(" vs ")
    U = stats.mannwhitneyu(pooled[a], pooled[b], alternative="two-sided", method="asymptotic").statistic
    dlt = float(np.sign(pooled[a][:, None] - pooled[b][None, :]).mean())
    lines.append(f"{r['pair']} & {fu(U)} & {fp(r['p_perm_session_strat'])} & {fp(r['p_perm_session_strat_holm'])} & {dlt:+.3f} \\\\")
lines += [r"\midrule", r"\multicolumn{5}{l}{\textit{Same circuit, ARCOS-2 minus ARCOS-1 (HL shift, \% of ARCOS-1 median)}}\\"]
for r in ee:
    c = r["circuit"]
    U = stats.mannwhitneyu(cell(c, 1), cell(c, 2), alternative="two-sided", method="asymptotic").statistic
    lo, hi = r["ci90_exact_pct"]
    lines.append(f"{c} & {fu(U)} & {fp(r['p_perm_session_strat'])} & {fp(r['p_perm_session_strat_holm'])} & "
                 f"{r['hl_pct']:+.2f} [{lo:+.2f}, {hi:+.2f}] \\\\")
lines += [r"\bottomrule", r"\end{tabular}"]
(GEN / "tab_abc_tests_rev2.tex").write_text("\n".join(lines) + "\n")

desc_ = {
    "S01": ("Valid event from an enrolled reporter", "control: accepted; regulator decrypts and recomputes $C$"),
    "S02": ("Same event re-reported with fresh nonce", "registry non-membership fails"),
    "S03": ("Accepted transaction sent again", "rejected by the local ledger"),
    "S04": ("Key not in the authorization tree", "membership fails"),
    "S05": ("Enrolled leaf index, attacker's key", "membership fails"),
    "S06": ("Enrolled key, different nullifier key", "leaf binds $nk$"),
    "S07": ("Valid signature over another message", "signature check fails"),
    "S08": ("Expiry in the past", "expiry check fails"),
    "S09": ("Expiry date and slot disagree", "date--slot binding fails"),
    "S10": ("Threshold changed by the reporter", "threshold-tree path fails"),
    "S11": ("Quantity above threshold", "control: accepted and flagged"),
    "S12": ("Ciphertext under a non-regulator key", "key-hash equality fails"),
    "S13": ("Different ciphertext offered off-chain", "digest differs from the event's $h$"),
    "S14": ("One character of the proof altered", "proof authorization rejected"),
    "S15a": ("Root update, regulator signature missing", "account authorization fails"),
    "S15b": ("Root update, operator signature missing", "account authorization fails"),
    "S15c": ("Root update naming another regulator key", "regulator key check fails"),
    "S16": ("Two honest reports against the same root", "second rejected; accepted after re-proving"),
    "S17": ("Quantity $\\geq 2^{64}$", "\\texttt{UInt64} range check in the client"),
}
stage_name = {"construct": "construction", "send": "submission", "detected": "detected (local check)",
              "accepted": "accepted", "prove": "proving"}
lines = [r"\begin{tabular}{l l l l c}", r"\toprule",
         r"ID & Scenario & Expected outcome & Recorded stage & Pass \\", r"\midrule"]
for k, v in by.items():
    sid = k.split("_")[0]
    st = ", ".join(f"{stage_name[s]}" + (f" ({n})" if len(v) > 1 else "") for s, n in v.items())
    if sid == "S17":
        st = "input encoding (client)"
    npass = sum(1 for r in sec if r["scenario"] == k and r["pass"]); ntot = sum(1 for r in sec if r["scenario"] == k)
    d1, d2 = desc_[sid]
    lines.append(f"{sid} & {d1} & {d2} & {st} & {npass}/{ntot} \\\\")
lines += [r"\bottomrule", r"\end{tabular}"]
(GEN / "tab_security_rev2.tex").write_text("\n".join(lines) + "\n")

# macros
jump = next(r for r in pr if r["rows"][0] == 15927)
nxt = next(r for r in pr if r["rows"][0] == 32247)
others = [r for r in pr if r is not jump]
cT = next(r for r in rows if r["config"] == "C"); dT = next(r for r in rows if r["config"] == "D")
aT = next(r for r in rows if r["config"] == "A")
ab = cp[0]; bc = cp[1]; ac = cp[2]
M = {
    "RevPosPoints": f"{len(pts)}",
    "RevDRowsReductionPct": f"{R['ladder_D']['reduction_vs_C_pct']:.2f}",
    "RevDRoundOne": f"{R['ladder_D']['rounds'][0]['median_ms'] / 1000:.2f}",
    "RevDRoundTwo": f"{R['ladder_D']['rounds'][1]['median_ms'] / 1000:.2f}",
    "RevProveHours": f"{R['ladder_D']['sequential_prove_hours_if_D_median_applied']:.0f}",
    "RevCvsTp": fp(cT["p_strat_perm_holm"]), "RevDvsTp": fp(dT["p_strat_perm_holm"]), "RevAvsTp": fp(aT["p_strat_perm_holm"]),
    "RevCvsTPct": f"{100 * (cT['median_ms'] / R['ladder_vs_T']['T_median_ms'] - 1):.1f}",
    "RevJumpRoundOne": f"{jump['round_jump_pct'][0]:.1f}", "RevJumpRoundTwo": f"{jump['round_jump_pct'][1]:.1f}",
    "RevJumpPHolm": fp(jump["p_perm_round_strat_holm"]),
    "RevOtherPmin": fp(min(r["p_perm_round_strat"] for r in others)),
    "RevNextJumpPct": f"{nxt['jump_pct']:.1f}", "RevNextJumpP": fp(nxt["p_perm_round_strat"]),
    "RevAicPooledStep": f"{R['sweep_aic']['pooled']['models']['domain_step']['aic']:.1f}",
    "RevAicPooledDomain": f"{R['sweep_aic']['pooled']['models']['domain_linear']['aic']:.1f}",
    "RevAicPooledRows": f"{R['sweep_aic']['pooled']['models']['rows_linear']['aic']:.1f}",
    "RevAicRTwoStep": f"{R['sweep_aic']['round2']['models']['domain_step']['aic']:.1f}",
    "RevAicRTwoDomain": f"{R['sweep_aic']['round2']['models']['domain_linear']['aic']:.1f}",
    "RevAicRTwoRows": f"{R['sweep_aic']['round2']['models']['rows_linear']['aic']:.1f}",
    "RevABp": fp(ab["p_perm_session_strat_holm"]), "RevBCp": fp(bc["p_perm_session_strat_holm"]),
    "RevACp": fp(ac["p_perm_session_strat_holm"]),
    "RevHLmax": f"{maxabs:.1f}", "RevHLmaxLoso": f"{maxabs_loso:.1f}",
    "RevResumedTimed": f"{sum(seg_after.values())}",
    "RevMFiveCVmin": f"{min(m5cv.values()):.1f}", "RevMFiveCVmax": f"{max(m5cv.values()):.1f}",
    "RevHPCVmin": f"{min(v['cv_pct'] for k, v in hp.items() if k != 'T'):.1f}",
    "RevHPCVmax": f"{max(v['cv_pct'] for k, v in hp.items() if k != 'T'):.1f}",
    "RevSecConstraint": f"{R['security']['construct_without_S17']}", "RevSecClient": f"{R['security']['S17_client_side']}",
    "RevSecProve": f"{R['security']['prove_stage']}",
    "RevBaseConstruct": f"{R['baseline']['construct_median_ms']:.1f}", "RevBaseSend": f"{R['baseline']['signsend_median_ms']:.1f}",
}
# p-value macros carry their relation ("=0.671" or "<10^{-4}") so the text writes $p\\RevABp$
for k in ["RevCvsTp", "RevDvsTp", "RevAvsTp", "RevJumpPHolm", "RevOtherPmin", "RevNextJumpP", "RevABp", "RevBCp", "RevACp"]:
    v = M[k]
    M[k] = v.replace("\\ensuremath{<", "\\ensuremath{<") if v.startswith("\\ensuremath{<") else "=" + v
(GEN / "numbers_rev2.tex").write_text("% generated by analysis/revision_diagnostics.py\n" +
                                      "\n".join(rf"\newcommand{{\{k}}}{{{v}}}" for k, v in M.items()) + "\n")
print("\nmacros:", M)
