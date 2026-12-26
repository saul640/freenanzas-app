import { syncOverview } from './ledgerOverview.js';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { cents, loanPaid, occurrences, validDate } from './calendar.js';
import { fingerprint } from './mcp/accounting-domain.js';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const date = z.string().refine(validDate);
const money = z.number().int().positive().max(100_000_000_000_000);
const currency = z.enum(['DOP','USD']);
const text = max => z.string().trim().max(max).default('');
const command = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('save'), transactionId: id.optional(), revision: z.number().int().nonnegative().default(0),
    type: z.enum(['income','expense']), amountMinor: money, currency, date, cardId: id.optional(),
    category: z.string().trim().min(1).max(100), note: text(500), merchant: text(120), rnc: text(32),
    ticketNumber: text(80), operator: text(80), location: text(160), details: text(1000),
  }),
  z.strictObject({ action: z.literal('card'), date, cardId: id, currency, amountMinor: money, expectedBalance: money }),
  z.strictObject({ action: z.literal('loan'), date, currency: currency.default('DOP'), sourceId: id, expectedBalance: money, expectedInstallment: money,
    interestMinor: z.number().int().nonnegative().default(0) }),
  z.strictObject({ action: z.literal('recurring'), date, currency: currency.default('DOP'), sourceId: id, dueDate: date, amountMinor: money, expectedDue: money.optional() }),
  z.strictObject({ action: z.literal('pending'), date, sourceId: id, amountMinor: money, expectedDue: money, currency }),
  z.strictObject({ action: z.literal('undo'), transactionId: id }),
]);
const schema = z.strictObject({ requestId: z.uuid(), command });
const check = (ok, message = 'Los datos cambiaron. Actualiza y revisa antes de confirmar.') => {
  if (!ok) throw new HttpsError('failed-precondition', message);
};
const now = () => FieldValue.serverTimestamp();
const cardAmount = (card, unit) => cents(unit === 'USD' ? card.balanceUSD ?? card.balanceDolaresALaFecha ?? 0
  : card.balanceDOP ?? card.balanceALaFecha ?? card.balance ?? 0);
const cardFields = (minor, unit) => unit === 'USD'
  ? { balanceUSD: minor / 100, balanceDolaresALaFecha: minor / 100 }
  : { balanceDOP: minor / 100, balanceALaFecha: minor / 100, balance: minor / 100 };

