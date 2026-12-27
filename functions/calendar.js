// Calendar dates deliberately have no time zone. Only elapsed days use UTC.
export const pad = n => String(n).padStart(2, '0');
export const period = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1);
export const dayKey = (d = new Date()) => period(d) + '-' + pad(d.getDate());
export function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const value = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === s;
}
export function dueOn(month, day) {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return month + '-' + pad(Math.min(last, Math.max(1, Math.trunc(day) || 1)));
}
export const shiftMonth = (month, delta) => {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7);
};
export function dueDates(item, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || item.isDeleted || item.active === false) return [];
  // Old card schedules sometimes store e.g. 31 February. Preserve the day anchor.
  const start = item.startDate || month + '-01';
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(start) || start.slice(0,7) > month) return [];
  const frequency = item.frequency || 'monthly';
  if (frequency === 'monthly') return [dueOn(month, item.dueDay || Number(start.slice(-2)))];
  const step = { weekly: 7, biweekly: 14 }[frequency] * 86400000;
  if (!step || !validDate(start)) return [];
  const first = Date.parse(month + '-01'), anchor = Date.parse(start);
  const end = Date.parse(shiftMonth(month, 1) + '-01');
  const dates = [];
  for (let t = anchor + Math.max(0, Math.ceil((first - anchor) / step)) * step; t < end; t += step) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  return dates;
}
export function cents(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isSafeInteger(Math.round(n * 100))) throw new RangeError('Importe inválido');
  return Math.round((n + Number.EPSILON) * 100);
}
export function loanPaid(loan, month) {
  if (loan.paidPeriod) return loan.paidPeriod === month;
  if (!loan.pagadoEsteMes || !loan.fechaUltimoPago) return false;
  if (validDate(loan.fechaUltimoPago)) return loan.fechaUltimoPago.slice(0, 7) === month;
  const date = loan.fechaUltimoPago.toDate?.() || new Date(loan.fechaUltimoPago);
  return !Number.isNaN(date.getTime()) && period(date) === month;
}
export const installment = loan => Math.max(0, Math.min(cents(loan.cuotaMensual || 0), cents(loan.balancePendiente || 0))) / 100;
export function occurrences(item, month) {
  const dates = dueDates(item, month);
  const legacyPaid = (item.paidMonths || []).includes(month) && !item.trackedMonths?.includes(month);
  let advance = !item.advancePeriod || item.advancePeriod === month
    ? Math.max(0, cents(item.pagos_abonados || 0)) : 0;
  return dates.map(date => {
    const recorded = item.paymentsByDate?.[date];
    const full = recorded?.dueMinor ?? Math.max(0, cents(item.amount || 0));
    const partial = Math.min(advance, full);
    advance -= partial;
    const applied = recorded?.paidMinor ?? (recorded ? full : partial);
    const paid = legacyPaid || (full > 0 && applied >= full);
    return { date, paid, legacyPaid, amount: full / 100, paidAmount: (paid ? full : applied) / 100,
      pendingAmount: paid ? 0 : (full - applied) / 100 };
  });
}

export function cardCommitments(recurring, cards, month, currency = 'DOP', asOf = dayKey()) {
  // Card reminders are views. Opening a screen must never create a new debt.
  const rows = recurring.filter(r => r.type !== 'credit_card');
  for (const card of cards) {
    const usd = currency === 'USD';
    const prior = recurring.find(r => r.type === 'credit_card' && r.cardId === card.id && (r.currency || 'DOP') === currency);
    if (prior?.isDeleted || prior?.active === false) continue;
    const balance = cents(usd ? card.balanceUSD ?? card.balanceDolaresALaFecha ?? 0 : card.balanceDOP ?? card.balanceALaFecha ?? card.balance ?? 0);
    // A balance is debt outstanding, not the minimum due. Neither zero nor
    // missing bank minimums may be replaced with the balance or a stale reminder.
    const minimum = cents(usd ? card.minPaymentUSD ?? card.pagoMinimoUSD ?? 0
      : card.minPaymentDOP ?? card.pagoMinimo ?? card.minPayment ?? 0);
    const exactDate = validDate(card.statementDueDate) ? card.statementDueDate : null;
    // A statement belongs to one cycle. Legacy day-only data remains visible
    // in the current month, but cannot be projected into historical/future months.
    if (exactDate ? exactDate.slice(0,7) !== month : month !== asOf.slice(0,7)) continue;
    const paid = card['payments'+currency]?.[month] || 0;
    const dueMinor = Math.min(balance + paid, minimum);
    if (dueMinor <= 0) continue;
    const startDate = exactDate || dueOn(month, card.fechaLimitePago || card.paymentDueDay || 15);
    rows.push({
      id: prior?.id || 'card-' + card.id, name: 'TC ' + card.name, type: 'credit_card', cardId: card.id,
      currency, active: true, category: 'Tarjetas', frequency: 'monthly', startDate, amount: dueMinor / 100,
      paidMonths: prior?.paidMonths || [], pagos_abonados: paid / 100, advancePeriod: month,
    });
  }
  return rows;
}
