// Registers EVERY record of both ARCOS extracts through reportEvent() on a
// fresh Mina.LocalBlockchain with proofsEnabled:false. Every constraint of
// Circuit D is still evaluated on the concrete witness (an unsatisfied
// assertion throws), so this checks that all 8,167 records are valid inputs,
// that their canonical event keys are unique, and how many orders the
// illustrative threshold rule flags. No proofs are generated (latency is
// witness-independent and is characterised by the timed experiments).
// Usage: node experiments/v2/full-dataset.js <seed> <outDir> [limit]

import fs from 'fs';
import { Mina } from 'o1js';
import { mulberry32, captureEnvironment, writeJson } from '../../lib/bench.js';
import { deployV2, buildEventInputs, reportEventTx, commitToRegistry } from '../../lib/v2-fixture.js';
import { loadFull } from '../../data/datasets.js';

const [seedArg, outArg, limitArg] = process.argv.slice(2);
const seed = Number(seedArg ?? 99);
const OUT = outArg ?? 'results/v2/full-dataset';
const limit = limitArg ? Number(limitArg) : Infinity;
const rand = mulberry32(seed);
const env = captureEnvironment({ harness: 'full-dataset', seed });

const Local = await Mina.LocalBlockchain({ proofsEnabled: false });
Mina.setActiveInstance(Local);
const fx = await deployV2({ Local, rand, verificationKey: undefined });

fs.mkdirSync(OUT, { recursive: true });
const per = {};
const failures = [];
const t0 = performance.now();
for (const d of [1, 2]) {
  per[d] = { records: 0, registered: 0, flagged: 0, rejected: 0, txMs: [] };
  const recs = loadFull(d).slice(0, limit);
  for (const r of recs) {
    per[d].records++;
    const inp = buildEventInputs(fx, r, rand);
    const s = performance.now();
    try {
      const tx = await reportEventTx(fx, inp);
      await tx.prove(); // no-op proof with proofsEnabled:false
      await tx.sign([fx.relayer.key]).send();
      commitToRegistry(fx, inp);
      per[d].registered++;
      if (inp.expectedFlag) per[d].flagged++;
    } catch (e) {
      per[d].rejected++;
      failures.push({ dataset: d, index: r._index, message: String(e.message).split('\n')[0].slice(0, 200) });
    }
    per[d].txMs.push(performance.now() - s);
    if (per[d].records % 500 === 0) console.log(`D${d}: ${per[d].records} processed, ${per[d].flagged} flagged`);
  }
}
const totalS = (performance.now() - t0) / 1000;
const ev = await fx.zkApp.fetchEvents();
const flaggedOnChain = ev.filter((e) => e.type === 'reported' && e.event.data.flagged.toBoolean()).length;
const summary = {
  seed,
  proofsEnabled: false,
  datasets: Object.fromEntries(Object.entries(per).map(([d, p]) => [d, {
    records: p.records, registered: p.registered, rejected: p.rejected, flagged: p.flagged,
    meanTxMs: +(p.txMs.reduce((a, b) => a + b, 0) / p.txMs.length).toFixed(1),
  }])),
  registryLengthAfter: fx.registry.length.toString(),
  reportedEventsOnChain: ev.filter((e) => e.type === 'reported').length,
  flaggedEventsOnChain: flaggedOnChain,
  failures,
  totalSeconds: +totalS.toFixed(1),
  environment: env,
};
writeJson(`${OUT}/full_dataset_summary.json`, summary);
console.log(JSON.stringify({ ...summary, environment: undefined }, null, 1));
process.exit(0);
