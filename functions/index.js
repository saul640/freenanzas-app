import { prepareOverview } from './ledgerOverview.js';
import { needsVerification, isLegacyAccount } from './access.js';
import { reserveAI, recordAIUsage } from './aiUsage.js';
import { persistSubscription, processOnce, endBeforeDeletion, planFor, terminal } from './billing.js';
import { applyFinanceCommand } from './finance.js';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest } from 'firebase-functions/v2/https';
import { normalizeQuickTransaction, persistQuickTransaction } from './quickTransaction.js';
import { analyzeCsvImport, assertCsvAccountOwnership, changeCsvImportStatus, normalizeCsvImport, persistCsvImport } from './csvImports.js';

const STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET || 'freenanzas-app.firebasestorage.app';

initializeApp({
    storageBucket: STORAGE_BUCKET,
});

const geminiApiKey = defineSecret('GEMINI_API_KEY');
const paypalClientId = defineSecret('PAYPAL_CLIENT_ID');
const paypalSecret = defineSecret('PAYPAL_SECRET');
const paypalWebhookId = defineSecret('PAYPAL_WEBHOOK_ID');
const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const PAYPAL_LIVE_API_BASE = 'https://api-m.paypal.com';
const PAYPAL_SANDBOX_API_BASE = 'https://api-m.sandbox.paypal.com';
const ALLOWED_CORS_ORIGINS = [
    'https://freenanzas-app.web.app',
    'https://freenanzas-app.firebaseapp.com',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
];

const getPaypalApiBase = () => (
    process.env.PAYPAL_ENV === 'sandbox'
        ? PAYPAL_SANDBOX_API_BASE
        : PAYPAL_LIVE_API_BASE
);

const getPaypalAccessToken = async () => {
    const clientId = paypalClientId.value();
    const secret = paypalSecret.value();
    if (!clientId || !secret) {
        throw new Error('PayPal credentials are not configured.');
    }

    const response = await fetch(`${getPaypalApiBase()}/v1/oauth2/token`, {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
            Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
        throw new Error(`PayPal token request failed (${response.status}).`);
    }

    return data.access_token;
};

const callPaypal = async (path, { method = 'GET', body } = {}) => {
    const accessToken = await getPaypalAccessToken();
    const response = await fetch(`${getPaypalApiBase()}${path}`, {
        method,
        signal: AbortSignal.timeout(12000),
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
    });

    if (response.status === 204) return null;

    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) {
        throw new Error('PayPal API request failed (' + response.status + ')');
    }

    return data;
};

const verifyPaypalWebhook = async (req, webhookEvent) => {
    const webhookId = paypalWebhookId.value();
    if (!webhookId) {
        throw new Error('PayPal webhook ID is not configured.');
    }

    const verification = await callPaypal('/v1/notifications/verify-webhook-signature', {
        method: 'POST',
        body: {
            auth_algo: req.get('PAYPAL-AUTH-ALGO'),
            cert_url: req.get('PAYPAL-CERT-URL'),
            transmission_id: req.get('PAYPAL-TRANSMISSION-ID'),
            transmission_sig: req.get('PAYPAL-TRANSMISSION-SIG'),
            transmission_time: req.get('PAYPAL-TRANSMISSION-TIME'),
            webhook_id: webhookId,
            webhook_event: webhookEvent,
        },
    });

    return verification?.verification_status === 'SUCCESS';
};

const parseCustomId = (customId) => {
    if (typeof customId !== 'string') return {};
    const [userId, requestedPlanType] = customId.split('|');
    if (!userId || !/^[A-Za-z0-9_-]+$/.test(userId)) return {};

    return {
        userId,
        planType: ['monthly', 'annual'].includes(requestedPlanType) ? requestedPlanType : null,
    };
};

