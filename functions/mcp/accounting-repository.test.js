import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accountingRepository } from './accounting-repository.js';
import { fingerprint } from './accounting-domain.js';
import { memoryFirestore } from './test-support-memory.js';
const uid = 'alice';
const proof = { provider: 'manual', reference: 'confirmation_1', kind: 'manual_confirmation' };
const input = (changes = {}) => ({ requestId: randomUUID(), operationType: 'expense', amount: '794.42', currency: 'DOP', date: '2026-10-29', merchant: 'Proveedor Uno', category: 'Servicios', concept: 'Pago documentado', paymentMethod: 'cash', status: 'settled', evidence: [proof], ...changes });
function fixture({ enabled = true } = {}) {
  const memory = memoryFirestore({
    'users/alice/accounts/bank_dop': { userId: uid, name: 'Banco pesos', type: 'bank', currency: 'DOP', privateSecret: 'do not return' },
    'users/alice/accounts/cash_dop': { userId: uid, name: 'Efectivo', type: 'cash', currency: 'DOP' },
    'users/alice/accounts/bank_usd': { userId: uid, name: 'Banco dólares', type: 'bank', currency: 'USD' },
    'users/alice/accounts/not_owned': { userId: 'bob', currency: 'DOP' },
    'users/alice/creditCards/card_dual': { userId: uid, currencies: ['DOP', 'USD'] },
    'users/alice/creditCards/card_foreign': { userId: 'bob', currency: 'DOP' },
    'users/alice/creditCards/card_dop': { userId: uid, currency: 'DOP' },
  });
  return { ...memory, repo: accountingRepository(memory.db, { enabled, now: () => 1793260800000 }) };
}
const rejectsCode = (promise, code) => assert.rejects(promise, error => error.code === code);
async function imported(repo, operation, source = { sourceId: 'statement_oct', rowId: 'row_one' }) {
  const preview = await repo.preview(uid, { requestId: randomUUID(), sourceId: source.sourceId, rows: [{ rowId: source.rowId, confirmed: true, operation }] });
  await repo.approve(uid, { batchId: preview.batchId, expectedVersion: preview.version, digest: preview.digest, rowIds: [source.rowId] });
  const result = await repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest });
  assert.equal(result.results[0].status, 'imported'); return result.results[0];
}
const correction = (id, operation, changes = {}) => ({ transactionId: id, expectedVersion: 1, requestId: randomUUID(), operation: { ...operation, ...changes }, reason: 'Corrección documental confirmada' });
test('disabled accounting gate prevents financial writes', async () => {
  const f = fixture({ enabled: false });
  await rejectsCode(f.repo.create(uid, input()), 'ACCOUNTING_NOT_ENABLED');
  assert.equal(f.financialRecords().length, 0);
});
test('exact DOP/USD postings, ownership, currency and private evidence boundaries', async () => {
  const f = fixture();
  const dop = await f.repo.create(uid, input({ amount: '0.01', accountId: 'bank_dop' }));
  const usd = await f.repo.create(uid, input({ amount: '0.01', currency: 'USD', accountId: 'bank_usd', merchant: 'Proveedor Dos' }));
  assert.equal(dop.operation.amountMinor, '1'); assert.equal(usd.operation.amountMinor, '1');
  assert.equal(dop.operation.accountingEffect.currency, 'DOP'); assert.equal(usd.operation.accountingEffect.currency, 'USD');
  assert.equal(dop.operation.balanceEffects[0].deltaMinor, '-1'); assert.equal(dop.readBackVerified, true);
  for (const [changes, code] of [[{ accountId: 'missing' }, 'INVALID_ACCOUNT'], [{ accountId: 'not_owned' }, 'INVALID_ACCOUNT'], [{ accountId: 'bank_usd' }, 'CURRENCY_MISMATCH'], [{ paymentMethod: 'card', cardId: 'card_foreign' }, 'INVALID_CARD'], [{ paymentMethod: 'card', cardId: 'card_dop', currency: 'USD' }, 'CURRENCY_MISMATCH'], [{ evidence: [{ ...proof, provider: 'storage', reference: 'users/bob/receipt' }] }, 'INVALID_EVIDENCE']]) await rejectsCode(f.repo.create(uid, input(changes)), code);
  await rejectsCode(f.repo.get('bob', dop.transactionId), 'NOT_FOUND');
});
test('concurrent retries produce one version and replay, while changed content conflicts', async () => {
  const f = fixture(), operation = input();
  const [a, b] = await Promise.all([f.repo.create(uid, operation), f.repo.create(uid, operation)]);
  assert.equal(a.transactionId, b.transactionId); assert.equal(f.financialRecords().length, 1);
  assert.equal(a.version, 1); assert.equal(b.version, 1); assert.equal([a, b].filter(r => r.replayed).length, 1);
  assert.equal((await f.repo.history(uid, a.transactionId)).items.length, 1);
  await rejectsCode(f.repo.create(uid, { ...operation, amount: '794.43' }), 'IDEMPOTENCY_CONFLICT');
  assert.equal((await f.repo.requestStatus(uid, operation.requestId)).readBackVerified, true);
});
test('duplicate matching needs merchant context and source rows cannot be reimported', async () => {
  const f = fixture();
  await imported(f.repo, input());
  await rejectsCode(f.repo.create(uid, input()), 'DUPLICATE_CANDIDATE');
  await f.repo.create(uid, input({ merchant: 'Proveedor diferente' }));
  await rejectsCode(f.repo.create(uid, input({ merchant: 'Cambió proveedor', source: { sourceId: 'statement_oct', rowId: 'row_one' } })), 'SOURCE_ALREADY_IMPORTED');
  assert.equal(f.financialRecords().length, 2);
});
test('five protected source mappings block any new creation and preview existing IDs', async () => {
  const f = fixture(), rows = [];
  for (let n = 1; n <= 5; n++) {
    const source = { sourceId: 'protected_statement', rowId: `row_${n}` }, transactionId = `existing_${n}`;
    f.seed(`transactions/${transactionId}`, { userId: uid, amount: n, type: 'expense', date: '2026-10-01' });
    f.seed(`users/${uid}/importRows/${fingerprint([source.sourceId, source.rowId])}`, { ...source, transactionId });
    const operation = input({ merchant: `Protected ${n}`, source });
    await rejectsCode(f.repo.create(uid, operation), 'SOURCE_ALREADY_IMPORTED');
    rows.push({ rowId: source.rowId, confirmed: true, operation });
  }
  const preview = await f.repo.preview(uid, { requestId: randomUUID(), sourceId: 'protected_statement', rows });
  assert.deepEqual(preview.rows.map(row => row.status), Array(5).fill('already_imported'));
  assert.equal(f.financialRecords().length, 5);
});
test('batch preview requires explicit confirmation and currency; approval creates no financial record', async () => {
  const f = fixture(), missingCurrency = input(); delete missingCurrency.currency;
  const preview = await f.repo.preview(uid, { requestId: randomUUID(), sourceId: 'statement_preview', rows: [
    { rowId: 'unconfirmed', confirmed: false, operation: input() },
    { rowId: 'currency_unknown', confirmed: true, operation: missingCurrency },
    { rowId: 'only_approval', confirmed: true, operation: input({ evidence: [{ ...proof, kind: 'approval_notice' }] }) },
    { rowId: 'ready_one', confirmed: true, operation: input({ merchant: 'Ready merchant' }) },
  ] });
  assert.deepEqual(preview.rows.map(row => row.status), ['blocked', 'blocked', 'blocked', 'ready']);
  assert.equal(preview.rows[0].code, 'UNCONFIRMED_SOURCE');
  await rejectsCode(f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest }), 'HUMAN_APPROVAL_REQUIRED');
  const approved = await f.repo.approve(uid, { batchId: preview.batchId, expectedVersion: preview.version, digest: preview.digest, rowIds: ['ready_one'] });
  assert.equal(approved.status, 'approved'); assert.equal(f.financialRecords().length, 0);
  const confirmations = await Promise.all([f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest }), f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest })]);
  for (const result of confirmations) { assert.equal(result.results.length, 4); assert.equal(result.results.find(row => row.rowId === 'ready_one').status, 'imported'); assert.equal(result.readBackVerified, true); }
  assert.equal(f.financialRecords().length, 1);
  assert.equal((await f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest })).results.find(row => row.rowId === 'ready_one').transactionId, confirmations[0].results.find(row => row.rowId === 'ready_one').transactionId);
  assert.equal(f.financialRecords().length, 1);
});
test('concurrent corrections enforce versions and retain prior snapshots', async () => {
  const f = fixture(), operation = input(), created = await f.repo.create(uid, operation);
  const results = await Promise.allSettled([f.repo.amend(uid, correction(created.transactionId, operation, { amount: '800.01' })), f.repo.amend(uid, correction(created.transactionId, operation, { amount: '800.02' }))]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'VERSION_CONFLICT');
  const history = await f.repo.history(uid, created.transactionId);
  assert.equal(history.items.length, 2); assert.equal(history.items[1].before.amountDecimal, '794.42');
  assert.equal(history.items[0].after.amountDecimal, '794.42');
});
test('legacy adoption records version zero with original data and requires confirmed provenance', async () => {
  const f = fixture(); f.seed('transactions/legacy_one', { userId: uid, type: 'expense', amount: 50, note: 'Original note', date: '2026-10-01', merchant: 'Legacy store' });
  const operation = input({ amount: '50', date: '2026-10-01', merchant: 'Legacy store' });
  await rejectsCode(f.repo.amend(uid, { ...correction('legacy_one', operation), expectedVersion: 0 }), 'LEGACY_RECONCILIATION_REQUIRED');
  await f.repo.amend(uid, { ...correction('legacy_one', operation, { conceptConfirmed: true }), expectedVersion: 0 });
  const h = await f.repo.history(uid, 'legacy_one');
  assert.deepEqual(h.items.map(r => r.version), [0, 1]); assert.equal(h.items[0].after.note, 'Original note'); assert.equal(h.items[0].after.legacy, true);
});
test('attaching evidence preserves authorization; void settles nothing and rejects settled originals', async () => {
  const f = fixture(), pending = await f.repo.create(uid, input({ status: 'authorized', evidence: [] }));
  const attached = await f.repo.attach(uid, { transactionId: pending.transactionId, expectedVersion: 1, requestId: randomUUID(), evidence: [proof] });
  assert.equal(attached.operation.status, 'authorized'); assert.equal(attached.operation.accountingEffect.expenseMinor, '0');
  const voided = await f.repo.voidOperation(uid, { transactionId: pending.transactionId, expectedVersion: 2, requestId: randomUUID(), reason: 'Cancelación confirmada' });
  assert.equal(voided.operation.status, 'voided');
  const settled = await f.repo.create(uid, input({ merchant: 'Settled original' }));
  await rejectsCode(f.repo.voidOperation(uid, { transactionId: settled.transactionId, expectedVersion: 1, requestId: randomUUID(), reason: 'No corresponde' }), 'USE_REVERSAL');
});
test('a reversal preserves the original expense and appends equal negative effect exactly once', async () => {
  const f = fixture(), original = await f.repo.create(uid, input({ accountId: 'bank_dop' }));
  const args = { transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID(), date: '2026-10-30', evidence: [proof], reason: 'Devolución completa confirmada' };
  const reversed = await f.repo.reverse(uid, args), retained = await f.repo.get(uid, original.transactionId);
  assert.equal(retained.status, 'reversed'); assert.equal(retained.accountingEffect.expenseMinor, '79442');
  assert.equal(reversed.operation.accountingEffect.expenseMinor, '-79442');
  assert.equal(BigInt(retained.accountingEffect.expenseMinor) + BigInt(reversed.operation.accountingEffect.expenseMinor), 0n);
  assert.equal(reversed.operation.balanceEffects[0].deltaMinor, '79442');
  assert.equal((await f.repo.reverse(uid, args)).replayed, true);
  await rejectsCode(f.repo.reverse(uid, { ...args, requestId: randomUUID(), expectedVersion: 2 }), 'INVALID_REVERSAL');
  assert.equal(f.financialRecords().length, 2);
});
test('paginated accounts/history/commitments retain scope and disclosure boundaries', async () => {
  const f = fixture();
  const first = await f.repo.accounts(uid, { limit: 2 }), second = await f.repo.accounts(uid, { limit: 2, cursor: first.nextCursor });
  assert.equal(first.items.length, 2); assert.equal(second.items.length, 1); assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 3);
  assert.equal([...first.items, ...second.items].some(x => x.id === 'not_owned'), false);
  assert.equal(first.items.some(x => 'privateSecret' in x), false);
  f.seed('users/alice/recurring/a', { name: 'Rent', amount: 100, currency: 'DOP', active: true });
  f.seed('users/alice/recurring/b', { name: 'Deleted', isDeleted: true });
  f.seed('users/alice/recurring/c', { name: 'Utilities', amount: 5, currency: 'USD' });
  const commitments = await f.repo.commitments(uid, { limit: 2 });
  assert.deepEqual(commitments.items.map(x => x.name), ['Rent']); assert.equal(commitments.items[0].paymentState, 'unverified');
  assert.deepEqual((await f.repo.commitments(uid, { limit: 2, cursor: commitments.nextCursor })).items.map(x => x.name), ['Utilities']);
  const operation = input(), created = await f.repo.create(uid, operation);
  await f.repo.amend(uid, correction(created.transactionId, operation, { amount: '800' }));
  const page = await f.repo.history(uid, created.transactionId, { limit: 1 });
  assert.equal(page.items[0].version, 1); assert.equal((await f.repo.history(uid, created.transactionId, { limit: 1, cursor: page.nextCursor })).items[0].version, 2);
});
test('void is limited to pending/authorized and cannot mint repeated revisions of a final state', async () => {
  const f = fixture(), pending = await f.repo.create(uid, input({ status: 'pending', evidence: [] }));
  await f.repo.voidOperation(uid, { transactionId: pending.transactionId, expectedVersion: 1, requestId: randomUUID(), reason: 'Cancelación confirmada' });
  await rejectsCode(f.repo.voidOperation(uid, { transactionId: pending.transactionId, expectedVersion: 2, requestId: randomUUID(), reason: 'Intento repetido' }), 'USE_REVERSAL');
  assert.equal((await f.repo.get(uid, pending.transactionId)).version, 2);
});
test('missing revision read-back never reports success and the committed request remains recoverable', async () => {
  const f = fixture(), run = f.db.runTransaction.bind(f.db); let revision;
  f.db.runTransaction = async fn => {
    const result = await run(fn);
    revision = [...f.records].find(([path]) => /\/versions\/1$/.test(path));
    if (revision) f.records.delete(revision[0]);
    return result;
  };
  const operation = input();
  await rejectsCode(f.repo.create(uid, operation), 'READ_BACK_FAILED');
  assert.equal(f.financialRecords().length, 1);
  f.records.set(...revision); f.db.runTransaction = run;
  const recovered = await f.repo.requestStatus(uid, operation.requestId);
  assert.equal(recovered.status, 'committed'); assert.equal(recovered.readBackVerified, true);
  assert.equal((await f.repo.create(uid, operation)).replayed, true);
});

