import { prepareOverview, buildOverview } from './ledgerOverview.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { applyFinanceCommand } from './finance.js';
import { summarizeTransactions } from '../src/utils/accounting.js';
import { loanPaid, occurrences } from './calendar.js';
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw Error('Requires local Firestore emulator');
const app = initializeApp({ projectId: 'demo-freenanzas' });
const db = getFirestore(app);
after(async () => { await db.terminate(); await deleteApp(app); });
async function fixture() {
  const uid = randomUUID();
  const user = db.doc('users/' + uid);
  await user.set({ isPro:true });
  await prepareOverview(db, uid);
  return { uid, user, run: (command, requestId = randomUUID()) => applyFinanceCommand(db, uid, {requestId,command}),
    rows: async () => {
      const rows = (await db.collection('transactions').where('userId','==',uid).get()).docs.map(d=>d.data());
      const stored = (await user.collection('ledgerViews').doc('current').get()).data();
      const expected = buildOverview(rows);
      assert.equal(stored.count, expected.count);
      const sort = v => v.balances.sort((a,b) => String(a.currency).localeCompare(String(b.currency)));
      assert.deepEqual(sort(stored), sort(expected));
      return rows;
    } };
}
const date = '2026-01-31';
const buy = {action:'save',type:'expense',category:'Comida',currency:'DOP',date,amountMinor:100000,cardId:'uno'};

test('Compra, corrección entre tarjetas y meses, pago y reversión exactos', async () => {
  const {user,run,rows}=await fixture();
  const one=user.collection('creditCards').doc('uno'),two=user.collection('creditCards').doc('dos');
  await one.set({balanceDOP:0});await two.set({balanceDOP:0});
  const {transactionId}=await run(buy);
  assert.equal((await one.get()).get('balanceDOP'),1000);
  const correction={...buy, transactionId, cardId:'dos', amountMinor:80075,date:'2026-02-01',revision:1};
  await run(correction);await assert.rejects(run(correction));
  assert.equal((await one.get()).get('balanceDOP'),0);
  assert.equal((await two.get()).get('balanceDOP'),800.75);
  assert.equal((await rows())[0].monthKey,'2026-02');
  const pay={action:'card',cardId:'dos',currency:'DOP',date:'2026-02-02',expectedBalance:80075,amountMinor:80075};
  const id=randomUUID();
  const payment=await run(pay,id);
  assert.equal((await run(pay,id)).duplicate,true);
  await assert.rejects(run({...pay,amountMinor:1},id));
  assert.equal((await two.get()).get('balanceDOP'),0);
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'80075');
  await run({action:'undo',transactionId:payment.transactionId});
  await assert.rejects(run({action:'undo',transactionId:payment.transactionId}));
  assert.equal((await two.get()).get('balanceDOP'),800.75);
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'80075');
});

test('Se conservan compras simultáneas y no hay asientos parciales ni cruces de cuenta', async () => {
  const {user,run,rows}=await fixture();
  const card=user.collection('creditCards').doc('uno');
  await card.set({balanceDOP:0, balanceUSD:0});
  const [{transactionId}]=await Promise.all([run(buy),run({...buy,amountMinor:17}),run({...buy,currency:'USD',amountMinor:5000})]);
  assert.equal((await card.get()).get('balanceDOP'),1000.17);
  assert.equal((await card.get()).get('balanceUSD'),50);
  await assert.rejects(run({...buy,cardId:'missing',transactionId,revision:1}));
  await assert.rejects((await fixture()).run({...buy,transactionId,revision:1}));
  assert.equal((await card.get()).get('balanceDOP'),1000.17);
  assert.equal((await rows()).length,3);
});

test('Cuota final de 300, deshacer, interés explícito y cambio de periodo', async () => {
  const {user,run,rows}=await fixture();
  const loan=user.collection('loans').doc('uno');
  await loan.set({cuotaMensual:1000,balancePendiente:300});
  const pay={action:'loan',sourceId:'uno',date,expectedBalance:30000,expectedInstallment:100000};
  const {transactionId}=await run(pay);
  assert.equal((await rows())[0].amount,300);
  assert.equal((await loan.get()).get('balancePendiente'),0);
  assert.equal(loanPaid((await loan.get()).data(),'2026-02'),false);
  await run({action:'undo',transactionId});
  assert.equal((await loan.get()).get('balancePendiente'),300);
  await run({...pay,interestMinor:1005});
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'1005');
  assert.equal((await loan.get()).get('balancePendiente'),0);
});

