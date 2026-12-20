# ZK-PharmaTrace

Privacy-preserving pharmaceutical traceability on Mina Protocol using
zk-SNARKs (Kimchi/Pickles via o1js). Proves knowledge of a drug
transaction's identity, expiry validity, and reporting-entity
authorization without revealing the underlying fields — evaluated
against real ARCOS controlled-substance transaction data.

This repository is the reproducibility companion to the paper
*"ZK-PharmaTrace"*. Code, experiment harnesses, raw per-trial logs, analysis
scripts, and the generated result tables and figures are included; the
manuscript itself and the ARCOS input files are not (see `data/README.md` for
how to obtain the inputs). It covers
encryption, IPFS storage, zk-SNARK proving/verification, the smart
contract, and the security attack suite — the core implementation,
experiment harnesses, archived measurements, and publication figures
supporting the paper's empirical evaluation.

## Status

Single-party research prototype accompanying the ZK-PharmaTrace manuscript,
measured on `Mina.LocalBlockchain` only. The repository contains two
contracts:

- `PharmaTraceContract` — the initial design (Circuits A–C): in-circuit
  expiry check, wallet-bound reporting-entity authorization and
  nullifier-based replay protection;
- `PharmaTraceContractV2` — the revised design (Circuit D): event-bound
  replay protection, reporter authorization verified inside the proof,
  a suspicious-order flag and verifiable encryption to the regulator;