test('source rows require server-side approved batch binding before importing', async () => {
  const f = fixture(), operation = input({ source: { sourceId: 'unapproved_source', rowId: 'unapproved_row' } });
  await rejectsCode(f.repo.create(uid, operation), 'USE_IMPORT_FLOW');
  assert.equal(f.financialRecords().length, 0);
});
test('preview cannot reuse an already committed global request ID', async () => {
  const f = fixture(), operation = input(); await f.repo.create(uid, operation);
  await rejectsCode(f.repo.preview(uid, { requestId: operation.requestId, sourceId: 'another_source', rows: [{ rowId: 'another_row', confirmed: true, operation: input({ merchant: 'Another merchant' }) }] }), 'IDEMPOTENCY_CONFLICT');
});
test('adjustment postings affect their confirmed account or card in the declared direction', async () => {
  const f = fixture();
  for (const [direction, field, id, expected] of [['income', 'accountId', 'bank_dop', '100'], ['expense', 'accountId', 'bank_dop', '-100'], ['expense', 'cardId', 'card_dual', '100'], ['income', 'cardId', 'card_dual', '-100']]) {
    const result = await f.repo.create(uid, input({ operationType: 'adjustment', amount: '1', adjustmentDirection: direction, conceptConfirmed: true, [field]: id, merchant: `Adjustment ${direction} ${field}` }));
    assert.equal(result.operation.balanceEffects.length, 1); assert.equal(result.operation.balanceEffects[0].deltaMinor, expected);
  }
});
test('free-form correction and void reasons cannot store banking secrets', async () => {
  const f = fixture(), operation = input({ status: 'pending', evidence: [] }), original = await f.repo.create(uid, operation);
  await assert.rejects(f.repo.amend(uid, { ...correction(original.transactionId, operation), reason: 'Cuenta 1234567890123456' }));
  await assert.rejects(f.repo.voidOperation(uid, { transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID(), reason: 'password: somesecret' }));
  assert.equal((await f.repo.get(uid, original.transactionId)).version, 1);
});
test('partial batch errors report each row and retries recover without duplicating successful rows', async () => {
  const f = fixture(), card = f.read('users/alice/creditCards/card_dual');
  const preview = await f.repo.preview(uid, { requestId: randomUUID(), sourceId: 'partial_source', rows: [
    { rowId: 'cash_row', confirmed: true, operation: input({ merchant: 'Cash vendor' }) },
    { rowId: 'card_row', confirmed: true, operation: input({ merchant: 'Card vendor', paymentMethod: 'card', cardId: 'card_dual' }) },
  ] });
  await f.repo.approve(uid, { batchId: preview.batchId, expectedVersion: preview.version, digest: preview.digest, rowIds: ['cash_row', 'card_row'] });
  f.records.delete('users/alice/creditCards/card_dual');
  const partial = await f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest });
  assert.deepEqual(partial.results.map(row => row.status), ['imported', 'error']);
  assert.equal(partial.results[1].code, 'INVALID_CARD'); assert.equal(f.financialRecords().length, 1);
  f.seed('users/alice/creditCards/card_dual', card);
  const recovered = await f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest });
  assert.deepEqual(recovered.results.map(row => row.status), ['imported', 'imported']);
  assert.equal(recovered.results[0].transactionId, partial.results[0].transactionId); assert.equal(f.financialRecords().length, 2);
});

