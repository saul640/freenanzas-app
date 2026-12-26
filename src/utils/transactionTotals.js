import { getAccountingEffect, projectPostedTransactions, summarizeTransactions } from './accounting.js';

// Compatibility amounts for the app's existing DOP charts. Exact multi-currency
// totals and export labels are owned by accounting.js.
export const getTransactionAmountMinor = (transaction) => {
  if (transaction.accountingProjection && /^-?\d+$/.test(transaction.accountingProjectionMinor || '')) return Number(transaction.accountingProjectionMinor);
  const effect = getAccountingEffect(transaction);
  if (!effect || effect.currency !== 'DOP') return 0;
  const minor = effect.incomeMinor || effect.expenseMinor;
  if (effect.scale > 2 && minor % 10n ** BigInt(effect.scale - 2) !== 0n) return 0;
  const cents = effect.scale <= 2 ? minor * 10n ** BigInt(2 - effect.scale) : minor / 10n ** BigInt(effect.scale - 2);
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) && cents >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(cents) : 0;
};
export const getTransactionAmount = transaction => getTransactionAmountMinor(transaction) / 100;
export const sumTransactionAmounts = (transactions = []) => transactions.reduce((sum, transaction) => sum + getTransactionAmountMinor(transaction), 0) / 100;
export const calculateTransactionTotals = (transactions = []) => {
  const group = summarizeTransactions(transactions).find(item => item.currency === 'DOP');
  const result = {};
  for (const field of ['income', 'expense', 'savings', 'spendingExpense', 'available']) result[field] = group ? Number(group[`${field}Minor`]) / (10 ** group.scale) : 0;
  result.total = result.available;
  const posted = projectPostedTransactions(transactions);
  result.unclassifiedCount = posted.filter(tx => !tx.category || tx.category.trim().toLowerCase() === 'sin clasificar').length;
  result.unclassifiedExpenseCount = posted.filter(tx => tx.type === 'expense' && (!tx.category || tx.category.trim().toLowerCase() === 'sin clasificar')).length;
  return result;
};
