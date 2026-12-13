// Re-run of the original A/B/C ablation (PharmaTraceContract, unchanged)
// under the revised protocol:
//   * both datasets in ONE session, dataset x circuit cells interleaved by a
//     seeded Fisher-Yates shuffle (removes the dataset/session confound);
//   * records sampled without replacement from the FULL extracts (seeded);
//   * all 25 reporting entities of both extracts enrolled (funded wallets);
//   * cold compile (Cache.None), 3 untimed warm-up proofs;
//   * one JSON line per trial with its execution order and wall-clock start.
// Usage: node experiments/v2/abc-interleaved.js <seed> <session> <outDir> [nPerCell]
//
// Resume: when started by scripts/watchdog.mjs with WATCHDOG_ATTEMPT > 1 and a
// trials file exists, the harness replays the seeded schedule (same record
// draws and nonces as an uninterrupted run), skips the trials already logged,
// runs 3 extra untimed warm-ups in the new process (order < 0, own PRNG so the
// main stream is untouched) and continues. Every line carries its segment.

import fs from 'fs';
import { Mina, AccountUpdate, Field, UInt64, UInt32, MerkleTree, MerkleMap, Poseidon, Cache } from 'o1js';
import { PharmaTraceContract, ManufacturerMerkleWitness, MERKLE_TREE_HEIGHT, computeCommitment } from '../../contracts/PharmaTraceContract.js';
import { mapARCOSToPharmaTraceTransaction, deriveExpirySlot, encodeToUInt64Safe, hashToField } from '../../data/arcosLoader.js';
import { loadFull, allReporters } from '../../data/datasets.js';
import { mulberry32, shuffleInPlace, sampleIndices, captureEnvironment, RssSampler, maxRssMB, writeJson, ms } from '../../lib/bench.js';
import { seededField, seededPrivateKey } from '../../lib/v2-fixture.js';

const [seedArg, sessionArg, outDir, nArg] = process.argv.slice(2);
const seed = Number(seedArg ?? 101);
const session = Number(sessionArg ?? 1);
const N = Number(nArg ?? 20);
const OUT = outDir ?? 'results/v2/abc';
const rand = mulberry32(seed);
const segment = Number(process.env.WATCHDOG_ATTEMPT ?? 1);
const env = captureEnvironment({ harness: 'abc-interleaved', seed, session, nPerCell: N });
const rss = new RssSampler();

const Local = await Mina.LocalBlockchain({ proofsEnabled: true });
Mina.setActiveInstance(Local);
const c0 = performance.now();
const { verificationKey } = await PharmaTraceContract.compile({ cache: Cache.None });
const compileMs = ms(c0, performance.now());
const analysis = await PharmaTraceContract.analyzeMethods();
const rows = { A: analysis.verifyCommitment.rows, B: analysis.verifyCommitmentAndExpiry.rows, C: analysis.verifyFull.rows };

const deployer = Local.testAccounts[0];
const tree = new MerkleTree(MERKLE_TREE_HEIGHT);
const wallets = new Map();
allReporters([1, 2]).forEach((dea, i) => {
  const key = seededPrivateKey(rand);
  const pk = key.toPublicKey();
  Local.addAccount(pk, '1000000000000');
  const mId = UInt64.from(encodeToUInt64Safe(`DEA:${dea}`));
  tree.setLeaf(BigInt(i), Poseidon.hash([mId.value, pk.x, pk.isOdd.toField()]));
  wallets.set(dea, { index: BigInt(i), key, pk });
});

const zkKey = seededPrivateKey(rand);
const zkApp = new PharmaTraceContract(zkKey.toPublicKey());
const send = async (fp, keys, fn) => {
  const t = await Mina.transaction(fp, fn);
  await t.prove();
  await t.sign(keys).send();
};
await send(deployer, [deployer.key, zkKey], async () => {
  AccountUpdate.fundNewAccount(deployer);
  await zkApp.deploy({ verificationKey });
});
await send(deployer, [deployer.key], async () => zkApp.updateManufacturerRoot(tree.getRoot()));
const nullMap = new MerkleMap();
await send(deployer, [deployer.key], async () => zkApp.initNullifierRoot(nullMap.getRoot()));

// Schedule: 2 datasets x 3 circuits x N, shuffled; record draws per dataset
// are a seeded sample without replacement from the full extract.
const draws = {
  1: sampleIndices(loadFull(1).length, 3 * N + 3, rand),
  2: sampleIndices(loadFull(2).length, 3 * N + 3, rand),
};
const ptr = { 1: 0, 2: 0 };
let schedule = [];
for (const d of [1, 2]) for (const c of ['A', 'B', 'C']) for (let i = 0; i < N; i++) schedule.push({ d, c });
shuffleInPlace(schedule, rand);
schedule = [{ d: 1, c: 'A', warm: true }, { d: 2, c: 'B', warm: true }, { d: 1, c: 'C', warm: true }, ...schedule];