test('external evidence requires a verified private source registered to this user', async () => {
  const f = fixture(), document = { provider: 'drive', reference: 'private_invoice_one', kind: 'receipt', assertedStatus: 'settled' };
  const operation = input({ evidence: [document] });
  await assert.rejects(f.repo.create(uid, operation));
  const path = `users/${uid}/evidenceSources/${fingerprint([document.provider, document.reference])}`;
  const registration = { userId: uid, provider: document.provider, reference: document.reference, access: 'private', verified: true };
  for (const changes of [{ userId: 'bob' }, { access: 'public' }, { verified: false }, { reference: 'other_reference' }]) {
    f.seed(path, { ...registration, ...changes }); await assert.rejects(f.repo.create(uid, operation));
  }
  f.seed(path, registration);
  const result = await f.repo.create(uid, operation);
  assert.equal(result.operation.evidence[0].reference, document.reference); assert.equal(result.operation.status, 'settled');
  assert.equal(f.financialRecords().length, 1);
});

const commitmentFixture = (f, changes = {}, id = 'rent_oct') => {
  const record = { userId: uid, name: 'Monthly fixture', amount: 794.42, currency: 'DOP', active: true, startDate: '2026-10-01', diaDePago: 29, ...changes };
  f.seed(`users/${uid}/recurring/${id}`, record); return { commitmentId: id, kind: 'recurring', period: '2026-10', expectedCommitmentFingerprint: fingerprint(record) };
};
test('commitment payment linking isolates both operation and commitment owners and requires both tool scopes', async () => {
  const { needScopes } = await import('./accounting-tools.js');
  const denied = needScopes({ scope: 'transactions:write' }, ['transactions:write', 'commitments:read']);
  assert.equal(denied.isError, true); assert.deepEqual(JSON.parse(denied.content[0].text).error.requiredScopes, ['commitments:read']);
  const f = fixture(), original = await f.repo.create(uid, input()), link = commitmentFixture(f);
  const args = { ...link, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() };
  await rejectsCode(f.repo.linkCommitment('bob', args), 'NOT_FOUND');
  const foreign = commitmentFixture(f, { userId: 'bob' });
  await rejectsCode(f.repo.linkCommitment(uid, { ...args, ...foreign, requestId: randomUUID() }), 'NOT_FOUND');
  assert.equal((await f.repo.get(uid, original.transactionId)).version, 1);
});
test('commitments with unknown or mismatched currency, partial amount, wrong period or stale metadata cannot evidence payment', async () => {
  const f = fixture(), original = await f.repo.create(uid, input());
  for (const [changes, overrides, code] of [[{ currency: undefined }, {}, 'CURRENCY_UNCONFIRMED'], [{ currency: 'USD' }, {}, 'CURRENCY_UNCONFIRMED'], [{ amount: 800 }, {}, 'AMOUNT_MISMATCH'], [{}, { period: '2026-09' }, 'PERIOD_MISMATCH']]) {
    const link = commitmentFixture(f, changes);
    await rejectsCode(f.repo.linkCommitment(uid, { ...link, ...overrides, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() }), code);
  }
  const stale = commitmentFixture(f); commitmentFixture(f, { amount: 795 });
  await rejectsCode(f.repo.linkCommitment(uid, { ...stale, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() }), 'VERSION_CONFLICT');
  assert.equal((await f.repo.get(uid, original.transactionId)).version, 1);
});
test('full documented commitment link adds no expense, changes no schedule and blocks another payment for that period', async () => {
  const f = fixture(), original = await f.repo.create(uid, input()), link = commitmentFixture(f);
  const beforeSchedule = f.read('users/alice/recurring/rent_oct');
  const args = { ...link, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() };
  const linked = await f.repo.linkCommitment(uid, args);
  assert.equal(linked.commitmentLinked, true); assert.equal(linked.remindersCreated, 0); assert.equal(linked.readBackVerified, true);
  assert.equal(linked.operation.accountingEffect.expenseMinor, '79442'); assert.equal(f.financialRecords().length, 1);
  assert.deepEqual(f.read('users/alice/recurring/rent_oct'), beforeSchedule);
  assert.equal((await f.repo.commitments(uid, { kind: 'recurring', period: '2026-10' })).items[0].paymentState, 'evidenced_payment');
  assert.equal((await f.repo.linkCommitment(uid, args)).replayed, true);
  const second = await f.repo.create(uid, input({ merchant: 'Different valid purchase' }));
  await rejectsCode(f.repo.linkCommitment(uid, { ...link, transactionId: second.transactionId, expectedVersion: 1, requestId: randomUUID() }), 'COMMITMENT_ALREADY_LINKED');
});
test('reversing a linked payment exposes reversed_payment and never infers debt from the schedule', async () => {
  const f = fixture(), original = await f.repo.create(uid, input()), link = commitmentFixture(f);
  const linked = await f.repo.linkCommitment(uid, { ...link, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() });
  await f.repo.reverse(uid, { transactionId: original.transactionId, expectedVersion: linked.version, requestId: randomUUID(), date: '2026-10-30', evidence: [proof], reason: 'Documented synthetic reversal' });
  const commitment = (await f.repo.commitments(uid, { kind: 'recurring', period: '2026-10' })).items[0];
  assert.equal(commitment.paymentState, 'reversed_payment'); assert.equal(commitment.linkedTransactionId, original.transactionId);
  assert.equal('owed' in commitment, false); assert.equal('overdue' in commitment, false);
  assert.equal(f.financialRecords().length, 2);
});

