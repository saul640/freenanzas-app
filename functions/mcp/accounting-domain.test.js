import test from 'node:test';
import assert from 'node:assert/strict';
import { OperationInput, EvidenceInput, SafeText, normalizeOperation, canonical, fingerprint, statementEffects, DomainError, transitionAllowed } from './accounting-domain.js';
const base = { requestId: '59d68ef1-d496-4d53-a470-6b6202f3ea10', operationType: 'expense', amount: '11022.00', currency: 'DOP', date: '2026-10-29', category: 'Servicios', merchant: 'Proveedor confirmado', concept: 'Compra confirmada', paymentMethod: 'cash', status: 'settled', evidence: [{ provider: 'manual', reference: 'confirmation_1', kind: 'manual_confirmation' }] };
const normalize = changes => normalizeOperation({ ...base, ...changes });
test('exact decimal money and ISO precision, with separate currencies', () => {
  assert.equal(normalize({ amount: '0.05' }).amountDecimal, '0.05');
  assert.equal(normalize({ amount: '1.10' }).amountMinor, '110');
  assert.equal(normalize({ amount: '1', currency: 'JPY' }).amountMinor, '1');
  assert.equal(normalize({ amount: '0.005', currency: 'KWD' }).amountMinor, '5');
  assert.equal(normalize({ amount: '1.23', currency: 'USD' }).currency, 'USD');
  assert.equal(normalize({ amount: '1.23' }).currency, 'DOP');
  for (const changes of [{ amount: 1.1 }, { amount: '1e2' }, { amount: '0' }, { amount: '-1' }, { amount: '1000000000.01' }, { amount: '1.001' }, { amount: '1.0', currency: 'JPY' }, { currency: 'XXX' }, { currency: 'XTS' }, { currency: 'ZZZ' }, { currency: 'usd' }, { date: '2026-02-30' }, { time: '24:00:00' }, { unexpected: true }]) assert.throws(() => normalize(changes), DomainError);
  assert.equal(normalize({ amount: '1000000000.00' }).amountMinor, '100000000000');
});
test('settlement proof and strict statuses prevent authorization from being payment', () => {
  const approval = [{ provider: 'gmail', reference: 'message_one', kind: 'approval_notice', assertedStatus: 'authorized' }];
  assert.throws(() => normalize({ evidence: approval }), /evidencia/);
  for (const status of ['pending', 'authorized']) {
    const operation = normalize({ status, evidence: approval });
    assert.equal(operation.estado, 'pendiente'); assert.equal(statementEffects(operation).expenseMinor, '0');
  }
  for (const status of ['reversed', 'voided', 'paid']) assert.equal(OperationInput.safeParse({ ...base, status }).success, false);
  assert.equal(transitionAllowed('pending', 'authorized'), true);
  assert.equal(transitionAllowed('authorized', 'settled'), true);
  assert.equal(transitionAllowed('settled', 'reversed'), true);
  assert.equal(transitionAllowed('settled', 'pending'), false);
  assert.equal(transitionAllowed('voided', 'settled'), false);
  assert.equal(transitionAllowed('unknown', 'pending'), false);
});
test('own movement, cash withdrawal and card repayment do not add an expense', () => {
  for (const operationType of ['transfer', 'withdrawal']) {
    assert.throws(() => normalize({ operationType }));
    assert.throws(() => normalize({ operationType, ownTransfer: true, sourceAccountId: 'a', destinationAccountId: 'a' }));
    const operation = normalize({ operationType, ownTransfer: true, sourceAccountId: 'bank', destinationAccountId: 'wallet' });
    assert.deepEqual(statementEffects(operation), { currency: 'DOP', incomeMinor: '0', expenseMinor: '0' });
  }
  assert.throws(() => normalize({ operationType: 'card_payment', cardId: 'card' }));
  const repayment = normalize({ operationType: 'card_payment', cardId: 'card', sourceAccountId: 'bank' });
  assert.equal(statementEffects(repayment).expenseMinor, '0');
  assert.throws(() => normalize({ paymentMethod: 'card' }));
  assert.equal(statementEffects(normalize({ paymentMethod: 'card', cardId: 'card' })).expenseMinor, '1102200');
});
test('third-party transfer is a confirmed expense; adjustments and reversals are explicit', () => {
  assert.throws(() => normalize({ operationType: 'transfer', ownTransfer: false, sourceAccountId: 'bank', destinationAccountId: 'vendor' }));
  assert.throws(() => normalize({ paymentMethod: 'transfer', accountId: 'bank' }));
  assert.equal(statementEffects(normalize({ paymentMethod: 'transfer', accountId: 'bank', conceptConfirmed: true })).expenseMinor, '1102200');
  assert.throws(() => normalize({ operationType: 'adjustment', adjustmentDirection: 'income' }));
  assert.equal(statementEffects(normalize({ operationType: 'adjustment', adjustmentDirection: 'income', conceptConfirmed: true, accountId: 'bank_dop' })).incomeMinor, '1102200');
  assert.throws(() => normalize({ operationType: 'reversal' }));
  assert.equal(statementEffects(normalize({ operationType: 'reversal', linkedOperationId: 'original' })).expenseMinor, '0');
  assert.equal(statementEffects(normalize({ operationType: 'income' })).incomeMinor, '1102200');
});
test('allocations sum exactly without counting the total twice', () => {
  const allocations = [{ amount: '11000.00', category: 'Compra', concept: 'Producto' }, { amount: '22.00', category: 'Impuesto', concept: 'Impuesto documentado' }];
  const operation = normalize({ allocations });
  assert.equal(operation.amountDecimal, '11022.00');
  assert.equal(statementEffects(operation).expenseMinor, '1102200');
  assert.throws(() => normalize({ allocations: [{ ...allocations[0], amount: '11022.01' }] }));
  assert.throws(() => normalize({ allocations: [{ ...allocations[0], amount: '11022.001' }] }));
  assert.throws(() => normalize({ allocations: [{ ...allocations[0], amount: '0' }, { ...allocations[1], amount: '11022' }] }));
});
test('canonical hashes ignore object-key order while retaining array order and currency', () => {
  assert.equal(canonical({ b: 2, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":2}');
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 }));
  assert.notEqual(fingerprint(['a', 'b']), fingerprint(['b', 'a']));
  assert.notEqual(fingerprint(normalize({ currency: 'USD' })), fingerprint(normalize({ currency: 'DOP' })));
});
test('normalization preserves provenance and legacy-compatible state', () => {
  const operation = normalize({ time: '23:59:59', source: { sourceId: 'batch', rowId: 'row_1' }, relations: [{ operationId: 'other', kind: 'tax_of' }] });
  assert.equal(operation.schemaVersion, 2); assert.equal(operation.monthKey, '2026-10');
  assert.equal(operation.metodoPago, 'efectivo'); assert.equal(operation.estado, 'pagado');
  assert.deepEqual(operation.source, { sourceId: 'batch', rowId: 'row_1' });
  assert.deepEqual(operation.evidence, base.evidence);
});
test('sensitive account and access information is rejected, ordinary financial concepts remain valid', () => {
  for (const concept of ['Tarjeta 4111 1111 1111 1111', 'password: supersecret', 'OTP: 123456', 'Cuenta: 123456789012', 'IBAN GB82WEST12345698765432']) assert.throws(() => normalize({ concept }));
  assert.doesNotThrow(() => normalize({ concept: 'Consulta médica por 1500 pesos; tarjeta terminada en 1234' }));
  for (const reference of ['https://example.com/token', '123456789012', 'sk-abcdefghijklmnop123456']) assert.throws(() => normalize({ evidence: [{ ...base.evidence[0], reference }] }));
});

