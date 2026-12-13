// Re-run of the original A/B/C ablation (PharmaTraceContract, unchanged)
// under the revised protocol:
//   * both datasets in ONE session, dataset x circuit cells interleaved by a
//     seeded Fisher-Yates shuffle (removes the dataset/session confound);
//   * records sampled without replacement from the FULL extracts (seeded);
//   * all 25 reporting entities of both extracts enrolled (funded wallets);
//   * cold compile (Cache.None), 3 untimed warm-up proofs;
//   * one JSON line per trial with its execution order and wall-clock start.
// Usage: node experiments/v2/abc-interleaved.js <seed> <session> <outDir> [nPerCell]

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
fs.writeFileSync(trialFile, '');

for (let k = 0; k < schedule.length; k++) {
  const { d, c, warm } = schedule[k];
  const record = loadFull(d)[draws[d][ptr[d]++]];
  const m = mapARCOSToPharmaTraceTransaction(record);
  const expiryMs = BigInt(Date.now()) + 730n * 86400n * 1000n;
  const drugId = UInt64.from(m.drugId), batchId = UInt64.from(m.batchId), mId = UInt64.from(m.manufacturerId);
  const expiryDate = UInt64.from(expiryMs), quantity = UInt64.from(m.quantity);
  const expirySlot = UInt32.from(deriveExpirySlot(expiryMs, Mina.getNetworkConstants()));
  const nonce = Field(seededField(rand));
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
    session, seed, order: k, warmup: !!warm, startedAt, circuit: c, dataset: d, recordIndex: record._index,
    constructMs: ms(g0, g1), proveMs: ms(g1, g2), signSendMs: ms(g2, g3), peakRssMB: rss.peakMB(),
  };
  fs.appendFileSync(trialFile, JSON.stringify(trial) + '\n');
  console.log(`s${session} #${k} ${warm ? 'warm ' : 'timed'} ${c} D${d} prove=${trial.proveMs}ms`);
}

writeJson(`${OUT}/session${session}.json`, { session, seed, nPerCell: N, rows, compileMs, processMaxRssMB: maxRssMB(), environment: env });
rss.stop();
process.exit(0);
