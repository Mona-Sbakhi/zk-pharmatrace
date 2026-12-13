// Deployment fixture and transaction builder for PharmaTraceContractV2.

import {
  Mina, PrivateKey, AccountUpdate, Field, UInt64, UInt32, Scalar, Signature, MerkleTree, Cache,
} from 'o1js';
import {
  PharmaTraceContractV2, TraceRecord, AuthWitness, ThresholdWitness, EventRegistry,
  AUTH_TREE_HEIGHT, THRESHOLD_TREE_HEIGHT,
  commitmentV2, authLeafV2, eventKeyV2,
} from '../contracts/PharmaTraceContractV2.js';
import { encryptWithRandomness, ciphertextDigest } from './verifiable-encryption.js';
import { deriveExpirySlot, encodeToUInt64Safe } from '../data/arcosLoader.js';
import { allReporters, buildThresholdTable, buildThresholdTree, mapRecordV2Values } from '../data/datasets.js';

const FIELD_MOD = Field.ORDER;
export function seededField(rand) {
  // 4 x 52 bits of PRNG output reduced mod p (deterministic given the seed)
  let v = 0n;
  for (let i = 0; i < 4; i++) v = (v << 52n) | BigInt(Math.floor(rand() * 2 ** 52));
  return v % FIELD_MOD;
}
export function seededScalar(rand) {
  let v = 0n;
  for (let i = 0; i < 4; i++) v = (v << 52n) | BigInt(Math.floor(rand() * 2 ** 52));
  return Scalar.from(v % Scalar.ORDER);
}
export function seededPrivateKey(rand) {
  let v = 0n;
  for (let i = 0; i < 4; i++) v = (v << 52n) | BigInt(Math.floor(rand() * 2 ** 52));
  return PrivateKey.fromBigInt((v % (Scalar.ORDER - 1n)) + 1n);
}

export async function compileV2({ cold = true } = {}) {
  const t0 = performance.now();
  const { verificationKey } = await PharmaTraceContractV2.compile(cold ? { cache: Cache.None } : {});
  return { verificationKey, compileMs: performance.now() - t0 };
}

export async function deployV2({ Local, rand, verificationKey, datasetIds = [1, 2] }) {
  const operator = Local.testAccounts[0];
  const relayer = Local.testAccounts[1]; // fee payer for reportEvent; not a reporting entity
  const regulatorKey = seededPrivateKey(rand);
  const regulatorPk = regulatorKey.toPublicKey();
  Local.addAccount(regulatorPk, '10000000000');

  // Enroll every reporting entity of both extracts (25 <= 128 leaves).
  const authTree = new MerkleTree(AUTH_TREE_HEIGHT);
  const reporters = new Map();
  allReporters(datasetIds).forEach((dea, i) => {
    const key = seededPrivateKey(rand);
    const nk = Field(seededField(rand));
    const reporterId = UInt64.from(encodeToUInt64Safe(`DEA:${dea}`));
    authTree.setLeaf(BigInt(i), authLeafV2(reporterId, key.toPublicKey(), nk));
    reporters.set(dea, { index: BigInt(i), key, pk: key.toPublicKey(), nk, reporterId });
  });

  const thresholdTable = buildThresholdTable(datasetIds);
  const { tree: thresholdTree, indexOf: thresholdIndex } = buildThresholdTree(thresholdTable, THRESHOLD_TREE_HEIGHT);

  const registry = new EventRegistry();
  const zkKey = seededPrivateKey(rand);
  const zkApp = new PharmaTraceContractV2(zkKey.toPublicKey());

  const send = async (feePayer, keys, fn) => {
    const tx = await Mina.transaction(feePayer, fn);
    await tx.prove();
    await tx.sign(keys).send();
  };

  await send(operator, [operator.key, zkKey], async () => {
    AccountUpdate.fundNewAccount(operator);
    await zkApp.deploy({ verificationKey });
  });
  await send(operator, [operator.key], async () => {
    await zkApp.configure(regulatorPk, registry.root, registry.length);
  });
  await send(operator, [operator.key, regulatorKey], async () => {
    await zkApp.updateManufacturerRoot(authTree.getRoot(), regulatorPk);
  });
  await send(operator, [operator.key, regulatorKey], async () => {
    await zkApp.updateThresholdRoot(thresholdTree.getRoot(), regulatorPk);
  });

  return {
    Local, zkApp, zkKey, operator, relayer, regulatorKey, regulatorPk,
    authTree, reporters, thresholdTable, thresholdTree, thresholdIndex, registry,
  };
}

// Build all private inputs for one reportEvent call.
export function buildEventInputs(fx, record, rand, overrides = {}) {
  const v = mapRecordV2Values(record);
  const rep = overrides.reporter ?? fx.reporters.get(record.reporterDeaNo);
  if (!rep) throw new Error(`reporter ${record.reporterDeaNo} not enrolled`);
  const expiryDateMs = overrides.expiryDateMs ?? BigInt(Date.now()) + 730n * 86400n * 1000n;
  const rec = new TraceRecord({
    drugId: UInt64.from(v.drugId),
    batchId: UInt64.from(v.batchId),
    reporterId: overrides.reporterId ?? UInt64.from(v.reporterId),
    buyerId: UInt64.from(v.buyerId),
    eventId: UInt64.from(v.eventId),
    expiryDate: UInt64.from(expiryDateMs),
    quantity: overrides.quantity ?? UInt64.from(v.quantity),
    nonce: Field(seededField(rand)),
  });
  const expirySlot = overrides.expirySlot ?? UInt32.from(deriveExpirySlot(expiryDateMs, Mina.getNetworkConstants()));
  const nk = overrides.nk ?? rep.nk;
  const commitment = commitmentV2(rec);
  const eventKey = eventKeyV2(rec, nk);
  const sig = overrides.signature ?? Signature.create(overrides.signingKey ?? rep.key, [eventKey, commitment]);
  const authWitness = new AuthWitness(fx.authTree.getWitness(rep.index));
  const tIdx = fx.thresholdIndex.get(record.ndc);
  const threshold = overrides.threshold ?? UInt64.from(fx.thresholdTable.get(record.ndc).threshold);
  const thresholdWitness = new ThresholdWitness(fx.thresholdTree.getWitness(tIdx));
  const regulatorPk = overrides.regulatorPk ?? fx.regulatorPk;
  const r = seededScalar(rand);
  const ct = encryptWithRandomness(rec.toFields(), regulatorPk, r);
  const registrySnapshot = (overrides.registry ?? fx.registry).clone();
  return {
    rec, expirySlot, reporterPk: rep.pk, nk, sig, authWitness, registrySnapshot,
    threshold, thresholdWitness, regulatorPk, r,
    // off-chain artefacts
    commitment, eventKey, ciphertext: ct, ciphertextHash: ciphertextDigest(ct),
    expectedFlag: rec.quantity.toBigInt() > threshold.toBigInt(),
  };
}

export async function reportEventTx(fx, inp, feePayer = fx.relayer) {
  return Mina.transaction(feePayer, async () => {
    await fx.zkApp.reportEvent(
      inp.rec, inp.expirySlot,
      inp.reporterPk, inp.nk, inp.sig, inp.authWitness,
      inp.registrySnapshot,
      inp.threshold, inp.thresholdWitness,
      inp.regulatorPk, inp.r,
    );
  });
}

// Mirror an accepted registration in the off-chain registry.
export function commitToRegistry(fx, inp) {
  fx.registry.insert(inp.eventKey, inp.commitment);
}
