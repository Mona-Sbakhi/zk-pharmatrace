"""Analysis of the revised measurement campaign.

Reads the raw per-trial logs under results/v2/, computes every statistic used
in the manuscript, and writes
  * analysis/out/summary.json             (all numbers, machine-readable)
  * paper/generated/*.tex                 (LaTeX tables, \\input by the paper)
  * paper/figures/*.pdf|.eps|.tiff        (vector figures + 600 dpi TIFF)
No number in the manuscript's result tables is typed by hand.

Run:  analysis/.venv/bin/python -I analysis/analyze_v2.py [results/v2]
"""
import json, math, sys, glob, os
from pathlib import Path
import numpy as np
from scipy import stats

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / (sys.argv[1] if len(sys.argv) > 1 else "results/v2")
OUT = ROOT / "analysis/out"; OUT.mkdir(parents=True, exist_ok=True)
GEN = ROOT / "paper/generated"; GEN.mkdir(parents=True, exist_ok=True)
FIG = ROOT / "paper/figures"; FIG.mkdir(parents=True, exist_ok=True)
RNG = np.random.default_rng(20261213)

# ---------------------------------------------------------------- helpers
def jl(path):
    return [json.loads(l) for l in open(path) if l.strip()]

def desc(x):
    x = np.asarray(x, float)
    q1, q3 = np.percentile(x, [25, 75])
    sd = x.std(ddof=1) if len(x) > 1 else float("nan")
    return dict(n=int(len(x)), median=float(np.median(x)), q1=float(q1), q3=float(q3),
                mean=float(x.mean()), sd=float(sd), cv_pct=float(100 * sd / x.mean()))

def mwu(x, y):
    """Two-sided Mann-Whitney U; exact null distribution (no ties in timings)."""
    r = stats.mannwhitneyu(x, y, alternative="two-sided", method="exact")
    return float(r.statistic), float(r.pvalue)

def holm(ps):
    ps = np.asarray(ps, float); m = len(ps); order = np.argsort(ps)
    adj = np.empty(m); run = 0.0
    for rank, i in enumerate(order):
        run = max(run, min(1.0, (m - rank) * ps[i])); adj[i] = run
    return adj.tolist()

def cliff(x, y):
    x = np.asarray(x); y = np.asarray(y)
    return float(np.sign(x[:, None] - y[None, :]).mean())

def cliff_ci(x, y, B=2000):
    x = np.asarray(x); y = np.asarray(y)
    bs = [cliff(RNG.choice(x, len(x)), RNG.choice(y, len(y))) for _ in range(B)]
    return [float(np.percentile(bs, 2.5)), float(np.percentile(bs, 97.5))]

def hodges_lehmann(x, y, conf=0.90):
    """HL shift estimate (y - x) with the distribution-free CI from the
    ordered pairwise differences (Bauer 1972); conf=0.90 gives the
    two one-sided 5% tests used for equivalence."""
    d = np.sort((np.asarray(y)[:, None] - np.asarray(x)[None, :]).ravel())
    n1, n2 = len(x), len(y); N = len(d)
    z = stats.norm.ppf(1 - (1 - conf) / 2)
    k = int(math.floor(n1 * n2 / 2 - z * math.sqrt(n1 * n2 * (n1 + n2 + 1) / 12)))
    k = max(k, 0)
    return float(np.median(d)), [float(d[k]), float(d[N - k - 1])]

def magnitude(d):
    a = abs(d)
    return "negligible" if a < 0.147 else "small" if a < 0.33 else "medium" if a < 0.474 else "large"

def fmt_p(p):
    if p < 1e-4:
        m, e = f"{p:.2e}".split("e")
        return f"${m}\\times10^{{{int(e)}}}$"
    return f"{p:.4f}"

def save(fig, name):
    for ext in ("pdf", "eps"):
        fig.savefig(FIG / f"{name}.{ext}", bbox_inches="tight")
    fig.savefig(FIG / f"{name}.tiff", dpi=600, bbox_inches="tight", pil_kwargs={"compression": "tiff_lzw"})

