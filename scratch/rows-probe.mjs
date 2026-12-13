import { SmartContract, State, Field, declareState, declareMethods, MerkleWitness, MerkleMapWitness, Poseidon, Mina } from 'o1js';
import { PharmaTraceContract } from '../contracts/PharmaTraceContract.js';
import { TrivialContract } from '../contracts/TrivialContract.js';
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
const a = await PharmaTraceContract.analyzeMethods();
for (const [k,v] of Object.entries(a)) console.log('PT', k, v.rows);
console.log('Trivial', (await TrivialContract.analyzeMethods()).ping.rows);
for (const h of [4,8,12,16,20,24,32]) {
  class W extends MerkleWitness(h) {}
  class C extends SmartContract { constructor(a){super(a); this.r=State();} async m(leaf, w){ const r=this.r.getAndRequireEquals(); w.calculateRoot(leaf).assertEquals(r);} }
  declareState(C,{r:Field}); declareMethods(C,{m:[Field,W]});
  console.log('auth h',h,(await C.analyzeMethods()).m.rows);
}
class N1 extends SmartContract { constructor(a){super(a); this.r=State();} async m(k, w){ const r=this.r.getAndRequireEquals(); const [r0,key]=w.computeRootAndKeyV2(Field(0)); r0.assertEquals(r); key.assertEquals(k); const [r1]=w.computeRootAndKeyV2(Field(1)); this.r.set(r1);} }
declareState(N1,{r:Field}); declareMethods(N1,{m:[Field,MerkleMapWitness]});
console.log('nullifier map (2 paths)',(await N1.analyzeMethods()).m.rows);
for (const k of [1,10,50,100,200,400,800,1600,3200]) {
  class P extends SmartContract { constructor(a){super(a); this.r=State();} async m(x){ let h=this.r.getAndRequireEquals(); for(let i=0;i<k;i++) h=Poseidon.hash([h,x]); this.r.set(h);} }
  declareState(P,{r:Field}); declareMethods(P,{m:[Field]});
  console.log('poseidon k',k,(await P.analyzeMethods()).m.rows);
}
