// Runs ONE benchmark configuration in a fresh Node process:
//   cold compile (Cache.None) -> deploy -> warm-up -> n timed proofs.
// Usage: node experiments/v2/config-runner.js '<json spec>'
//   spec = { name, components, params, n, warmups, seed, out, round }
// Writes <out>/<name>__r<round>.json and appends per-trial lines to <out>/trials.jsonl.

import fs from 'fs';
import {
  Mina, PrivateKey, AccountUpdate, Field, UInt64, UInt32, Signature, MerkleTree, MerkleMap, Cache, Poseidon,
} from 'o1js';
import { makeLadderContract, merkleWitnessClass, registryClass } from '../../contracts/LadderContracts.js';
import {
  TraceRecord, AuthWitness, ThresholdWitness, AUTH_TREE_HEIGHT, THRESHOLD_TREE_HEIGHT,
  commitmentV2, authLeafV2, eventKeyV2, regulatorKeyHash,
} from '../../contracts/PharmaTraceContractV2.js';
import { DOMAIN_SEPARATOR, deriveExpirySlot, encodeToUInt64Safe, hashToField, mapARCOSToPharmaTraceTransaction } from '../../data/arcosLoader.js';
import { loadFull, allReporters, mapRecordV2Values, buildThresholdTable, buildThresholdTree } from '../../data/datasets.js';
import { mulberry32, sampleIndices, captureEnvironment, RssSampler, maxRssMB, nominalDomainLog2, writeJson, ms } from '../../lib/bench.js';
import { seededField, seededScalar, seededPrivateKey } from '../../lib/v2-fixture.js';

const spec = JSON.parse(process.argv[2]);
const { name, components, params = {}, n = 20, warmups = 2, seed = 1, out, round = 1 } = spec;
const rand = mulberry32(seed);
const has = (c) => components.includes(c);

const rss = new RssSampler();
const env = captureEnvironment({ harness: 'config-runner', spec });

const Local = await Mina.LocalBlockchain({ proofsEnabled: true });
Mina.setActiveInstance(Local);
const { Contract } = makeLadderContract(name, components, params);

const rows = (await Contract.analyzeMethods()).run.rows;
rss.reset();
const c0 = performance.now();
const { verificationKey } = await Contract.compile({ cache: Cache.None });
const compileMs = ms(c0, performance.now());
const compilePeakMB = rss.peakMB();

// ---------- fixture ----------
const relayer = Local.testAccounts[0];
const authHeight = params.authHeight ?? AUTH_TREE_HEIGHT;
const registryHeight = params.registryHeight ?? 32;

const reporters = new Map();
const deas = allReporters([1, 2]);
const v1Tree = new MerkleTree(authHeight); // leaf = Poseidon(manufacturerId, pk) (original C)
const v2Tree = new MerkleTree(AUTH_TREE_HEIGHT); // leaf = authLeafV2
deas.forEach((dea, i) => {
  const key = seededPrivateKey(rand);
  const pk = key.toPublicKey();
  Local.addAccount(pk, '1000000000000');
  const nk = Field(seededField(rand));
  const mId = UInt64.from(encodeToUInt64Safe(`DEA:${dea}`));
  v1Tree.setLeaf(BigInt(i), Poseidon.hash([mId.value, pk.x, pk.isOdd.toField()]));
  v2Tree.setLeaf(BigInt(i), authLeafV2(mId, pk, nk));
  reporters.set(dea, { index: BigInt(i), key, pk, nk, mId });
});
const thresholdTable = buildThresholdTable([1, 2]);
const { tree: thrTree, indexOf: thrIndex } = buildThresholdTree(thresholdTable, THRESHOLD_TREE_HEIGHT);
const regulatorKey = seededPrivateKey(rand);
const regulatorPk = regulatorKey.toPublicKey();
const nullMap = new MerkleMap();
const RegistryCls = registryClass(registryHeight);
const registry = new RegistryCls();

// synthetic Merkle tree for the authorization-height sweep
let sweepTree = null;
if (has('merklePath')) {
  sweepTree = new MerkleTree(authHeight);
  const fill = Math.min(64, 2 ** (authHeight - 1)); // tree capacity is 2^(h-1); path length, not fill, sets the circuit
  for (let i = 0; i < fill; i++) sweepTree.setLeaf(BigInt(i), Poseidon.hash([Poseidon.hash([Field(i + 1)])]));
}

const authRoot = has('authSender') ? v1Tree.getRoot() : has('merklePath') ? sweepTree.getRoot() : v2Tree.getRoot();

const zkKey = seededPrivateKey(rand);
const zkApp = new Contract(zkKey.toPublicKey());
let tx = await Mina.transaction(relayer, async () => {
  AccountUpdate.fundNewAccount(relayer);
  await zkApp.deploy({ verificationKey });
});
await tx.prove();
await tx.sign([relayer.key, zkKey]).send();
tx = await Mina.transaction(relayer, async () => {
  await zkApp.setState(authRoot, nullMap.getRoot(), registry.root, registry.length, thrTree.getRoot(), regulatorKeyHash(regulatorPk));
});
await tx.prove();
await tx.sign([relayer.key]).send();

// Records: seeded sample from the FULL extracts, alternating datasets.
const pool = [
  ...sampleIndices(loadFull(1).length, n + warmups, rand).map((i) => loadFull(1)[i]),
  ...sampleIndices(loadFull(2).length, n + warmups, rand).map((i) => loadFull(2)[i]),
];
const records = [];
for (let i = 0; i < n + warmups; i++) records.push(i % 2 === 0 ? pool[i] : pool[n + warmups + i]);

