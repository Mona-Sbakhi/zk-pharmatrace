import { Mina } from 'o1js';
import { mulberry32 } from '../lib/bench.js';
import { compileV2, deployV2, buildEventInputs, reportEventTx, commitToRegistry } from '../lib/v2-fixture.js';
import { loadFull } from '../data/datasets.js';
const rand = mulberry32(7);
const Local = await Mina.LocalBlockchain({ proofsEnabled: true }); Mina.setActiveInstance(Local);
const { verificationKey, compileMs } = await compileV2({ cold: true }); console.log('compile ms', compileMs.toFixed(0));
const fx = await deployV2({ Local, rand, verificationKey });
for (const r of loadFull(1).slice(0, 3)) {
  const inp = buildEventInputs(fx, r, rand);
  const tx = await reportEventTx(fx, inp); const t=performance.now(); await tx.prove(); console.log('prove ms', (performance.now()-t).toFixed(0));
  await tx.sign([fx.relayer.key]).send(); commitToRegistry(fx, inp);
}
console.log('rss', (process.memoryUsage().rss/2**20).toFixed(0), 'maxrss', (process.resourceUsage().maxRSS/1024).toFixed(0));
