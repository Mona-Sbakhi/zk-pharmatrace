// ZK-PharmaTrace v2: event-registry contract used by the revised manuscript.
//
// Compared with PharmaTraceContract (Circuits A/B/C), reportEvent():
//   * binds the counterparty (buyerId) and a canonical event identifier into
//     the commitment;
//   * derives the replay nullifier from the event identity and a registered
//     per-entity nullifier key, so the same physical event cannot be
//     registered twice even with a fresh nonce;
//   * stores events in an IndexedMerkleMap (height 32) instead of a 256-level
//     MerkleMap, and records the commitment as the value so later events can
//     reference it;
//   * authorizes the reporting entity by an in-circuit signature under a
//     private, enrolled key, so the fee payer need not be the reporter;
//   * evaluates a public suspicious-order predicate (quantity > per-NDC
//     threshold) and discloses only the resulting flag;
//   * proves that the emitted ciphertext encrypts the committed fields under
//     the regulator's public key (verifiable encryption);
//   * requires both the registry operator and the regulator to sign root
//     updates, and logs every update as an event.

import {
  SmartContract,
  State,
  Field,
  Bool,
  Struct,
  declareState,
  declareMethods,
  UInt64,
  UInt32,
  Poseidon,
  PublicKey,
  Signature,
  Scalar,
  MerkleWitness,
  AccountUpdate,
  Experimental,
  Mina,
} from 'o1js';

import { assertExpirySlotConsistentWithDate } from '../data/arcosLoader.js';
import { encryptWithRandomness, ciphertextDigest } from '../lib/verifiable-encryption.js';

const tag = (s) => Poseidon.hash([Field(BigInt('0x' + Buffer.from(s).toString('hex')))]);
export const COMMIT_DOMAIN_V2 = tag('ZK-PharmaTrace-v2/commit');
export const EVENT_DOMAIN_V2 = tag('ZK-PharmaTrace-v2/event');
export const NK_DOMAIN_V2 = tag('ZK-PharmaTrace-v2/nk');

export const AUTH_TREE_HEIGHT = 8; // 128 enrolled entities in the benchmark configuration
export const THRESHOLD_TREE_HEIGHT = 9; // 256 NDC thresholds (247 NDCs across both extracts)
export const REGISTRY_HEIGHT = 32; // 2^31 events

export class AuthWitness extends MerkleWitness(AUTH_TREE_HEIGHT) {}
export class ThresholdWitness extends MerkleWitness(THRESHOLD_TREE_HEIGHT) {}
export class EventRegistry extends Experimental.IndexedMerkleMap(REGISTRY_HEIGHT) {}

export class TraceRecord extends Struct({
  drugId: UInt64, // NDC encoding (ARCOS, observed)
  batchId: UInt64, // derived (ARCOS has no lot numbers)
  reporterId: UInt64, // reporter DEA encoding (ARCOS, observed)
  buyerId: UInt64, // buyer DEA encoding (ARCOS, observed)
  eventId: UInt64, // canonical event identifier (ARCOS transaction key, observed)
  expiryDate: UInt64, // synthetic in the benchmark (ARCOS has no expiry)
  quantity: UInt64, // ARCOS, observed
  nonce: Field, // hiding randomness
}) {
  toFields() {
    return [
      this.drugId.value, this.batchId.value, this.reporterId.value, this.buyerId.value,
      this.eventId.value, this.expiryDate.value, this.quantity.value, this.nonce,
    ];
  }
}

export class EventReported extends Struct({
  eventKey: Field,
  commitment: Field,
  ciphertextHash: Field,
  flagged: Bool,
}) {}

export class RootUpdated extends Struct({ kind: Field, oldRoot: Field, newRoot: Field }) {}

// Shared helpers (also used off-chain by the harnesses).
export function commitmentV2(rec) {
  return Poseidon.hash([...rec.toFields(), COMMIT_DOMAIN_V2]);
}
export function nullifierKeyCommitment(nk) {
  return Poseidon.hash([NK_DOMAIN_V2, nk]);
}
export function authLeafV2(reporterId, pk, nk) {
  return Poseidon.hash([reporterId.value, pk.x, pk.isOdd.toField(), nullifierKeyCommitment(nk)]);
}
export function eventKeyV2(rec, nk) {
  return Poseidon.hash([EVENT_DOMAIN_V2, nk, rec.drugId.value, rec.batchId.value, rec.reporterId.value, rec.buyerId.value, rec.eventId.value]);
}
export function thresholdLeaf(drugId, threshold) {
  return Poseidon.hash([drugId.value, threshold.value]);
}
export function regulatorKeyHash(pk) {
  return Poseidon.hash(pk.toFields());
}

function networkConstants() {
  const { genesisTimestamp, slotTime } = Mina.getNetworkConstants();
  return { genesisTimestamp, slotTime };
}

export const ROOT_KIND = { MANUFACTURER: Field(1), THRESHOLD: Field(2) };

export class PharmaTraceContractV2 extends SmartContract {
  constructor(address, tokenId) {
    super(address, tokenId);
    this.owner = State();
    this.regulatorKeyHash = State();
    this.manufacturerRoot = State();
    this.thresholdRoot = State();
    this.registryRoot = State();
    this.registryLength = State();
    this.events = { reported: EventReported, rootUpdated: RootUpdated };
  }