function groupedRows(sourceId = 'grouped_statement') {
  const sourceRows = [{ sourceId, rowId: 'G023', allocationIndex: 0 }, { sourceId, rowId: 'T024', allocationIndex: 1 }];
  const operation = input({ amount: '11022', paymentMethod: 'transfer', sourceAccountId: 'bank_dop', conceptConfirmed: true, sourceRows, allocations: [{ amount: '11000', category: 'Monthly', concept: 'Monthly component' }, { amount: '22', category: 'Tax', concept: 'Tax component' }] });
  return sourceRows.map(({ rowId }) => ({ rowId, confirmed: true, operation }));
}
test('grouped monthly and tax rows require joint approval and create one exact expense with two source indexes', async () => {
  const f = fixture(), sourceId = 'grouped_statement';
  const preview = await f.repo.preview(uid, { requestId: randomUUID(), sourceId, rows: groupedRows(sourceId).reverse() });
  assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'ready']);
  await assert.rejects(f.repo.approve(uid, { batchId: preview.batchId, expectedVersion: preview.version, digest: preview.digest, rowIds: ['G023'] }));
  assert.equal(f.financialRecords().length, 0);
  await f.repo.approve(uid, { batchId: preview.batchId, expectedVersion: preview.version, digest: preview.digest, rowIds: ['G023', 'T024'] });
  const result = await f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest });
  assert.deepEqual(result.results.map(row => row.status), ['imported', 'imported']);
  assert.equal(new Set(result.results.map(row => row.transactionId)).size, 1);
  const id = result.results[0].transactionId, operation = await f.repo.get(uid, id);
  assert.equal(operation.amountMinor, '1102200'); assert.equal(operation.accountingEffect.expenseMinor, '1102200'); assert.equal(operation.version, 1);
  assert.equal(operation.allocations.length, 2); assert.equal(operation.sourceRows.length, 2); assert.equal(operation.sourceRow.rowId, 'G023'); assert.equal(f.financialRecords().length, 1);
  for (const rowId of ['G023', 'T024']) assert.equal(f.read(`users/${uid}/importRows/${fingerprint([sourceId, rowId])}`).transactionId, id);
  const repeated = await f.repo.confirm(uid, { batchId: preview.batchId, digest: preview.digest });
  assert.deepEqual(repeated.results.map(row => row.transactionId), [id, id]); assert.equal(f.financialRecords().length, 1);
});
test('grouped import blocks an omitted component, an unconfirmed partner or differing operation payloads', async () => {
  const f = fixture();
  for (const mutate of [rows => rows.slice(0, 1), rows => [rows[0], { ...rows[1], confirmed: false }], rows => [rows[0], { ...rows[1], operation: { ...rows[1].operation, requestId: randomUUID() } }], rows => [rows[0], { ...rows[1], operation: { ...rows[1].operation, concept: 'Different synthetic payment claim' } }]]) {
    const rows = mutate(groupedRows('incomplete_group'));
    const preview = await f.repo.preview(uid, { requestId: randomUUID(), sourceId: 'incomplete_group', rows });
    assert.equal(preview.rows.every(row => row.status === 'blocked'), true);
  }
  assert.equal(f.financialRecords().length, 0);
});
test('incoming money and own transfers cannot masquerade as a commitment payment', async () => {
  const f = fixture(), link = commitmentFixture(f);
  for (const operationType of ['income', 'transfer']) {
    const original = await f.repo.create(uid, input({ operationType, merchant: `Synthetic ${operationType}`, ...(operationType === 'transfer' ? { ownTransfer: true, sourceAccountId: 'bank_dop', destinationAccountId: 'cash_dop' } : { accountId: 'bank_dop' }) }));
    await rejectsCode(f.repo.linkCommitment(uid, { ...link, transactionId: original.transactionId, expectedVersion: 1, requestId: randomUUID() }), 'EVIDENCE_REQUIRED');
    assert.equal((await f.repo.get(uid, original.transactionId)).version, 1);
  }
});
test('a loan installment can link its exact card repayment only to the specified card', async () => {
  const f = fixture(), loan = { userId: uid, nombrePrestamo: 'Disposable card installment', cuotaMensual: 794.42, currency: 'DOP', cardId: 'card_dual', diaDePago: 29 };
  f.seed('users/alice/loans/loan_fixture', loan);
  const link = { commitmentId: 'loan_fixture', kind: 'loans', period: '2026-10', expectedCommitmentFingerprint: fingerprint(loan) };
  const wrong = await f.repo.create(uid, input({ operationType: 'card_payment', sourceAccountId: 'bank_dop', cardId: 'card_dop', merchant: 'Wrong card repayment' }));
  await rejectsCode(f.repo.linkCommitment(uid, { ...link, transactionId: wrong.transactionId, expectedVersion: 1, requestId: randomUUID() }), 'PAYEE_MISMATCH');
  const right = await f.repo.create(uid, input({ operationType: 'card_payment', sourceAccountId: 'bank_dop', cardId: 'card_dual', merchant: 'Correct card repayment' }));
  const result = await f.repo.linkCommitment(uid, { ...link, transactionId: right.transactionId, expectedVersion: 1, requestId: randomUUID() });
  assert.equal(result.operation.accountingEffect.expenseMinor, '0'); assert.equal(f.financialRecords().length, 2);
  assert.equal((await f.repo.commitments(uid, { kind: 'loans', period: '2026-10' })).items[0].paymentState, 'evidenced_payment');
});

