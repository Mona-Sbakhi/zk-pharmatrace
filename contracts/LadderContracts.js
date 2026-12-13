// Single-method benchmark contracts for the cost decomposition and the
// parametric sweeps. Each configuration is its own SmartContract with the same
// state layout and exactly two methods (setState, run), so that compile time,
// peak memory and proving latency are measured per circuit, and the shared
// wrap/scaffolding is identical across configurations.

import {
  SmartContract, State, Field, UInt64, UInt32, Poseidon, PublicKey, Signature, Scalar,
  MerkleWitness, MerkleMapWitness, Experimental, declareState, declareMethods, Mina,
} from 'o1js';

import { DOMAIN_SEPARATOR, assertExpirySlotConsistentWithDate } from '../data/arcosLoader.js';
import {
  TraceRecord, AuthWitness, ThresholdWitness, EventRegistry,
  commitmentV2, authLeafV2, eventKeyV2, thresholdLeaf, regulatorKeyHash,
} from './PharmaTraceContractV2.js';
import { encryptWithRandomness, ciphertextDigest } from '../lib/verifiable-encryption.js';

const witnessCache = new Map();
export function merkleWitnessClass(h) {
  if (!witnessCache.has(h)) witnessCache.set(h, class extends MerkleWitness(h) {});
  return witnessCache.get(h);
}
const immCache = new Map();
export function registryClass(h) {
  if (h === 32) return EventRegistry;
  if (!immCache.has(h)) immCache.set(h, class extends Experimental.IndexedMerkleMap(h) {});
  return immCache.get(h);
}

function netConsts() {
  const { genesisTimestamp, slotTime } = Mina.getNetworkConstants();
  return { genesisTimestamp, slotTime };
}

// Component library. Each component consumes its arguments in order and may
// read/write the shared context (commitment, record, eventKey, ...).
export const COMPONENTS = {
  // ---- original (v1) path ----
  commit9: () => ({
    args: [Field, UInt64, UInt64, UInt64, UInt64, UInt64, Field, Field, Field],
    body(self, a, ctx) {
      const [commitment, drugId, batchId, manufacturerId, expiryDate, quantity, nonce, ctHash, cid] = a;
      Poseidon.hash([drugId.value, batchId.value, manufacturerId.value, expiryDate.value, quantity.value, nonce, ctHash, cid, DOMAIN_SEPARATOR])
        .assertEquals(commitment);
      Object.assign(ctx, { commitment, nonce, expiryDate, manufacturerId });
    },
  }),
  expiry: () => ({
    args: [UInt32],
    body(self, [expirySlot], ctx) {
      const s = self.network.globalSlotSinceGenesis.getAndRequireEquals();
      expirySlot.assertGreaterThan(s);
      const { genesisTimestamp, slotTime } = netConsts();
      assertExpirySlotConsistentWithDate(ctx.expiryDate, expirySlot, genesisTimestamp, slotTime);
    },
  }),
  authSender: ({ authHeight = 8 } = {}) => ({
    args: [merkleWitnessClass(authHeight)],
    body(self, [w], ctx) {
      const pk = self.sender.getAndRequireSignatureV2();
      const root = self.authRoot.getAndRequireEquals();
      w.calculateRoot(Poseidon.hash([ctx.manufacturerId.value, pk.x, pk.isOdd.toField()])).assertEquals(root);
    },
  }),
  nullMerkleMap: () => ({
    args: [MerkleMapWitness],
    body(self, [w], ctx) {
      const nullifier = Poseidon.hash([ctx.commitment, ctx.nonce]);
      const cur = self.nullRoot.getAndRequireEquals();
      const [before, key] = w.computeRootAndKeyV2(Field(0));
      before.assertEquals(cur);
      key.assertEquals(nullifier);
      const [after] = w.computeRootAndKeyV2(Field(1));
      self.nullRoot.set(after);
    },
  }),

  // ---- revised (v2) path ----
  commitV2: () => ({
    args: [TraceRecord],
    body(self, [rec], ctx) {
      Object.assign(ctx, { rec, commitment: commitmentV2(rec), expiryDate: rec.expiryDate });
    },
  }),
  authSig: () => ({
    args: [PublicKey, Field, Signature, AuthWitness],
    body(self, [pk, nk, sig, w], ctx) {
      const root = self.authRoot.getAndRequireEquals();
      w.calculateRoot(authLeafV2(ctx.rec.reporterId, pk, nk)).assertEquals(root);
      ctx.eventKey = eventKeyV2(ctx.rec, nk);
      sig.verify(pk, [ctx.eventKey, ctx.commitment]).assertTrue();
    },
  }),
  registry: ({ registryHeight = 32 } = {}) => ({
    args: [registryClass(registryHeight)],
    body(self, [map], ctx) {
      const reg = map.clone();
      reg.root.assertEquals(self.regRoot.getAndRequireEquals());
      reg.length.assertEquals(self.regLen.getAndRequireEquals());
      reg.insert(ctx.eventKey, ctx.commitment);
      self.regRoot.set(reg.root);
      self.regLen.set(reg.length);
    },
  }),
  threshold: () => ({
    args: [UInt64, ThresholdWitness],
    body(self, [t, w], ctx) {
      w.calculateRoot(thresholdLeaf(ctx.rec.drugId, t)).assertEquals(self.thrRoot.getAndRequireEquals());
      ctx.flagged = ctx.rec.quantity.greaterThan(t);
      self.lastFlag.set(ctx.flagged.toField());
    },
  }),
  encrypt: () => ({
    args: [PublicKey, Scalar],
    body(self, [pk, r], ctx) {
      self.regKeyHash.getAndRequireEquals().assertEquals(regulatorKeyHash(pk));
      ctx.ciphertextHash = ciphertextDigest(encryptWithRandomness(ctx.rec.toFields(), pk, r));
      self.lastCt.set(ctx.ciphertextHash);
    },
  }),

  // ---- synthetic sweep components ----
  merklePath: ({ authHeight }) => ({
    args: [Field, merkleWitnessClass(authHeight)],
    body(self, [leaf, w]) {
      w.calculateRoot(Poseidon.hash([leaf])).assertEquals(self.authRoot.getAndRequireEquals());
    },
  }),
  registryOnly: ({ registryHeight }) => ({
    args: [Field, Field, registryClass(registryHeight)],
    body(self, [key, value, map]) {
      const reg = map.clone();
      reg.root.assertEquals(self.regRoot.getAndRequireEquals());
      reg.length.assertEquals(self.regLen.getAndRequireEquals());
      reg.insert(key, value);
      self.regRoot.set(reg.root);
      self.regLen.set(reg.length);
    },
  }),
  poseidonChain: ({ hashes }) => ({
    args: [Field],
    body(self, [x]) {
      let h = self.lastCt.getAndRequireEquals();
      for (let i = 0; i < hashes; i++) h = Poseidon.hash([h, x]);
      self.lastCt.set(h);
    },
  }),
};

