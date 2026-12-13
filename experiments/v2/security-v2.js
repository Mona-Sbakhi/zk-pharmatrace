// Proof-enabled adversarial suite for PharmaTraceContractV2.
// Every scenario runs R times on different ARCOS records with proofsEnabled:true.
// For each attempt we record where it was stopped:
//   'construct'  - the circuit's constraints are unsatisfiable for the attacker's
//                  inputs, so no proof can be produced (soundness);
//   'send'       - a produced proof/transaction is rejected by the ledger
//                  (proof verification, precondition or signature check);
//   'detected'   - accepted on-chain, but the deviation is detectable by any
//                  verifier from public data (e.g. ciphertext digest mismatch);
//   'accepted'   - accepted (expected only for control scenarios).
// Usage: node experiments/v2/security-v2.js <seed> <R> <outDir>

import fs from 'fs';
import { Mina, Field, UInt64, UInt32, Encryption, Signature, PrivateKey, Cache, Poseidon } from 'o1js';
import { mulberry32, sampleIndices, captureEnvironment, writeJson } from '../../lib/bench.js';
import { compileV2, deployV2, buildEventInputs, reportEventTx, commitToRegistry, seededField, seededPrivateKey } from '../../lib/v2-fixture.js';
import { loadFull } from '../../data/datasets.js';
import { commitmentV2, TraceRecord, regulatorKeyHash } from '../../contracts/PharmaTraceContractV2.js';
import { deriveExpirySlot } from '../../data/arcosLoader.js';
import { ciphertextDigest, encryptWithRandomness } from '../../lib/verifiable-encryption.js';

const [seedArg, rArg, outArg] = process.argv.slice(2);
const seed = Number(seedArg ?? 7);
const R = Number(rArg ?? 5);
const OUT = outArg ?? 'results/v2/security';
const rand = mulberry32(seed);
const env = captureEnvironment({ harness: 'security-v2', seed, R });

const Local = await Mina.LocalBlockchain({ proofsEnabled: true });
Mina.setActiveInstance(Local);
const { verificationKey } = await compileV2({ cold: true });
const fx = await deployV2({ Local, rand, verificationKey });

// Records: seeded sample over both full extracts; enough for all scenarios.
const pick = () => {
  const d = rand() < 0.5 ? 1 : 2;
  return loadFull(d)[sampleIndices(loadFull(d).length, 1, rand)[0]];
};
const usedEvents = new Set();
const freshRecord = () => {
  for (;;) {
    const r = pick();
    const k = `${r._dataset}:${r._index}`;
    if (!usedEvents.has(k)) { usedEvents.add(k); return r; }
  }
};

async function attempt(build, { signKeys = [fx.relayer.key], tamper, afterSend } = {}) {
  let tx;
  try {
    tx = await build();
  } catch (e) {
    return { stage: 'construct', message: String(e.message).split('\n')[0].slice(0, 160) };
  }
  try {
    await tx.prove();
  } catch (e) {
    return { stage: 'prove', message: String(e.message).split('\n')[0].slice(0, 160) };
  }
  tamper?.(tx);
  try {
    await tx.sign(signKeys).send();
  } catch (e) {
    return { stage: 'send', message: String(e.message).split('\n')[0].slice(0, 160) };
  }
  const extra = (await afterSend?.(tx)) ?? {};
  return { stage: extra.detected ? 'detected' : 'accepted', ...extra, _tx: tx };
}

// Look up the on-chain 'reported' event for a given event key (fetchEvents
// ordering is not guaranteed to be chronological).
const lastReported = async (eventKey) => {
  const ev = await fx.zkApp.fetchEvents();
  return ev.filter((e) => e.type === 'reported').map((e) => e.event.data).find((d) => d.eventKey.equals(eventKey).toBoolean());
};

