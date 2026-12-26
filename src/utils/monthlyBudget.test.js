import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getMonthlyExpenseTransactions,
    getMonthlyIncomeTransactions,
    getRecurringBudgetOverview,
    getTransactionMonthKey,
} from './monthlyBudget.js';

test('identifica el mes de pagos automáticos y fechas locales', () => {
    assert.equal(getTransactionMonthKey({ monthKey: '2026-07' }), '2026-07');
    assert.equal(getTransactionMonthKey({ date: '2026-07-30' }), '2026-07');
    assert.equal(getTransactionMonthKey({ date: 'fecha-invalida' }), null);
});

test('incluye todo gasto realizado en el presupuesto mensual', () => {
    const transactions = [
        { id: 'manual', currency: 'DOP', type: 'expense', amount: 100, date: '2026-07-02' },
        { id: 'automatico', currency: 'DOP', type: 'expense', amount: 250, monthKey: '2026-07', automaticPayment: true },
        { id: 'sin-moneda', type: 'expense', amount: 50, date: '2026-07-02' },
        { id: 'tarjeta', type: 'expense', currency: 'DOP', amount: 50, paymentSourceType: 'credit_card', date: '2026-07-02' },
        { id: 'pendiente-v2', schemaVersion: 2, type: 'expense', status: 'authorized', currency: 'DOP', moneyScale: 2, amountMinor: '100', date: '2026-07-02' },
        { id: 'otro-mes', type: 'expense', amount: 80, date: '2026-06-30' },
        { id: 'ingreso', type: 'income', amount: 1000, date: '2026-07-15' },
        { id: 'pago-usd', type: 'expense', amount: 25, currency: 'USD', date: '2026-07-15' },
    ];

    assert.deepEqual(
        getMonthlyExpenseTransactions(transactions, '2026-07').map((item) => item.id),
        ['manual', 'automatico'],
    );
});

test('resume recurrentes activos como pagados y pendientes', () => {
    const overview = getRecurringBudgetOverview([
        { id: 'luz', active: true, amount: 2000, startDate: '2026-01-10', paidMonths: ['2026-07'] },
        { id: 'internet', active: true, amount: 1800, pagos_abonados: 300, startDate: '2026-02-05', paidMonths: [] },
        { id: 'futuro', active: true, amount: 900, startDate: '2026-08-01', paidMonths: [] },
        { id: 'borrado', active: true, isDeleted: true, amount: 500, paidMonths: [] },
    ], '2026-07');

    assert.equal(overview.items.length, 2);
    assert.equal(overview.totalCommitted, 3800);
    assert.equal(overview.totalPaid, 2300);
    assert.equal(overview.totalPending, 1500);
    assert.equal(overview.items[1].status, 'partial');
});


test('presupuesto aplica efectos contabilizados y reversiones en su propio mes', () => {
    const base = { schemaVersion: 2, currency: 'DOP', moneyScale: 2, amountMinor: '1000', amount: 10, date: '2026-07-02' };
    const original = { ...base, type: 'expense', status: 'reversed', accountingEffect: { incomeMinor: '0', expenseMinor: '1000' } };
    const reversal = { ...base, type: 'reversal', status: 'settled', accountingEffect: { incomeMinor: '0', expenseMinor: '-1000' } };
    assert.equal(getMonthlyExpenseTransactions([original, reversal], '2026-07').reduce((sum, item) => sum + item.amount, 0), 0);
    assert.equal(original.amount, 10);
    assert.equal(getMonthlyExpenseTransactions([reversal], '2026-07')[0].amount, -10);
});


test('ingresos del presupuesto separan moneda y excluyen autorizaciones', () => {
    const base = { schemaVersion: 2, type: 'income', status: 'settled', currency: 'DOP', moneyScale: 2, amountMinor: '1234', amount: 12.34, date: '2026-07-02' };
    const income = getMonthlyIncomeTransactions([base, { ...base, currency: 'USD' }, { ...base, status: 'authorized' }, { type: 'income', amount: 99, date: '2026-07-02' }], '2026-07');
    assert.equal(income.length, 1);
    assert.equal(income[0].amount, 12.34);
});
