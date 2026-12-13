// Non-ZK on-chain baseline (replaces the earlier "plaintext Poseidon" B0):
// the reporter writes the event's PUBLIC fields to a zkApp account with a
// signature-authorized account update (no proof), on the same
// Mina.LocalBlockchain. This is the cheapest way to post the same record on
// Mina without zero knowledge; it discloses every field and has no in-circuit
// predicate. Timings are client-side construction / sign+send.
// Usage: node experiments/v2/baseline-signature.js <seed> <n> <outDir>

import fs from 'fs';
import { Mina, AccountUpdate, Field, Permissions, Poseidon, UInt64 } from 'o1js';
import { mulberry32, sampleIndices, captureEnvironment, writeJson, ms } from '../../lib/bench.js';
import { seededPrivateKey } from '../../lib/v2-fixture.js';
import { loadFull, mapRecordV2Values } from '../../data/datasets.js';

const [seedArg, nArg, outArg] = process.argv.slice(2);
const seed = Number(seedArg ?? 5);
const N = Number(nArg ?? 20);
const OUT = outArg ?? 'results/v2/baseline';
const rand = mulberry32(seed);
const env = captureEnvironment({ harness: 'baseline-signature', seed, n: N });

const Local = await Mina.LocalBlockchain({ proofsEnabled: true });
Mina.setActiveInstance(Local);
const payer = Local.testAccounts[0];
const appKey = seededPrivateKey(rand);
const app = appKey.toPublicKey();

let tx = await Mina.transaction(payer, async () => {
  AccountUpdate.fundNewAccount(payer);
  const u = AccountUpdate.createSigned(app);
  u.account.permissions.set({ ...Permissions.default(), editState: Permissions.signature() });
});
await tx.sign([payer.key, appKey]).send();

const trials = [];
const draws = [...sampleIndices(loadFull(1).length, N / 2 + 1, rand).map((i) => loadFull(1)[i]), ...sampleIndices(loadFull(2).length, N / 2 + 1, rand).map((i) => loadFull(2)[i])];
for (let k = 0; k < N + 2; k++) {
  const r = draws[k];
  const v = mapRecordV2Values(r);
  const fields = [v.drugId, v.batchId, v.reporterId, v.buyerId, v.eventId, v.quantity].map((x) => UInt64.from(x).value);
  const g0 = performance.now();
  const t = await Mina.transaction(payer, async () => {
    const u = AccountUpdate.createSigned(app);
    fields.forEach((f, i) => u.body.update.appState[i] = { isSome: Field(1).equals(1), value: f });
    u.body.update.appState[6] = { isSome: Field(1).equals(1), value: Poseidon.hash(fields) };
  });
  const g1 = performance.now();
  await t.prove(); // no proof-authorized updates: returns immediately
  const g2 = performance.now();
  await t.sign([payer.key, appKey]).send();
  const g3 = performance.now();
  const trial = { trial: k, warmup: k < 2, dataset: r._dataset, recordIndex: r._index, constructMs: ms(g0, g1), proveMs: ms(g1, g2), signSendMs: ms(g2, g3), totalMs: ms(g0, g3) };
  trials.push(trial);
  console.log(JSON.stringify(trial));
}
fs.mkdirSync(OUT, { recursive: true });
writeJson(`${OUT}/baseline_signature.json`, { seed, n: N, trials, environment: env });
process.exit(0);
