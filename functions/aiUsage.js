import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import { accessLevel } from './access.js';

const components = new Set(['ScannerIA','SpendingAI','LoanStrategyAI','DailyInsightAI','PreventiveAI']);
export async function reserveAI(db, uid, component, createdAt, now = Date.now()) {
  if (!components.has(component)) throw new HttpsError('invalid-argument', 'Selecciona una función de IA válida.');
  const user = db.collection('users').doc(uid);
  const day = new Date(now).toISOString().slice(0,10);
  const usage = user.collection('aiUsage').doc(day);
  return db.runTransaction(async t => {
    const profile = (await t.get(user)).data();
    const tier = accessLevel(profile, createdAt, now);
    if (!profile || tier === 'FREE' || (await t.get(db.collection('accountClosures').doc(uid))).exists)
      throw new HttpsError('permission-denied', 'El análisis en la nube requiere una prueba o suscripción vigente.');
    const daily = Number(tier === 'TRIAL' ? process.env.AI_DAILY_TRIAL || 15 : process.env.AI_DAILY_PRO || 50);
    const old = (await t.get(usage)).data() || {};
    const minute = Math.floor(now / 60000);
    const recent = old.minute === minute ? old.recent : 0;
    if (!Number.isSafeInteger(daily) || (old.total || 0) >= daily || recent >= 6 ||
        (component === 'DailyInsightAI' && old.DailyInsightAI >= 2))
      throw new HttpsError('resource-exhausted', 'Se alcanzó el límite de análisis. Vuelve a intentarlo más tarde.');
    const total = (old.total || 0) + 1;
    t.set(usage, { total, tier, minute, recent: recent + 1, [component]: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    if (total === Math.ceil(daily * 0.8)) console.warn('ai_usage_threshold', { day, tier, total });
    return { usage, remaining: daily - total };
  });
}
export async function recordAIUsage(usage, model, metadata = {}) {
  const inc = value => FieldValue.increment(Number.isSafeInteger(value) && value > 0 ? value : 0);
  await usage.set({ models: { [model]: { input: inc(metadata.promptTokenCount), output: inc(metadata.candidatesTokenCount),
    totalTokens: inc(metadata.totalTokenCount) } } }, { merge: true });
}
