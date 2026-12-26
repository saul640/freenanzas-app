import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

export const terminal = status => ['CANCELLED', 'EXPIRED'].includes(status);
export function planFor(subscription, env = process.env, linkedId = null) {
  const id = subscription?.plan_id;
  const actual = id && id === env.PAYPAL_PLAN_MONTHLY ? 'monthly' : id && id === env.PAYPAL_PLAN_ANNUAL ? 'annual' : null;
  const selected = subscription?.custom_id?.split('|')[1];
  // PayPal keeps custom_id when the owner revises the cycle. Trust that
  // difference only for the same already-linked subscription and a known plan.
  const linked = linkedId && linkedId === subscription.id;
  if (!actual || (!linked && selected && actual !== selected)) throw new HttpsError('failed-precondition', 'El plan aprobado no corresponde a esta suscripción.');
  return actual;
}

export function subscriptionPatch(previous, subscription, updates, eventId) {
  const same = previous.paypalSubscriptionId === subscription.id;
  const next = Date.parse(subscription.billing_info?.next_billing_time);
  const preserved = same ? previous.currentPeriodEnd ?? null : null;
  const periodEnd = Number.isFinite(next) && subscription.status === 'ACTIVE' && updates.paypalStatus !== 'PAYMENT_FAILED'
    ? Timestamp.fromMillis(next) : preserved;
  return {
    paypalSubscriptionId: subscription.id, paypalStatus: subscription.status || null,
    currentPeriodEnd: periodEnd, subscriptionUpdatedAt: FieldValue.serverTimestamp(),
    lastPaypalWebhookEventId: eventId || previous.lastPaypalWebhookEventId || null, ...updates,
  };
}

export async function persistSubscription(db, { userId, subscription, eventId, updates, activate = false }) {
  const user = db.collection('users').doc(userId);
  return db.runTransaction(async t => {
    const previous = (await t.get(user)).data();
    // Never re-create an erased account or let a delayed event replace a newer plan.
    if (!previous || (await t.get(db.collection('accountClosures').doc(userId))).exists) {
      if (eventId) return false;
      throw new HttpsError('failed-precondition', 'Cuenta no disponible.');
    }
    if (previous.paypalSubscriptionId && previous.paypalSubscriptionId !== subscription.id) {
      const canReplace = activate && terminal(previous.paypalStatus);
      if (!canReplace) {
        if (eventId) return false;
        throw new HttpsError('already-exists', 'Ya hay otra suscripción vinculada. Comprueba el estado en PayPal.');
      }
    }
    if (!activate && previous.paypalSubscriptionId !== subscription.id) return false;
    const patch = activate ? { ...updates, planType: planFor(subscription, process.env, previous.paypalSubscriptionId) } : updates;
    t.update(user, subscriptionPatch(previous, subscription, patch, eventId));
    return true;
  });
}

// Account closure is distinct from pausing renewal. Don't delete any data if
// the provider cannot confirm a terminal state, including after a timeout.
export async function endBeforeDeletion(uid, id, getSubscription, cancel) {
  if (!id) return;
  const read = async () => {
    const s = await getSubscription(id);
    if (s?.id !== id || s.custom_id?.split('|')[0] !== uid) throw new HttpsError('failed-precondition', 'No se pudo verificar la titularidad de la suscripción.');
    return s;
  };
  const current = await read();
  if (terminal(current.status)) return;
  try { await cancel(id); } catch { /* A timed-out cancellation might already be in force. */ }
  if (!terminal((await read()).status)) throw new HttpsError('failed-precondition', 'PayPal no confirmó la cancelación. Conservamos tu cuenta. Revisa la suscripción antes de reintentar.');
}

export async function processOnce(db, event, processEvent) {
  const ref = db.collection('paypalWebhookEvents').doc(event.id);
  const acquired = await db.runTransaction(async t => {
    const existing = (await t.get(ref)).data();
    if (existing?.processedAt) return false;
    if (existing?.leaseUntil?.toMillis() > Date.now()) throw new Error('Event processing in progress');
    t.set(ref, { eventType: event.event_type, receivedAt: FieldValue.serverTimestamp(),
      leaseUntil: Timestamp.fromMillis(Date.now() + 90000) }, { merge: true });
    return true;
  });
  if (!acquired) return;
  try {
    await processEvent();
    await ref.update({ processedAt: FieldValue.serverTimestamp(), leaseUntil: FieldValue.delete() });
  } catch (error) {
    await ref.update({ leaseUntil: FieldValue.delete() });
    throw error;
  }
}