test('linked financial facts cannot be amended and changed commitment metadata invalidates the payment claim',async()=>{
 const f=fixture(),o=input(),created=await f.repo.create(uid,o),link=commitmentFixture(f);
 const linked=await f.repo.linkCommitment(uid,{...link,transactionId:created.transactionId,expectedVersion:1,requestId:randomUUID()});
 await rejectsCode(f.repo.amend(uid,{...correction(created.transactionId,o,{amount:'800'}),expectedVersion:linked.version}),'LINKED_PAYMENT_RECONCILIATION_REQUIRED');
 commitmentFixture(f,{amount:800});
 const listed=await f.repo.commitments(uid,{kind:'recurring',period:'2026-10'});
 assert.equal(listed.items[0].paymentState,'needs_reconciliation');assert.equal((await f.repo.get(uid,created.transactionId)).amountDecimal,'794.42');
});
test('a full payment cannot be claimed twice, while explicit disjoint allocations may pay separate commitments',async()=>{
 const f=fixture(),created=await f.repo.create(uid,input()),first=commitmentFixture(f);
 const linked=await f.repo.linkCommitment(uid,{...first,transactionId:created.transactionId,expectedVersion:1,requestId:randomUUID()});
 const other=commitmentFixture(f,{},'second_obligation');
 await rejectsCode(f.repo.linkCommitment(uid,{...other,transactionId:created.transactionId,expectedVersion:linked.version,requestId:randomUUID()}),'PAYMENT_ALREADY_LINKED');
 const g=fixture(),op=await g.repo.create(uid,input({amount:'11022',allocations:[{amount:'11000',category:'Servicios',concept:'Mensualidad'},{amount:'22',category:'Impuestos',concept:'Impuesto'}]}));
 const principal=commitmentFixture(g,{amount:11000},'principal'),tax=commitmentFixture(g,{amount:22},'tax');
 const a=await g.repo.linkCommitment(uid,{...principal,transactionId:op.transactionId,expectedVersion:1,allocationIndex:0,requestId:randomUUID()});
 const b=await g.repo.linkCommitment(uid,{...tax,transactionId:op.transactionId,expectedVersion:a.version,allocationIndex:1,requestId:randomUUID()});
 assert.equal(g.financialRecords().length,1);assert.equal(b.operation.accountingEffect.expenseMinor,'1102200');
 const listed=await g.repo.commitments(uid,{kind:'recurring',period:'2026-10'});assert.deepEqual(listed.items.map(x=>x.paymentState),['evidenced_payment','evidenced_payment']);
 const third=commitmentFixture(g,{amount:11000},'third');
 await rejectsCode(g.repo.linkCommitment(uid,{...third,transactionId:op.transactionId,expectedVersion:b.version,allocationIndex:0,requestId:randomUUID()}),'PAYMENT_ALREADY_LINKED');
});
test('a reversed commitment payment can be replaced without double claiming its period',async()=>{
 const f=fixture(),created=await f.repo.create(uid,input()),link=commitmentFixture(f);
 const linked=await f.repo.linkCommitment(uid,{...link,transactionId:created.transactionId,expectedVersion:1,requestId:randomUUID()});
 await f.repo.reverse(uid,{transactionId:created.transactionId,expectedVersion:linked.version,requestId:randomUUID(),date:'2026-10-30',evidence:[proof],reason:'Reverso documentado del registro anterior'});
 const replacement=await f.repo.create(uid,input({merchant:'Proveedor de reemplazo'}));
 await f.repo.linkCommitment(uid,{...link,transactionId:replacement.transactionId,expectedVersion:1,requestId:randomUUID()});
 const listed=await f.repo.commitments(uid,{kind:'recurring',period:'2026-10'});assert.equal(listed.items[0].linkedTransactionId,replacement.transactionId);assert.equal(listed.items[0].paymentState,'evidenced_payment');
});

