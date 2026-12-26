import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeTransactions, getAccountingEffect, formatTransactionMoney, getOperationType, projectPostedTransactions, getTransactionStatus, getTransactionSign, movementStatusSuffix } from './accounting.js';
const tx = (extra = {}) => ({ schemaVersion: 2, operationType: 'expense', status: 'settled', currency: 'DOP', moneyScale: 2, amountMinor: '10', ...extra });
test('aggregates minor units exactly without converting currencies or legacy unknown money', () => {
    const groups = summarizeTransactions([tx(), tx({ amountMinor: '20' }), tx({ currency: 'USD', amountMinor: '300' }), { type: 'expense', amount: 2.5 }, tx({ amountMinor: '900719925474099300' })]);
    assert.equal(groups[0].expenseMinor, '900719925474099330');
    assert.equal(groups[1].expenseMinor, '300');
    assert.equal(groups[2].currency, null);
    assert.equal(groups[2].missingCurrency, true);
    assert.equal(formatTransactionMoney(tx({ currency: 'USD', amountMinor: '105' })), 'USD 1.05');
});
test('only posted v2 effects count; transfers withdrawals and card payments are neutral', () => {
    for (const status of ['pending', 'authorized', 'voided']) assert.equal(getAccountingEffect(tx({ status, accountingEffect: { incomeMinor: '0', expenseMinor: '100' } })).expenseMinor, 0n);
    for (const operationType of ['transfer', 'withdrawal', 'card_payment', 'reversal', 'adjustment']) assert.equal(getAccountingEffect(tx({ operationType })).expenseMinor, 0n);
    for (const paymentSourceType of ['credit_card']) {
        assert.equal(getOperationType({ paymentSourceType, type: 'expense' }), 'card_payment');
        assert.equal(getAccountingEffect({ paymentSourceType, type: 'expense', amount: 100 }).expenseMinor, 0n);
    }
    // Paying a purchase with a card is still the original expense.
    assert.equal(getAccountingEffect({ type: 'expense', amount: 100, metodoPago: 'tarjeta' }).expenseMinor, 10000n);
});
test('immutable original effect plus linked reversal cancels exactly', () => {
    const original = tx({ status: 'reversed', accountingEffect: { incomeMinor: '0', expenseMinor: '10' } });
    const reversal = tx({ operationType: 'reversal', accountingEffect: { incomeMinor: '0', expenseMinor: '-10' } });
    assert.equal(summarizeTransactions([original, reversal])[0].expenseMinor, '0');
    assert.equal(summarizeTransactions([reversal])[0].expenseMinor, '-10');
    assert.equal(getAccountingEffect(tx({ operationType: 'reversal', accountingEffect: { incomeMinor: '0', expenseMinor: '1.5' } })).expenseMinor, 0n);
    assert.equal(getAccountingEffect({ type: 'expense', amount: 1, accountingEffect: { incomeMinor: '0', expenseMinor: '999' } }).expenseMinor, 100n);
});
test('rejects invalid v2 money and rescales legacy groups without rounding', () => {
    assert.equal(getAccountingEffect(tx({ currency: '' })), null);
    assert.equal(getAccountingEffect(tx({ amountMinor: '1.5' })), null);
    const [group] = summarizeTransactions([{ type: 'expense', currency: 'DOP', amount: '1.001' }, tx()]);
    assert.equal(group.expenseMinor, '1101');
    assert.equal(group.scale, 3);
});


test('legacy charts receive only explicit DOP posted effects and preserve original records', () => {
    const purchase = tx({ amountMinor: '125', accountingEffect: { incomeMinor: '0', expenseMinor: '125' } });
    const reversal = tx({ operationType: 'reversal', amountMinor: '125', accountingEffect: { incomeMinor: '0', expenseMinor: '-125' } });
    const views = projectPostedTransactions([purchase, reversal, tx({ currency: 'USD' }), tx({ status: 'pending' }), { type: 'expense', amount: 99 }]);
    assert.deepEqual(views.map(item => item.amount), [1.25, -1.25]);
    assert.equal(purchase.accountingProjection, undefined);
    assert.equal(reversal.amountMinor, '125');
    assert.deepEqual(projectPostedTransactions([tx({ amountMinor: '900719925474099300' })]), []);
});


test('all views exclude explicit legacy non-posted states without inferring from past dates', () => {
    for (const field of ['estado', 'status']) {
        for (const status of ['pendiente', 'pending', 'authorized', 'autorizado', 'void', 'voided', 'anulado', 'reversed', 'reverted', 'revertido']) {
            const original = { type: 'expense', currency: 'DOP', amount: 100, date: '2000-01-01', [field]: status };
            const before = JSON.stringify(original);
            assert.equal(getAccountingEffect(original).expenseMinor, 0n, `${field}=${status}`);
            assert.equal(summarizeTransactions([original])[0].expenseMinor, '0');
            assert.deepEqual(projectPostedTransactions([original]), []);
            assert.equal(JSON.stringify(original), before);
        }
    }
    assert.equal(getAccountingEffect({ type: 'expense', currency: 'DOP', amount: 100, estado: 'pagado' }).expenseMinor, 10000n);
});

test('Los importes en revisión conservan el estado sin aparentar un nuevo gasto', () => {
    for (const [row, expected] of [
        [tx({status:'reversed'}), 'Revertido'],[tx({status:'authorized'}),'Autorizado'],
        [{type:'income',estado:'Anulada'},'Anulado'],[{type:'expense',estado:'pagado',status:'voided'},'Anulado'],
        [{type:'expense',estado:'pendiente'},'Pendiente'],[{type:'expense',status:'paid_by_installments'},'Saldado por abonos'],
    ]) {
        assert.equal(getTransactionSign(row),'');
        assert.equal(getTransactionStatus(row),expected);
        assert.equal(movementStatusSuffix(row),' · '+expected);
    }
    assert.equal(getTransactionSign(tx()),'- ');
    assert.equal(movementStatusSuffix(tx()),'');
    assert.equal(getTransactionSign({type:'income'}),'+ ');
});