// Named configurations used in the paper.
export const LADDER = {
  T: { components: [], label: 'Trivial (state read + write)' },
  A: { components: ['commit9'], label: 'A: commitment' },
  B: { components: ['commit9', 'expiry'], label: 'B: + expiry' },
  C_auth: { components: ['commit9', 'expiry', 'authSender'], label: 'B + wallet-bound authorization' },
  C_null: { components: ['commit9', 'expiry', 'nullMerkleMap'], label: 'B + MerkleMap nullifier' },
  C: { components: ['commit9', 'expiry', 'authSender', 'nullMerkleMap'], label: 'C: + authorization + MerkleMap nullifier' },
  D_B: { components: ['commitV2', 'expiry'], label: "B': v2 commitment + expiry" },
  D_auth: { components: ['commitV2', 'expiry', 'authSig'], label: "B' + private signature authorization" },
  D_reg: { components: ['commitV2', 'expiry', 'authSig', 'registry'], label: '+ event registry (IndexedMerkleMap h=32)' },
  D_thr: { components: ['commitV2', 'expiry', 'authSig', 'registry', 'threshold'], label: '+ suspicious-order flag' },
  D: { components: ['commitV2', 'expiry', 'authSig', 'registry', 'threshold', 'encrypt'], label: 'D: + verifiable encryption' },
};

const contractCache = new Map();
export function makeLadderContract(name, components, params = {}) {
  const key = name + JSON.stringify(params);
  if (contractCache.has(key)) return contractCache.get(key);
  const comps = components.map((c) => ({ name: c, ...COMPONENTS[c](params) }));
  const argTypes = comps.flatMap((c) => c.args);

  class Ladder extends SmartContract {
    constructor(address, tokenId) {
      super(address, tokenId);
      this.authRoot = State();
      this.nullRoot = State();
      this.regRoot = State();
      this.regLen = State();
      this.thrRoot = State();
      this.regKeyHash = State();
      this.lastFlag = State();
      this.counter = State();
    }
    // Benchmark-only setup (no access control; never deployed outside the harness).
    async setState(authRoot, nullRoot, regRoot, regLen, thrRoot, regKey) {
      this.authRoot.set(authRoot);
      this.nullRoot.set(nullRoot);
      this.regRoot.set(regRoot);
      this.regLen.set(regLen);
      this.thrRoot.set(thrRoot);
      this.regKeyHash.set(regKey);
    }
    async run(...args) {
      const ctx = {};
      let i = 0;
      for (const c of comps) {
        const a = args.slice(i, i + c.args.length);
        i += c.args.length;
        c.body(this, a, ctx);
      }
      const n = this.counter.getAndRequireEquals();
      this.counter.set(n.add(1));
    }
  }
  // lastCt reuses the lastFlag slot when both are not needed? Keep explicit:
  Object.defineProperty(Ladder.prototype, 'lastCt', { get() { return this.lastFlag; } });
  Object.defineProperty(Ladder, 'name', { value: `Ladder_${name}` });

  declareState(Ladder, {
    authRoot: Field, nullRoot: Field, regRoot: Field, regLen: Field,
    thrRoot: Field, regKeyHash: Field, lastFlag: Field, counter: Field,
  });
  declareMethods(Ladder, { setState: [Field, Field, Field, Field, Field, Field], run: argTypes });
  const out = { Contract: Ladder, components: comps.map((c) => c.name), params };
  contractCache.set(key, out);
  return out;
}