summary = {}

# ---------------------------------------------------------------- A/B/C
abc_files = sorted(glob.glob(str(RES / "abc/trials_session*.jsonl")))
if abc_files:
    T = [t for f in abc_files for t in jl(f) if not t["warmup"]]
    sess = {json.load(open(f))["session"]: json.load(open(f)) for f in glob.glob(str(RES / "abc/session*.json"))}
    rows = next(iter(sess.values()))["rows"]
    cells = {}
    for c in "ABC":
        for d in (1, 2):
            cells[(c, d)] = [t["proveMs"] for t in T if t["circuit"] == c and t["dataset"] == d]
    pooled = {c: cells[(c, 1)] + cells[(c, 2)] for c in "ABC"}
    abc = {"rows": rows, "sessions": sorted(sess), "compile_s": {s: v["compileMs"] / 1000 for s, v in sess.items()},
           "cells": {f"{c}_D{d}": desc(v) for (c, d), v in cells.items()},
           "pooled": {c: desc(v) for c, v in pooled.items()}}
    # within-circuit-pair comparisons (pooled over datasets, which are interleaved)
    pairs = [("A", "B"), ("B", "C"), ("A", "C")]
    tests = [mwu(pooled[a], pooled[b]) for a, b in pairs]
    hp = holm([p for _, p in tests])
    abc["pairwise"] = [dict(pair=f"{a} vs {b}", U=U, p_exact=p, p_holm=h, cliff=cliff(pooled[a], pooled[b]),
                            cliff_ci=cliff_ci(pooled[a], pooled[b]))
                       for (a, b), (U, p), h in zip(pairs, tests, hp)]
    # dataset effect within circuit (same session, interleaved): MWU + HL equivalence at +-5%
    dt = [mwu(cells[(c, 1)], cells[(c, 2)]) for c in "ABC"]
    dh = holm([p for _, p in dt])
    abc["dataset_effect"] = []
    for c, (U, p), h in zip("ABC", dt, dh):
        ref = np.median(cells[(c, 1)])
        hl, ci = hodges_lehmann(cells[(c, 1)], cells[(c, 2)])
        abc["dataset_effect"].append(dict(circuit=c, U=U, p_exact=p, p_holm=h, cliff=cliff(cells[(c, 1)], cells[(c, 2)]),
                                          hl_ms=hl, hl_ci90_ms=ci, hl_pct=100 * hl / ref,
                                          hl_ci90_pct=[100 * ci[0] / ref, 100 * ci[1] / ref],
                                          equivalent_5pct=bool(-5 < 100 * ci[0] / ref and 100 * ci[1] / ref < 5)))
    # session effect
    abc["session_effect"] = {}
    for c in "ABC":
        groups = [[t["proveMs"] for t in T if t["circuit"] == c and t["session"] == s] for s in sorted(sess)]
        H, p = stats.kruskal(*groups) if len(groups) > 1 else (float("nan"), float("nan"))
        abc["session_effect"][c] = dict(session_medians=[float(np.median(g)) for g in groups], H=float(H), p=float(p))
    abc["ratio_C_over_A_median"] = abc["pooled"]["C"]["median"] / abc["pooled"]["A"]["median"]
    summary["abc"] = abc

    # LaTeX: descriptive table
    L = [r"\begin{tabular}{l r r r r r}", r"\toprule",
         r"Circuit & Rows & Dataset & $n$ & Median [Q1, Q3] (ms) & CV (\%) \\", r"\midrule"]
    for c in "ABC":
        for d in (1, 2):
            s = abc["cells"][f"{c}_D{d}"]
            L.append(f"{c if d == 1 else ''} & {rows[c] if d == 1 else ''} & ARCOS-{d} & {s['n']} & "
                     f"{s['median']:,.0f} [{s['q1']:,.0f}, {s['q3']:,.0f}] & {s['cv_pct']:.2f} \\\\")
    L += [r"\bottomrule", r"\end{tabular}"]
    (GEN / "tab_abc_desc.tex").write_text("\n".join(L))
    L = [r"\begin{tabular}{l r c c c}", r"\toprule",
         r"Comparison & $U$ & Exact $p$ & Holm $p$ & Cliff's $\delta$ [95\% CI] \\", r"\midrule"]
    for r in abc["pairwise"]:
        L.append(f"{r['pair']} & {r['U']:.0f} & {fmt_p(r['p_exact'])} & {fmt_p(r['p_holm'])} & "
                 f"{r['cliff']:+.3f} [{r['cliff_ci'][0]:+.2f}, {r['cliff_ci'][1]:+.2f}] ({magnitude(r['cliff'])}) \\\\")
    L += [r"\midrule", r"\multicolumn{5}{l}{\textit{Same circuit, ARCOS-1 vs ARCOS-2 (interleaved in the same sessions)}}\\"]
    for r in abc["dataset_effect"]:
        L.append(f"{r['circuit']} & {r['U']:.0f} & {fmt_p(r['p_exact'])} & {fmt_p(r['p_holm'])} & "
                 f"HL {r['hl_pct']:+.2f}\\% [90\\% CI {r['hl_ci90_pct'][0]:+.2f}, {r['hl_ci90_pct'][1]:+.2f}] \\\\")
    L += [r"\bottomrule", r"\end{tabular}"]
    (GEN / "tab_abc_tests.tex").write_text("\n".join(L))

    # Figure: strip + box per circuit, dataset offset
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 8, "font.family": "DejaVu Sans", "axes.spines.top": False,
                         "axes.spines.right": False, "axes.edgecolor": "#c2c2c2", "axes.linewidth": 0.8})
    COL = {1: "#257de0", 2: "#f47230"}; MK = {1: "o", 2: "s"}
    fig, ax = plt.subplots(figsize=(3.4, 2.4))
    for i, c in enumerate("ABC"):
        for d, off in ((1, -0.18), (2, 0.18)):
            y = np.asarray(cells[(c, d)]) / 1000
            ax.boxplot(y, positions=[i + off], widths=0.28, showfliers=False, patch_artist=True,
                       boxprops=dict(facecolor="none", edgecolor="#6b6b6b", linewidth=0.8),
                       medianprops=dict(color="#0b0b0b", linewidth=1.2),
                       whiskerprops=dict(color="#6b6b6b", linewidth=0.8), capprops=dict(color="#6b6b6b", linewidth=0.8))
            ax.scatter(i + off + RNG.uniform(-0.09, 0.09, len(y)), y, s=8, marker=MK[d], color=COL[d],
                       edgecolor="white", linewidth=0.3, alpha=0.9, zorder=3,
                       label=f"ARCOS-{d}" if i == 0 else None)
    ax.set_xticks(range(3), [f"{c}\n({rows[c]:,} rows)" for c in "ABC"])
    ax.set_ylabel("Isolated txn.prove() (s)")
    ax.yaxis.grid(True, color="#e7e7e7", linewidth=0.6); ax.set_axisbelow(True)
    ax.legend(frameon=False, loc="upper left", markerscale=1.5)
    save(fig, "fig_abc"); plt.close(fig)