test('document amounts remain distinct without converting approval or invoice into settlement', () => {
  const invoice = { provider: 'drive', reference: 'invoice_1', kind: 'invoice', amount: '794.41', currency: 'DOP', date: '2026-10-28', time: '12:30:00', documentReference: 'FACT-1234', sha256: 'a'.repeat(64) };
  const approval = { provider: 'gmail', reference: 'approval_1', kind: 'approval_notice', amount: '794.42', currency: 'DOP', assertedStatus: 'authorized' };
  const operation = normalize({ amount: '794.42', status: 'authorized', evidence: [invoice, approval] });
  assert.deepEqual(operation.evidence, [invoice, approval]);
  assert.equal(operation.status, 'authorized'); assert.equal(operation.estado, 'pendiente');
  assert.equal(statementEffects(operation).expenseMinor, '0');
  assert.throws(() => normalize({ amount: '794.42', evidence: [invoice, approval] }));
  assert.deepEqual(EvidenceInput.parse(invoice), invoice);
  for (const changes of [{ amount: '0', currency: 'KWD' }, { amount: '0.0001', currency: 'KWD' }, { amount: '1.001', currency: 'USD' }, { currency: 'ZZZ' }, { date: '2026-02-30' }, { time: '12:99:00' }, { sha256: 'bad' }]) assert.equal(EvidenceInput.safeParse({ ...invoice, ...changes }).success, false);
  assert.equal(EvidenceInput.parse({ ...invoice, amount: '0.001', currency: 'KWD' }).amount, '0.001');
});
test('secret scan catches unchecked account numbers, lowercase IBAN and preserves opaque IDs', () => {
  for (const concept of ['4111111111111112', 'Cuenta 123456789012', 'gb82west12345698765432', '1234 5678 9012 3456']) assert.throws(() => normalize({ concept }));
  assert.doesNotThrow(() => normalize({ accountId: '1234567890123456' }));
  assert.doesNotThrow(() => normalize({ concept: 'Pago 794.42; factura FACT-20261029-1; últimos dígitos 1234' }));
});

