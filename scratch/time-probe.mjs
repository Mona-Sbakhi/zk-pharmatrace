import { Mina, PrivateKey, AccountUpdate, Experimental } from 'o1js';
import { TrivialContract } from '../contracts/TrivialContract.js';
console.log('IndexedMerkleMap?', typeof Experimental.IndexedMerkleMap);
const Local = await Mina.LocalBlockchain({ proofsEnabled: true }); Mina.setActiveInstance(Local);
let t=performance.now(); const {verificationKey}=await TrivialContract.compile(); console.log('compile s',((performance.now()-t)/1000).toFixed(1));
const d=Local.testAccounts[0]; const zk=PrivateKey.random(); const app=new TrivialContract(zk.toPublicKey());
let tx=await Mina.transaction(d,async()=>{AccountUpdate.fundNewAccount(d); await app.deploy({verificationKey});}); await tx.prove(); await tx.sign([d.key,zk]).send();
for(let i=0;i<4;i++){ tx=await Mina.transaction(d,async()=>{await app.ping();}); t=performance.now(); await tx.prove(); console.log('prove ms',(performance.now()-t).toFixed(0)); await tx.sign([d.key]).send(); }
console.log('rss MB', (process.memoryUsage().rss/2**20).toFixed(0));
