"""Write paper/generated/numbers.tex, tab_machines.tex and tab_security.tex.

Every number the manuscript states in prose comes from here, computed from
analysis/out/summary.json (written by analyze_v2.py) and the raw result files.
Run: analysis/.venv/bin/python -I analysis/write_numbers.py
"""
import json
import pathlib

import numpy as np
from scipy import stats

ROOT = pathlib.Path(__file__).resolve().parents[1]
S = json.loads((ROOT / "analysis/out/summary.json").read_text())
RES = ROOT / "results/v2"
GEN = ROOT / "paper/generated"
GEN.mkdir(parents=True, exist_ok=True)


def thou(x, nd=0):
    s = f"{x:,.{nd}f}"
    return s.replace(",", "{,}")


def sec(ms, nd=2):
    return f"{ms / 1000:.{nd}f}"


def pfmt(p):
    if p < 1e-4:
        m, e = f"{p:.1e}".split("e")
        return f"\\ensuremath{{{m}\\times10^{{{int(e)}}}}}"
    return f"{p:.3f}" if p < 0.1 else f"{p:.2f}"


L = S["ladder"]
med = {k: v["stats"]["median"] for k, v in L.items()}
rows = {k: v["rows"] for k, v in L.items()}
hp = S["hp_submitted"]
abc = S["abc"]
sw = S["sweeps"]
env = json.loads((RES / "abc/session1.json").read_text())["environment"]
sec_sum = S["security_v2"]["summary"]
full = S["full_dataset"]
base = S["baseline_signature"]

# ----- trial-level sweep data for trend tests -----
def trials(prefix, key):
    xs, ys = [], []
    for f in sorted((RES / "ladder").glob(f"{prefix}*__r*.json")):
        j = json.loads(f.read_text())
        if not j["name"][len(prefix):].isdigit():
            continue
        for v in j["proveMs"]:
            xs.append(j["params"][key])
            ys.append(v)
    return np.array(xs), np.array(ys)


ah, al = trials("authH", "authHeight")
rh, rl = trials("regH", "registryHeight")
auth_rho = stats.spearmanr(ah, al)
reg_rho = stats.spearmanr(rh, rl)
reg_kw = stats.kruskal(*[rl[rh == h] for h in sorted(set(rh))])

bp = sw["boundary_pairs"]
ps = np.array([b["p_exact"] for b in bp])
order = np.argsort(ps)
holm = np.empty_like(ps)
running = 0.0
for rank, i in enumerate(order):
    running = max(running, min(1.0, ps[i] * (len(ps) - rank)))
    holm[i] = running
big = max(range(len(bp)), key=lambda i: bp[i]["jump_pct"])

pos = {k: v for k, v in L.items() if k.startswith("pos")}
pos_sorted = sorted(pos.values(), key=lambda v: v["rows"])
n_sweep = len(pos) + len([k for k in L if k.startswith("authH")]) + len([k for k in L if k.startswith("regH")])
sweep_rows = [v["rows"] for k, v in L.items() if k.startswith(("pos", "authH", "regH"))]

lvt = S["ladder_vs_T"]
nul_share = (rows["C_null"] - rows["B"]) / (rows["C"] - rows["B"])
hpA = (hp["A_D1"]["median"] + hp["A_D2"]["median"]) / 2
hp_ca = [hp["C_D1"]["median"] / hp["A_D1"]["median"], hp["C_D2"]["median"] / hp["A_D2"]["median"]]
m5_ca_inter = abc["pooled"]["C"]["median"] / abc["pooled"]["A"]["median"]
m5_ca_ladder = med["C"] / med["A"]
under14 = [v["stats"]["median"] for v in L.values() if v["domain"] <= 14]
pair = {p["pair"]: p for p in abc["pairwise"]}
deff = {d["circuit"]: d for d in abc["dataset_effect"]}
stage_counts = {}
for v in sec_sum.values():
    for st, c in v["stages"].items():
        stage_counts[st] = stage_counts.get(st, 0) + c
wd = [json.loads(l) for l in (RES / "watchdog.jsonl").read_text().splitlines() if l.strip()]
n_restarts = sum(1 for w in wd if w["event"] == "restart")
dates2 = 276  # distinct transaction dates in ARCOS-2 (checked in sources_checked.md)

