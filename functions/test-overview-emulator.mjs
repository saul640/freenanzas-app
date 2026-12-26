import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { buildOverview, prepareOverview, reviseOverview } from './ledgerOverview.js';
import { analyzeCsvImport, normalizeCsvImport, persistCsvImport, changeCsvImportStatus } from './csvImports.js';
import { normalizeQuickTransaction, persistQuickTransaction } from './quickTransaction.js';

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) throw Error('Requires local Firestore emulator');
const app = initializeApp({projectId: 'demo-freenanzas'});
const db = getFirestore(app);
after(async () => { await db.terminate(); await deleteApp(app); });
const date = '2026-11-01';
const base = { type: 'expense', amountMinor: 2500, currency: 'DOP', date, category: 'Comida', merchant: 'Café', note: '' };
const csv = (uid, externalId = '') => normalizeCsvImport(uid, {
  batchId: 'c'.repeat(64), fileName: 'extracto.csv', accountLabel: 'Cuenta de prueba', timeZone: 'UTC',
  rows: [{...base, externalId, rowKey: 'row-2', sourceRow: 2, rawSource: {} }]
});
async function fixture() {
  const uid = randomUUID();
  const user = db.doc('users/' + uid);
  await user.set({ isPro:true });
  const view = user.collection('ledgerViews').doc('current');
  return {uid, view, read: async () => (await view.get()).data()};
}

test('5.001 movimientos históricos no bloquean el CSV ni alteran el saldo al deshacer y restaurar', async () => {
  const {uid, read} = await fixture();
  for (let start = 0; start < 5001; start += 400) {
    const write = db.batch();
    for (let i = start; i < Math.min(start+400,5001); i++) {
      write.create(db.collection('transactions').doc(), {...base, userId: uid, date: '2024-01-10', amountMinor: 1});
    }
    await write.commit();
  }
  await prepareOverview(db, uid);
  const first = await read();
  assert.equal(first.count, 5001);
  assert.equal(first.balances[0].expenseMinor, '5001');
  const batch = csv(uid);
  const preview = await analyzeCsvImport({database:db, uid, rows:batch.rows});
  assert.ok(preview.complete);
  assert.equal(preview.scanned, 0);
  const save = () => persistCsvImport({database:db, batch, now:new Date()});
  assert.equal((await save()).duplicate, false);
  assert.equal((await save()).duplicate, true);
  assert.equal((await read()).balances[0].expenseMinor, '7501');
  for (const action of ['undo', 'restore']) {
    await changeCsvImportStatus({database:db, uid, batchId:batch.batchId, action, now:new Date()});
    const result = await read();
    assert.equal(result.count, action === 'undo' ? 5001 : 5002);
    assert.equal(result.balances[0].expenseMinor, action === 'undo' ? '5001' : '7501');
  }
});

test('CSV identifica referencias con fechas corregidas, importes con distinta escala y coincidencias posteriores sin mezclar usuarios', async () => {
  const {uid} = await fixture();
  const batch = csv(uid, 'bank-id');
  const add = data => db.collection('transactions').add({...base, userId:uid, ...data});
  await add({date:'2026-10-01', source:{externalId:'bank-id'}});
  await add({date:'2026-10-02', source:{rowFingerprint:batch.rows[0].rowFingerprint}});
  await add({schemaVersion:2, status:'settled', moneyScale:3, amountMinor:'25000', operationType:'expense'});
  await add({userId:randomUUID(), source:{externalId:'bank-id'}});
  const result = await analyzeCsvImport({database:db, uid, rows:batch.rows});
  const matches = result.matches[0].candidates;
  assert.equal(matches.length, 3);
  assert.equal(matches.filter(m => m.exactExternalId).length, 1);
  assert.ok(matches.every(m => m.amountMinor === 2500));
  batch.reviewedDuplicateIds['row-2'] = matches.map(m => m.id);
  await add({});
  await assert.rejects(persistCsvImport({database:db, batch, now:new Date()}), {code:'failed-precondition'});
  assert.equal((await db.doc('users/'+uid+'/importBatches/'+batch.batchId).get()).exists, false);
});

test('Preparar el resumen en paralelo con reintentos conserva una sola escritura y repara un resumen incompleto', async () => {
  const {uid, read, view} = await fixture();
  const movement = normalizeQuickTransaction(uid, {...base, requestId:randomUUID(), timeZone:'UTC'});
  const save = () => persistQuickTransaction({database:db, movement, uid, serverTimestamp:FieldValue.serverTimestamp});
  const [first, second] = await Promise.all([save(), save(), prepareOverview(db, uid)]);
  assert.notEqual(first.duplicate, second.duplicate);
  assert.equal((await read()).count, 1);
  await view.set({version:0});
  await prepareOverview(db, uid);
  assert.deepEqual(await read(), buildOverview([base]));
});

test('La última baja revierte la escala sin perder centavos, incluidas monedas sin registrar', () => {
  const row = {schemaVersion:2, operationType:'income', currency:'DOP', amountMinor:'90071992547409931', moneyScale:6, status:'settled'};
  const history = [base, {...base, currency:null}, {...base, currency:'USD', category:'Ahorro'}];
  const result = reviseOverview(buildOverview([...history,row]), [{before:row}]);
  assert.deepEqual(result.balances,buildOverview(history).balances);
  assert.equal(result.count,history.length);
  assert.equal(result.balances[2].savingsMinor,'2500');
});