const getSubscription = async (subscriptionId) => {
    if (!subscriptionId || typeof subscriptionId !== 'string') {
        throw new Error('Missing PayPal subscription ID.');
    }

    return callPaypal(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`);
};

const assertActiveSubscription = (subscription) => {
    if (subscription?.status !== 'ACTIVE') {
        throw new HttpsError('failed-precondition', `PayPal devolvió estado ${subscription?.status || 'desconocido'}.`);
    }
};

const activateUserSubscription = async ({ userId, subscription, eventId }) =>
    persistSubscription(getFirestore(), { userId, subscription, eventId, activate: true, updates: {
        isPro: true, cancelAtPeriodEnd: false,
        subscriptionStartDate: subscription.start_time
            ? Timestamp.fromDate(new Date(subscription.start_time)) : FieldValue.serverTimestamp(),
    } });

const assertSubscriptionBelongsToUser = (subscription, uid) => {
    const { userId, planType } = parseCustomId(subscription?.custom_id);
    if (!userId || userId !== uid) {
        throw new HttpsError('permission-denied', 'Esta suscripción de PayPal no pertenece al usuario actual.');
    }

    return { userId, planType };
};

const setUserSubscriptionStatus = args => persistSubscription(getFirestore(), args);

const getUserIdForSubscription = async (subscriptionId) => {
    const subscription = await getSubscription(subscriptionId);
    const { userId } = parseCustomId(subscription.custom_id);
    if (userId) return { userId, subscription };

    const snapshot = await getFirestore()
        .collection('users')
        .where('paypalSubscriptionId', '==', subscriptionId)
        .limit(1)
        .get();

    if (snapshot.empty) {
        throw new Error(`Unable to map PayPal subscription ${subscriptionId} to a Firebase user.`);
    }

    return { userId: snapshot.docs[0].id, subscription };
};

const getPaypalAmount = (resource) => {
    const amount = resource?.amount || resource?.seller_receivable_breakdown?.gross_amount || {};
    return {
        amount: amount.total || amount.value || null,
        currency: amount.currency || amount.currency_code || null,
    };
};

const getPaypalTimestamp = (value) => {
    if (!value) return FieldValue.serverTimestamp();
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? FieldValue.serverTimestamp() : Timestamp.fromDate(date);
};

const saveBillingReceipt = async ({ userId, subscription, event }) => {
    const resource = event?.resource || {};
    const paymentId = resource.id || event.id;
    if (!paymentId) return;

    const { amount, currency } = getPaypalAmount(resource);
    const receiptRef = getFirestore()
        .doc(`users/${userId}/billingReceipts/${paymentId}`);

    const db = getFirestore();
    await db.runTransaction(async t => {
        const user = (await t.get(db.collection('users').doc(userId))).data();
        if (!user || user.paypalSubscriptionId !== subscription.id || (await t.get(db.collection('accountClosures').doc(userId))).exists) return;
        t.set(receiptRef, {
        provider: 'paypal',
        providerPaymentId: paymentId,
        paypalSubscriptionId: subscription.id,
        paypalStatus: resource.state || resource.status || null,
        planType: user.planType || parseCustomId(subscription.custom_id).planType || null,
        amount,
        currency,
        paidAt: getPaypalTimestamp(resource.create_time || resource.update_time || event.create_time),
        eventId: event.id || null,
        eventType: event.event_type || null,
        officialReceiptProvider: 'PayPal',
        updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
    });
};

const handleSubscriptionWebhook = async (event) => {
    const resource = event?.resource || {};
    const subscriptionId = resource.id || resource.billing_agreement_id;
    if (!subscriptionId) return;

    const subscription = await getSubscription(subscriptionId);
    const { userId, planType } = parseCustomId(subscription.custom_id);
    if (!userId) {
        throw new Error(`Unable to map PayPal subscription ${subscriptionId} to a Firebase user.`);
    }

    // A delayed cancellation or activation event is never more authoritative
    // than the provider's current resource.
    const args = { userId, subscription, eventId: event.id };
    if (event.event_type === 'BILLING.SUBSCRIPTION.PAYMENT.FAILED' && !terminal(subscription.status)) {
        await setUserSubscriptionStatus({ ...args, updates: { paypalPaymentFailedAt: FieldValue.serverTimestamp(),
            paypalStatus: 'PAYMENT_FAILED', cancelAtPeriodEnd: true } });
    } else if (subscription.status === 'ACTIVE') {
        await activateUserSubscription({ ...args, planType });
    } else if (terminal(subscription.status)) {
        await setUserSubscriptionStatus({ ...args, updates: { isPro: false, cancelAtPeriodEnd: false } });
    } else if (subscription.status === 'SUSPENDED') {
        await setUserSubscriptionStatus({ ...args, updates: { cancelAtPeriodEnd: true } });
    }
};

const handlePaymentWebhook = async (event) => {
    const resource = event?.resource || {};
    const subscriptionId = resource.billing_agreement_id || resource.billing_agreement_id__c;
    if (!subscriptionId) return;

    const { userId, subscription } = await getUserIdForSubscription(subscriptionId);

    if (!['PAYMENT.SALE.COMPLETED','PAYMENT.SALE.REFUNDED','PAYMENT.SALE.REVERSED','PAYMENT.SALE.DENIED'].includes(event.event_type)) return;
    if (event.event_type === 'PAYMENT.SALE.COMPLETED' && subscription.status === 'ACTIVE') {
        await activateUserSubscription({ userId, subscription, eventId: event.id });
    }
    await saveBillingReceipt({ userId, subscription, event });
    await setUserSubscriptionStatus({ userId, subscription, eventId: event.id, updates: {
        lastPaypalPaymentEventId: event.id, lastPaypalPaymentEventType: event.event_type,
    } });
};

const isValidPart = (part) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return false;
    if (typeof part.text === 'string') return part.text.length <= 40000 && Object.keys(part).length === 1;

    const inlineData = part.inlineData;
    return Boolean(
        inlineData
        && typeof inlineData === 'object'
        && Object.keys(part).length === 1 && Object.keys(inlineData).length === 2
        && typeof inlineData.data === 'string' && inlineData.data.length <= 9000000
        && inlineData.data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(inlineData.data)
        && ['image/png', 'image/jpeg'].includes(inlineData.mimeType)
    );
};

const isValidContents = (contents) => (
    Array.isArray(contents)
    && contents.length === 1
    && contents.every((content) => (
        content
        && typeof content === 'object'
        && Object.keys(content).every(k => k === 'parts' || k === 'role')
        && (content.role === undefined || content.role === 'user')
        && Array.isArray(content.parts)
        && content.parts.length > 0 && content.parts.length <= 3
        && content.parts.every(isValidPart)
        && content.parts.filter(part => part.inlineData).length <= 1
        && content.parts.some(part => part.text?.trim())
        && content.parts.reduce((n, part) => n + (part.text?.length || 0), 0) <= 40000
    ))
);

const deleteUserFirestoreData = async uid => {
    const db = getFirestore();
    // Remove grants first. Access and refresh records reference the grant, and
    // cannot authorize an operation after it disappears.
    for (const [name, key] of [['mcp_grants','uid'], ['mcp_codes','uid'], ['transactions','userId']]) {
        for (;;) {
            const snapshot = await db.collection(name).where(key, '==', uid).limit(100).get();
            if (snapshot.empty) break;
            const batch = db.batch();
            const nested = [];
            for (const row of snapshot.docs) {
                if (name === 'transactions' && row.get('schemaVersion') === 2) nested.push(row.ref);
                else batch.delete(row.ref);
            }
            if (nested.length !== snapshot.size) await batch.commit();
            for (let i = 0; i < nested.length; i += 8) {
                await Promise.all(nested.slice(i,i+8).map(ref => db.recursiveDelete(ref)));
            }
        }
    }
    // Covers nested evidence, import rows, plans and entries created by MCP.
    await db.recursiveDelete(db.collection('users').doc(uid));
};

const deleteUserAvatarFiles = async uid => {
    const bucket = getStorage().bucket();
    const files = ['png','jpg','jpeg','webp'].map(ext => bucket.file('avatars/' + uid + '.' + ext));
    await Promise.all(files.map(file => file.delete({ ignoreNotFound: true })));
    for (const prefix of ['avatars/' + uid + '/', 'transaction-receipts/' + uid + '/']) {
        await bucket.deleteFiles({prefix, force: true});
    }
};

export const generateGeminiContent = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        secrets: [geminiApiKey],
        timeoutSeconds: 60,
        memory: '512MiB',
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para usar Gemini.');
        }

        const { contents } = request.data || {};
        if (!isValidContents(contents)) {
            throw new HttpsError('invalid-argument', 'Payload de Gemini inválido.');
        }

        const key = geminiApiKey.value();
        if (!key) {
            throw new HttpsError('failed-precondition', 'Gemini no está configurado en el backend.');
        }

        const component = request.data.component || (contents[0].parts.some(part => part.inlineData) ? 'ScannerIA' : 'SpendingAI');
        if (contents[0].parts.some(part => part.inlineData) && component !== 'ScannerIA') {
            throw new HttpsError('invalid-argument', 'Las imágenes solo se usan para escanear comprobantes.');
        }
        const uid = request.auth.uid;
        const identity = await getAuth().getUser(uid);
        const { usage, remaining } = await reserveAI(getFirestore(), uid, component, identity.metadata.creationTime);
        const models = [...new Set([MODEL_NAME, 'gemini-3.1-flash-lite'])];
        for (const model of models) {
            const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
                signal: AbortSignal.timeout(25000),
                body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: component === 'DailyInsightAI' ? 1024 : 4096 } }),
            });
            if (response.status === 404 || response.status === 503) continue;
            if (response.status === 429) throw new HttpsError('resource-exhausted', 'El servicio de IA alcanzó su límite. Inténtalo más tarde.');
            if (!response.ok) throw new HttpsError('failed-precondition', 'No pudimos procesar esta consulta.');
            const data = await response.json();
            await recordAIUsage(usage, model, data.usageMetadata).catch(() => console.warn('ai_usage_record_failed'));
            const text = data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('');
            if (!text) throw new HttpsError('failed-precondition', 'No se pudo generar una respuesta. Revisa el contenido.');
            return { text, modelUsed: model, remaining };
        }
        throw new HttpsError('unavailable', 'El servicio de IA está temporalmente ocupado.');
    },
);

// Only reconcile the signed-in account, never a client-supplied UID or subscription.
export const verifyAccountAccess = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true,
      secrets: [paypalClientId, paypalSecret], timeoutSeconds: 60 },
    async request => {
        if (!request.auth) throw new HttpsError('unauthenticated', 'Debes iniciar sesión.');
        const userId = request.auth.uid;
        const db = getFirestore();
        const ref = db.collection('users').doc(userId);
        const previous = (await ref.get()).data();
        if (!needsVerification(previous)) return { changed: false };
        if (!previous.paypalSubscriptionId) {
            const identity = await getAuth().getUser(userId);
            return db.runTransaction(async t => {
                const current = (await t.get(ref)).data();
                if (!current || current.isPro != null || current.paypalStatus || current.paypalSubscriptionId
                    || current.legacyPro != null || (await t.get(db.collection('accountClosures').doc(userId))).exists) return { changed: false };
                t.update(ref, { legacyPro: isLegacyAccount(identity.metadata.creationTime) });
                return { changed: true };
            });
        }
        const subscription = await getSubscription(previous.paypalSubscriptionId);
        assertSubscriptionBelongsToUser(subscription, userId);
        if (subscription.id !== previous.paypalSubscriptionId) throw new HttpsError('failed-precondition', 'La suscripción cambió.');
        const args = { userId, subscription };
        const failed = Number(subscription.billing_info?.failed_payments_count) > 0;
        if (subscription.status === 'ACTIVE' && !failed) {
            return { changed: await activateUserSubscription(args) };
        }
        if (terminal(subscription.status)) return { changed: await setUserSubscriptionStatus({ ...args, updates: { isPro: false, cancelAtPeriodEnd: false } }) };
        return { changed: await setUserSubscriptionStatus({ ...args, updates: {
            cancelAtPeriodEnd: true, paypalStatus: failed ? 'PAYMENT_FAILED' : subscription.status,
        } }) };
    },
);

export const syncPayPalSubscription = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        secrets: [paypalClientId, paypalSecret],
        timeoutSeconds: 60,
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para validar tu suscripción.');
        }

        const { subscriptionId } = request.data || {};
        if (!subscriptionId || typeof subscriptionId !== 'string') {
            throw new HttpsError('invalid-argument', 'Falta el ID de suscripción de PayPal.');
        }

        const subscription = await getSubscription(subscriptionId);
        const { userId } = assertSubscriptionBelongsToUser(subscription, request.auth.uid);
        if (subscription.id !== subscriptionId) throw new HttpsError('failed-precondition', 'La suscripción no coincide.');
        const planType = planFor(subscription, process.env, subscriptionId);
        if (request.data.expectedPlan && request.data.expectedPlan !== planType)
            throw new HttpsError('failed-precondition', 'PayPal todavía no confirma el ciclo elegido.');
        assertActiveSubscription(subscription);

        await activateUserSubscription({
            userId,
            subscription,
            planType,
            eventId: null,
        });

        return {
            ok: true,
            status: subscription.status,
            planType,
            currentPeriodEnd: subscription.billing_info?.next_billing_time || null,
        };
    },
);

export const paypalWebhook = onRequest(
    {
        region: 'us-central1',
        cors: false,
        secrets: [paypalClientId, paypalSecret, paypalWebhookId],
        timeoutSeconds: 60,
    },
    async (req, res) => {
        if (req.method !== 'POST') {
            res.status(405).send('Method not allowed');
            return;
        }

        const event = req.body;
        if (!event?.id || !event?.event_type) {
            res.status(400).send('Invalid PayPal webhook payload');
            return;
        }

        try {
            const isVerified = await verifyPaypalWebhook(req, event);
            if (!isVerified) {
                res.status(400).send('Invalid PayPal webhook signature');
                return;
            }

            await processOnce(getFirestore(), event, async () => {
                if (event.event_type.startsWith('BILLING.SUBSCRIPTION.')) await handleSubscriptionWebhook(event);
                else if (event.event_type.startsWith('PAYMENT.SALE.')) await handlePaymentWebhook(event);
            });

            res.status(200).send('OK');
        } catch (error) {
            console.error('paypal_webhook_processing_failed', { code: error?.code || 'provider-error' });
            res.status(500).send('PayPal webhook processing failed');
        }
    },
);

const assertOwnSubscription = async (uid, subscriptionId) => {
    const snapshot = await getFirestore().doc(`users/${uid}`).get();
    const userData = snapshot.data();
    if ((await getFirestore().collection('accountClosures').doc(uid).get()).exists) throw new HttpsError('failed-precondition', 'La cuenta se está cerrando.');
    if (!userData?.paypalSubscriptionId || userData.paypalSubscriptionId !== subscriptionId) {
        throw new HttpsError('permission-denied', 'Esta suscripción no pertenece al usuario actual.');
    }
};

// Retry safely when the provider applied a request but the client lost its reply.
async function switchRenewal(uid, id, active) {
    await assertOwnSubscription(uid, id);
    const desired = active ? 'ACTIVE' : 'SUSPENDED';
    let subscription = await getSubscription(id);
    const validate = () => {
        if (subscription?.id !== id) throw new HttpsError('failed-precondition', 'La suscripción no coincide.');
        assertSubscriptionBelongsToUser(subscription, uid);
        if (active) planFor(subscription, process.env, id);
    };
    validate();
    if (subscription.status === desired) return subscription;
    if (subscription.status !== (active ? 'SUSPENDED' : 'ACTIVE')) {
        throw new HttpsError('failed-precondition', 'Revisa el estado actual de la suscripción en PayPal.');
    }
    try {
        await callPaypal('/v1/billing/subscriptions/' + encodeURIComponent(id) + (active ? '/activate' : '/suspend'), {
            method: 'POST', body: { reason: active ? 'Reactivado desde Freenanzas' : 'Renovación pausada desde Freenanzas' },
        });
    } catch { /* Confirm actual state below before changing local entitlements. */ }
    subscription = await getSubscription(id);
    validate();
    if (subscription.status !== desired) throw new HttpsError('failed-precondition','PayPal aún no ha confirmado el cambio. Inténtalo de nuevo.');
    return subscription;
}

export const cancelPayPalSubscription = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        secrets: [paypalClientId, paypalSecret],
        timeoutSeconds: 60,
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para cancelar tu suscripción.');
        }

        const { subscriptionId } = request.data || {};
        const subscription = await switchRenewal(request.auth.uid, subscriptionId, false);
        await setUserSubscriptionStatus({
            userId: request.auth.uid,
            subscription,
            updates: {
                cancelAtPeriodEnd: true,
            },
        });

        return { ok: true, status: subscription.status || null };
    },
);

export const reactivatePayPalSubscription = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        secrets: [paypalClientId, paypalSecret],
        timeoutSeconds: 60,
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para reactivar tu suscripción.');
        }

        const { subscriptionId } = request.data || {};
        const subscription = await switchRenewal(request.auth.uid, subscriptionId, true);
        await activateUserSubscription({ userId: request.auth.uid, subscription });

        return { ok: true, status: subscription.status };
    },
);

export const deleteMyAccountData = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        timeoutSeconds: 300,
        secrets: [paypalClientId, paypalSecret],
        memory: '512MiB',
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para eliminar tu cuenta.');
        }

        const uid = request.auth.uid;

        if (!request.auth.token?.auth_time || Date.now() / 1000 - request.auth.token.auth_time > 600) {
            throw new HttpsError('unauthenticated', 'Vuelve a iniciar sesión para confirmar la eliminación.');
        }
        const db = getFirestore();
        const lock = db.collection('accountClosures').doc(uid);
        const ref = db.collection('users').doc(uid);
        const subscriptionId = await db.runTransaction(async t => {
            const state = (await t.get(lock)).data();
            if (state?.startedAt?.toMillis() > Date.now() - 310000) throw new HttpsError('aborted', 'Ya hay un cierre en curso.');
            const id = (await t.get(ref)).get('paypalSubscriptionId') || state?.subscriptionId || null;
            t.set(lock, { subscriptionId: id, startedAt: FieldValue.serverTimestamp() });
            return id;
        });
        try {
            await endBeforeDeletion(uid, subscriptionId, getSubscription, id => callPaypal(
                '/v1/billing/subscriptions/' + encodeURIComponent(id) + '/cancel',
                { method: 'POST', body: { reason: 'Cierre de cuenta solicitado en Freenanzas' } }));
        } catch (error) {
            await lock.delete();
            if (error instanceof HttpsError) throw error;
            throw new HttpsError('failed-precondition', 'No se pudo confirmar la cancelación en PayPal. Tu cuenta sigue disponible.');
        }
        try {
            await deleteUserAvatarFiles(uid);
            await deleteUserFirestoreData(uid);
            await getAuth().deleteUser(uid);
            await lock.delete();
            return { ok: true };
        } catch {
            await lock.set({ startedAt: Timestamp.fromMillis(0) }, { merge: true });
            throw new HttpsError('internal', 'No pudimos completar la eliminación. Reintenta o contacta a soporte.');
        }
    },
);

export const registerQuickTransaction = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        timeoutSeconds: 30,
        maxInstances: 20,
    },
    async (request) => {
        if (!request.auth?.uid) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para guardar el movimiento.');
        }

        let movement;
        try {
            movement = normalizeQuickTransaction(request.auth.uid, request.data);
        } catch (error) {
            throw new HttpsError('invalid-argument', error.message || 'Datos del movimiento inválidos.');
        }

        if (movement.receiptPath) {
            const receipt = getStorage().bucket().file(movement.receiptPath);
            const [exists] = await receipt.exists();
            if (!exists) throw new HttpsError('failed-precondition', 'El comprobante no terminó de cargarse. Vuelve a seleccionarlo e inténtalo otra vez.');
            const [metadata] = await receipt.getMetadata();
            const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
            if (!allowedTypes.includes(metadata.contentType) || Number(metadata.size) > 10 * 1024 * 1024) {
                throw new HttpsError('invalid-argument', 'El comprobante debe ser una imagen o PDF de hasta 10 MB.');
            }
        }

        try {
            return await persistQuickTransaction({
                database: getFirestore(),
                movement,
                uid: request.auth.uid,
                serverTimestamp: () => FieldValue.serverTimestamp(),
            });
        } catch (error) {
            if (error?.code === 'already-exists') throw new HttpsError('already-exists', error.message);
            throw error;
        }
    },
);

export const previewCsvImport = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, timeoutSeconds: 30, maxInstances: 20 },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debes iniciar sesión para revisar el archivo.');
        let batch;
        try { batch = normalizeCsvImport(request.auth.uid, request.data); }
        catch (error) { throw new HttpsError('invalid-argument', error.message || 'Lote inválido.'); }
        try { await assertCsvAccountOwnership({ database: getFirestore(), uid: request.auth.uid, accountId: batch.accountId }); }
        catch (error) { throw new HttpsError(['permission-denied', 'invalid-argument'].includes(error.code) ? error.code : 'internal', error.message); }
        const analysis = await analyzeCsvImport({
            database: getFirestore(),
            uid: request.auth.uid,
            rows: batch.rows,
            accountId: batch.accountId,
            accountLabel: batch.accountLabel,
        });
        return { requestHash: batch.requestHash, ...analysis };
    },
);

export const confirmCsvImport = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, timeoutSeconds: 60, maxInstances: 20 },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debes iniciar sesión para importar movimientos.');
        let batch;
        try { batch = normalizeCsvImport(request.auth.uid, request.data); }
        catch (error) { throw new HttpsError('invalid-argument', error.message || 'Lote inválido.'); }
        try { await assertCsvAccountOwnership({ database: getFirestore(), uid: request.auth.uid, accountId: batch.accountId }); }
        catch (error) { throw new HttpsError(['permission-denied', 'invalid-argument'].includes(error.code) ? error.code : 'internal', error.message); }
        try {
            return await persistCsvImport({ database: getFirestore(), batch, now: Timestamp.now() });
        } catch (error) {
            if (error?.code === 'already-exists') throw new HttpsError('already-exists', error.message);
            throw error;
        }
    },
);

export const listCsvImportBatches = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, timeoutSeconds: 30, maxInstances: 20 },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debes iniciar sesión.');
        const snapshot = await getFirestore().collection(`users/${request.auth.uid}/importBatches`)
            .orderBy('createdAt', 'desc').limit(30).get();
        return {
            batches: snapshot.docs.filter(doc => doc.get('sourceType') === 'csv').map((doc) => {
                const batch = doc.data();
                return {
                    batchId: doc.id,
                    fileName: batch.fileName,
                    accountLabel: batch.accountLabel,
                    status: batch.status,
                    rowCount: batch.rowCount,
                    createdAt: batch.createdAt?.toDate?.().toISOString() || null,
                    undoneAt: batch.undoneAt?.toDate?.().toISOString() || null,
                    rows: (batch.rows || []).map((entry) => Object.fromEntries(
                        Object.entries(entry).filter(([key]) => key !== 'transactionData'),
                    )),
                };
            }),
        };
    },
);

export const undoCsvImportBatch = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, timeoutSeconds: 60, maxInstances: 20 },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debes iniciar sesión.');
        try {
            return await changeCsvImportStatus({
                database: getFirestore(), uid: request.auth.uid, batchId: request.data?.batchId,
                action: 'undo', now: Timestamp.now(),
            });
        } catch (error) {
            if (error instanceof TypeError) throw new HttpsError('invalid-argument', error.message);
            if (['not-found', 'failed-precondition', 'already-exists'].includes(error?.code)) throw new HttpsError(error.code, error.message);
            throw error;
        }
    },
);

export const restoreCsvImportBatch = onCall(
    { region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, timeoutSeconds: 60, maxInstances: 20 },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debes iniciar sesión.');
        try {
            return await changeCsvImportStatus({
                database: getFirestore(), uid: request.auth.uid, batchId: request.data?.batchId,
                action: 'restore', now: Timestamp.now(),
            });
        } catch (error) {
            if (error instanceof TypeError) throw new HttpsError('invalid-argument', error.message);
            if (['not-found', 'failed-precondition', 'already-exists'].includes(error?.code)) throw new HttpsError(error.code, error.message);
            throw error;
        }
    },
);

export { mcpGateway } from './mcp/index.js';

export const saveFinanceMovement = onCall({
    region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true,
}, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Inicia sesión para continuar.');
    return applyFinanceCommand(getFirestore(), request.auth.uid, request.data);
});

// The caller cannot choose a different owner or force repeated rebuilds.
export const prepareLedgerOverview = onCall({
    region: 'us-central1', cors: ALLOWED_CORS_ORIGINS, enforceAppCheck: true,
    memory: '512MiB', timeoutSeconds: 90, maxInstances: 20, concurrency: 8,
}, async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicia sesión para continuar.');
    return prepareOverview(getFirestore(), request.auth.uid);
});
