// Runs one round of the decomposition ladder and the three parametric sweeps.
// Each configuration runs in a fresh child process (cold compile, clean peak
// memory); the configuration order is a seeded shuffle that differs per round.
// Usage: node experiments/v2/ladder-driver.js <round> <seed> <outDir>

import { spawnSync } from 'child_process';
import { LADDER } from '../../contracts/LadderContracts.js';
import { mulberry32, shuffleInPlace } from '../../lib/bench.js';

const [roundArg, seedArg, outArg] = process.argv.slice(2);
const round = Number(roundArg ?? 1);
const seed = Number(seedArg ?? 2026);
const OUT = outArg ?? 'results/v2/ladder';

// Poseidon-chain lengths: pairs straddling each power-of-two row boundary
// (rows ~= 327 + 12k), from 2^9 to 2^16.
export const POSEIDON_K = [1, 15, 16, 55, 59, 140, 144, 300, 315, 640, 656, 1300, 1339, 2660, 2704, 5390];
export const AUTH_H = [4, 8, 12, 16, 20, 24, 32];
export const REG_H = [16, 24, 32, 40, 48];

const configs = [
  ...Object.entries(LADDER).map(([name, c]) => ({ name, components: c.components, params: {}, n: 10 })),
  ...POSEIDON_K.map((k) => ({ name: `pos${k}`, components: ['poseidonChain'], params: { hashes: k }, n: 5 })),
  ...AUTH_H.map((h) => ({ name: `authH${h}`, components: ['merklePath'], params: { authHeight: h }, n: 5 })),
  ...REG_H.map((h) => ({ name: `regH${h}`, components: ['registryOnly'], params: { registryHeight: h }, n: 5 })),
];
shuffleInPlace(configs, mulberry32(seed + round));

let i = 0;
for (const c of configs) {
  i++;
  const spec = { ...c, warmups: 1, seed: seed * 1000 + round * 100 + i, out: OUT, round };
  console.log(`[round ${round}] ${i}/${configs.length} ${c.name}`);
  const r = spawnSync(process.execPath, ['experiments/v2/config-runner.js', JSON.stringify(spec)], { stdio: 'inherit' });
  if (r.status !== 0) console.error(`!! ${c.name} exited with ${r.status}`);
}