M = {
    "FloorTms": thou(med["T"]), "FloorTs": sec(med["T"]), "FloorAms": thou(med["A"]), "FloorAs": sec(med["A"]),
    "FloorTvsAp": pfmt(lvt["A"]["p_holm"]),
    "HPTs": sec(hp["T"]["median"]), "HPAs": sec(hpA),
    "SmallMinS": sec(min(under14)), "SmallMaxS": sec(max(under14)),
    "NullShareOfIncrement": f"{100 * nul_share:.0f}\\%",
    "RowsD": thou(rows["D"]), "RowsC": thou(rows["C"]), "RowsA": thou(rows["A"]), "RowsT": thou(rows["T"]),
    "RowsCtoDReduction": f"{100 * (1 - rows['D'] / rows['C']):.0f}\\%",
    "MedDs": sec(med["D"], 1), "MedDms": thou(med["D"]), "MedCms": thou(med["C"]),
    "SweepPoints": str(n_sweep), "SweepRowsMin": thou(min(sweep_rows)), "SweepRowsMax": thou(max(sweep_rows)),
    "AicRows": f"{sw['rows_linear']['aic']:.1f}", "AicDomain": f"{sw['domain_linear']['aic']:.1f}", "AicStep": f"{sw['domain_step']['aic']:.1f}",
    "JumpPct": f"{bp[big]['jump_pct']:.1f}", "JumpRowsLo": thou(bp[big]["rows"][0]), "JumpRowsHi": thou(bp[big]["rows"][1]),
    "JumpP": pfmt(bp[big]["p_exact"]), "JumpPHolm": pfmt(holm[big]),
    "OtherJumpPmin": pfmt(min(p for i, p in enumerate(ps) if i != big)),
    "TopRows": thou(pos_sorted[-1]["rows"]), "TopS": sec(pos_sorted[-1]["stats"]["median"], 1),
    "TopRSSGB": f"{pos_sorted[-1]['max_rss_mb_max'] / 1024:.1f}", "TopCompileS": f"{pos_sorted[-1]['compile_mean_s']:.0f}",
    "AuthRowsPerLevel": f"{sw['auth_rows_per_level']:.1f}", "AuthRowsIntercept": thou(sw["auth_rows_intercept"]),
    "RegRowsPerLevel": f"{sw['reg_rows_per_level']:.1f}", "RegRowsIntercept": thou(sw["reg_rows_intercept"]),
    "AuthMedMinS": sec(min(sw["auth_latency_medians_ms"].values())), "AuthMedMaxS": sec(max(sw["auth_latency_medians_ms"].values())),
    "RegMedMinS": sec(min(sw["reg_latency_medians_ms"].values())), "RegMedMaxS": sec(max(sw["reg_latency_medians_ms"].values())),
    "AuthKWH": f"{sw['auth_kruskal']['H']:.1f}", "AuthKWp": pfmt(sw["auth_kruskal"]["p"]),
    "AuthRho": f"{auth_rho.statistic:.2f}", "AuthRhoP": pfmt(auth_rho.pvalue),
    "RegKWH": f"{reg_kw.statistic:.1f}", "RegKWp": pfmt(reg_kw.pvalue),
    "RegRho": f"{reg_rho.statistic:.2f}", "RegRhoP": pfmt(reg_rho.pvalue),
    "AuthAddRowsTwentyFour": thou(rows["authH24"] - rows["authH8"]),
    "PooledAs": sec(abc["pooled"]["A"]["median"]), "PooledBs": sec(abc["pooled"]["B"]["median"]), "PooledCs": sec(abc["pooled"]["C"]["median"]),
    "ABp": pfmt(pair["A vs B"]["p_holm"]), "ACp": pfmt(pair["A vs C"]["p_holm"]), "BCp": pfmt(pair["B vs C"]["p_holm"]),
    "ACcliff": f"{pair['A vs C']['cliff']:.2f}", "BCcliff": f"{pair['B vs C']['cliff']:.2f}",
    "HLmaxAbsPct": f"{max(max(abs(x) for x in d['hl_ci90_pct']) for d in deff.values()):.1f}",
    "CAhpOne": f"{hp_ca[0]:.4f}", "CAhpTwo": f"{hp_ca[1]:.4f}", "CAinter": f"{m5_ca_inter:.2f}", "CAladder": f"{m5_ca_ladder:.2f}",
    "Restarts": str(n_restarts),
    "SecScenarios": str(len(sec_sum)), "SecReps": str(S["security_v2"]["R"]), "SecAttempts": str(sum(v["attempts"] for v in sec_sum.values())),
    "SecConstruct": str(stage_counts.get("construct", 0)), "SecSend": str(stage_counts.get("send", 0)),
    "SecDetected": str(stage_counts.get("detected", 0)), "SecAccepted": str(stage_counts.get("accepted", 0)),
    "VOneNOne": str(S["security_v1_proofs_d1"]["passed"]), "VOneNTwo": str(S["security_v1_proofs_d2"]["passed"]),
    "FullRecords": thou(full["datasets"]["1"]["records"] + full["datasets"]["2"]["records"]),
    "FullFlagOne": str(full["datasets"]["1"]["flagged"]), "FullFlagTwo": str(full["datasets"]["2"]["flagged"]),
    "FullFlagged": str(full["flaggedEventsOnChain"]), "FullMinutes": f"{full['totalSeconds'] / 60:.0f}",
    "FullTxMs": f"{(full['datasets']['1']['meanTxMs'] + full['datasets']['2']['meanTxMs']) / 2:.0f}",
    "BaseMs": f"{base['total']['median']:.1f}", "BaseConstructMs": f"{base['construct']['median']:.1f}", "BaseSendMs": f"{base['signSend']['median']:.1f}",
    "ZkOverBase": thou(med["D"] / base["total"]["median"]),
    "EnvCores": str(env["logical_cpus"]), "EnvMemGB": str(env["total_mem_gb"]), "EnvOS": env["os_product"],
    "EnvNode": env["node_version"].lstrip("v"), "EnvOjs": env["o1js_version"],
    "ArcosTwoPerDay": f"{6278 / 366:.0f}", "ArcosTwoPerActiveDay": f"{6278 / dates2:.0f}",
}
M.update({
    "DvsTp": pfmt(lvt["D"]["p_holm"]), "CvsTp": pfmt(lvt["C"]["p_holm"]),
    "NullRows": thou(rows["C_null"] - rows["B"]), "AuthAddRows": thou(rows["C_auth"] - rows["B"]),
    "CAddRows": thou(rows["C"] - rows["B"]),
    "FullProveHours": f"{(full['datasets']['1']['records'] + full['datasets']['2']['records']) * med['D'] / 3.6e6:.0f}",
    "CompileT": f"{L['T']['compile_mean_s']:.1f}", "CompileC": f"{L['C']['compile_mean_s']:.1f}",
    "RssTGB": f"{L['T']['max_rss_mb_max'] / 1024:.1f}", "RssCGB": f"{L['C']['max_rss_mb_max'] / 1024:.1f}",
})
M["ArchiveSentence"] = "\\NEEDSSOURCE{archived release DOI (e.g., Zenodo), created when the repository is tagged}"