plus the single-method benchmark contracts of the decomposition ladder
(`contracts/LadderContracts.js`, `contracts/TrivialContract.js`), the
experiment harnesses, the raw trial logs and two adversarial suites. The ARCOS
input files are not included (see `data/README.md`). Some scope items are
**not implemented** — see [Known limitations](#known-limitations) below
before citing or extending results from this code.

## Requirements

- Node.js `22.23.1` exactly (see `.nvmrc` / `package.json#engines`) —
  o1js's Kimchi/Pickles proving has shown version-sensitive behavior
  (see `docs/implementation-notes/network-timestamp.md`), so results
  are only guaranteed reproducible on the pinned version.
- npm (ships with Node)
- Python 3.14 (tested with 3.14.5) for the analysis scripts in `analysis/`;
  package versions are pinned in `analysis/requirements.txt`
- Optional, for `exp2-ipfs` and `end-to-end` only: a Pinata account and
  API JWT (see `.env.example`)

## Setup

```bash
nvm use              # or install Node 22.23.1 manually
npm ci                # installs the exact pinned dependency tree
cp .env.example .env  # then fill in PINATA_JWT if you need exp2-ipfs/end-to-end
```

## Reproducing the results

The revised paper's results come from the campaign described under
[Revised evaluation](#revised-evaluation-resultsv2). The commands in this
section reproduce the measurements of the initially submitted version
(`results/paper/`, a different machine and protocol):

```bash
npm run reproduce        # both datasets (ARCOS-1 and ARCOS-2)
npm run reproduce:d1     # ARCOS-1 (oxycodone, VT) only
npm run reproduce:d2     # ARCOS-2 (hydrocodone, WV) only
```

Each of these calls `scripts/reproduce-all.sh` (with `DATASET=both|1|2`),
which installs the pinned dependencies, runs the expiry-unit regression,
then executes the fully local encryption, security, A/B/C contract, B0, and summary
steps per dataset. Fresh outputs are written under the correct
`results/runs/<dataset>/` folder (the archived measurements behind the paper's tables live separately, in `results/paper/<dataset>/`, and are never touched by this script). `exp2-ipfs` and
`end-to-end` are excluded from this default path because they need real
Pinata credentials and network access — run them individually once `.env`
is configured:

```bash
npm run exp2-ipfs
npm run end-to-end
```

### Running things individually

| Command | What it does |
|---|---|
| `npm run exp1-encryption` | AES-256-GCM encryption benchmark |
| `npm run exp2-ipfs` | IPFS upload/retrieval via Pinata (needs `PINATA_JWT`) |
| `npm run exp3-zk` | Standalone zk-SNARK proof benchmark |
| `npm run exp4-security` | Functional adversarial regression suite against the deployed contract — see below |
| `npm run legacy:zk-pharmatrace-a/b/c` | Historical standalone ablation circuits (Circuit A/B/C as separate `ZkProgram`s) — kept for reference only, **not** the source of the paper's A/B/C measurements; see `legacy/README.md` |
| `npm run zk-pharmatrace-contract` | `PharmaTraceContract` benchmark — source of the initial submission's A/B/C timings (`results/paper/`) |
| `npm run zk-pharmatrace-summary` | Aggregate summary statistics from `results/runs/` |
| `npm run end-to-end` | Full pipeline: encrypt → IPFS → prove → verify (needs `PINATA_JWT`) |
| `npm run test` | Alias for `exp4-security` — fastest correctness check |
| `npm run test:expiry-units` | Regression check that ARCOS historical expiry timestamps are Unix milliseconds |
| `npm run experiment:all` | Every local + network experiment in sequence, single-dataset (whatever `ARCOS_DATA_PATH` points to) |
| `npm run reproduce` / `reproduce:d1` / `reproduce:d2` / `reproduce:all` | Full per-dataset reproduction pipeline (see above) |

### Docker

```bash
docker build -t zk-pharmatrace .
docker run --rm -v $(pwd)/results:/app/results zk-pharmatrace
```

Runs `npm run reproduce` (both datasets) by default; override the
command to run a single dataset or a single experiment (see the
comment in `Dockerfile`).

## Project structure

```
ZK_PharmaTrace/
├── contracts/                    # PharmaTraceContract (A–C), PharmaTraceContractV2 (D), ladder and trivial benchmark contracts
├── data/                         # Loader/mapper; ARCOS CSVs not included (see data/README.md)
├── experiments/                  # AES, IPFS, A/B/C, B0, end-to-end, security; v2/ = revised evaluation
├── figures/                      # Figures of the initially submitted version + Excel workbook
├── legacy/                       # Historical standalone ZkProgram ablations
├── lib/                          # Shared statistics helpers
├── analysis/                     # Python analysis of results/v2 (requirements.txt)
├── paper/                        # Generated result tables (generated/) and figures (figures/)
├── results/
│   ├── paper/                    # Frozen measurements of the initial submission
│   ├── v2/                       # Raw trial logs of the revised evaluation
│   └── runs/                     # Fresh reproduction outputs
├── scripts/
│   ├── run-revision-campaign.sh  # Runs every experiment of the revised evaluation
│   ├── watchdog.mjs              # Restarts a stalled o1js prover run
│   ├── recompute-dataset-stats.js
│   └── reproduce-all.sh
├── tests/expiry-units.test.mjs   # Seconds/ms regression guard
├── package.json / package-lock.json
└── README.md
```

The revised paper's numbers, tables and figures come from the trial logs in
`results/v2/` through the analysis scripts described below. `results/paper/`
holds the frozen measurements of the initially submitted version, and
`figures/` (with `figures/ZK_PharmaTrace_Figure_Data_and_Charts.xlsx`) holds
that version's figures. Fresh runs of `scripts/reproduce-all.sh` write to
`results/runs/`.


## Revised evaluation (`results/v2`)

```bash
bash scripts/run-revision-campaign.sh
```

This runs the interleaved A/B/C sessions, the decomposition ladder, the
parametric sweeps, the proof-enabled security suite, the full-extract
registration and the non-ZK baseline under `scripts/watchdog.mjs`, and writes
one log line per trial to `results/v2/`. Steps whose outputs exist are skipped,
so an interrupted campaign can be restarted. The campaign needs the two ARCOS
files under the names given in `data/README.md`.

Because `results/v2/` already holds the published logs, running the script
unchanged in a fresh clone skips every step. To repeat the measurements, move
the published logs aside first:

```bash
mv results/v2 results/v2-published
bash scripts/run-revision-campaign.sh      # writes a new results/v2
```

`analysis/analyze_v2.py` accepts another results directory as its first
argument, but `analysis/write_numbers.py` and `analysis/revision_diagnostics.py`
always read `results/v2/`, so keep a new run there to use all three. The
scripts overwrite `analysis/out/`, `paper/generated/` and (`analyze_v2.py`)
`paper/figures/`. The full-extract run (`experiments/v2/full-dataset.js`)
writes only an aggregate summary, `results/v2/full-dataset/full_dataset_summary.json`.

The tables in `paper/generated/`
and the figures in `paper/figures/` are produced from these logs by:

```bash
python3.14 -m venv analysis/.venv && analysis/.venv/bin/pip install -r analysis/requirements.txt
analysis/.venv/bin/python analysis/analyze_v2.py
analysis/.venv/bin/python analysis/write_numbers.py
```

The permutation tests, Hodges–Lehmann intervals, sensitivity analyses
(leave-one-session-out; excluding proofs taken after a resumed session), the
per-round model comparison and the stage-level security counts of the second
revision are computed from the same logs by a separate script (added in
version 2.0.1; Monte Carlo resampling uses a fixed seed):

```bash
analysis/.venv/bin/python analysis/revision_diagnostics.py
```

It writes `analysis/out/revision_diagnostics.json` and `.md`, and
`paper/generated/numbers_rev2.tex`, `tab_abc_tests_rev2.tex` and
`tab_security_rev2.tex`.

For the figures of the initially submitted version: to edit or re-export Fig3--Fig6, open `figures/ZK_PharmaTrace_Figure_Data_and_Charts.xlsx` in Microsoft Excel. Each chart is linked to the displayed archived values/formulas; right-click a chart and choose **Save as Picture** to export a PNG using the manuscript filename.

## Security testing

### Revised suite (`experiments/v2/security-v2.js`)

Runs 19 scenarios against `PharmaTraceContractV2` with
`proofsEnabled: true`, each repeated 5 times on different ARCOS records
(95 executions). Each execution is logged with the stage at which it ended
(constraint failure during transaction construction, client-side input
encoding, proving, submission, local detection, or acceptance for control
scenarios) in `results/v2/security/security_trials.jsonl`, with a summary in
`security_summary.json`. `analysis/revision_diagnostics.py` tabulates the
stages.

### Original suite (`npm run exp4-security`)

`experiments/security/attack-tests.js` is a **functional adversarial
regression suite** written for the initial design: it deploys the real `PharmaTraceContract` on
`Mina.LocalBlockchain` and submits genuinely malicious transactions
against it — it does **not** simulate attacks with in-memory
`Set`/string comparisons. Covered scenarios (the 12 of Table XVIII in the
initially submitted manuscript):

 1. Wrong Verification Key
 2. Tampered Commitment
 3. Past / Stale Expiry Slot
 4. Unauthorized Manufacturer
 5. Unauthorized Root Update
 6. Manufacturer / Wallet Mismatch
 7. Replay (Double-Spend)
 8. Stale Witness
 9. CID / Ciphertext Substitution
10. Wrong Encryption Key
11. Wrong Authentication Tag
12. Integer Boundary (UInt64 Overflow)

Each scenario is a single deterministic trial per selected dataset. The frozen
paper results contain one complete 12/12 run for ARCOS-1 and one 12/12 run for
ARCOS-2 (24 scenario executions total). This validates that each exercised
attack class is caught (functional correctness), not the proving-time cost or
a repeated-trial attack-detection rate; `contract-bench.js` measures proving
performance. The contract-level rejection scenarios intentionally run on
`Mina.LocalBlockchain({ proofsEnabled: false })` and compile the contract with
`proofsEnabled: false` to exercise state/precondition/authorization/replay logic
without making the suite a proving-time benchmark. The Wrong Verification Key
scenario separately constructs a real proof and checks it against a mismatched
verification key. The revised campaign reruns this suite with real proofs
(`PROOFS=1`); its output is in `results/v2/security-v1/d1/` and `d2/`.

This suite covers the functional/correctness side of the security
design. Property-based fuzzing and a systematic STRIDE/LINDDUN threat
analysis are broader efforts not yet implemented.

## Terminology note: `manufacturerId`

In the ARCOS evaluation, `manufacturerId` is an encoded reporting-entity
identifier derived from `REPORTER_DEA_NO`; it should not be interpreted
as an ARCOS-provided manufacturer-role label. The variable/field name
`manufacturerId` is kept as-is throughout the code (contract, circuits,
experiment scripts) to avoid an unrelated rename — only the prose here
and in the paper describes it as reporting-entity authorization.

## Historical A/B/C sampling (initial submission)

This note applies only to the measurements in `results/paper/`. The revised
harnesses in `experiments/v2/` draw records from the full extracts with a
seeded generator (`mulberry32` in `lib/bench.js`). The A/B/C session logs record
the seed and the record index of every trial; the ladder, sweep and security
outputs record the seed from which their records are drawn.

`experiments/contract-bench.js` calls `loadTransactionSource({ count: 50 })`.
The standalone A/B/C benchmark therefore uses the first 50 parsed records from
the selected ARCOS file as its source pool, builds the authorized-entity set
from that pool, and cycles through eligible records during the randomized
60-transaction timed schedule. The full 1,889- and 6,278-record files are used
for dataset characterization; they are not 60 distinct timed A/B/C inputs.

## Known limitations

Being explicit about what this package does and doesn't do. The first items
describe `PharmaTraceContract` (Circuits A–C); the items on
`PharmaTraceContractV2` follow.

- **Expiry units are normalized to Unix milliseconds.** `parseArcosDate()` and
  `deriveExpiryDate()` now use the same millisecond unit as Mina's genesis
  timestamp and slot duration. `expirySlot` remains caller-derived off-circuit
  rather than arithmetically re-derived inside the circuit (see
  `docs/implementation-notes/network-timestamp.md`). The two values are cross-checked
  on-chain: `assertExpirySlotConsistentWithDate()` constrains
  `expirySlot` to the slot window implied by `expiryDate`
  (`verifyCommitmentAndExpiry` / `verifyFull` in
  `contracts/PharmaTraceContract.js`), so a caller cannot submit an
  `expirySlot` inconsistent with the committed `expiryDate`.
- **The commitment binds the off-chain ciphertext/CID.**
  `ciphertextHash` and `cidDigest` are part of the Poseidon preimage in
  `computeCommitment()` (`contracts/PharmaTraceContract.js`), so a
  substituted ciphertext or CID no longer matches the on-chain
  commitment. Exercised on-chain by the CID/Ciphertext Substitution
  test in `experiments/security/attack-tests.js`. `schemaVersion` is
  not part of the preimage.
- **Single-role authorization only** (one `owner` key). No
  Manufacturer/Distributor/Pharmacy/Regulator role separation yet.
- **Single Merkle depth (8)** and no cross-system ZK baseline
  (Circom/Groth16, Halo2) evaluated yet.
- **No Mina Devnet deployment yet** — all reported measurements
  (`results/runs/<dataset>/end_to_end_results.json`, `"network": "local"`)
  are from `Mina.LocalBlockchain`. Local-verification latency is not a
  proxy for transaction-inclusion latency on a live network.
  `experiments/integration/end-to-end-benchmark.js` does contain a
  Devnet code path (`MINA_DEVNET_KEY` env var), but it has not been
  exercised to produce any of the results in this package.
- `results/paper/` contains the frozen measurement JSONs of the initially submitted version.
  `figures/ZK_PharmaTrace_Figure_Data_and_Charts.xlsx` provides the human-editable
  source for Fig3--Fig6: it includes the plotted archived values, formula-based
  summaries (median/IQR and mean per-trial shares), and native Excel charts.
  The publication PNGs in `figures/` correspond to those final chart values.
- **IPFS evaluation depends on a single gateway (Pinata).** The standalone
  benchmark uses synthetic, dataset-independent payload sizes and reuses the
  same encrypted blob across the three repetitions for each nominal size;
  the frozen runs therefore have one CID per size and retrieval timing may
  include gateway/cache effects. No multi-gateway fallback measurement is
  reported.
- **`PharmaTraceContractV2`: governance and keys.** Root updates need both the
  owner's and the regulator's signatures, but there is no k-of-n governance,
  and no rotation or revocation of the regulator key or of nullifier keys.
  Keys, nonces and encryption randomness in the harnesses come from seeded
  generators; they are benchmark fixtures, not secrets.
- **`PharmaTraceContractV2`: what the proof enforces.** Duplicate rejection
  holds per event key; the event identifier is supplied by the reporter, so
  changing it registers the same shipment again. The suspicious-order flag is
  computed from the submitted quantity. The contract does not prove custody
  links, quantity conservation or that reported values are accurate.
- **`PharmaTraceContractV2`: what was measured.** The Circuit D proving times
  come from configuration D of `contracts/LadderContracts.js`, a benchmark
  contract with the same components as `reportEvent`; `reportEvent` itself was
  run with proofs disabled (full-extract run) and with proofs in the security
  suite, but its proving time was not benchmarked. In the v2 experiments,
  ciphertexts were kept by the harness; IPFS upload and retrieval were not
  exercised.

## License

MIT — see `LICENSE`.

## Citation

If you use this code, please cite it — see `CITATION.cff` for the
citation metadata.
Releases are archived on Zenodo; https://doi.org/10.5281/zenodo.25182990
always resolves to the latest version.