# ---------------------------------------------------------------- ladder & sweeps
runs = [json.load(open(f)) for f in glob.glob(str(RES / "ladder/*__r*.json"))]
if runs:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 8, "font.family": "DejaVu Sans", "axes.spines.top": False,
                         "axes.spines.right": False, "axes.edgecolor": "#c2c2c2", "axes.linewidth": 0.8})
    by = {}
    for r in runs:
        b = by.setdefault(r["name"], dict(name=r["name"], components=r["components"], params=r["params"], rows=r["rows"],
                                          domain=r["nominalDomainLog2"], prove=[], compile_s=[], compile_peak_mb=[], max_rss_mb=[]))
        b["prove"] += r["proveMs"]; b["compile_s"].append(r["compileMs"] / 1000)
        b["compile_peak_mb"].append(r["compilePeakMB"]); b["max_rss_mb"].append(r["processMaxRssMB"])
    agg = {k: dict(v, stats=desc(v["prove"]), compile_mean_s=float(np.mean(v["compile_s"])),
                   max_rss_mb_max=float(np.max(v["max_rss_mb"]))) for k, v in by.items()}
    summary["ladder"] = {k: {kk: vv for kk, vv in v.items() if kk != "prove"} for k, v in agg.items()}

    order = ["T", "A", "B", "C_auth", "C_null", "C", "D_B", "D_auth", "D_reg", "D_thr", "D"]
    labels = {"T": "Trivial (read+write)", "A": "A: commitment", "B": "B: A + expiry",
              "C_auth": "B + wallet-bound auth ($h_a{=}8$)", "C_null": "B + MerkleMap nullifier (256 levels)",
              "C": "C: B + auth + MerkleMap nullifier", "D_B": "B$'$: v2 commitment + expiry",
              "D_auth": "B$'$ + private signature auth", "D_reg": "+ event registry (IMM, $h{=}32$)",
              "D_thr": "+ suspicious-order flag", "D": "D: + verifiable encryption"}
    present = [k for k in order if k in agg]
    base = agg["T"]["stats"]["median"] if "T" in agg else None
    L = [r"\begin{tabular}{l r c r r r r}", r"\toprule",
         r"Configuration & Rows & $\lceil\log_2\rceil$ & Compile (s) & Peak RSS (MiB) & Median [Q1, Q3] (ms) & vs.\ T \\", r"\midrule"]
    for k in present:
        a = agg[k]; s = a["stats"]
        L.append(f"{labels[k]} & {a['rows']:,} & {a['domain']} & {a['compile_mean_s']:.1f} & {a['max_rss_mb_max']:,.0f} & "
                 f"{s['median']:,.0f} [{s['q1']:,.0f}, {s['q3']:,.0f}] & {(f"{s['median'] / base:.2f}" + r"$\times$") if base else '--'} \\\\")
        if k in ("T", "C"):
            L.append(r"\midrule")
    L += [r"\bottomrule", r"\end{tabular}"]
    (GEN / "tab_ladder.tex").write_text("\n".join(L))

    # ladder tests vs T (Holm over the 10 comparisons)
    if base:
        comps = [k for k in present if k != "T"]
        tt = [mwu(agg["T"]["prove"], agg[k]["prove"]) for k in comps]
        hh = holm([p for _, p in tt])
        summary["ladder_vs_T"] = {k: dict(U=U, p_exact=p, p_holm=h, cliff=cliff(agg[k]["prove"], agg["T"]["prove"]),
                                         delta_median_ms=agg[k]["stats"]["median"] - base)
                                  for k, (U, p), h in zip(comps, tt, hh)}

    # sweeps: model comparison on trial-level data
    def sweep(prefix):
        pts = sorted([v for k, v in agg.items() if k.startswith(prefix)], key=lambda v: v["rows"])
        return pts
    pos = sweep("pos"); auth = sweep("authH"); reg = sweep("regH")
    fits = {}
    if len(pos) >= 3:
        r_ = np.concatenate([[p["rows"]] * len(p["prove"]) for p in pos]).astype(float)
        dom = 2.0 ** np.ceil(np.log2(r_))
        y = np.concatenate([p["prove"] for p in pos]) / 1000
        def ols(X):
            X = np.column_stack([np.ones_like(X), X]); beta, res, *_ = np.linalg.lstsq(X, y, rcond=None)
            rss = float(((y - X @ beta) ** 2).sum()); n = len(y)
            return dict(intercept_s=float(beta[0]), slope=float(beta[1]), rss=rss, aic=n * math.log(rss / n) + 4,
                        r2=1 - rss / float(((y - y.mean()) ** 2).sum()))
        fits["rows_linear"] = ols(r_ / 1000)          # slope: s per 1k rows
        fits["domain_linear"] = ols(dom / 1000)       # slope: s per 1k padded rows
        # piecewise-constant by domain level
        lv = np.ceil(np.log2(r_)).astype(int); means = {int(l): float(y[lv == l].mean()) for l in np.unique(lv)}
        rss = float(sum(((y[lv == l] - means[int(l)]) ** 2).sum() for l in np.unique(lv)))
        fits["domain_step"] = dict(level_means_s=means, rss=rss, aic=len(y) * math.log(rss / len(y)) + 2 * len(means))
        # within-domain test: straddling pairs differ by few rows but cross a boundary
        straddle = []
        for lo, hi in [(15, 16), (55, 59), (140, 144), (300, 315), (640, 656), (1300, 1339), (2660, 2704)]:
            a, b = agg.get(f"pos{lo}"), agg.get(f"pos{hi}")
            if a and b:
                U, p = mwu(a["prove"], b["prove"])
                straddle.append(dict(below=lo, above=hi, rows=[a["rows"], b["rows"]], domains=[a["domain"], b["domain"]],
                                     medians_ms=[a["stats"]["median"], b["stats"]["median"]],
                                     jump_pct=100 * (b["stats"]["median"] / a["stats"]["median"] - 1), p_exact=p))
        fits["boundary_pairs"] = straddle
    if auth:
        h = np.array([p["params"]["authHeight"] for p in auth]); rr = np.array([p["rows"] for p in auth])
        sl = np.polyfit(h, rr, 1); fits["auth_rows_per_level"] = float(sl[0]); fits["auth_rows_intercept"] = float(sl[1])
        fits["auth_latency_medians_ms"] = {int(a): p["stats"]["median"] for a, p in zip(h, auth)}
        if len(auth) > 1:
            H, p = stats.kruskal(*[p_["prove"] for p_ in auth]); fits["auth_kruskal"] = dict(H=float(H), p=float(p))
    if reg:
        h = np.array([p["params"]["registryHeight"] for p in reg]); rr = np.array([p["rows"] for p in reg])
        sl = np.polyfit(h, rr, 1); fits["reg_rows_per_level"] = float(sl[0]); fits["reg_rows_intercept"] = float(sl[1])
        fits["reg_latency_medians_ms"] = {int(a): p["stats"]["median"] for a, p in zip(h, reg)}
    summary["sweeps"] = fits

    # sweep table
    L = [r"\begin{tabular}{l r c r r r}", r"\toprule",
         r"Sweep point & Rows & $\lceil\log_2\rceil$ & Compile (s) & Peak RSS (MiB) & Median [Q1, Q3] (ms) \\", r"\midrule"]
    for title, pts, key in (("Poseidon chain, $k$ hashes", pos, "hashes"),
                            ("Authorization path, height $h_a$", auth, "authHeight"),
                            ("Event registry insert, height $h$", reg, "registryHeight")):
        if not pts: continue
        L.append(f"\\multicolumn{{6}}{{l}}{{\\textit{{{title}}}}}\\\\")
        for p in pts:
            s = p["stats"]
            L.append(f"\\quad {key.replace('authHeight','$h_a$').replace('registryHeight','$h$').replace('hashes','$k$')}$=${p['params'][key]} & "
                     f"{p['rows']:,} & {p['domain']} & {p['compile_mean_s']:.1f} & {p['max_rss_mb_max']:,.0f} & "
                     f"{s['median']:,.0f} [{s['q1']:,.0f}, {s['q3']:,.0f}] \\\\")
    L += [r"\bottomrule", r"\end{tabular}"]
    (GEN / "tab_sweeps.tex").write_text("\n".join(L))

    # Figure: (a) latency vs rows for all sweeps + ladder; (b) rows vs height
    fig, axes = plt.subplots(1, 2, figsize=(7.0, 2.6), gridspec_kw=dict(width_ratios=[1.6, 1]))
    ax = axes[0]
    for l in range(9, 17):
        ax.axvline(2 ** l, color="#e7e7e7", linewidth=0.8, zorder=0)
    def plot_pts(pts, color, marker, label):
        xs = [p["rows"] for p in pts]; ms_ = [p["stats"]["median"] / 1000 for p in pts]
        for p in pts:
            ax.scatter([p["rows"]] * len(p["prove"]), np.asarray(p["prove"]) / 1000, s=5, color=color, alpha=0.35, linewidth=0, marker=marker)
        ax.plot(xs, ms_, color=color, linewidth=1.5 if label.startswith("Poseidon") else 0, marker=marker, markersize=4.5,
                markeredgecolor="white", markeredgewidth=0.4, label=label)
    if pos: plot_pts(pos, "#257de0", "o", "Poseidon chain (domain sweep)")
    if auth:
        hs = [p["params"]["authHeight"] for p in auth]
        plot_pts(auth, "#f47230", "s", f"Authorization path, $h_a$={min(hs)}..{max(hs)}")
    if reg: plot_pts(reg, "#00b894", "^", "Event registry, $h$=16..48")
    lad = [agg[k] for k in ("T", "A", "B", "C", "D") if k in agg]
    for p in lad:
        ax.scatter([p["rows"]], [p["stats"]["median"] / 1000], s=26, facecolor="none", edgecolor="#0b0b0b", linewidth=0.9, zorder=5)
        off = {"A": (-4, -11), "B": (4, 5)}.get(p["name"], (3, 4))
        ax.annotate(p["name"], (p["rows"], p["stats"]["median"] / 1000), xytext=off, textcoords="offset points", fontsize=7,
                    ha="right" if off[0] < 0 else "left")
    ax.set_xscale("log", base=2); ax.set_xlabel("Compiler-reported rows (log$_2$ scale)")
    ax.set_ylabel("Median txn.prove() (s)"); ax.set_title("(a) Proving latency vs. circuit rows", fontsize=8, loc="left")
    ax.yaxis.grid(True, color="#e7e7e7", linewidth=0.6); ax.set_axisbelow(True)
    ax.legend(frameon=False, fontsize=6.5, loc="upper left", bbox_to_anchor=(0, 0.93))
    ax = axes[1]
    if auth:
        ax.plot([p["params"]["authHeight"] for p in auth], [p["rows"] for p in auth], marker="s", color="#f47230", linewidth=1.5,
                markeredgecolor="white", label="Authorization path")
    if reg:
        ax.plot([p["params"]["registryHeight"] for p in reg], [p["rows"] for p in reg], marker="^", color="#00b894", linewidth=1.5,
                markeredgecolor="white", label="Event registry insert")
    if "C_null" in agg:
        ax.axhline(agg["C_null"]["rows"], color="#6b6b6b", linewidth=0.8, linestyle="--")
        ax.text(4, agg["C_null"]["rows"] * 1.02, "B + 256-level MerkleMap nullifier", va="bottom", fontsize=6.5, color="#6b6b6b")
        ax.set_ylim(0, agg["C_null"]["rows"] * 1.2)
    ax.set_xlabel("Tree height"); ax.set_ylabel("Rows"); ax.set_title("(b) Row growth with tree height", fontsize=8, loc="left")
    ax.yaxis.grid(True, color="#e7e7e7", linewidth=0.6); ax.set_axisbelow(True)
    ax.legend(frameon=False, fontsize=6.5, loc="center right")
    fig.tight_layout(); save(fig, "fig_sweep"); plt.close(fig)

    # Figure: ladder strip plot
    fig, ax = plt.subplots(figsize=(3.4, 3.0))
    for i, k in enumerate(present[::-1]):
        y = np.asarray(agg[k]["prove"]) / 1000
        col = "#257de0" if k in ("T", "A", "B", "C_auth", "C_null", "C") else "#f47230"
        ax.scatter(y, i + RNG.uniform(-0.15, 0.15, len(y)), s=6, color=col, alpha=0.6, linewidth=0)
        ax.plot([np.median(y)] * 2, [i - 0.3, i + 0.3], color="#0b0b0b", linewidth=1.4)
    ax.set_yticks(range(len(present)), [labels[k].replace("$h_a{=}8$", "h=8").replace("$h{=}32$", "h=32").replace("B$'$", "B'")
                                        + f"  [{agg[k]['rows']:,}]" for k in present[::-1]], fontsize=6.5)
    ax.set_xlabel("txn.prove() (s); bar = median; [rows]")
    ax.xaxis.grid(True, color="#e7e7e7", linewidth=0.6); ax.set_axisbelow(True)
    save(fig, "fig_ladder"); plt.close(fig)

