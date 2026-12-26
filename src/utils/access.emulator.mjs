import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {initializeApp,deleteApp} from 'firebase/app';
import {getAuth,connectAuthEmulator,signInAnonymously} from 'firebase/auth';
import {connectStorageEmulator,getStorage,ref,uploadBytes,getBytes} from 'firebase/storage';
import {getFirestore,connectFirestoreEmulator,doc,setDoc,updateDoc,deleteDoc,getDoc,collection,getDocs,query,where,terminate} from 'firebase/firestore';
const projectId='demo-freenanzas';
async function session(t) {
  const app=initializeApp({projectId,apiKey:'demo',storageBucket:projectId+'.appspot.com'},randomUUID());
  const auth=getAuth(app),db=getFirestore(app),storage=getStorage(app);
  connectAuthEmulator(auth,'http://127.0.0.1:19099',{disableWarnings:true});
  connectStorageEmulator(storage,'127.0.0.1',19199);
  connectFirestoreEmulator(db,'127.0.0.1',18288);
  const {user:{uid}}=await signInAnonymously(auth);
  t.after(async()=>{await terminate(db);await deleteApp(app);});
  return {db,storage,uid};
}
const deny=promise=>assert.rejects(promise,e=>['permission-denied','storage/unauthorized'].includes(e.code));

test('Private owner access, plans and non-client records',async t=>{
  const {db,uid}=await session(t),other=await session(t);
  const path='users/'+uid;
  const u=doc(db,path);
  await deny(setDoc(u,{isPro:true}));
  await setDoc(u,{uid,isPro:false,createdAt:new Date(),trialEndsAt:new Date(Date.now()+2592000000)});
  await updateDoc(u,{'financialPlan.DOP.goalMinor':5000});
  await deny(updateDoc(u,{isPro:true}));
  await deny(updateDoc(u,{legacyPro:true}));
  await deny(updateDoc(u,{paypalSubscriptionId:'demo'}));
  await deny(deleteDoc(u));
  await deny(getDoc(doc(other.db,path)));
  await deny(setDoc(doc(db,path+'/billingReceipts/fake'),{amount:1}));
  const tx=doc(db,'transactions',randomUUID());
  const data={type:'expense',userId:uid,currency:'USD',date:'2026-12-31',amount:5};
  await deny(setDoc(tx,{...data,schemaVersion:2}));
  await deny(setDoc(tx,{...data,amountMinor:500}));
  await setDoc(tx,data);
  const summary=doc(db,path+'/ledgerViews/current');
  assert.equal((await getDoc(summary)).exists(),false);
  await deny(setDoc(summary,{version:1,count:0,balances:[]}));
  await deny(getDoc(doc(other.db,summary.path)));
  await deny(getDocs(collection(db,path+'/ledgerViews')));
  // Seed as admin on the loopback emulator. The web may read its own view only.
  const response=await fetch('http://127.0.0.1:18288/v1/projects/'+projectId+'/databases/(default)/documents/'+summary.path,
    {method:'PATCH',headers:{'Authorization':'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:{version:{integerValue:'1'}}})});
  assert.equal(response.status,200);
  assert.equal((await getDoc(summary)).data().version,1);
  await deny(updateDoc(summary,{version:2}));
  await deny(deleteDoc(summary));
  await deny(getDoc(doc(other.db,summary.path)));
  await deny(updateDoc(tx,{amount:7}));
  await deny(deleteDoc(tx));
  await deny(setDoc(doc(db,'transactions',randomUUID()),data));
  await deny(updateDoc(tx,{userId:other.uid}));
  await deny(getDoc(doc(other.db,tx.path)));
  await getDocs(query(collection(db,'transactions'),where('userId','==',uid),where('date','>=','2026-12-01')));
  await deny(getDocs(query(collection(other.db,'transactions'),where('userId','==',uid))));
});

test('Receipt can only be uploaded and read by its owner, with a supported type',async t=>{
  const owner=await session(t),other=await session(t);
  const path='transaction-receipts/'+owner.uid+'/'+randomUUID()+'/demo.pdf';
  const upload=(user,name,type)=>uploadBytes(ref(user.storage,name),new Uint8Array([37,80,68,70]),{contentType:type});
  await deny(upload(other,path,'application/pdf'));
  await deny(upload(owner,path,'text/plain'));
  await upload(owner,path,'application/pdf');
  assert.equal((await getBytes(ref(owner.storage,path))).byteLength,4);
  await deny(getBytes(ref(other.storage,path)));
  await deny(upload(owner,path,'application/pdf'));
});

test('Owner can edit loans, calendars, cards and distinct budgets but not server payment fields',async t=>{
  const {db,uid}=await session(t);
  const other=await session(t);
  const path='users/'+uid;
  await setDoc(doc(db,path),{uid,isPro:false,name:'Demo'});
  for (const [name,data,changes,protectedChanges] of [
    ['creditCards',{name:'Demo',balanceDOP:20,limitDOP:30,fechaLimitePago:31},{limitUSD:300},{paymentsDOP:{}}],
    ['loans',{nombrePrestamo:'Banco',balancePendiente:40,cuotaMensual:30,diaDePago:28},{cuotaMensual:25},{paidPeriod:'2026-12'}],
    ['recurring',{amount:10,frequency:'weekly',startDate:'2026-01-01',active:true},{category:'Casa'},{paymentsByDate:{}}],
    ['budgets',{monthKey:'2026-12',categoryLimits:{},globalLimit:250,currency:'USD'},{globalLimit:0},{currency:'XXX'}],
    ['categories',{name:'Casa',type:'expense'},{name:'Ocio'},{userId:other.uid}]
  ]) {
    const model=doc(db,path+'/'+name+'/one');
    await setDoc(model,data);
    await updateDoc(model,changes);
    await deny(updateDoc(model,protectedChanges));
    await deny(getDoc(doc(other.db,model.path)));
    await deleteDoc(model);
  }
});