export async function applyFinanceCommand(db, uid, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Revisa el importe, la fecha y los campos del movimiento.');
  const { requestId, command: c } = parsed.data;
  const hash = fingerprint(c);
  const user = db.collection('users').doc(uid);
  const request = user.collection('financeRequests').doc(requestId);
  const movements = db.collection('transactions');
  const ref = movements.doc(c.transactionId || 'app_' + fingerprint([uid, requestId]));
  return db.runTransaction(async t => {
    const seen = (await t.get(request)).data();
    if (seen) {
      check(seen.hash === hash, 'La solicitud ya fue utilizada para otro movimiento.');
      return { ...seen.result, duplicate: true };
    }
    const account = (await t.get(user)).data();
    check(account && !(await t.get(db.collection('accountClosures').doc(uid))).exists, 'No se puede registrar el movimiento en esta cuenta.');
    const before = (await t.get(ref)).data();
    if (c.transactionId) {
      check(before?.userId === uid && !before.schemaVersion && !before.commitmentLinks?.length &&
        !before.importBatchId && ['DOP','USD'].includes(before.currency) &&
        ['pagado','recibido','settled','contabilizado',undefined,''].includes(before.status) &&
        ['pagado','recibido','settled','contabilizado',undefined,''].includes(before.estado),
      'Este registro requiere conciliación en su origen.');
    } else check(!before);
    const writes = [];
    let after;
    const changes = [];
    const change = (target, fields) => {
      if (target === ref) after = { ...before, ...fields };
      writes.push(() => t.update(target, fields));
    };
    const createMovement = fields => {
      after = fields;
      writes.push(() => t.create(ref, fields));
    };
    const load = async (collection, key) => {
      check(id.safeParse(key).success);
      const target = user.collection(collection).doc(key);
      const data = (await t.get(target)).data();
      check(data, 'No se encontró el registro vinculado. Revisa el historial.');
      return [target, data];
    };
    const deltas = new Map();
    function adjustCard(key, unit, delta) {
      if (!key) return;
      check(id.safeParse(key).success);
      if (!deltas.has(key)) deltas.set(key, { DOP: 0, USD: 0 });
      deltas.get(key)[unit] += delta;
    }
    const month = c.date?.slice(0,7);
    const base = { userId: uid, date: c.date, monthKey: month, updatedAt: now() };
    const payment = (source, sourceId, amountMinor, category, note, extra = {}) => {
      check(money.safeParse(amountMinor).success, 'El importe del pago no es válido.');
      createMovement({ ...base, type: 'expense', currency: 'DOP', amountMinor,
        amount: amountMinor / 100, category, note, timestamp: now(), automaticPayment: true,
        paymentSourceType: source, paymentSourceId: sourceId, paymentSourceMonth: month,
        paymentStatus: 'paid', status: 'settled', ...extra });
    };
    const checkLink = async (kind, sourceId, key) => {
      const link = await t.get(user.collection('commitmentPayments').doc(fingerprint([kind,sourceId,key])));
      if (link.exists) {
        const linked = (await t.get(movements.doc(link.get('transactionId')))).data();
        check(linked?.userId === uid && linked.status === 'reversed', 'Ya existe un pago vinculado por MCP. Revisa su conciliación.');
      }
    };

    if (c.action === 'save') {
      check(!c.cardId || c.type === 'expense');
      if (before) {
        check(!before.automaticPayment && !before.paymentSourceType && (before.appRevision || 0) === c.revision);
        if (before.type === 'expense' && before.tarjetaCreditoId) {
          adjustCard(before.tarjetaCreditoId, before.currency, -(before.amountMinor ?? cents(before.amount)));
        }
      }
      adjustCard(c.cardId, c.currency, c.amountMinor);
      const { action: _action, revision, transactionId: _transactionId, cardId, ...fields } = c;
      const data = { ...base, ...fields, amount: c.amountMinor / 100, tarjetaCreditoId: cardId || '',
        metodoPago: cardId ? 'tarjeta' : '', appRevision: revision + 1,
        classificationStatus: c.category === 'Sin clasificar' ? 'unclassified' : 'classified' };
      if (before) change(ref, data);
      else createMovement({ ...data, timestamp: now() });
    } else if (c.action === 'card') {
      adjustCard(c.cardId, c.currency, -c.amountMinor);
      payment('credit_card', c.cardId, c.amountMinor, 'Tarjetas', 'Pago de tarjeta', { currency: c.currency, cardId: c.cardId });
    } else if (c.action === 'loan') {
      const [target, loan] = await load('loans', c.sourceId);
      await checkLink('loans', c.sourceId, month);
      const balance = cents(loan.balancePendiente);
      const installment = cents(loan.cuotaMensual);
      check((loan.currency || 'DOP') === c.currency && balance === c.expectedBalance && installment === c.expectedInstallment);
      check(!loanPaid(loan, month) && (!loan.paidPeriod || loan.paidPeriod < month), 'La cuota ya está registrada o existe un pago posterior.');
      check(c.interestMinor < installment, 'Los intereses deben ser inferiores a la cuota.');
      const principal = Math.min(balance, installment - c.interestMinor);
      const total = principal + c.interestMinor;
      payment('loan', c.sourceId, total, 'Préstamos', 'Cuota de ' + String(loan.nombrePrestamo || 'préstamo').slice(0,100),
        { loanId: c.sourceId, currency: c.currency, principalMinor: principal, interestMinor: c.interestMinor,
          previousPeriod: loan.paidPeriod || null, previousPaidDate: loan.fechaUltimoPago || null,
          previousPaymentId: loan.lastPaymentId || null });
      change(target, { balancePendiente: (balance - principal) / 100, paidPeriod: month,
        pagadoEsteMes: true, fechaUltimoPago: c.date, lastPaymentId: ref.id });
    } else if (c.action === 'recurring') {
      const [target, item] = await load('recurring', c.sourceId);
      const key = c.dueDate.slice(0,7);
      await checkLink('recurring', c.sourceId, key);
      const dates = occurrences(item, key);
      const due = dates.find(d => d.date === c.dueDate);
      check(item.active && (item.currency || 'DOP') === c.currency && due && !due.paid &&
        cents(due.pendingAmount) === (c.expectedDue || c.amountMinor) && c.amountMinor <= cents(due.pendingAmount),
        'Este vencimiento ya se registró o cambió de importe.');
      const prior = item.paymentsByDate?.[c.dueDate] || null;
      const paidMinor = cents(due.paidAmount) + c.amountMinor;
      const complete = paidMinor === cents(due.amount);
      const isCard = item.type === 'credit_card';
      if (isCard) {
        check(item.cardId);
        adjustCard(item.cardId, c.currency, -c.amountMinor);
      }
      payment(isCard ? 'credit_card' : 'recurring', c.sourceId, c.amountMinor, item.category || 'Servicios',
        'Pago de ' + String(item.name || 'servicio').slice(0,100), { recurringId: c.sourceId, currency:c.currency,
          dueDate: c.dueDate, previousOccurrence: prior, ...(isCard ? {cardId: item.cardId} : {}) });
      const paidMonths = new Set(item.paidMonths || []);
      if (complete && dates.every(d => d.paid || d.date === c.dueDate)) paidMonths.add(key);
      change(target, { ['paymentsByDate.' + c.dueDate]: { transactionId: ref.id, dueMinor: cents(due.amount), paidMinor },
        trackedMonths: FieldValue.arrayUnion(key), paidMonths: [...paidMonths],
        ...(item.pagos_abonados && !item.advancePeriod ? { advancePeriod: key } : {}) });
    } else if (c.action === 'pending') {
      const target = movements.doc(c.sourceId);
      const pending = (await t.get(target)).data();
      check(pending?.userId === uid && pending.currency === c.currency && !pending.schemaVersion &&
        !pending.importBatchId && !pending.tarjetaCreditoId && !pending.automaticPayment &&
        pending.type === 'expense' && [pending.status,pending.estado].includes('pendiente'));
      const already = cents(pending.pagos_abonados || 0);
      const due = (pending.amountMinor ?? cents(pending.amount)) - already;
      check(c.expectedDue === due && c.amountMinor <= due);
      const status = c.amountMinor === due ? 'paid_by_installments' : 'pendiente';
      // Keep the original promise unposted. Only individual cash payments count.
      payment('pending', c.sourceId, c.amountMinor, pending.category || 'Gastos',
        'Abono a ' + String(pending.merchant || pending.category || 'gasto').slice(0,100),
        { currency: c.currency, previousPaidMinor: already, previousPaymentId: pending.lastPaymentId || null });
      changes.push({ before: pending, after: { ...pending, estado: status, status } });
      change(target, { estado: status, status, pagos_abonados: (already + c.amountMinor)/100,
        lastPaymentId: ref.id, updatedAt: now() });
    } else {
      check(before.automaticPayment && before.paymentStatus === 'paid', 'Este pago no se puede deshacer.');
      const amount = before.amountMinor ?? cents(before.amount);
      const kind = before.paymentSourceType;
      check(['credit_card','recurring','loan','pending'].includes(kind) && money.safeParse(amount).success);
      if (kind === 'pending') {
        const target = movements.doc(before.paymentSourceId);
        const pending = (await t.get(target)).data();
        check(pending?.userId === uid && pending.lastPaymentId === ref.id &&
          cents(pending.pagos_abonados) === before.previousPaidMinor + amount,
          'Solo se puede deshacer el abono más reciente.');
        changes.push({ before: pending, after: { ...pending, estado: 'pendiente', status: 'pendiente' } });
        change(target, { estado: 'pendiente', status: 'pendiente', pagos_abonados: before.previousPaidMinor/100,
          lastPaymentId: before.previousPaymentId, updatedAt: now() });
      }
      if (kind === 'loan') {
        const [target, loan] = await load('loans', before.loanId);
        check(loan.lastPaymentId === ref.id && (loan.currency || 'DOP') === before.currency && Number.isSafeInteger(before.principalMinor),
          'Solo puedes deshacer la última cuota con desglose verificado.');
        change(target, { balancePendiente: (cents(loan.balancePendiente) + before.principalMinor) / 100,
          paidPeriod: before.previousPeriod, fechaUltimoPago: before.previousPaidDate,
          lastPaymentId: before.previousPaymentId, pagadoEsteMes: false });
      }
      if (before.recurringId || kind === 'recurring') {
        const [target, item] = await load('recurring', before.recurringId);
        const key = before.dueDate?.slice(0,7) || before.paymentSourceMonth;
        check(key && (before.dueDate ? item.paymentsByDate?.[before.dueDate]?.transactionId === ref.id :
          item.paidMonths?.includes(key) && !item.trackedMonths?.includes(key)));
        change(target, { paidMonths: FieldValue.arrayRemove(key),
          ...(before.dueDate ? { ['paymentsByDate.' + before.dueDate]: before.previousOccurrence || FieldValue.delete() } : {}) });
        if (kind === 'recurring' && item.type === 'credit_card') {
          check(false, 'Este pago antiguo necesita conciliación del saldo de tarjeta.');
        }
      }
      if (kind === 'credit_card') adjustCard(before.cardId || before.paymentSourceId, before.currency, amount);
      change(ref, { status: 'voided', estado: 'anulado', paymentStatus: 'voided', voidedAt: now() });
    }
    for (const [key, changes] of deltas) {
      const [target, card] = await load('creditCards', key);
      const patch = {};
      for (const unit of ['DOP','USD']) {
        if (!changes[unit]) continue;
        const balance = cardAmount(card, unit);
        if (c.action === 'card') check(balance === c.expectedBalance);
        const next = balance + changes[unit];
        check(Number.isSafeInteger(next) && next >= 0, 'El saldo quedaría negativo. Revisa los pagos y el importe de la tarjeta.');
        Object.assign(patch, cardFields(next, unit));
        if (c.action === 'card' || c.action === 'recurring' || (c.action === 'undo' && before.paymentSourceType === 'credit_card')) {
          const key = c.action === 'undo' ? before.paymentSourceMonth : month;
          check(/^\d{4}-(0[1-9]|1[0-2])$/.test(key));
          const field = 'payments' + unit;
          patch[field + '.' + key] = Math.max(0, (card[field]?.[key] || 0) - changes[unit]);
        }
      }
      if (Object.keys(patch).length) change(target, patch);
    }
    check(after?.userId === uid);
    await syncOverview(db, t, uid, [...changes, { before, after }]);
    for (const write of writes) write();
    const result = { transactionId: ref.id, duplicate: false };
    t.create(request, { hash, result, action: c.action, createdAt: now(),
      ...(before ? { previous: { amount: before.amount, currency: before.currency, date: before.date || null,
        type: before.type, cardId: before.tarjetaCreditoId || null } } : {}) });
    return result;
  });
}
