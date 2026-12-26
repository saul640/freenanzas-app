import { addEffect, restoreBalances, serializeBalances } from './ledgerAmounts.js';

// One derived document per owner. No descriptions, identifiers, receipts or
// transaction dates are retained. Rebuilds only read the fields used by addEffect.
export const SUMMARY_FIELDS = [
  'schemaVersion', 'operationType', 'type', 'paymentSourceType', 'principalMinor', 'interestMinor',
  'amount', 'amountMinor', 'moneyScale', 'currency', 'category', 'estado', 'status', 'accountingEffect',
];
const viewRef = (db, uid) => db.doc('users/' + uid + '/ledgerViews/current');
const VERSION = 1;

function finish(groups, count, revision) {
  if (count < 0) throw new RangeError('Resumen desactualizado');
  const balances = serializeBalances(groups, true);
  // Avoid rejecting a valid payment if an exceptional history exceeds the
  // per-document budget. Clients fall back to the original full ledger.
  if (JSON.stringify(balances).length > 500000) return { version: -1 };
  return { version: VERSION, count, revision, balances };
}

export function buildOverview(rows) {
  const groups = new Map();
  let count = 0;
  for (const row of rows) {
    addEffect(groups, row);
    count++;
  }
  return finish(groups, count, 1);
}

export function reviseOverview(previous, changes) {
  const groups = restoreBalances(previous.balances);
  let count = previous.count;
  for (const {before, after} of changes) {
    if (before) { addEffect(groups, before, -1); count--; }
    if (after) { addEffect(groups, after); count++; }
  }
  return finish(groups, count, previous.revision + 1);
}

// Call after all reads and before the first write of the same transaction.
// Even an absent summary is read so initialization and a first payment serialize.
export async function syncOverview(db, transaction, uid, changes) {
  if (!changes?.length) return;
  const ref = viewRef(db, uid);
  const view = (await transaction.get(ref)).data();
  if (view?.version !== VERSION) return;
  for (const {before, after} of changes) {
    if ((before && before.userId !== uid) || (after && after.userId !== uid)) throw new Error('Titular de movimiento incorrecto.');
  }
  try {
    transaction.set(ref, reviseOverview(view, changes));
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof SyntaxError || error instanceof TypeError)) throw error;
    // An inconsistent derived value must never block a payment or remain visible.
    transaction.set(ref, { version: 0 });
  }
}

export async function prepareOverview(db, uid) {
  return db.runTransaction(async transaction => {
    const ref = viewRef(db, uid);
    if ((await transaction.get(db.doc('accountClosures/' + uid))).exists ||
        !(await transaction.get(db.doc('users/' + uid))).exists) throw new Error('Perfil no disponible.');
    const existing = (await transaction.get(ref)).data();
    if (existing?.version === VERSION || existing?.version === -1) return { version: existing.version };
    const query = db.collection('transactions').where('userId', '==', uid).select(...SUMMARY_FIELDS);
    const snap = await transaction.get(query);
    const view = buildOverview(snap.docs.map(row => row.data()));
    transaction.set(ref, view);
    return { version: view.version };
  });
}