# ---------------------------------------------------------------- security / full dataset / baseline
for name, path in (("security_v2", RES / "security/security_summary.json"),
                   ("full_dataset", RES / "full-dataset/full_dataset_summary.json")):
    if path.exists():
        summary[name] = {k: v for k, v in json.load(open(path)).items() if k != "environment"}
for d in ("d1", "d2"):
    p = RES / f"security-v1/{d}/exp4_security_results.json"
    if p.exists():
        r = json.load(open(p)); summary[f"security_v1_proofs_{d}"] = dict(n=len(r), passed=sum(1 for x in r if x.get("passed", x.get("pass"))))
bp = RES / "baseline/baseline_signature.json"
if bp.exists():
    b = json.load(open(bp)); tr = [t for t in b["trials"] if not t["warmup"]]
    summary["baseline_signature"] = dict(total=desc([t["totalMs"] for t in tr]), construct=desc([t["constructMs"] for t in tr]),
                                         signSend=desc([t["signSendMs"] for t in tr]))

# ---------------------------------------------------------------- second machine (submitted HP measurements)
hp = {}
for d, key in ((1, "arcos1_oxycodone_vt"), (2, "arcos2_hydrocodone_wv")):
    for c, f in (("A", "contract_expA_commitment"), ("B", "contract_expB_commitment_expiry"), ("C", "contract_expC_full")):
        p = ROOT / f"results/paper/{key}/{f}.json"
        if p.exists():
            hp[f"{c}_D{d}"] = desc(json.load(open(p))["proof_generation_time_ms_samples"])