test('Web payments and multiple weekly due dates are not linked as one additional monthly debit', async () => {
  const f=fixture(), original=await f.repo.create(uid,input());
  for(const [fields,code] of [[{paidMonths:['2026-10']},'COMMITMENT_ALREADY_LINKED'],
    [{frequency:'weekly'},'RECONCILIATION_REQUIRED'],[{pagos_abonados:20},'COMMITMENT_ALREADY_LINKED']]) {
    const link=commitmentFixture(f,fields);
    await rejectsCode(f.repo.linkCommitment(uid,{...link, transactionId:original.transactionId,expectedVersion:1,requestId:randomUUID()}),code);
  }
  const listing = await f.repo.commitments(uid,{kind:'recurring',period:'2026-10'});
  assert.equal(listing.items[0].schedule[0].appPaidAmount,20);
  assert.equal(listing.items[0].paymentState,'unverified');
});

test('Web and MCP compare the same minor units and reject stale web revisions', async () => {
  const f = fixture();
  f.seed('transactions/web_demo', {userId:uid, type:'expense', amountMinor:79442, amount:794.42, currency:'DOP',
    date:'2026-10-29', merchant:'Proveedor Uno', appRevision:3});
  await rejectsCode(f.repo.create(uid, input()), 'DUPLICATE_CANDIDATE');
  const current = await f.repo.get(uid,'web_demo');
  assert.equal(current.version,3);
  assert.equal(current.moneyScale,2);
  const change = correction('web_demo', input(), {conceptConfirmed:true});
  await rejectsCode(f.repo.amend(uid, {...change,expectedVersion:2}),'VERSION_CONFLICT');
  await f.repo.amend(uid,{...change,expectedVersion:3});
  assert.deepEqual((await f.repo.history(uid,'web_demo')).items.map(r=>r.version),[3,4]);
});

