import { createHash } from 'node:crypto';
import { z } from 'zod';

export class DomainError extends Error {
  constructor(code, message) { super(message); this.name = 'DomainError'; this.code = code; }
}
const TYPES = ['expense', 'income', 'transfer', 'withdrawal', 'card_payment', 'reversal', 'adjustment'];
const STATUSES = ['pending', 'authorized', 'settled', 'reversed', 'voided'];
const currencies = new Set(Intl.supportedValuesOf('currency'));
function scaleFor(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
}
function hasSecret(text) {
  if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text)) return true;
  if (/\b(?:authorization|proxy-authorization|cookie|set-cookie|token|sessionid|session_id|session_key|passcode|pwd|[A-Za-z0-9_]*(?:secret|password|passwd|access_token|refresh_token|api_key)[A-Za-z0-9_]*|AWS_ACCESS_KEY_ID|contrase(?:ñ|n)a|otp|pin)\s*[:=]\s*\S+/i.test(text)) return true;
  if (/\b(?:Basic\s+[A-Za-z0-9+/=]{8,}|AIza[A-Za-z0-9_-]{25,})/i.test(text)) return true;
  if (/\b(?:sk-[A-Za-z0-9_-]{16,}|ya29\.[A-Za-z0-9_.-]{12,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/.test(text)) return true;
  if (/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/i.test(text)) return true;
  if (/\b(?:bearer\s+[\w.-]{12,}|(?:password|contrase(?:ñ|n)a|access[_ -]?token|api[_ -]?key|secret|pin|otp|c[oó]digo\s+de\s+acceso)\s*[:=]\s*\S+|(?:cuenta|account)(?:\s+(?:number|n[uú]mero|no\.?))?\s*[:=#]\s*[\d -]{10,})/i.test(text)) return true;
  // Documentary prose must never contain complete bank/card numbers, valid checksum or not.
  // Internal account/document IDs use a separate schema and are not scanned as prose.
  return /(?<![A-Za-z0-9])(?:\d[ -]?){9,18}\d(?![A-Za-z0-9])/.test(text);
}
export const redactSensitiveText = value => typeof value==='string' && hasSecret(value) ? '[dato sensible omitido]' : value;
export const SafeText = max => z.string().trim().max(max).refine(s => !hasSecret(s), 'No incluyas credenciales ni números completos de cuentas o tarjetas');
const safeText = SafeText;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const decimal = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d+)?$/, 'Usa un importe decimal como texto, sin exponentes ni separadores').max(32);
function minorUnits(amount, scale) {
  const [whole, fraction = ''] = amount.split('.');
  if (fraction.length > scale) throw new DomainError('INVALID_PRECISION', 'El importe excede los decimales permitidos para la moneda');
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0') || '0');
}
const currencyInput = z.string().refine(s => currencies.has(s) && !['XXX', 'XTS'].includes(s), 'Moneda ISO 4217 no admitida');
const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const d = new Date(`${s}T12:00:00Z`); return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
}, 'Fecha inválida');
const timeInput = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);
export const EvidenceInput = z.object({
  provider: z.enum(['drive', 'gmail', 'storage', 'manual']),
  reference: safeText(256).min(1).regex(/^[A-Za-z0-9_./-]+$/, 'Usa una referencia interna, no una URL ni credenciales').refine(s => !/^\d{10,}$/.test(s), 'No uses un número completo de cuenta como referencia'),
  kind: z.enum(['invoice', 'receipt', 'approval_notice', 'settlement', 'statement', 'manual_confirmation', 'source_row']),
  assertedStatus: z.enum(STATUSES).optional(), sourceId: id.optional(), rowId: id.optional(),
  amount: decimal.optional(), currency: currencyInput.optional(), date: dateInput.optional(), time: timeInput.optional(),
  documentReference: safeText(100).optional(), sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.amount === undefined) return;
  try {
    const scale = value.currency ? scaleFor(value.currency) : (value.amount.split('.')[1]?.length || 0);
    const amount = minorUnits(value.amount, scale);
    if (amount <= 0n || amount > 1000000000n * 10n ** BigInt(scale)) ctx.addIssue({ code: 'custom', message: 'Importe documental fuera de rango', path: ['amount'] });
  } catch (error) { ctx.addIssue({ code: 'custom', message: error.message, path: ['amount'] }); }
});
export const OperationInput = z.object({
  requestId: z.string().uuid(), operationType: z.enum(TYPES), amount: decimal,
  currency: currencyInput, date: dateInput, time: timeInput.optional(),
  merchant: safeText(120).default(''), category: safeText(80).min(1), concept: safeText(160).min(1),
  conceptConfirmed: z.boolean().default(false), paymentMethod: z.enum(['cash', 'card', 'transfer']),
  status: z.enum(['pending', 'authorized', 'settled']),
  accountId: id.optional(), cardId: id.optional(), sourceAccountId: id.optional(), destinationAccountId: id.optional(),
  ownTransfer: z.boolean().optional(), reference: safeText(100).optional(), linkedOperationId: id.optional(),
  adjustmentDirection: z.enum(['income', 'expense']).optional(), evidence: z.array(EvidenceInput).max(10).default([]),
  source: z.object({ sourceId: id, rowId: id }).strict().optional(),
  sourceRows: z.array(z.object({ sourceId: id, rowId: id, allocationIndex: z.number().int().nonnegative().optional() }).strict()).min(1).max(20).optional(),
  allocations: z.array(z.object({ amount: decimal, category: safeText(80).min(1), concept: safeText(160).min(1) }).strict()).min(1).max(20).optional(),
  relations: z.array(z.object({ operationId: id, kind: z.enum(['same_payment', 'tax_of', 'settles', 'reverses']) }).strict()).max(10).optional(),
}).strict().superRefine((value, ctx) => {
  const fail = (message, path = []) => ctx.addIssue({ code: 'custom', message, path });
  if (currencies.has(value.currency) && !['XXX', 'XTS'].includes(value.currency)) {
    try {
      const scale = scaleFor(value.currency), total = minorUnits(value.amount, scale);
      if (total <= 0n || total > 1000000000n * 10n ** BigInt(scale)) fail('El importe debe ser positivo y no exceder 1000000000', ['amount']);
      if (value.allocations) {
        const parts = value.allocations.map(a => minorUnits(a.amount, scale));
        if (parts.some(n => n <= 0n) || parts.reduce((a, b) => a + b, 0n) !== total) fail('Las asignaciones positivas deben sumar exactamente el importe total', ['allocations']);
      }
    } catch (error) { fail(error.message, ['amount']); }
  }
  if (value.sourceRows) {
    const rows = new Set(), allocationIndices = new Set();
    for (const [index, row] of value.sourceRows.entries()) {
      const key = JSON.stringify([row.sourceId, row.rowId]);
      if (rows.has(key)) fail('Las filas de origen deben ser únicas', ['sourceRows', index]);
      rows.add(key);
      if (row.allocationIndex !== undefined) {
        if (!value.allocations || row.allocationIndex >= value.allocations.length) fail('La fila debe referenciar una asignación existente', ['sourceRows', index, 'allocationIndex']);
        if (allocationIndices.has(row.allocationIndex)) fail('Una asignación solo puede vincularse a una fila de origen', ['sourceRows', index, 'allocationIndex']);
        allocationIndices.add(row.allocationIndex);
      }
    }
  }
  if (value.operationType === 'expense') {
    if (!value.merchant) fail('Un gasto requiere el comercio o beneficiario confirmado', ['merchant']);
    if (value.paymentMethod === 'card' && !value.cardId) fail('Una compra con tarjeta requiere cardId');
    if (value.paymentMethod === 'transfer' && (!(value.accountId || value.sourceAccountId) || !value.conceptConfirmed)) fail('El gasto por transferencia requiere cuenta y concepto confirmado');
  }
  if (['transfer', 'withdrawal'].includes(value.operationType) && (!value.ownTransfer || !value.sourceAccountId || !value.destinationAccountId || value.sourceAccountId === value.destinationAccountId)) fail('El movimiento propio requiere dos cuentas diferentes y ownTransfer=true');
  if (value.operationType === 'card_payment' && (!value.cardId || !value.sourceAccountId)) fail('El pago de tarjeta requiere tarjeta y cuenta de origen');
  if (value.operationType === 'reversal' && !value.linkedOperationId) fail('La reversión requiere linkedOperationId');
  if (value.operationType === 'adjustment' && (!value.adjustmentDirection || !value.conceptConfirmed || !(value.accountId || value.cardId))) fail('El ajuste requiere dirección, cuenta o tarjeta y concepto confirmado');
  if (value.status === 'settled' && !value.evidence.some(e => ['settlement', 'statement', 'receipt', 'manual_confirmation'].includes(e.kind) && (!e.assertedStatus || e.assertedStatus === 'settled'))) fail('La liquidación requiere evidencia de pago; una autorización no basta');
});