// Build run() arguments component by component.
function buildArgs(record, trialIdx) {
  const args = [];
  const st = { sender: relayer, signKeys: [relayer.key] };
  const rep = reporters.get(record.reporterDeaNo);
  const expiryMs = BigInt(Date.now()) + 730n * 86400n * 1000n;
  const expirySlot = UInt32.from(deriveExpirySlot(expiryMs, Mina.getNetworkConstants()));
  let v1 = null;
  let rec = null;
  let eventKey = null;
  for (const c of components) {
    if (c === 'commit9') {
      const m = mapARCOSToPharmaTraceTransaction(record);
      const nonce = Field(seededField(rand));
      const ctHash = hashToField(Buffer.from(`ct:${record._dataset}:${record._index}`));
      const cid = hashToField(Buffer.from(`cid:${record._dataset}:${record._index}`));
      const f = [UInt64.from(m.drugId), UInt64.from(m.batchId), UInt64.from(m.manufacturerId), UInt64.from(expiryMs), UInt64.from(m.quantity)];
      const commitment = Poseidon.hash([...f.map((x) => x.value), nonce, ctHash, cid, DOMAIN_SEPARATOR]);
      v1 = { commitment, nonce, mIdx: rep.index };
      args.push(commitment, ...f, nonce, ctHash, cid);
    } else if (c === 'expiry') {
      args.push(expirySlot);
    } else if (c === 'authSender') {
      const W = merkleWitnessClass(authHeight);
      args.push(new W(v1Tree.getWitness(rep.index)));
      st.sender = rep.pk;
      st.signKeys = [rep.key];
    } else if (c === 'nullMerkleMap') {
      const nullifier = Poseidon.hash([v1.commitment, v1.nonce]);
      args.push(nullMap.getWitness(nullifier));
      st.after = () => nullMap.set(nullifier, Field(1));
    } else if (c === 'commitV2') {
      const v = mapRecordV2Values(record);
      rec = new TraceRecord({
        drugId: UInt64.from(v.drugId), batchId: UInt64.from(v.batchId), reporterId: UInt64.from(v.reporterId),
        buyerId: UInt64.from(v.buyerId), eventId: UInt64.from(v.eventId), expiryDate: UInt64.from(expiryMs),
        quantity: UInt64.from(v.quantity), nonce: Field(seededField(rand)),
      });
      args.push(rec);
    } else if (c === 'authSig') {
      const commitment = commitmentV2(rec);
      eventKey = eventKeyV2(rec, rep.nk);
      args.push(rep.pk, rep.nk, Signature.create(rep.key, [eventKey, commitment]), new AuthWitness(v2Tree.getWitness(rep.index)));
    } else if (c === 'registry') {
      args.push(registry.clone());
      const commitment = commitmentV2(rec);
      st.after = () => registry.insert(eventKey, commitment);
    } else if (c === 'threshold') {
      args.push(UInt64.from(thresholdTable.get(record.ndc).threshold), new ThresholdWitness(thrTree.getWitness(thrIndex.get(record.ndc))));
    } else if (c === 'encrypt') {
      args.push(regulatorPk, seededScalar(rand));
    } else if (c === 'merklePath') {
      const i = trialIdx % 64;
      const W = merkleWitnessClass(authHeight);
      args.push(Poseidon.hash([Field(i + 1)]), new W(sweepTree.getWitness(BigInt(i))));
    } else if (c === 'registryOnly') {
      const key = Field(seededField(rand));
      args.push(key, Field(1), registry.clone());
      st.after = () => registry.insert(key, Field(1));
    } else if (c === 'poseidonChain') {
      args.push(Field(seededField(rand)));
    }
  }
  return { args, ...st };
}

const trials = [];
const trialFile = `${out}/trials.jsonl`;
fs.mkdirSync(out, { recursive: true });
for (let t = 0; t < n + warmups; t++) {
  const record = records[t];
  const b = buildArgs(record, t);
  const startedAt = new Date().toISOString();
  rss.reset();
  const g0 = performance.now();
  const txn = await Mina.transaction(b.sender, async () => {
    await zkApp.run(...b.args);
  });
  const g1 = performance.now();
  await txn.prove();
  const g2 = performance.now();
  await txn.sign(b.signKeys).send();
  const g3 = performance.now();
  b.after?.();
  const trial = {
    config: name, round, attempt: Number(process.env.WATCHDOG_ATTEMPT ?? 1), trial: t, warmup: t < warmups, startedAt,
    dataset: record._dataset, recordIndex: record._index,
    constructMs: ms(g0, g1), proveMs: ms(g1, g2), signSendMs: ms(g2, g3), peakRssMB: rss.peakMB(),
  };
  fs.appendFileSync(trialFile, JSON.stringify(trial) + '\n');
  trials.push(trial);
  console.log(`${name} r${round} ${t < warmups ? 'warm' : 'timed'} ${t} prove=${trial.proveMs}ms`);
}

writeJson(`${out}/${name}__r${round}.json`, {
  name, components, params, round, seed, rows, nominalDomainLog2: nominalDomainLog2(rows),
  compileMs, compilePeakMB, processMaxRssMB: maxRssMB(),
  proveMs: trials.filter((t) => !t.warmup).map((t) => t.proveMs),
  environment: env,
});
rss.stop();
process.exit(0);
