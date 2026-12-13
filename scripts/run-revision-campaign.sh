#!/usr/bin/env bash
# Full measurement campaign for the revised manuscript (single machine).
# Runs everything sequentially; keep the machine on AC power and idle.
#   bash scripts/run-revision-campaign.sh [outRoot]
#
# Re-runnable: a step whose output already exists is skipped, and an A/B/C
# session with a partial trials file resumes from its last logged trial.
# Proving steps run under scripts/watchdog.mjs, which restarts a step whose
# process stops printing (o1js prover deadlock); restarts are logged to
# $OUT/watchdog.jsonl.
set -u
OUT="${1:-results/v2}"
mkdir -p "$OUT"
LOG="$OUT/campaign.log"
export WATCHDOG_LOG="$OUT/watchdog.jsonl"
stamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
step() { echo "=== $(stamp) $*" | tee -a "$LOG"; }
skip() { echo "=== $(stamp) skip (done): $*" | tee -a "$LOG"; }
wd() { local stall="$1"; shift; node scripts/watchdog.mjs "$stall" 4 -- "$@"; }

step "environment"; node -e "import('./lib/bench.js').then(m=>console.log(JSON.stringify(m.captureEnvironment(),null,1)))" >> "$LOG" 2>&1
pmset -g therm >> "$LOG" 2>&1 || true

if [ -f "$OUT/unit.done" ]; then skip "unit regression"; else
  step "unit regression"; node tests/expiry-units.test.mjs >> "$LOG" 2>&1 && touch "$OUT/unit.done"; fi

abc() { # seed session
  local f="$OUT/abc/trials_session$2.jsonl"
  if [ -f "$OUT/abc/session$2.json" ]; then skip "A/B/C session $2"; return; fi
  if [ -s "$f" ]; then
    step "A/B/C session $2 (resume)"; WATCHDOG_START_ATTEMPT=2 wd 300 node experiments/v2/abc-interleaved.js "$1" "$2" "$OUT/abc" 20 >> "$LOG" 2>&1
  else
    step "A/B/C session $2"; wd 300 node experiments/v2/abc-interleaved.js "$1" "$2" "$OUT/abc" 20 >> "$LOG" 2>&1
  fi
}
ladder() { # round
  if [ -f "$OUT/ladder/round$1.done" ]; then skip "ladder+sweeps round $1"; return; fi
  step "ladder+sweeps round $1"; node experiments/v2/ladder-driver.js "$1" 2026 "$OUT/ladder" >> "$LOG" 2>&1
}

abc 101 1
ladder 1
abc 102 2
ladder 2
abc 103 3

if [ -f "$OUT/security/security_summary.json" ]; then skip "security v2"; else
  step "security v2 (proofs on, R=5)"; wd 900 node experiments/v2/security-v2.js 7 5 "$OUT/security" >> "$LOG" 2>&1; fi
for d in 1 2; do
  csv=$([ $d = 1 ] && echo data/arcos_raw_sample.csv || echo data/arcos_sample2_hydrocodone_wv.csv)
  if [ -f "$OUT/security-v1/d$d/exp4_security_results.json" ]; then skip "original suite D$d"; else
    step "original suite D$d (proofs on)"; PROOFS=1 ARCOS_DATA_PATH="$csv" RESULTS_DIR="$OUT/security-v1/d$d" wd 900 node experiments/security/attack-tests.js >> "$LOG" 2>&1; fi
done
if [ -f "$OUT/baseline/baseline_signature.json" ]; then skip "signature baseline"; else
  step "signature baseline"; node experiments/v2/baseline-signature.js 5 20 "$OUT/baseline" >> "$LOG" 2>&1; fi
if [ -f "$OUT/full-dataset/full_dataset_summary.json" ]; then skip "full-dataset registration"; else
  step "full-dataset registration"; node experiments/v2/full-dataset.js 99 "$OUT/full-dataset" >> "$LOG" 2>&1; fi
pmset -g therm >> "$LOG" 2>&1 || true
step "done"