export function normalizeOperation(input) {
  const parsed = OperationInput.safeParse(input);
  if (!parsed.success) throw new DomainError('INVALID_OPERATION', parsed.error.issues.map(i => `${i.path.join('.') || 'operation'}: ${i.message}`).join('; '));
  const value = parsed.data, moneyScale = scaleFor(value.currency), amountMinor = minorUnits(value.amount, moneyScale).toString();
  const amountDecimal = moneyScale ? `${amountMinor.slice(0, -moneyScale) || '0'}.${amountMinor.padStart(moneyScale + 1, '0').slice(-moneyScale)}` : amountMinor;
  return { ...value, schemaVersion: 2, type: value.operationType, amount: Number(amountDecimal), amountDecimal, amountMinor, moneyScale,
    monthKey: value.date.slice(0, 7), metodoPago: { cash: 'efectivo', card: 'tarjeta', transfer: 'transferencia' }[value.paymentMethod],
    estado: value.status === 'settled' ? 'pagado' : 'pendiente' };
}
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonical(item) ?? 'null').join(',')}]`;
  return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
export function fingerprint(value) { return createHash('sha256').update(canonical(value)).digest('hex'); }
export function statementEffects(operation) {
  let incomeMinor = '0', expenseMinor = '0';
  if (operation.status === 'settled') {
    const type = operation.operationType === 'adjustment' ? operation.adjustmentDirection : operation.operationType;
    if (type === 'income') incomeMinor = operation.amountMinor;
    if (type === 'expense') expenseMinor = operation.amountMinor;
  }
  return { currency: operation.currency, incomeMinor, expenseMinor };
}
export function transitionAllowed(from, to) {
  if (!STATUSES.includes(from) || !STATUSES.includes(to)) return false;
  if (from === to) return true;
  return ({ pending: ['authorized', 'settled', 'voided'], authorized: ['settled', 'voided'], settled: ['reversed'], reversed: [], voided: [] })[from].includes(to);
}
