import { getTransactionCalendarParts } from './date.js';
import { projectPostedTransactions } from './accounting.js';

import { occurrences, cents } from '../../functions/calendar.js';

export const getTransactionMonthKey = (transaction) => {
    const entered = getTransactionCalendarParts({ date: transaction?.date });
    if (entered) return transaction.date.slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(transaction?.monthKey || '')) {
        return transaction.monthKey;
    }

    const parts = getTransactionCalendarParts(transaction);
    return parts ? `${parts.year}-${String(parts.month + 1).padStart(2, '0')}` : null;
};

const getMonthlyEffectTransactions = (transactions, monthKey, type, currency) => projectPostedTransactions(transactions, currency).filter(tx => tx.type === type && getTransactionMonthKey(tx) === monthKey);
export const getMonthlyExpenseTransactions = (transactions, monthKey, currency = 'DOP') => getMonthlyEffectTransactions(transactions, monthKey, 'expense', currency);
export const getMonthlyIncomeTransactions = (transactions, monthKey, currency = 'DOP') => getMonthlyEffectTransactions(transactions, monthKey, 'income', currency);

export const getRecurringBudgetOverview = (recurring, monthKey, currency = 'DOP') => {
    const items = recurring.filter(r => r.active && (r.currency || 'DOP') === currency).flatMap(item => {
        const dates = occurrences(item, monthKey);
        if (!dates.length) return [];
        const amount = dates.reduce((sum, d) => sum + cents(d.amount), 0) / 100;
        const paidAmount = dates.reduce((sum, d) => sum + cents(d.paidAmount), 0) / 100;
        const pendingAmount = (cents(amount) - cents(paidAmount)) / 100;
        const isPaid = dates.every(d => d.paid);
        return [{ ...item, dates, amount, paidAmount, pendingAmount, isPaid,
            status: isPaid ? 'paid' : paidAmount > 0 ? 'partial' : 'pending' }];
    });
    const total = field => items.reduce((sum, item) => sum + cents(item[field]), 0) / 100;
    return { items, totalCommitted: total('amount'), totalPaid: total('paidAmount'), totalPending: total('pendingAmount') };
};