test('contradictory documentary status is retained but cannot prove settlement', () => {
  const contradicted = { ...base.evidence[0], kind: 'receipt', assertedStatus: 'authorized' };
  assert.throws(() => normalize({ evidence: [contradicted] }));
  const authorized = normalize({ status: 'authorized', evidence: [contradicted] });
  assert.equal(authorized.evidence[0].assertedStatus, 'authorized');
  assert.equal(normalize({ evidence: [contradicted, { ...base.evidence[0], assertedStatus: 'settled' }] }).status, 'settled');
  for (const assertedStatus of ['pending', 'reversed', 'voided']) assert.throws(() => normalize({ evidence: [{ ...base.evidence[0], assertedStatus }] }));
});
test('expense requires merchant while adjustment requires confirmed balance destination', () => {
  assert.throws(() => normalize({ merchant: '' }));
  assert.doesNotThrow(() => normalize({ operationType: 'income', merchant: '' }));
  assert.throws(() => normalize({ operationType: 'adjustment', adjustmentDirection: 'income', conceptConfirmed: true }));
  assert.doesNotThrow(() => normalize({ operationType: 'adjustment', adjustmentDirection: 'income', conceptConfirmed: true, cardId: 'card_1' }));
});

test('exported SafeText validates reasons without scanning opaque document identifiers', () => {
  assert.equal(SafeText(160).parse('  Corrección de importe según recibo  '), 'Corrección de importe según recibo');
  assert.equal(SafeText(160).safeParse('password: secret').success, false);
  assert.equal(SafeText(160).safeParse('Cuenta 1234567890123456').success, false);
});

test('all credential header and environment patterns are rejected in accounting prose',()=>{
 for(const text of ['Authorization: Basic dXNlcjpwYXNzd29yZA==','AWS_SECRET_ACCESS_KEY=syntheticCredentialabcdefghijkl','client_secret=syntheticSecret123456','Cookie: session=synthetic; second=synthetic','api_key=syntheticKeyOnlyForTests','token=syntheticTokenOnlyForTests','sessionid=syntheticSessionOnlyForTests']){
  assert.equal(SafeText(160).safeParse(text).success,false);
 }
});

test('grouped source rows preserve one exact total and unique allocation provenance', () => {
  const allocations = [{ amount: '11000', category: 'Monthly', concept: 'Monthly principal' }, { amount: '22', category: 'Tax', concept: 'Tax component' }];
  const sourceRows = [{ sourceId: 'statement_oct', rowId: 'G023', allocationIndex: 0 }, { sourceId: 'statement_oct', rowId: 'T024', allocationIndex: 1 }];
  const operation = normalize({ amount: '11022', allocations, sourceRows });
  assert.deepEqual(operation.sourceRows, sourceRows); assert.equal(operation.amountMinor, '1102200');
  assert.equal(statementEffects(operation).expenseMinor, '1102200');
  for (const rows of [[sourceRows[0], sourceRows[0]], [sourceRows[0], { ...sourceRows[1], allocationIndex: 0 }], [{ ...sourceRows[0], allocationIndex: 2 }], [{ ...sourceRows[0], allocationIndex: -1 }], [{ ...sourceRows[0], allocationIndex: 0.5 }]]) assert.throws(() => normalize({ amount: '11022', allocations, sourceRows: rows }));
  assert.throws(() => normalize({ sourceRows }));
  assert.doesNotThrow(() => normalize({ sourceRows: sourceRows.map(({ sourceId, rowId }) => ({ sourceId, rowId })) }));
});
