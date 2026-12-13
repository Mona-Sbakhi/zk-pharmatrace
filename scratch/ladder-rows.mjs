import { Mina } from 'o1js';
import { LADDER, makeLadderContract } from '../contracts/LadderContracts.js';
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
for (const [n, cfg] of Object.entries(LADDER)) { const { Contract } = makeLadderContract(n, cfg.components); console.log(n, (await Contract.analyzeMethods()).run.rows); }
for (const h of [4, 8, 16, 24, 32]) { const { Contract } = makeLadderContract('auth'+h, ['merklePath'], { authHeight: h }); console.log('authH', h, (await Contract.analyzeMethods()).run.rows); }
for (const h of [16, 24, 32, 40, 48]) { const { Contract } = makeLadderContract('reg'+h, ['registryOnly'], { registryHeight: h }); console.log('regH', h, (await Contract.analyzeMethods()).run.rows); }
for (const k of [1, 15, 55, 140, 300, 640, 1300, 2660, 5390]) { const { Contract } = makeLadderContract('pos'+k, ['poseidonChain'], { hashes: k }); console.log('posK', k, (await Contract.analyzeMethods()).run.rows); }