with open(GEN / "numbers.tex", "w") as f:
    f.write("% Generated by analysis/write_numbers.py -- do not edit by hand.\n")
    for k, v in M.items():
        f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")

# ----- two-machine table -----
def cell(d):
    return thou(d["median"])


pc = abc["cells"]
lines = [
    "\\begin{tabular}{l rr rr r}",
    "\\toprule",
    " & \\multicolumn{2}{c}{HP 250 G7} & \\multicolumn{2}{c}{M5 Pro, interleaved} & M5 Pro \\\\",
    "\\cmidrule(lr){2-3}\\cmidrule(lr){4-5}",
    "Circuit & ARCOS-1 & ARCOS-2 & ARCOS-1 & ARCOS-2 & ladder \\\\",
    "\\midrule",
    f"Trivial & \\multicolumn{{2}}{{c}}{{{cell(hp['T'])}}} & \\multicolumn{{2}}{{c}}{{--}} & {thou(med['T'])} \\\\",
]
for c in "ABC":
    lines.append(f"{c} & {cell(hp[c + '_D1'])} & {cell(hp[c + '_D2'])} & {cell(pc[c + '_D1'])} & {cell(pc[c + '_D2'])} & {thou(med[c])} \\\\")
lines += [
    "\\midrule",
    f"C/A & {hp_ca[0]:.2f} & {hp_ca[1]:.2f} & {pc['C_D1']['median'] / pc['A_D1']['median']:.2f} & {pc['C_D2']['median'] / pc['A_D2']['median']:.2f} & {m5_ca_ladder:.2f} \\\\",
    f"$n$ per cell & 20 & 20 & 60 & 60 & 20 \\\\",
    "\\bottomrule",
    "\\end{tabular}",
]
(GEN / "tab_machines.tex").write_text("\n".join(lines) + "\n")