pt = ROOT / "results/paper/proof_decomposition1.json"
if pt.exists():
    hp["T"] = desc(json.load(open(pt))["proof_generation_time_ms"]["samples"])
if hp:
    # exact-p recomputation of the submitted HP tables (reviewer 2, minor comment)
    def hp_s(c, d):
        p = ROOT / f"results/paper/{['','arcos1_oxycodone_vt','arcos2_hydrocodone_wv'][d]}/{dict(A='contract_expA_commitment',B='contract_expB_commitment_expiry',C='contract_expC_full')[c]}.json"
        return json.load(open(p))["proof_generation_time_ms_samples"]
    hp["exact_tests"] = {}
    for d in (1, 2):
        pr = [("A", "B"), ("B", "C"), ("A", "C")]
        tt = [mwu(hp_s(a, d), hp_s(b, d)) for a, b in pr]
        hh = holm([p for _, p in tt])
        hp["exact_tests"][f"D{d}"] = [dict(pair=f"{a} vs {b}", U=U, p_exact=p, p_holm=h) for (a, b), (U, p), h in zip(pr, tt, hh)]
    summary["hp_submitted"] = hp

json.dump(summary, open(OUT / "summary.json", "w"), indent=1, default=float)
print(json.dumps({k: (list(v.keys()) if isinstance(v, dict) else v) for k, v in summary.items()}, indent=1)[:3000])
