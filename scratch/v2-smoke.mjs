import { Mina, Encryption, Field } from 'o1js';
import { mulberry32 } from '../lib/bench.js';
import { deployV2, buildEventInputs, reportEventTx, commitToRegistry } from '../lib/v2-fixture.js';
import { loadFull } from '../data/datasets.js';
import { commitmentV2, TraceRecord } from '../contracts/PharmaTraceContractV2.js';
const rand = mulberry32(42);
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
const fx = await deployV2({ Local, rand, verificationKey: undefined });
const recs = loadFull(2).slice(0, 5);
let last;
for (const r of recs) {
  const inp = buildEventInputs(fx, r, rand);
  const tx = await reportEventTx(fx, inp); await tx.prove(); await tx.sign([fx.relayer.key]).send();
  commitToRegistry(fx, inp); last = { inp, r };
  console.log('ok flag', inp.expectedFlag, 'len', fx.registry.length.toString());
}
const ev = await fx.zkApp.fetchEvents();
console.log('events', ev.length, ev.map(e=>e.type).join(','));
// regulator decrypts
const pt = Encryption.decryptV2({ publicKey: last.inp.ciphertext.publicKey, cipherText: [...last.inp.ciphertext.cipherText] }, fx.regulatorKey);
console.log('decrypt matches', pt.every((f,i)=>f.equals(last.inp.rec.toFields()[i]).toBoolean()));
// duplicate with fresh nonce
try { const d = buildEventInputs(fx, last.r, rand); const tx = await reportEventTx(fx, d); await tx.prove(); await tx.sign([fx.relayer.key]).send(); console.log('DUP ACCEPTED (bad)'); } catch (e) { console.log('dup rejected:', e.message.split('\n')[0].slice(0,100)); }
