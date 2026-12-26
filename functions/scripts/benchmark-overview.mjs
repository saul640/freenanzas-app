import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {initializeApp, deleteApp} from 'firebase-admin/app';
import {FieldValue, getFirestore} from 'firebase-admin/firestore';
import {buildOverview, prepareOverview} from '../ledgerOverview.js';
import {normalizeQuickTransaction, persistQuickTransaction} from '../quickTransaction.js';

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') ||
    process.env.GCLOUD_PROJECT !== 'demo-freenanzas') throw Error('Solo se ejecuta en el emulador local de demo-freenanzas.');
const users = Number(process.argv[2] || 2000);
if (!Number.isInteger(users) || users < 1 || users > 5000) throw Error('Elige de 1 a 5.000 perfiles de prueba.');
const app = initializeApp({projectId:'demo-freenanzas'});
const db = getFirestore(app);
const owners = Array.from({length:users}, (_, i) => {
  const uid = randomUUID();
  const user = db.doc('users/' + uid);
  const view = user.collection('ledgerViews').doc('current');
  const movement = normalizeQuickTransaction(uid, {
    requestId: randomUUID(), type:'income', amountMinor:100 + i, currency: i%2 ? 'DOP' : 'USD',
    date:'2026-12-04', timeZone:'UTC', category:'Prueba', merchant:'', note:'',
  });
  return {uid, user, view, movement, save:() => persistQuickTransaction({
    database:db, uid, movement, serverTimestamp:FieldValue.serverTimestamp,
  })};
});

async function measure(name, concurrency, action) {
  const start = performance.now();
  const timings = [];
  let cursor = 0;
  await Promise.all(Array.from({length:Math.min(concurrency,users)}, async () => {
    while (cursor < users) {
      const owner = owners[cursor++];
      const begin = performance.now();
      await action(owner);
      timings.push(performance.now() - begin);
    }
  }));
  const elapsed = performance.now()-start;
  assert.equal(timings.length, users);
  timings.sort((a,b) => a-b);
  const percentile = p => Math.round(timings[Math.ceil(timings.length*p)-1]);
  console.log(JSON.stringify({name, users, concurrency:Math.min(concurrency,users), elapsedMs:Math.round(elapsed),
    perSecond:Math.round(users*1000/elapsed), p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)}));
}

try {
  const rows = Array.from({length:30000}, (_,i) => owners[i % users].movement);
  const start = performance.now();
  const projected = buildOverview(rows);
  assert.equal(projected.count, rows.length);
  assert.equal(projected.balances.reduce((acc, balance) => acc+Number(balance.incomeMinor), 0), rows.reduce((acc,row) => acc+row.amountMinor,0));
  console.log(JSON.stringify({name:'project',rows:rows.length,summaryBytes:Buffer.byteLength(JSON.stringify(projected)),ms:Math.round(performance.now()-start)}));
  for (let i=0; i < owners.length; i+=400) {
    const batch=db.batch();
    for (const {user} of owners.slice(i,i+400)) batch.create(user,{test:true});
    await batch.commit();
  }
  await measure('initialize',32,async ({uid}) => assert.equal((await prepareOverview(db, uid)).version,1));
  await measure('post',32,async ({save}) => assert.equal((await save()).duplicate,false));
  await measure('retry',32,async ({save}) => assert.equal((await save()).duplicate,true));
  await measure('read-wave',users,async ({view, movement}) => {
    const doc=(await view.get()).data();
    assert.equal(doc.revision,2);
    assert.equal(doc.count,1);
    assert.equal(doc.balances.length,1);
    assert.equal(doc.balances[0].currency,movement.currency);
    assert.equal(doc.balances[0].incomeMinor,String(movement.amountMinor));
  });
} finally {
  // Only synthetic UUIDs from this invocation are cleaned up.
  for (let i=0; i<owners.length; i+=150) {
    const batch=db.batch();
    for (const {user,view,movement} of owners.slice(i,i+150)) {
      batch.delete(db.doc('transactions/'+movement.requestId));
      batch.delete(view);
      batch.delete(user);
    }
    await batch.commit();
  }
  await db.terminate();
  await deleteApp(app);
}
