// Money is aggregated as integer minor units. Currency groups never imply FX.
const INTEGER = /^-?\d+$/;
const isIntegerString = value => typeof value === 'string' && INTEGER.test(value);
const LEGACY_UNPOSTED = new Set(['paid_by_installments', 'pendiente', 'pending', 'authorized', 'autorizado', 'autorizada', 'void', 'voided', 'anulado', 'anulada', 'cancelled', 'canceled', 'cancelado', 'cancelada', 'reversed', 'reverted', 'revertido', 'revertida', 'reversado', 'reversada']);
const CARD_PAYMENTS = new Set(['credit_card']);
const TYPES = { loan_payment: 'Pago de préstamo', income: 'Ingreso', expense: 'Gasto', transfer: 'Transferencia propia', withdrawal: 'Retiro', card_payment: 'Pago de tarjeta', reversal: 'Reversión', adjustment: 'Ajuste' };
export const isLedgerTransaction = (tx) => tx?.schemaVersion === 2;
export const getOperationType = (tx) => isLedgerTransaction(tx) ? tx.operationType || tx.type : CARD_PAYMENTS.has(tx?.paymentSourceType) ? 'card_payment' : tx?.paymentSourceType === 'loan' && Number.isSafeInteger(tx.principalMinor) ? 'loan_payment' : tx?.type;
export const getOperationLabel = (tx) => TYPES[getOperationType(tx)] || 'Movimiento';
export const getTransactionCurrency = (tx) => typeof tx?.currency === 'string' && /^[A-Z]{3}$/.test(tx.currency) ? tx.currency : null;

export const getTransactionMoney = (tx) => {
    const currency = getTransactionCurrency(tx);
    if (isLedgerTransaction(tx)) {
        const scale = tx.moneyScale;
        if (!currency || !Number.isInteger(scale) || scale < 0 || scale > 6 || !isIntegerString(tx.amountMinor)) return null;
        return { currency, scale, minor: BigInt(tx.amountMinor) };
    }
    // Legacy records retain their numeric amount; missing currency stays explicit.
    if (Number.isSafeInteger(tx?.amountMinor) && tx.amountMinor >= 0) return { currency, scale: 2, minor: BigInt(tx.amountMinor) };
    const text = String(tx?.amount ?? '');
    if (!/^-?\d+(\.\d{1,6})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.replace('-', '').split('.');
    const scale = Math.max(2, fraction.length);
    const minor = BigInt(whole + fraction.padEnd(scale, '0')) * (text.startsWith('-') ? -1n : 1n);
    return { currency, scale, minor };
};

export const isLegacyUnposted = tx => [tx.estado, tx.status].some(value => typeof value === 'string' && LEGACY_UNPOSTED.has(value.trim().toLowerCase()));
export const getAccountingEffect = (tx) => {
    const money = getTransactionMoney(tx);
    if (!money) return null;
    const zero = { ...money, incomeMinor: 0n, expenseMinor: 0n };
    const type = getOperationType(tx);
    if (!isLedgerTransaction(tx) && isLegacyUnposted(tx)) return zero;
    if (type === 'loan_payment' && !isLedgerTransaction(tx)) {
        const interest = Number.isSafeInteger(tx.interestMinor) && tx.interestMinor >= 0 ? BigInt(tx.interestMinor) : 0n;
        return { ...zero, expenseMinor: interest };
    }
    if (isLedgerTransaction(tx)) {
        if (!['settled', 'reversed'].includes(tx.status)) return zero;
        if (tx.accountingEffect || type === 'reversal' || type === 'adjustment') {
            const effect = tx.accountingEffect;
            if (!effect || !isIntegerString(effect.incomeMinor) || !isIntegerString(effect.expenseMinor)) return zero;
            return { ...money, incomeMinor: BigInt(effect.incomeMinor), expenseMinor: BigInt(effect.expenseMinor) };
        }
    }
    return { ...money, incomeMinor: type === 'income' ? money.minor : 0n, expenseMinor: type === 'expense' ? money.minor : 0n };
};

// A row may be replaced by a different currency or scale. Keep a histogram
// so removing the last high-precision row restores the original visible scale.
const fields = ['incomeMinor', 'expenseMinor', 'savingsMinor'];
export const isUnclassified = tx => !tx.category || String(tx.category).trim().toLowerCase() === 'sin clasificar';
export function addEffect(groups, tx, direction = 1) {
    const effect = getAccountingEffect(tx);
    if (!effect) return;
    const key = effect.currency || 'UNKNOWN';
    let group = groups.get(key);
    if (!group) {
        group = { currency: effect.currency, missingCurrency: !effect.currency, scale: effect.scale,
            scaleCounts: Array(7).fill(0), unclassifiedCount: 0, incomeMinor: 0n, expenseMinor: 0n, savingsMinor: 0n };
        groups.set(key, group);
    }
    const scale = Math.max(group.scale, effect.scale);
    if (group.scale !== scale) {
        for (const field of fields) group[field] *= 10n ** BigInt(scale - group.scale);
        group.scale = scale;
    }
    group.scaleCounts[effect.scale] += direction;
    if (group.scaleCounts[effect.scale] < 0) throw new RangeError('Recalcular el resumen de movimientos');
    if (isUnclassified(tx)) group.unclassifiedCount += direction;
    const multiplier = BigInt(direction) * 10n ** BigInt(scale - effect.scale);
    group.incomeMinor += effect.incomeMinor * multiplier;
    group.expenseMinor += effect.expenseMinor * multiplier;
    if (['ahorro', 'ahorro e inversión'].includes(String(tx.category || '').toLowerCase())) group.savingsMinor += effect.expenseMinor * multiplier;
    if (!group.scaleCounts[scale]) {
        const next = group.scaleCounts.findLastIndex(n => n > 0);
        if (next < 0) groups.delete(key);
        else {
            for (const field of fields) group[field] /= 10n ** BigInt(scale - next);
            group.scale = next;
        }
    }
}

export function serializeBalances(groups, includeCounts = false) {
    return Array.from(groups.values(), group => ({
        currency: group.currency, missingCurrency: group.missingCurrency, scale: group.scale,
        incomeMinor: String(group.incomeMinor), expenseMinor: String(group.expenseMinor), savingsMinor: String(group.savingsMinor),
        spendingExpenseMinor: String(group.expenseMinor - group.savingsMinor),
        availableMinor: String(group.incomeMinor - group.expenseMinor),
        ...(includeCounts ? { scaleCounts: group.scaleCounts, unclassifiedCount: group.unclassifiedCount } : {}),
    }));
}

export function restoreBalances(balances) {
    return new Map(balances.map(balance => [balance.currency || 'UNKNOWN', {
        ...balance, scaleCounts: [...balance.scaleCounts],
        incomeMinor: BigInt(balance.incomeMinor), expenseMinor: BigInt(balance.expenseMinor), savingsMinor: BigInt(balance.savingsMinor),
    }]));
}

export const summarizeTransactions = transactions => {
    const groups = new Map();
    for (const tx of transactions) addEffect(groups, tx);
    return serializeBalances(groups);
};