test('Cinco vencimientos independientes, dos confirmaciones simultáneas y anulación', async () => {
  const {user,run,rows}=await fixture();
  const service=user.collection('recurring').doc('uno');
  await service.set({active:true,frequency:'weekly',startDate:'2026-01-01',amount:12.34});
  const pay={action:'recurring',sourceId:'uno',date,amountMinor:1234,dueDate:'2026-01-01'};
  const result=await Promise.allSettled([run(pay),run(pay)]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  for(const day of ['08','15','22','29'])await run({...pay,dueDate:'2026-01-'+day});
  assert.equal((await rows()).length,5);
  assert.deepEqual((await service.get()).get('paidMonths'),['2026-01']);
  await run({action:'undo',transactionId:result.find(r=>r.status==='fulfilled').value.transactionId});
  assert.deepEqual((await service.get()).get('paidMonths'),[]);
  assert.equal(occurrences((await service.get()).data(),'2026-01').filter(d=>d.paid).length,4);
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'4936');
});

test('Abonos a un vencimiento, saldos revisados y deshacer en orden', async () => {
  const {user,run,rows}=await fixture();
  const service=user.collection('recurring').doc('luz');
  await service.set({active:true,frequency:'monthly',startDate:date,amount:200});
  const partial={action:'recurring',sourceId:'luz',date,amountMinor:5000,expectedDue:20000,dueDate:date};
  const a=await run(partial);
  await assert.rejects(run(partial));
  assert.equal(occurrences((await service.get()).data(),'2026-01')[0].pendingAmount,150);
  const b=await run({...partial,amountMinor:15000,expectedDue:15000});
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'20000');
  await assert.rejects(run({action:'undo',transactionId:a.transactionId}));
  await run({action:'undo',transactionId:b.transactionId});
  assert.equal(occurrences((await service.get()).data(),'2026-01')[0].pendingAmount,150);
  assert.equal(occurrences((await service.get()).data(),'2026-02')[0].pendingAmount,200);
  await run({action:'undo',transactionId:a.transactionId});
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'0');
});

test('El saldo de una promesa se paga una vez por abono, sin contabilizar el documento original', async () => {
  const {uid,user,run,rows}=await fixture();
  await user.collection('ledgerViews').doc('current').delete();
  const sourceId=randomUUID();
  await db.doc('transactions/'+sourceId).set({userId:uid,amount:100,type:'expense',currency:'USD',status:'pendiente',date});
  await prepareOverview(db, uid);
  const a = {action:'pending',sourceId,currency:'USD',date,amountMinor:2500,expectedDue:10000};
  await run(a); await assert.rejects(run(a));
  const b=await run({...a,amountMinor:7500,expectedDue:7500});
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'10000');
  await run({action:'undo',transactionId:b.transactionId});
  assert.equal(summarizeTransactions(await rows())[0].expenseMinor,'2500');
});

test('Cuotas en USD y pagos por moneda no afectan pesos ni otras fechas',async()=>{
  const {user,run,rows}=await fixture();
  await user.collection('loans').doc('usd').set({currency:'USD',balancePendiente:30.75,cuotaMensual:50});
  const pay={date,sourceId:'usd',action:'loan',expectedBalance:3075,expectedInstallment:5000};
  await assert.rejects(run(pay));
  await run({...pay,currency:'USD',interestMinor:25});
  const bill=user.collection('recurring').doc('usd');
  await bill.set({active:true,amount:20.05,frequency:'monthly',startDate:date,currency:'USD'});
  await run({date,action:'recurring',sourceId:'usd',dueDate:date,currency:'USD',amountMinor:2005});
  assert.deepEqual(summarizeTransactions(await rows()).map(g=>[g.currency,g.expenseMinor]),[['USD','2030']]);
  const card=user.collection('creditCards').doc('usd');
  await card.set({balanceUSD:50,balanceDOP:100});
  const recorded=await run({date,action:'card',cardId:'usd',currency:'USD',amountMinor:1010,expectedBalance:5000});
  let doc=(await card.get()).data();
  assert.equal(doc.paymentsUSD['2026-01'],1010);
  assert.equal(doc.balanceUSD,39.90);
  assert.equal(doc.balanceDOP,100);
  await run({action:'undo',transactionId:recorded.transactionId});
  doc=(await card.get()).data();
  assert.equal(doc.paymentsUSD['2026-01'],0);
  assert.equal(doc.balanceUSD,50);
});
