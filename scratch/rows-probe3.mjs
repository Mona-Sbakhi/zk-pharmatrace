import { SmartContract, State, Field, declareState, declareMethods, Signature, PublicKey, Poseidon, Mina, Bool, Provable } from 'o1js';
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
class S extends SmartContract { constructor(a){super(a); this.r=State();} async m(pk, sig, x){ sig.verify(pk,[x, Field(1)]).assertTrue(); this.r.set(Poseidon.hash([pk.x, x])); } }
declareState(S,{r:Field}); declareMethods(S,{m:[PublicKey, Signature, Field]});
console.log('Signature.verify', (await S.analyzeMethods()).m.rows);
class Q extends SmartContract { constructor(a){super(a); this.r=State();} async m(q, t){ const f = q.greaterThan(t); this.r.set(f.toField()); } }
import { UInt64 } from 'o1js';
declareState(Q,{r:Field}); declareMethods(Q,{m:[UInt64, UInt64]});
console.log('UInt64 compare', (await Q.analyzeMethods()).m.rows);
