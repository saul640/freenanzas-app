import { getAccountingEffect, isLegacyUnposted, getOperationType, isLedgerTransaction, summarizeTransactions } from './accounting.js';
import { cents, dayKey, dueOn, loanPaid, occurrences, shiftMonth, validDate } from '../../functions/calendar.js';
import { getTransactionMonthKey } from './monthlyBudget.js';

const minor = n => cents(n ?? 0);
const sum = (rows, value) => rows.reduce((total,row) => total + value(row), 0);
const toDay = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0,10);
const nonnegative = amount => Math.max(0, minor(amount));
const transactionDay = t => validDate(t.date) ? t.date
  : t.timestamp?.toDate ? dayKey(t.timestamp.toDate()) : null;
function scaled(value, scale) {
  const amount = BigInt(value);
  if (scale > 2 && amount % 10n ** BigInt(scale-2) !== 0n) return null;
  const result = Number(scale > 2 ? amount / 10n ** BigInt(scale-2) : amount * 10n ** BigInt(2-scale));
  return Number.isSafeInteger(result) ? result : null;
}

// Cash is the combined cash and bank position. Transfers between one's own
// accounts, withdrawals and credit purchases move no money outside that set.
export function cashMovement(tx) {
  const effect = getAccountingEffect(tx);
  if (!effect) return null;
  const type = getOperationType(tx);
  if (isLedgerTransaction(tx)) {
    if (!['settled','reversed'].includes(tx.status)) return 0;
    if (tx.balanceEffects?.length) {
      const cash = tx.balanceEffects.filter(x=>x.kind==='account');
      return scaled(cash.reduce((n,x)=>n+BigInt(x.deltaMinor),0n),effect.scale);
    }
  } else if (isLegacyUnposted(tx)) return 0;
  if (['withdrawal','transfer'].includes(type)) return 0;
  if (['card_payment','loan_payment'].includes(type)) return scaled(-effect.minor,effect.scale);
  if (tx.tarjetaCreditoId || tx.paymentMethod === 'card' || tx.metodoPago === 'tarjeta') return 0;
  return scaled(effect.incomeMinor - effect.expenseMinor, effect.scale);
}

export function debtRows(cards, loans, currency, month) {
  const usd = currency === 'USD';
  const rows = [];
  for (const card of cards) {
    const balance = nonnegative(usd ? card.balanceUSD ?? card.balanceDolaresALaFecha : card.balanceDOP ?? card.balanceALaFecha ?? card.balance);
    const payment = nonnegative(usd ? card.minPaymentUSD ?? card.pagoMinimoUSD : card.minPaymentDOP ?? card.pagoMinimo ?? card.minPayment);
    const day = card.fechaLimitePago || card.paymentDueDay;
    if (balance) rows.push({ id:'c-'+card.id, kind:'card', name:card.name, balance, payment,
      rate:usd ? card.interestRateUSD : card.interestRate, day, paid:card['payments'+currency]?.[month] || 0,
      statementDate:validDate(card.statementDueDate)?card.statementDueDate:null,
      statementPaid:validDate(card.statementDueDate)?card['payments'+currency]?.[card.statementDueDate.slice(0,7)]||0:0 });
    const extra = !usd && nonnegative(card.credimasTotalAdeudado);
    if (extra) rows.push({id:'e-'+card.id,kind:'extra',name:'Credimás · '+card.name,balance:extra,
      payment:nonnegative(card.credimasCuotaMensual),rate:card.credimasInterestRate,day,paid:0});
  }
  for (const loan of loans) {
    if ((loan.currency || 'DOP') !== currency) continue;
    const balance = nonnegative(loan.balancePendiente);
    if (balance) rows.push({id:'l-'+loan.id,kind:'loan',name:loan.nombrePrestamo,balance,
      payment:nonnegative(loan.cuotaMensual),day:loan.diaDePago,rate:loan.tasaInteres,
      paid:loanPaid(loan,month) ? nonnegative(loan.cuotaMensual) : 0});
  }
  return rows;
}