  init() {
    super.init();
    this.owner.set(this.sender.getAndRequireSignatureV2());
    this.regulatorKeyHash.set(Field(0));
    this.manufacturerRoot.set(Field(0));
    this.thresholdRoot.set(Field(0));
    this.registryRoot.set(Field(0));
    this.registryLength.set(Field(0));
  }

  // One-time setup by the operator: regulator key and empty registry.
  async configure(regulatorPk, registryRoot, registryLength) {
    const owner = this.owner.getAndRequireEquals();
    AccountUpdate.createSigned(owner);
    this.regulatorKeyHash.getAndRequireEquals().assertEquals(Field(0));
    this.regulatorKeyHash.set(regulatorKeyHash(regulatorPk));
    this.registryRoot.set(registryRoot);
    this.registryLength.set(registryLength);
  }

  // Dual control: operator and regulator must both sign.
  requireOperatorAndRegulator(regulatorPk) {
    const owner = this.owner.getAndRequireEquals();
    this.regulatorKeyHash.getAndRequireEquals().assertEquals(regulatorKeyHash(regulatorPk));
    AccountUpdate.createSigned(owner);
    AccountUpdate.createSigned(regulatorPk);
  }

  async updateManufacturerRoot(newRoot, regulatorPk) {
    this.requireOperatorAndRegulator(regulatorPk);
    const old = this.manufacturerRoot.getAndRequireEquals();
    this.manufacturerRoot.set(newRoot);
    this.emitEvent('rootUpdated', new RootUpdated({ kind: ROOT_KIND.MANUFACTURER, oldRoot: old, newRoot }));
  }

  async updateThresholdRoot(newRoot, regulatorPk) {
    this.requireOperatorAndRegulator(regulatorPk);
    const old = this.thresholdRoot.getAndRequireEquals();
    this.thresholdRoot.set(newRoot);
    this.emitEvent('rootUpdated', new RootUpdated({ kind: ROOT_KIND.THRESHOLD, oldRoot: old, newRoot }));
  }

  // Circuit D: full event registration.
  async reportEvent(
    rec, expirySlot,
    reporterPk, nk, reporterSig, authWitness,
    registry,
    threshold, thresholdWitness,
    regulatorPk, encRandomness,
  ) {
    // (1) hiding commitment to the record
    const commitment = commitmentV2(rec);

    // (2) expiry consistency and freshness
    const currentSlot = this.network.globalSlotSinceGenesis.getAndRequireEquals();
    expirySlot.assertGreaterThan(currentSlot);
    const { genesisTimestamp, slotTime } = networkConstants();
    assertExpirySlotConsistentWithDate(rec.expiryDate, expirySlot, genesisTimestamp, slotTime);

    // (3) private reporter authorization: enrolled (reporterId, pk, nk) and a
    //     signature over the event under pk; pk never leaves the proof.
    const authRoot = this.manufacturerRoot.getAndRequireEquals();
    authWitness.calculateRoot(authLeafV2(rec.reporterId, reporterPk, nk)).assertEquals(authRoot);
    const eventKey = eventKeyV2(rec, nk);
    reporterSig.verify(reporterPk, [eventKey, commitment]).assertTrue();

    // (4) event registry: insert fails if eventKey is already registered
    //     (clone first: o1js re-runs methods with shallow-copied arguments,
    //     and insert() mutates the map's prover-side data in place)
    const reg = registry.clone();
    reg.root.assertEquals(this.registryRoot.getAndRequireEquals());
    reg.length.assertEquals(this.registryLength.getAndRequireEquals());
    reg.insert(eventKey, commitment);
    this.registryRoot.set(reg.root);
    this.registryLength.set(reg.length);

    // (5) suspicious-order predicate against the regulator-published table
    const thresholdRoot = this.thresholdRoot.getAndRequireEquals();
    thresholdWitness.calculateRoot(thresholdLeaf(rec.drugId, threshold)).assertEquals(thresholdRoot);
    const flagged = rec.quantity.greaterThan(threshold);

    // (6) verifiable encryption of the committed record to the regulator
    this.regulatorKeyHash.getAndRequireEquals().assertEquals(regulatorKeyHash(regulatorPk));
    const ct = encryptWithRandomness(rec.toFields(), regulatorPk, encRandomness);
    const ciphertextHash = ciphertextDigest(ct);

    this.emitEvent('reported', new EventReported({ eventKey, commitment, ciphertextHash, flagged }));
  }
}

declareState(PharmaTraceContractV2, {
  owner: PublicKey,
  regulatorKeyHash: Field,
  manufacturerRoot: Field,
  thresholdRoot: Field,
  registryRoot: Field,
  registryLength: Field,
});

declareMethods(PharmaTraceContractV2, {
  configure: [PublicKey, Field, Field],
  updateManufacturerRoot: [Field, PublicKey],
  updateThresholdRoot: [Field, PublicKey],
  reportEvent: [
    TraceRecord, UInt32,
    PublicKey, Field, Signature, AuthWitness,
    EventRegistry,
    UInt64, ThresholdWitness,
    PublicKey, Scalar,
  ],
});
