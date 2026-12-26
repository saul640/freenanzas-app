export * from '../../functions/ledgerAmounts.js';
import { getTransactionMoney, getOperationType, getAccountingEffect, isLedgerTransaction, isLegacyUnposted } from '../../functions/ledgerAmounts.js';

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
// An annulled, pending or reversed entry retains its original amount for
// review. A sign would imply a second change to the posted balance.
const statusNames = new Map([
    ['pending','Pendiente'],['pendiente','Pendiente'],['autorizado','Autorizado'],['autorizada','Autorizado'],['authorized','Autorizado'],
    ['paid_by_installments','Saldado por abonos'],['parcial','Pago parcial'],['settled','Liquidado'],
    ['pagado','Pagado'],['recibido','Recibido'],['contabilizado','Contabilizado'],
    ...['void','voided','anulado','anulada','cancelled','canceled','cancelado','cancelada'].map(s=>[s,'Anulado']),
    ...['reversed','reverted','revertido','revertida','reversado','reversada'].map(s=>[s,'Revertido']),
]);
export function getTransactionStatus(tx) {
    const values = (isLedgerTransaction(tx) ? [tx.status] : [tx.status,tx.estado])
        .filter(v=>typeof v === 'string' && v.trim()).map(v=>v.trim().toLowerCase());
    const status = values.find(value=>isLegacyUnposted({status:value})) ?? values[0];
    return statusNames.get(status) || (status ? 'Por revisar' : '');
}
export function movementStatusSuffix(tx) {
    const status = getTransactionStatus(tx);
    return status && !['Liquidado','Contabilizado','Pagado','Recibido'].includes(status) ? ' · '+status : '';
}
export function getTransactionSign(tx) {
    if (isLedgerTransaction(tx) ? tx.status !== 'settled' : isLegacyUnposted(tx)) return '';
    const type = getOperationType(tx);
    return type === 'income' ? '+ ' : type === 'expense' ? '- ' : '';
}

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