# ----- security table -----
DESC = {
    "S01_valid_event": ("Valid event from an enrolled reporter", "accepted; regulator decrypts and recomputes the commitment"),
    "S02_duplicate_event_fresh_nonce": ("Same event re-reported with fresh nonce and randomness", "registry non-membership fails"),
    "S03_exact_replay": ("Resubmission of an accepted transaction", "account precondition fails"),
    "S04_unenrolled_reporter": ("Key not in the authorization tree", "membership fails"),
    "S05_enrolled_id_wrong_key": ("Enrolled leaf index, attacker's key", "membership fails"),
    "S06_nullifier_key_swap": ("Enrolled key, different nullifier key", "leaf binds $nk$"),
    "S07_signature_for_other_event": ("Valid signature over another message", "signature check fails"),
    "S08_stale_expiry_slot": ("Expiry in the past", "expiry check fails"),
    "S09_date_slot_mismatch": ("Expiry date and slot disagree", "date--slot binding fails"),
    "S10_threshold_misstated": ("Threshold changed by the reporter", "threshold-tree path fails"),
    "S11_over_threshold_is_flagged": ("Quantity above threshold", "accepted and flagged on chain"),
    "S12_encrypt_to_non_regulator_key": ("Ciphertext under a non-regulator key", "key equality fails"),
    "S13_ciphertext_substitution": ("Different ciphertext uploaded off-chain", "digest differs from on-chain value"),
    "S14_tampered_proof": ("One byte of the proof altered", "proof verification fails"),
    "S15a_root_update_operator_only": ("Root update without regulator signature", "authorization fails"),
    "S15b_root_update_regulator_only": ("Root update without operator signature", "authorization fails"),
    "S15c_root_update_impostor_regulator": ("Root update naming an impostor regulator", "regulator key check fails"),
    "S16_front_running_contention": ("Two honest reports against the same state", "second rejected; accepted after re-proving"),
    "S17_uint64_overflow_quantity": ("Quantity $\\geq 2^{64}$", "range check fails"),
}
STAGE = {"construct": "proof construction", "send": "submission", "detected": "public data", "accepted": "--"}
t = ["\\begin{tabular}{l l l l c}", "\\toprule",
     "ID & Scenario & Expected outcome & Stopped at & Pass \\\\", "\\midrule"]
for k, v in sec_sum.items():
    sid = k.split("_")[0]
    d, why = DESC[k]
    st = next(iter(v["stages"]))
    t.append(f"{sid} & {d} & {why} & {STAGE.get(st, st)} & {v['pass']}/{v['attempts']} \\\\")
t += ["\\bottomrule", "\\end{tabular}"]
(GEN / "tab_security.tex").write_text("\n".join(t) + "\n")

print(json.dumps({k: M[k] for k in ["FloorTs", "FloorAs", "FloorTvsAp", "NullShareOfIncrement", "RowsCtoDReduction", "MedDs",
                                    "SweepPoints", "JumpPct", "JumpP", "JumpPHolm", "OtherJumpPmin", "AuthRho", "AuthRhoP",
                                    "RegKWp", "RegRho", "RegRhoP", "CAhpOne", "CAhpTwo", "CAinter", "CAladder", "Restarts",
                                    "ZkOverBase", "HLmaxAbsPct", "SmallMinS", "SmallMaxS"]}, indent=0))
