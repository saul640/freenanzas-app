import { getTransactionCalendarParts } from './date.js';
import { projectPostedTransactions } from './accounting.js';

const toAmount = (value) => {
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : 0;
};

export const getTransactionMonthKey = (transaction) => {
    if (/^\d{4}-\d{2}$/.test(transaction?.monthKey || '')) {
        return transaction.monthKey;
    }

    const parts = getTransactionCalendarParts(transaction);
    return parts ? `${parts.year}-${String(parts.month + 1).padStart(2, '0')}` : null;
};

const getMonthlyEffectTransactions = (transactions, monthKey, type, currency) => projectPostedTransactions(transactions, currency).filter(tx => tx.type === type && getTransactionMonthKey(tx) === monthKey);
export const getMonthlyExpenseTransactions = (transactions, monthKey, currency = 'DOP') => getMonthlyEffectTransactions(transactions, monthKey, 'expense', currency);
export const getMonthlyIncomeTransactions = (transactions, monthKey, currency = 'DOP') => getMonthlyEffectTransactions(transactions, monthKey, 'income', currency);

export const getRecurringBudgetOverview = (recurring, monthKey) => {
    const items = recurring
        .filter((item) => item.active && !item.isDeleted)
        .filter((item) => !item.startDate || item.startDate.slice(0, 7) <= monthKey)
        .map((item) => ({
            ...item,
            amount: toAmount(item.amount),
            isPaid: (item.paidMonths || []).includes(monthKey),
        }))
        .map((item) => {
            const paidAmount = item.isPaid
                ? item.amount
                : Math.min(toAmount(item.pagos_abonados), item.amount);
            return {
                ...item,
                paidAmount,
                pendingAmount: Math.max(item.amount - paidAmount, 0),
                status: item.isPaid ? 'paid' : paidAmount > 0 ? 'partial' : 'pending',
            };
        });

    return {
        items,
        totalCommitted: items.reduce((sum, item) => sum + item.amount, 0),
        totalPaid: items.reduce((sum, item) => sum + item.paidAmount, 0),
        totalPending: items.reduce((sum, item) => sum + item.pendingAmount, 0),
    };
};
