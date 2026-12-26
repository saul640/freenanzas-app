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

export const summarizeTransactions = (transactions) => {
    const groups = new Map();
    for (const tx of transactions) {
        const effect = getAccountingEffect(tx);
        if (!effect) continue;
        const key = effect.currency || 'UNKNOWN';
        let group = groups.get(key);
        if (!group) {
            group = { currency: effect.currency, missingCurrency: !effect.currency, scale: effect.scale, incomeMinor: 0n, expenseMinor: 0n, savingsMinor: 0n };
            groups.set(key, group);
        }
        const scale = Math.max(group.scale, effect.scale);
        if (scale !== group.scale) {
            for (const field of ['incomeMinor', 'expenseMinor', 'savingsMinor']) group[field] *= 10n ** BigInt(scale - group.scale);
            group.scale = scale;
        }
        const multiplier = 10n ** BigInt(scale - effect.scale);
        group.incomeMinor += effect.incomeMinor * multiplier;
        group.expenseMinor += effect.expenseMinor * multiplier;
        if (['ahorro', 'ahorro e inversión'].includes((tx.category || '').toLowerCase())) group.savingsMinor += effect.expenseMinor * multiplier;
    }
    return [...groups.values()].map(group => ({
        ...group,
        incomeMinor: String(group.incomeMinor), expenseMinor: String(group.expenseMinor), savingsMinor: String(group.savingsMinor),
        spendingExpenseMinor: String(group.expenseMinor - group.savingsMinor),
        availableMinor: String(group.incomeMinor - group.expenseMinor),
    }));
};

export const formatMinorMoney = (minor, scale, currency) => {
    const value = BigInt(minor);
    const digits = String(value < 0n ? -value : value).padStart(scale + 1, '0');
    const whole = (scale ? digits.slice(0, -scale) : digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${currency || 'Moneda sin registrar'} ${value < 0n ? '-' : ''}${whole}${scale ? `.${digits.slice(-scale)}` : ''}`;
};
export const formatTransactionMoney = (tx) => {
    const money = getTransactionMoney(tx);
    return money ? formatMinorMoney(money.minor, money.scale, money.currency) : 'Monto no válido';
};
export const getTransactionSign = (tx) => getOperationType(tx) === 'income' ? '+ ' : getOperationType(tx) === 'expense' ? '- ' : '';

// Compatibility view for existing DOP-only charts and recommendations. These
// copies are never persisted or passed to an edit/payment action.
export const projectPostedTransactions = (transactions, currency = 'DOP') => transactions.flatMap(tx => {
    const effect = getAccountingEffect(tx);
    if (!effect || effect.currency !== currency) return [];
    return ['income', 'expense'].flatMap(type => {
        const minor = effect[`${type}Minor`];
        const minorAtTwo = effect.scale <= 2 ? minor * 10n ** BigInt(2 - effect.scale) : minor / 10n ** BigInt(effect.scale - 2);
        // Old charts have two decimal numeric inputs; keep exact totals in the
        // currency-aware summary and exclude values these charts cannot express.
        if (minor === 0n || (effect.scale > 2 && minor % 10n ** BigInt(effect.scale - 2) !== 0n) || minorAtTwo > BigInt(Number.MAX_SAFE_INTEGER) || minorAtTwo < BigInt(Number.MIN_SAFE_INTEGER)) return [];
        return [{ ...tx, type, amount: Number(minorAtTwo) / 100, accountingProjectionMinor: String(minorAtTwo), accountingProjection: true }];
    });
});