const charge = (balance,rate) => Math.round(balance * (Number(rate) || 0) / 1200);
export function payoff(debts, extra, strategy) {
  const rows = debts.filter(x=>x.balance > 0).map(row=>({...row}));
  const budget = extra + sum(rows,r=>r.payment);
  if (!rows.length) return {months:0, interest:0, budget:0};
  if (!Number.isSafeInteger(budget) || !Number.isSafeInteger(extra) || extra < 0 || rows.some(d=>!Number.isSafeInteger(d.balance) || !Number.isSafeInteger(d.payment) || d.payment<=0 ||
      d.rate == null || !String(d.rate).trim() || !Number.isFinite(Number(d.rate)) || Number(d.rate)<0)) return {error:'Completa la tasa anual y el pago mínimo de cada deuda.'};
  let interest=0;
  const order = (a,b) => strategy==='snowball' ? a.balance-b.balance || b.rate-a.rate : b.rate-a.rate || a.balance-b.balance;
  const first = rows.sort(order)[0].name;
  for (let month=1;month<=600;month++) {
    let available=budget;
    for (const d of rows) {
      const fee=charge(d.balance,d.rate);
      interest+=fee;
      d.balance+=fee;
      if (!Number.isSafeInteger(interest) || !Number.isSafeInteger(d.balance)) return {error:'El saldo o los intereses exceden el rango de la simulación.'};
      const minimum=Math.min(d.payment,d.balance);
      d.balance-=minimum;
      available-=minimum;
    }
    for (const d of rows.sort(order)) {
      const payment=Math.min(available,d.balance);
      available-=payment;
      d.balance-=payment;
    }
    if (rows.every(d=>!d.balance)) return {months:month,interest,first,budget};
    if (!Number.isSafeInteger(interest)) break;
  }
  return {error:'La cuota no liquida estas deudas en 50 años. Revisa tasas y pagos.'};
}

export function closeMonth(transactions, month, currency) {
  const rows=transactions.filter(t=>t.currency===currency && getTransactionMonthKey(t)===month);
  const group=summarizeTransactions(rows)[0];
  const values={month,currency,count:rows.length,scale:group?.scale ?? 2};
  for (const key of ['incomeMinor','spendingExpenseMinor','savingsMinor','availableMinor']) values[key]=group?.[key] ?? '0';
  return values;
}

export function planForCurrency({transactions=[],cards=[],loans=[],recurring=[],settings={},currency='DOP',today=dayKey()}) {
  const month=today.slice(0,7);
  const horizon=toDay(today,90);
  const notices=[];
  let ledgerCash=0, review=0, future=0;
  let unreconciled=false;
  const events=[];
  const add=(date,title,value,id)=>{if(value && date<=horizon)events.push({date,title,value,id});};
  for(const tx of transactions) {
    if (!tx.currency) { review++; continue; }
    if (tx.currency!==currency) continue;
    const day=transactionDay(tx);
    if (!day) { review++; continue; }
    if (day>today) { future++; continue; }
    const n=cashMovement(tx);
    if (n==null || !Number.isSafeInteger(ledgerCash+n)) {review++;continue;}
    ledgerCash+=n;
    if (tx.balanceEffects?.some(x=>x.kind==='card_liability')) unreconciled=true;
  }
  if (review) notices.push(review+' movimientos sin fecha, moneda o centavos verificables quedan fuera del efectivo estimado.');
  if (future) notices.push(future+' movimientos con fecha futura quedan fuera de la proyección. Revisa su calendario.');
  if (unreconciled) notices.push('Hay movimientos de tarjeta registrados por MCP. Concilia el saldo de las tarjetas con el estado de cuenta.');
  const custom=Number.isSafeInteger(settings.cash) && Number.isSafeInteger(settings.baseline);
  const cash=custom ? settings.cash+ledgerCash-settings.baseline : ledgerCash;
  const reserve=settings.reserve || 0;
  const debts=debtRows(cards,loans,currency,month);
  const debt=sum(debts,d=>d.balance);
  const worth=cash+(settings.assets || 0)-debt;
  const remaining=new Map(debts.map(d=>[d.id,d.balance]));
  if (debts.some(d=>!d.day || !d.payment)) notices.push('Faltan cuotas o días de pago. La proyección omite los vencimientos incompletos.');
  if (debts.some(d=>d.rate==null || d.rate==='')) notices.push('Faltan tasas anuales. Para esas deudas solo proyectamos cuotas sin calcular intereses.');
  for(let key=month; key<=horizon.slice(0,7); key=shiftMonth(key,1)) {
    if (settings.income>0 && settings.incomeDay) {
      const date=dueOn(key,settings.incomeDay);
      if (date>today) add(date,'Ingreso previsto',settings.income,'income-'+key);
    }
    for(const d of debts) {
      if (!d.day || !d.payment) continue;
      const statementMonth=d.statementDate?.slice(0,7);
      if(statementMonth && key<statementMonth)continue;
      const date=statementMonth===key?d.statementDate:dueOn(key,d.day);
      const balance=remaining.get(d.id);
      if (!balance) continue;
      const paid=statementMonth===key?d.statementPaid:key===month?d.paid:0;
      const scheduled=Math.max(0,d.payment-paid);
      if (!scheduled) continue;
      const fee=charge(balance,d.rate);
      const payment=Math.min(balance+fee,scheduled);
      add(date,d.name,-payment,d.id+'-'+date);
      remaining.set(d.id,Math.max(0,balance+fee-payment));
    }
    for(const r of recurring) {
      if (r.type==='credit_card'||!r.active||(r.currency||'DOP')!==currency) continue;
      // Old unallocated advances must not generate a new credit every month.
      const item=r.pagos_abonados&&!r.advancePeriod ? {...r,advancePeriod:month} : r;
      for(const due of occurrences(item,key)) {
        if(!due.paid) add(due.date,r.name,-minor(due.pendingAmount),r.id+'-'+due.date);
      }
    }
  }
  events.sort((a,b)=>a.date.localeCompare(b.date)||a.value-b.value);
  const past=events.filter(e=>e.date<today);
  const upcoming=events.filter(e=>e.date>=today);
  const due=sum(upcoming.filter(e=>e.date<=toDay(today,30)&&e.value<0),e=>-e.value);
  const free=cash-reserve-due;
  const forecast=[30,60,90].map(days=>({days,balance:cash-reserve+
    sum(upcoming.filter(e=>e.date<=toDay(today,days)),e=>e.value)}));
  let value=cash-reserve,firstShortfall=null;
  for(const event of upcoming) {
    value+=event.value;
    if (value<0&&!firstShortfall) firstShortfall=event.date;
  }
  if (firstShortfall) notices.unshift('El saldo libre podría resultar negativo el '+firstShortfall+'.');
  if (past.length) notices.push('Revisa '+past.length+' vencimientos anteriores de este mes. Están separados del pronóstico hasta que confirmes su estado.');
  if (reserve>cash) notices.push('El ahorro reservado supera el efectivo registrado.');
  const close=closeMonth(transactions,month,currency);
  if(BigInt(close.spendingExpenseMinor)>BigInt(close.incomeMinor)) notices.push('Los gastos del mes superan los ingresos registrados en esta moneda.');
  return {ledgerCash,custom,cash,debt,worth,reserve,free,due,forecast,past,upcoming,notices,debts,close};
}

