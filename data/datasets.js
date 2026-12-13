// Dataset registry, full-extract loading, v2 record mapping and the
// per-NDC suspicious-order threshold table.

import { UInt64, Field, MerkleTree } from 'o1js';
import { loadArcosSample, encodeToUInt64Safe, deriveBatchId } from './arcosLoader.js';

export const DATASETS = {
  1: { id: 1, key: 'arcos1_oxycodone_vt', path: 'data/arcos_raw_sample.csv', label: 'ARCOS-1 (oxycodone, Addison County, VT, 2016)' },
  2: { id: 2, key: 'arcos2_hydrocodone_wv', path: 'data/arcos_sample2_hydrocodone_wv.csv', label: 'ARCOS-2 (hydrocodone, WV, 2016)' },
};

const cache = new Map();
export function loadFull(datasetId) {
  if (!cache.has(datasetId)) {
    const records = loadArcosSample(DATASETS[datasetId].path).map((r, i) => ({ ...r, _dataset: datasetId, _index: i }));
    cache.set(datasetId, records);
  }
  return cache.get(datasetId);
}

// Canonical event identifier: an ARCOS line item is identified by the
// reporter, its transaction identifier, the transaction date and the NDC
// (transaction identifiers are only unique per reporter, and one order may
// carry several NDC line items). No collisions occur in either extract.
export function canonicalEventKeyString(r) {
  return `EVT:${r.reporterDeaNo}:${r.transactionId}:${r.transactionDate}:${r.ndc}`;
}

// Which TraceRecord fields are observed in ARCOS and which are constructed.
export const FIELD_PROVENANCE = {
  drugId: 'observed (ARCOS NDC, hashed encoding)',
  reporterId: 'observed (ARCOS reporter DEA number, hashed encoding)',
  buyerId: 'observed (ARCOS buyer DEA number, hashed encoding)',
  eventId: 'observed (ARCOS reporter + transaction id + date + NDC, hashed encoding)',
  quantity: 'observed (ARCOS quantity)',
  batchId: 'derived (deterministic hash of ARCOS fields; ARCOS has no lot numbers)',
  expiryDate: 'synthetic (benchmark time + 730 days; ARCOS has no expiry dates)',
  nonce: 'random (hiding randomness)',
};

export function mapRecordV2Values(r) {
  return {
    drugId: encodeToUInt64Safe(`NDC:${r.ndc}`),
    batchId: deriveBatchId(r),
    reporterId: encodeToUInt64Safe(`DEA:${r.reporterDeaNo}`),
    buyerId: encodeToUInt64Safe(`DEA:${r.buyerDeaNo}`),
    eventId: encodeToUInt64Safe(canonicalEventKeyString(r)),
    quantity: BigInt(r.quantity != null && r.quantity !== '' ? Math.max(1, Math.floor(+r.quantity)) : 1),
  };
}

// Illustrative suspicious-order rule (21 CFR 1301.74(b) names "orders of
// unusual size"): per-NDC threshold = floor(mean + 3 * sample SD) of the
// quantities observed for that NDC in the extract. It is a transparent
// statistical outlier rule for benchmarking, not a DEA-endorsed formula.
export function buildThresholdTable(datasetIds = [1, 2]) {
  const byNdc = new Map();
  for (const id of datasetIds) {
    for (const r of loadFull(id)) {
      const q = mapRecordV2Values(r).quantity;
      if (!byNdc.has(r.ndc)) byNdc.set(r.ndc, []);
      byNdc.get(r.ndc).push(Number(q));
    }
  }
  const table = new Map();
  for (const [ndc, qs] of [...byNdc.entries()].sort()) {
    const n = qs.length;
    const m = qs.reduce((a, b) => a + b, 0) / n;
    const sd = n > 1 ? Math.sqrt(qs.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : 0;
    table.set(ndc, { threshold: BigInt(Math.floor(m + 3 * sd)), n, mean: m, sd });
  }
  return table;
}

export function buildThresholdTree(table, height) {
  const tree = new MerkleTree(height);
  const indexOf = new Map();
  let i = 0n;
  for (const [ndc, { threshold }] of table) {
    const drugId = UInt64.from(encodeToUInt64Safe(`NDC:${ndc}`));
    tree.setLeaf(i, thresholdLeafValue(drugId, UInt64.from(threshold)));
    indexOf.set(ndc, i);
    i++;
  }
  if (i > 2n ** BigInt(height - 1)) throw new Error('threshold tree too small');
  return { tree, indexOf };
}

// Lazy import avoids a cycle with the contract module.
import { thresholdLeaf } from '../contracts/PharmaTraceContractV2.js';
function thresholdLeafValue(drugId, threshold) {
  return thresholdLeaf(drugId, threshold);
}

export function allReporters(datasetIds = [1, 2]) {
  const seen = new Set();
  for (const id of datasetIds) for (const r of loadFull(id)) seen.add(r.reporterDeaNo);
  return [...seen].sort();
}
