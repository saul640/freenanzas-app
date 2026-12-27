import { syncOverview } from '../ledgerOverview.js';
import { FieldValue, FieldPath } from 'firebase-admin/firestore';
import { hash } from './oauth.js';
import { redactSensitiveText } from './accounting-domain.js';
import { period, loanPaid } from '../calendar.js';
const fields = {
  transactions: ['type', 'amount', 'category', 'categoryId', 'categoryLabel', 'date', 'monthKey', 'note', 'merchant', 'metodoPago', 'estado', 'status', 'timestamp', 'currency', 'pagos_abonados', 'sourceType', 'sourceId', 'paymentStatus','paymentSourceType','paymentSourceId','paymentSourceMonth','dueDate','interestMinor','principalMinor','tarjetaCreditoId','schemaVersion','version','operationType','amountDecimal','amountMinor','moneyScale','time','concept','paymentMethod','accountId','cardId','sourceAccountId','destinationAccountId','sourceRow','evidence','allocations','relations','accountingEffect','balanceEffects','reversedBy'],
  categories: ['name', 'type', 'icon', 'color'],
  budgets: ['currency', 'monthKey', 'categoryId', 'limit', 'globalLimit', 'categoryLimits'],
  loans: ['nombrePrestamo', 'montoTotalAcordado', 'balancePendiente', 'tasaInteres', 'cuotaMensual', 'diaDePago', 'pagadoEsteMes','paidPeriod','currency'],
  creditCards: ['name', 'limitDOP', 'limitUSD', 'limitePesos', 'limiteDolares', 'balanceDOP', 'balanceUSD', 'balanceALaFecha', 'balance', 'limit', 'minPaymentDOP', 'minPaymentUSD', 'pagoMinimo', 'pagoMinimoUSD', 'minPayment', 'statementDueDate', 'paymentDueDay', 'fechaLimitePago'],
  recurring: ['name', 'nombre', 'amount', 'monto', 'category', 'diaDePago', 'frequency', 'active', 'paid', 'pagadoEsteMes', 'paidMonths', 'startDate', 'pagos_abonados', 'isDeleted', 'type', 'cardId','currency','advancePeriod'],
};
const safeValue = (value,key) => {
  if(['name','note','merchant','category','categoryLabel','concept','reference','documentReference','reason','voidReason','correctionReason','details','location','operator'].includes(key)&&typeof value==='string')return redactSensitiveText(value).slice(0,1000);
  if (value?.toDate) return value.toDate().toISOString();
  if (Array.isArray(value)) return value.slice(0, 100).map(safeValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100).map(([k, v]) => [k, safeValue(v,k)]));
  return typeof value === 'string' ? value.slice(0, 1000) : value;
};
const wasTruncated = value => {
  if (value?.toDate) return false;
  if (typeof value === 'string') return value.length > 1000;
  if (Array.isArray(value)) return value.length > 100 || value.some(wasTruncated);
  if (value && typeof value === 'object') return Object.keys(value).length > 100 || Object.values(value).some(wasTruncated);
  return false;
};
export function financeRepository(db) {
  return {
    async profile(uid) {
      const data = (await db.collection('users').doc(uid).get()).data() || {};
      return { name: redactSensitiveText(data.name || ''), currency: data.currency || 'DOP' };
    },
    async list(uid, kind, { limit, cursor }) {
      if (!Object.hasOwn(fields, kind)) throw new Error('Invalid collection');
      const col = kind === 'transactions' ? db.collection(kind) : db.collection('users').doc(uid).collection(kind);
      let q = kind === 'transactions' ? col.where('userId', '==', uid) : col;
      // Explicit name ordering has stable pagination and needs no new composite index.
      q = q.orderBy(FieldPath.documentId());
      if (cursor) q = q.startAfter(cursor);
      const snap = await q.limit(limit + 1).get();
      const docs = snap.docs.slice(0, limit);
      const items = docs.filter(d => kind !== 'recurring' || !d.data().isDeleted).map(d => {
        const data = d.data();
        if (kind === 'loans') data.pagadoEsteMes = loanPaid(data, period());
        if (kind === 'transactions' && !data.schemaVersion) {
          if (data.paymentSourceType === 'credit_card') data.operationType = 'card_payment';
          data.version = data.appRevision || 0;
          if (Number.isSafeInteger(data.amountMinor)) data.moneyScale = 2;
        }
        const keys = fields[kind].filter(k => data[k] !== undefined);
        const truncatedFields = keys.filter(k => wasTruncated(data[k]));
        return { id: d.id, ...Object.fromEntries(keys.map(k => [k, safeValue(data[k],k)])),
          ...(truncatedFields.length ? { truncatedFields } : {}) };
      });
      return { items, nextCursor: snap.size > limit ? docs.at(-1).id : null,
        ...(kind === 'categories' ? { defaults: { expense: ['Comida', 'Transporte', 'Renta', 'Servicios', 'Ocio', 'Salud', 'Educación', 'Ahorro', 'Otros'], income: ['Salario', 'Freelance', 'Rendimientos', 'Otros'] } } : {}) };
    },
    async createTransaction(uid, operationId, { requestId: _requestId, ...data }) {
      const ref = db.collection('transactions').doc(`mcp_${operationId}`);
      const fingerprint = hash(JSON.stringify(data));
      return db.runTransaction(async tx => {
        if ((await tx.get(db.collection('accountClosures').doc(uid))).exists) throw new Error('Account closing');
        const existing = (await tx.get(ref)).data();
        if (existing) {
          if (existing.userId !== uid || existing.mcpFingerprint !== fingerprint) throw new Error('Idempotency conflict');
          return { id: ref.id, created: false };
        }
        const row = { ...data, userId: uid, monthKey: data.date.slice(0, 7), metodoPago: 'efectivo',
          source: 'mcp', mcpFingerprint: fingerprint, timestamp: FieldValue.serverTimestamp() };
        await syncOverview(db, tx, uid, [{ after: row }]);
        tx.create(ref, row);
        return { id: ref.id, created: true };
      });
    },
  };
}
