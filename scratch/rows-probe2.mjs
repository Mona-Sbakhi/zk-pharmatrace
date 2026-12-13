import { SmartContract, State, Field, declareState, declareMethods, Experimental, Encryption, PublicKey, Poseidon, Mina, Provable, Struct } from 'o1js';
const Local = await Mina.LocalBlockchain({ proofsEnabled: false }); Mina.setActiveInstance(Local);
for (const h of [20, 32, 40]) {
  class IMM extends Experimental.IndexedMerkleMap(h) {}
  class C extends SmartContract { constructor(a){super(a); this.r=State();} async m(k, v, map){ map.root.assertEquals(this.r.getAndRequireEquals()); map.insert(k, v); this.r.set(map.root);} }
  declareState(C,{r:Field}); declareMethods(C,{m:[Field,Field,IMM]});
  console.log('IMM insert h',h,(await C.analyzeMethods()).m.rows);
  class G extends SmartContract { constructor(a){super(a); this.r=State();} async m(k, map){ map.root.assertEquals(this.r.getAndRequireEquals()); map.get(k);} }
  declareState(G,{r:Field}); declareMethods(G,{m:[Field,IMM]});
  console.log('IMM get h',h,(await G.analyzeMethods()).m.rows);
}
for (const n of [4, 8, 12]) {
  class E extends SmartContract { constructor(a){super(a); this.r=State();} async m(pk, x){ const fs=Array.from({length:n},(_,i)=>x.add(i)); const c=Encryption.encrypt(fs, pk); this.r.set(Poseidon.hash([...c.publicKey.toFields(), ...c.cipherText])); } }
  declareState(E,{r:Field}); declareMethods(E,{m:[PublicKey, Field]});
  console.log('Encryption.encrypt fields',n,(await E.analyzeMethods()).m.rows);
}