const scenarios = {
  S01_valid_event: { expect: 'accepted', async run() {
    const inp = buildEventInputs(fx, freshRecord(), rand);
    const res = await attempt(() => reportEventTx(fx, inp), { afterSend: async () => {
      commitToRegistry(fx, inp);
      const e = await lastReported(inp.eventKey);
      const ok = e.eventKey.equals(inp.eventKey).toBoolean() && e.ciphertextHash.equals(inp.ciphertextHash).toBoolean();
      const pt = Encryption.decryptV2({ publicKey: inp.ciphertext.publicKey, cipherText: [...inp.ciphertext.cipherText] }, fx.regulatorKey);
      const regulatorRecomputes = Poseidon.hash([...pt, Poseidon.hash([Field(BigInt('0x' + Buffer.from('ZK-PharmaTrace-v2/commit').toString('hex')))])]).equals(e.commitment).toBoolean();
      return { eventMatches: ok, regulatorDecryptsAndRecomputesCommitment: regulatorRecomputes };
    } });
    return res;
  } },
  S02_duplicate_event_fresh_nonce: { expect: 'construct', async run() {
    const r = freshRecord();
    const a = buildEventInputs(fx, r, rand);
    const ok = await attempt(() => reportEventTx(fx, a));
    if (ok.stage !== 'accepted') return { stage: 'setup-failed', message: ok.message };
    commitToRegistry(fx, a);
    const b = buildEventInputs(fx, r, rand); // same physical event, new nonce/randomness
    return attempt(() => reportEventTx(fx, b));
  } },
  S03_exact_replay: { expect: 'send', async run() {
    const a = buildEventInputs(fx, freshRecord(), rand);
    const ok = await attempt(() => reportEventTx(fx, a));
    if (ok.stage !== 'accepted') return { stage: 'setup-failed', message: ok.message };
    commitToRegistry(fx, a);
    try {
      await ok._tx.send();
      return { stage: 'accepted' };
    } catch (e) {
      return { stage: 'send', message: String(e.message).split('\n')[0].slice(0, 160) };
    }
  } },
  S04_unenrolled_reporter: { expect: 'construct', async run() {
    const r = freshRecord();
    const key = seededPrivateKey(rand);
    const reporter = { index: 0n, key, pk: key.toPublicKey(), nk: Field(seededField(rand)) };
    const inp = buildEventInputs(fx, r, rand, { reporter });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S05_enrolled_id_wrong_key: { expect: 'construct', async run() {
    const r = freshRecord();
    const real = fx.reporters.get(r.reporterDeaNo);
    const key = seededPrivateKey(rand);
    const inp = buildEventInputs(fx, r, rand, { reporter: { ...real, key, pk: key.toPublicKey() } });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S06_nullifier_key_swap: { expect: 'construct', async run() {
    const r = freshRecord();
    const inp = buildEventInputs(fx, r, rand, { nk: Field(seededField(rand)) });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S07_signature_for_other_event: { expect: 'construct', async run() {
    const r = freshRecord();
    const rep = fx.reporters.get(r.reporterDeaNo);
    const sig = Signature.create(rep.key, [Field(seededField(rand)), Field(seededField(rand))]);
    const inp = buildEventInputs(fx, r, rand, { signature: sig });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S08_stale_expiry_slot: { expect: 'construct', async run() {
    const past = BigInt(Date.now()) - 86400n * 1000n;
    const inp = buildEventInputs(fx, freshRecord(), rand, {
      expiryDateMs: past,
      expirySlot: UInt32.from(0),
    });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S09_date_slot_mismatch: { expect: 'construct', async run() {
    const exp = BigInt(Date.now()) + 730n * 86400n * 1000n;
    const slot = deriveExpirySlot(exp, Mina.getNetworkConstants());
    const inp = buildEventInputs(fx, freshRecord(), rand, { expiryDateMs: exp, expirySlot: UInt32.from(slot + 10n) });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S10_threshold_misstated: { expect: 'construct', async run() {
    const r = freshRecord();
    const t = fx.thresholdTable.get(r.ndc).threshold;
    const inp = buildEventInputs(fx, r, rand, { threshold: UInt64.from(t + 1000n) });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S11_over_threshold_is_flagged: { expect: 'accepted', async run() {
    const r = freshRecord();
    const t = fx.thresholdTable.get(r.ndc).threshold;
    const inp = buildEventInputs(fx, r, rand, { quantity: UInt64.from(t + 1n) });
    return attempt(() => reportEventTx(fx, inp), { afterSend: async () => {
      commitToRegistry(fx, inp);
      const e = await lastReported(inp.eventKey);
      return { flaggedOnChain: e.flagged.toBoolean() };
    } });
  } },
  S12_encrypt_to_non_regulator_key: { expect: 'construct', async run() {
    const k = seededPrivateKey(rand);
    const inp = buildEventInputs(fx, freshRecord(), rand, { regulatorPk: k.toPublicKey() });
    return attempt(() => reportEventTx(fx, inp));
  } },
  S13_ciphertext_substitution: { expect: 'detected', async run() {
    const inp = buildEventInputs(fx, freshRecord(), rand);
    return attempt(() => reportEventTx(fx, inp), { afterSend: async () => {
      commitToRegistry(fx, inp);
      // Attacker uploads an encryption of a different quantity instead of the proven ciphertext.
      const fake = new TraceRecord({ ...inp.rec, quantity: inp.rec.quantity.add(1) });
      const fakeCt = encryptWithRandomness(fake.toFields(), fx.regulatorPk, inp.r);
      const e = await lastReported(inp.eventKey);
      const mismatch = !ciphertextDigest(fakeCt).equals(e.ciphertextHash).toBoolean();
      return { detected: mismatch };
    } });
  } },
  S14_tampered_proof: { expect: 'send', async run() {
    const inp = buildEventInputs(fx, freshRecord(), rand);
    return attempt(() => reportEventTx(fx, inp), { tamper: (tx) => {
      const au = tx.transaction.accountUpdates.find((a) => a.authorization.proof);
      const p = au.authorization.proof;
      const i = Math.floor(p.length / 2);
      au.authorization.proof = p.slice(0, i) + (p[i] === 'A' ? 'B' : 'A') + p.slice(i + 1);
    } });
  } },
  S15a_root_update_operator_only: { expect: 'send', async run() {
    return attempt(() => Mina.transaction(fx.operator, async () => fx.zkApp.updateManufacturerRoot(Field(seededField(rand)), fx.regulatorPk)), { signKeys: [fx.operator.key] });
  } },
  S15b_root_update_regulator_only: { expect: 'send', async run() {
    return attempt(() => Mina.transaction(fx.relayer, async () => fx.zkApp.updateManufacturerRoot(Field(seededField(rand)), fx.regulatorPk)), { signKeys: [fx.relayer.key, fx.regulatorKey] });
  } },
  S15c_root_update_impostor_regulator: { expect: 'construct', async run() {
    const k = seededPrivateKey(rand);
    return attempt(() => Mina.transaction(fx.operator, async () => fx.zkApp.updateManufacturerRoot(Field(seededField(rand)), k.toPublicKey())), { signKeys: [fx.operator.key, k] });
  } },
  S16_front_running_contention: { expect: 'send', async run() {
    // Two honest reporters prove against the same registry state; the second
    // submission fails its precondition and must re-prove.
    const a = buildEventInputs(fx, freshRecord(), rand);
    const b = buildEventInputs(fx, freshRecord(), rand);
    const ta = await reportEventTx(fx, a); await ta.prove();
    const tb = await reportEventTx(fx, b); await tb.prove();
    await ta.sign([fx.relayer.key]).send();
    commitToRegistry(fx, a);
    let second;
    try {
      await tb.sign([fx.relayer.key]).send();
      second = { stage: 'accepted' };
      commitToRegistry(fx, b);
    } catch (e) {
      second = { stage: 'send', message: String(e.message).split('\n')[0].slice(0, 160) };
      const b2 = { ...b, registrySnapshot: fx.registry.clone() };
      const retry = await attempt(() => reportEventTx(fx, b2));
      if (retry.stage === 'accepted') commitToRegistry(fx, b2);
      second.retryAfterReprove = retry.stage;
    }
    return second;
  } },
  S17_uint64_overflow_quantity: { expect: 'construct', async run() {
    try {
      buildEventInputs(fx, freshRecord(), rand, { quantity: UInt64.from(2n ** 64n) });
      return { stage: 'accepted' };
    } catch (e) {
      return { stage: 'construct', message: String(e.message).split('\n')[0].slice(0, 160) };
    }
  } },
};

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/security_trials.jsonl`, ''); // a watchdog restart reruns the suite from scratch
const lines = [];
for (let rep = 0; rep < R; rep++) {
  for (const [name, s] of Object.entries(scenarios)) {
    const t0 = performance.now();
    const res = await s.run();
    delete res._tx;
    const pass = res.stage === s.expect &&
      (name !== 'S11_over_threshold_is_flagged' || res.flaggedOnChain === true) &&
      (name !== 'S01_valid_event' || (res.eventMatches && res.regulatorDecryptsAndRecomputesCommitment)) &&
      (name !== 'S16_front_running_contention' || res.retryAfterReprove === 'accepted');
    const line = { scenario: name, repetition: rep, expected: s.expect, ...res, pass, elapsedMs: +(performance.now() - t0).toFixed(0) };
    lines.push(line);
    fs.appendFileSync(`${OUT}/security_trials.jsonl`, JSON.stringify(line) + '\n');
    console.log(`${pass ? 'PASS' : 'FAIL'} r${rep} ${name} -> ${res.stage}${res.message ? ' (' + res.message.slice(0, 70) + ')' : ''}`);
  }
}
const summary = {};
for (const l of lines) {
  summary[l.scenario] ??= { expected: l.expected, attempts: 0, pass: 0, stages: {} };
  summary[l.scenario].attempts++;
  summary[l.scenario].pass += l.pass ? 1 : 0;
  summary[l.scenario].stages[l.stage] = (summary[l.scenario].stages[l.stage] ?? 0) + 1;
}
writeJson(`${OUT}/security_summary.json`, { seed, R, proofsEnabled: true, summary, environment: env });
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