// Compare the original income-minus-all-other-rows rule with posted net.
// Each transaction is attributed once to its source (never both transfer legs).
// This is a read-only check, not an opening balance or a bank statement.
export function reviewMonth(transactions, month, currency, accounts = [], cards = []) {
  const labels = new Map();
  for (const account of accounts) labels.set('account:' + account.id, account.name || account.label || 'Cuenta');
  for (const card of cards) labels.set('card:' + card.id, card.name || 'Tarjeta');
  const source = tx => {
    const card = tx.tarjetaCreditoId || tx.cardId;
    const account = tx.sourceAccountId || tx.accountId;
    if (account && !tx.tarjetaCreditoId && tx.paymentMethod !== 'card') return 'account:' + account;
    if (card) return 'card:' + card;
    return 'none';
  };
  const groups = new Map(), issues = [];
  for (const tx of transactions) {
    const when = getTransactionMonthKey(tx);
    if (when && when !== month) continue;
    if (tx.currency && /^[A-Z]{3}$/.test(tx.currency) && tx.currency !== currency) continue;
    const effect = getAccountingEffect(tx);
    const missing = !when ? 'Fecha pendiente' : !tx.currency || tx.currency !== currency ? 'Moneda pendiente'
      : !effect ? 'Importe pendiente' : null;
    if (missing) { issues.push({ id:tx.id, date:tx.date || when || '', reason:missing }); continue; }
    const key = source(tx);
    const group = groups.get(key) || { key, label:labels.get(key) || (key==='none'?'Sin cuenta vinculada':'Referencia '+key.split(':')[1].slice(-6)),
      previous:0n, posted:0n, count:0, scale:2, adjustments:0 };
    const scale = Math.max(group.scale, effect.scale);
    const up = 10n ** BigInt(scale - group.scale);
    const units = 10n ** BigInt(scale - effect.scale);
    const original = (tx.type === 'income' ? effect.minor : -effect.minor) * units;
    const net = (effect.incomeMinor - effect.expenseMinor) * units;
    group.previous = group.previous * up + original;
    group.posted = group.posted * up + net;
    group.scale = scale;
    group.count++;
    if (original !== net) group.adjustments++;
    if (!validDate(tx.date) || (tx.paymentSourceType === 'loan' && !Number.isSafeInteger(tx.principalMinor))) {
      issues.push({ id:tx.id, date:tx.date || when, reason:!validDate(tx.date) ? 'Fecha estimada' : 'Cuota sin desglose' });
    }
    groups.set(key, group);
  }
  return { issues, groups:[...groups.values()].map(g => ({ ...g, difference:g.posted - g.previous })) };
}