test('Card-to-cash correction removes the obsolete posting and its card reference',async()=>{
  const f=fixture();
  const before=input({paymentMethod:'card',cardId:'card_dual'});
  const {transactionId}=await f.repo.create(uid,before);
  const cash=input({paymentMethod:'cash'});
  await f.repo.amend(uid,correction(transactionId,cash));
  const updated=await f.repo.get(uid,transactionId);
  assert.equal(updated.cardId,undefined);
  assert.deepEqual(updated.balanceEffects,[]);
});

test('los compromisos de tarjeta usan el mínimo y la fecha del estado, sin modificar registros', async () => {
  const f = fixture();
  const path='users/alice/creditCards/card_dual';
  f.seed(path,{userId:uid,name:'Tarjeta prueba',balanceDOP:500,balanceUSD:100,minPaymentDOP:0,minPaymentUSD:15,statementDueDate:'2026-11-14',paymentDueDay:14});
  const legacy={name:'TC prueba',type:'credit_card',cardId:'card_dual',amount:500,active:true,startDate:'2026-10-14',currency:'DOP'};
  f.seed('users/alice/recurring/a',legacy);
  f.seed('users/alice/recurring/b',legacy);
  const before=structuredClone([...f.records]);
  const october=await f.repo.commitments(uid,{period:'2026-10'});
  assert.deepEqual(october.items.map(x=>[x.amount,x.schedule]),[[0,[]],[0,[]]]);
  assert.equal(october.cardReminders,undefined);
  const november=await f.repo.commitments(uid,{period:'2026-11'});
  assert.deepEqual(november.items.map(x=>[x.amount,x.schedule]),[[0,[]],[0,[]]]);
  assert.equal(november.cardReminders.length,1);
  assert.equal(november.cardReminders[0].currency,'USD');
  assert.deepEqual(november.cardReminders[0].schedule,[{dueDate:'2026-11-14',amount:15,appPaymentRecorded:false,appPaidAmount:0}]);
  assert.equal(november.cardReminders[0].linkable,false);
  assert.deepEqual([...f.records],before);
  f.seed(path,{userId:uid,name:'Tarjeta prueba',balanceDOP:500,minPaymentDOP:20,statementDueDate:'2026-11-14'});
  const first=await f.repo.commitments(uid,{period:'2026-11',limit:1});
  assert.equal(first.items[0].amount,20);
  const next=await f.repo.commitments(uid,{period:'2026-11',limit:1,cursor:first.nextCursor});
  assert.equal(next.items[0].amount,0);
  assert.deepEqual(next.items[0].schedule,[]);
});
