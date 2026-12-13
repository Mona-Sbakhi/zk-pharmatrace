#!/usr/bin/env bash
# Full measurement campaign for the revised manuscript (single machine).
# Runs everything sequentially; keep the machine on AC power and idle.
#   bash scripts/run-revision-campaign.sh [outRoot]
set -u
OUT="${1:-results/v2}"
mkdir -p "$OUT"
LOG="$OUT/campaign.log"
stamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
step() { echo "=== $(stamp) $*" | tee -a "$LOG"; }

step "environment"; node -e "import('./lib/bench.js').then(m=>console.log(JSON.stringify(m.captureEnvironment(),null,1)))" >> "$LOG" 2>&1
pmset -g therm >> "$LOG" 2>&1 || true

step "unit regression"; node tests/expiry-units.test.mjs >> "$LOG" 2>&1

step "A/B/C session 1"; node experiments/v2/abc-interleaved.js 101 1 "$OUT/abc" 20 >> "$LOG" 2>&1
step "ladder+sweeps round 1"; node experiments/v2/ladder-driver.js 1 2026 "$OUT/ladder" >> "$LOG" 2>&1
step "A/B/C session 2"; node experiments/v2/abc-interleaved.js 102 2 "$OUT/abc" 20 >> "$LOG" 2>&1
step "ladder+sweeps round 2"; node experiments/v2/ladder-driver.js 2 2026 "$OUT/ladder" >> "$LOG" 2>&1
step "A/B/C session 3"; node experiments/v2/abc-interleaved.js 103 3 "$OUT/abc" 20 >> "$LOG" 2>&1

step "security v2 (proofs on, R=5)"; node experiments/v2/security-v2.js 7 5 "$OUT/security" >> "$LOG" 2>&1
step "original suite D1 (proofs on)"; PROOFS=1 ARCOS_DATA_PATH=data/arcos_raw_sample.csv RESULTS_DIR="$OUT/security-v1/d1" node experiments/security/attack-tests.js >> "$LOG" 2>&1
step "original suite D2 (proofs on)"; PROOFS=1 ARCOS_DATA_PATH=data/arcos_sample2_hydrocodone_wv.csv RESULTS_DIR="$OUT/security-v1/d2" node experiments/security/attack-tests.js >> "$LOG" 2>&1
step "signature baseline"; node experiments/v2/baseline-signature.js 5 20 "$OUT/baseline" >> "$LOG" 2>&1
step "full-dataset registration"; node experiments/v2/full-dataset.js 99 "$OUT/full-dataset" >> "$LOG" 2>&1
pmset -g therm >> "$LOG" 2>&1 || true
step "done"
