import { Mina } from 'o1js';
import { PharmaTraceContractV2 } from '../contracts/PharmaTraceContractV2.js';
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
const a = await PharmaTraceContractV2.analyzeMethods();
for (const [k,v] of Object.entries(a)) console.log(k, v.rows);