const trialFile = `${OUT}/trials_session${session}.jsonl`;
fs.mkdirSync(OUT, { recursive: true });
let done = 0;
if (segment > 1 && fs.existsSync(trialFile)) {
  const prev = fs.readFileSync(trialFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.order >= 0);
  prev.forEach((x, i) => { if (x.order !== i) throw new Error(`trials file not contiguous at ${i}`); });
  done = prev.length;
  console.log(`s${session} resuming segment ${segment} at order ${done}/${schedule.length}`);
} else {
  fs.writeFileSync(trialFile, '');
}

async function runTrial(order, d, c, warm, record, nonce) {
  const m = mapARCOSToPharmaTraceTransaction(record);
  const expiryMs = BigInt(Date.now()) + 730n * 86400n * 1000n;
  const drugId = UInt64.from(m.drugId), batchId = UInt64.from(m.batchId), mId = UInt64.from(m.manufacturerId);
  const expiryDate = UInt64.from(expiryMs), quantity = UInt64.from(m.quantity);
  const expirySlot = UInt32.from(deriveExpirySlot(expiryMs, Mina.getNetworkConstants()));
  const ctHash = hashToField(Buffer.from(`ct:${d}:${record._index}`));
  const cid = hashToField(Buffer.from(`cid:${d}:${record._index}`));
  const commitment = computeCommitment(drugId, batchId, mId, expiryDate, quantity, nonce, ctHash, cid);
  const w = wallets.get(record.reporterDeaNo);
  const sender = c === 'C' ? w.pk : deployer;
  const keys = c === 'C' ? [w.key] : [deployer.key];
  let nullifier;

  const startedAt = new Date().toISOString();
  rss.reset();
  const g0 = performance.now();
  const txn = await Mina.transaction(sender, async () => {
    if (c === 'A') await zkApp.verifyCommitment(commitment, drugId, batchId, mId, expiryDate, quantity, nonce, ctHash, cid);
    else if (c === 'B') await zkApp.verifyCommitmentAndExpiry(commitment, drugId, batchId, mId, expiryDate, quantity, nonce, ctHash, cid, expirySlot);
    else {
      nullifier = Poseidon.hash([commitment, nonce]);
      await zkApp.verifyFull(commitment, drugId, batchId, mId, expiryDate, quantity, nonce, ctHash, cid, expirySlot,
        new ManufacturerMerkleWitness(tree.getWitness(w.index)), nullMap.getWitness(nullifier));
    }
  });
  const g1 = performance.now();
  await txn.prove();
  const g2 = performance.now();
  await txn.sign(keys).send();
  const g3 = performance.now();
  if (c === 'C') nullMap.set(nullifier, Field(1));
  const trial = {
    session, seed, segment, order, warmup: !!warm, startedAt, circuit: c, dataset: d, recordIndex: record._index, nonceTag: nonce.toString().slice(-8),
    constructMs: ms(g0, g1), proveMs: ms(g1, g2), signSendMs: ms(g2, g3), peakRssMB: rss.peakMB(),
  };
  fs.appendFileSync(trialFile, JSON.stringify(trial) + '\n');
  console.log(`s${session} seg${segment} #${order} ${warm ? 'warm ' : 'timed'} ${c} D${d} prove=${trial.proveMs}ms`);
}

// Extra warm-ups for a resumed segment: fixed records, separate PRNG.
if (done > 0) {
  const wr = mulberry32(seed * 7919 + segment);
  const extra = [{ d: 1, c: 'A' }, { d: 2, c: 'B' }, { d: 1, c: 'C' }];
  for (let i = 0; i < extra.length; i++) {
    const { d, c } = extra[i];
    await runTrial(-(i + 1), d, c, true, loadFull(d)[draws[d][i]], Field(seededField(wr)));
  }
}

for (let k = 0; k < schedule.length; k++) {
  const { d, c, warm } = schedule[k];
  const record = loadFull(d)[draws[d][ptr[d]++]];
  const nonce = Field(seededField(rand)); // drawn even when skipped, to keep the stream aligned
  if (k < done) continue;
  await runTrial(k, d, c, warm, record, nonce);
}

writeJson(`${OUT}/session${session}.json`, { session, seed, nPerCell: N, rows, compileMs, segments: segment, resumedAtOrder: segment > 1 ? done : null, processMaxRssMB: maxRssMB(), environment: env });
rss.stop();
process.exit(0);
