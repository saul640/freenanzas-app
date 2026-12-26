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
const MODEL_NAME = 'gemini-2.5-flash';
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
        throw new Error(`PayPal API request failed (${response.status}): ${text}`);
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

const getPeriodEnd = (subscription) => {
    const nextBillingTime = subscription?.billing_info?.next_billing_time;
    if (!nextBillingTime) return null;

    const date = new Date(nextBillingTime);
    return Number.isNaN(date.getTime()) ? null : Timestamp.fromDate(date);
};

const assertActiveSubscription = (subscription) => {
    if (subscription?.status !== 'ACTIVE') {
        throw new HttpsError('failed-precondition', `PayPal devolvió estado ${subscription?.status || 'desconocido'}.`);
    }
};

const activateUserSubscription = async ({ userId, subscription, planType, eventId }) => {
    const db = getFirestore();
    const userRef = db.doc(`users/${userId}`);
    const now = FieldValue.serverTimestamp();

    await userRef.set({
        isPro: true,
        paypalSubscriptionId: subscription.id,
        paypalStatus: subscription.status || 'ACTIVE',
        planType,
        currentPeriodEnd: getPeriodEnd(subscription),
        cancelAtPeriodEnd: false,
        subscriptionStartDate: subscription.start_time
            ? Timestamp.fromDate(new Date(subscription.start_time))
            : now,
        subscriptionUpdatedAt: now,
        lastPaypalWebhookEventId: eventId || null,
    }, { merge: true });
};

const assertSubscriptionBelongsToUser = (subscription, uid) => {
    const { userId, planType } = parseCustomId(subscription?.custom_id);
    if (!userId || userId !== uid) {
        throw new HttpsError('permission-denied', 'Esta suscripción de PayPal no pertenece al usuario actual.');
    }

    return { userId, planType };
};

const setUserSubscriptionStatus = async ({ userId, subscription, updates, eventId }) => {
    const db = getFirestore();
    await db.doc(`users/${userId}`).set({
        paypalSubscriptionId: subscription.id,
        paypalStatus: subscription.status || null,
        currentPeriodEnd: getPeriodEnd(subscription),
        subscriptionUpdatedAt: FieldValue.serverTimestamp(),
        lastPaypalWebhookEventId: eventId || null,
        ...updates,
    }, { merge: true });
};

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

    await receiptRef.set({
        provider: 'paypal',
        providerPaymentId: paymentId,
        paypalSubscriptionId: subscription.id,
        paypalStatus: resource.state || resource.status || null,
        planType: parseCustomId(subscription.custom_id).planType || null,
        amount,
        currency,
        paidAt: getPaypalTimestamp(resource.create_time || resource.update_time || event.create_time),
        eventId: event.id || null,
        eventType: event.event_type || null,
        officialReceiptProvider: 'PayPal',
        updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
};

const handleSubscriptionWebhook = async (event) => {
    const resource = event?.resource || {};
    const subscriptionId = resource.id || resource.billing_agreement_id;
    if (!subscriptionId) return;

    const subscription = await getSubscription(subscriptionId);
    const { userId, planType } = parseCustomId(subscription.custom_id || resource.custom_id);
    if (!userId) {
        throw new Error(`Unable to map PayPal subscription ${subscriptionId} to a Firebase user.`);
    }

    const effectivePlanType = planType || null;

    switch (event.event_type) {
        case 'BILLING.SUBSCRIPTION.ACTIVATED':
        case 'BILLING.SUBSCRIPTION.RE-ACTIVATED':
            assertActiveSubscription(subscription);
            await activateUserSubscription({
                userId,
                subscription,
                planType: effectivePlanType,
                eventId: event.id,
            });
            break;
        case 'BILLING.SUBSCRIPTION.CANCELLED':
        case 'BILLING.SUBSCRIPTION.EXPIRED':
            await setUserSubscriptionStatus({
                userId,
                subscription,
                eventId: event.id,
                updates: {
                    isPro: false,
                    cancelAtPeriodEnd: false,
                },
            });
            break;
        case 'BILLING.SUBSCRIPTION.SUSPENDED':
            await setUserSubscriptionStatus({
                userId,
                subscription,
                eventId: event.id,
                updates: {
                    cancelAtPeriodEnd: true,
                },
            });
            break;
        case 'BILLING.SUBSCRIPTION.PAYMENT.FAILED':
            await setUserSubscriptionStatus({
                userId,
                subscription,
                eventId: event.id,
                updates: {
                    paypalPaymentFailedAt: FieldValue.serverTimestamp(),
                },
            });
            break;
        default:
            break;
    }
};

const handlePaymentWebhook = async (event) => {
    const resource = event?.resource || {};
    const subscriptionId = resource.billing_agreement_id || resource.billing_agreement_id__c;
    if (!subscriptionId) return;

    const { userId, subscription } = await getUserIdForSubscription(subscriptionId);

    switch (event.event_type) {
        case 'PAYMENT.SALE.COMPLETED':
            await saveBillingReceipt({ userId, subscription, event });
            break;
        case 'PAYMENT.SALE.REFUNDED':
        case 'PAYMENT.SALE.REVERSED':
        case 'PAYMENT.SALE.DENIED':
            await saveBillingReceipt({ userId, subscription, event });
            await getFirestore().doc(`users/${userId}`).set({
                lastPaypalPaymentEventId: event.id || null,
                lastPaypalPaymentEventType: event.event_type || null,
                subscriptionUpdatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });
            break;
        default:
            break;
    }
};

const isValidPart = (part) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return false;
    if (typeof part.text === 'string') return true;

    const inlineData = part.inlineData;
    return Boolean(
        inlineData
        && typeof inlineData === 'object'
        && typeof inlineData.data === 'string'
        && ['image/png', 'image/jpeg'].includes(inlineData.mimeType)
    );
};

const isValidContents = (contents) => (
    Array.isArray(contents)
    && contents.length > 0
    && contents.every((content) => (
        content
        && typeof content === 'object'
        && Array.isArray(content.parts)
        && content.parts.length > 0
        && content.parts.every(isValidPart)
    ))
);

const USER_SUBCOLLECTIONS_TO_DELETE = [
    'creditCards',
    'recurring',
    'categories',
    'budgets',
    'loans',
    'importBatches',
];

const deleteQueryInPages = async (queryFactory, pageSize = 450) => {
    while (true) {
        const snapshot = await queryFactory(pageSize).get();
        if (snapshot.empty) return;

        const batch = snapshot.docs[0].ref.firestore.batch();
        snapshot.docs.forEach((docSnapshot) => {
            batch.delete(docSnapshot.ref);
        });
        await batch.commit();

        if (snapshot.size < pageSize) return;
    }
};

const deleteUserFirestoreData = async (uid) => {
    const db = getFirestore();

    for (const subcollection of USER_SUBCOLLECTIONS_TO_DELETE) {
        await deleteQueryInPages((pageSize) => (
            db.collection('users').doc(uid).collection(subcollection).limit(pageSize)
        ));
    }

    await deleteQueryInPages((pageSize) => (
        db.collection('transactions').where('userId', '==', uid).limit(pageSize)
    ));

    await db.doc(`users/${uid}`).delete();
};

const deleteUserAvatarFiles = async (uid) => {
    const bucket = getStorage().bucket();
    const prefixes = [
        `avatars/${uid}`,
        `avatars/${uid}/`,
    ];
    const seen = new Set();

    for (const prefix of prefixes) {
        const [files] = await bucket.getFiles({ prefix });
        const deletions = files
            .filter((file) => !seen.has(file.name))
            .map((file) => {
                seen.add(file.name);
                return file.delete({ ignoreNotFound: true });
            });

        await Promise.all(deletions);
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

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${key}`;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents }),
        });

        const body = await response.text();
        let data;
        try {
            data = JSON.parse(body);
        } catch {
            data = null;
        }

        if (!response.ok) {
            const message = data?.error?.message || body || 'Error desconocido de Gemini.';
            const safeMessage = response.status === 400 && message.includes('API key')
                ? 'La clave de Gemini configurada en el backend no es válida.'
                : message;
            throw new HttpsError('internal', `Gemini API Error (${response.status}): ${safeMessage}`);
        }

        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
            const finishReason = data?.candidates?.[0]?.finishReason;
            if (finishReason === 'SAFETY') {
                throw new HttpsError('failed-precondition', 'La imagen fue bloqueada por filtros de seguridad. Intenta con otra foto.');
            }
            throw new HttpsError('internal', 'Respuesta vacía de Gemini.');
        }

        return { text };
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
        const { userId, planType } = assertSubscriptionBelongsToUser(subscription, request.auth.uid);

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
            currentPeriodEnd: getPeriodEnd(subscription)?.toDate?.()?.toISOString?.() || null,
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

            const db = getFirestore();
            const eventRef = db.doc(`paypalWebhookEvents/${event.id}`);
            const alreadyProcessed = await db.runTransaction(async (transaction) => {
                const snapshot = await transaction.get(eventRef);
                if (snapshot.exists && snapshot.data()?.processedAt) return true;

                transaction.set(eventRef, {
                    eventType: event.event_type,
                    receivedAt: FieldValue.serverTimestamp(),
                    processingStartedAt: FieldValue.serverTimestamp(),
                }, { merge: true });
                return false;
            });

            if (!alreadyProcessed) {
                await handleSubscriptionWebhook(event);
                await handlePaymentWebhook(event);
                await eventRef.set({
                    processedAt: FieldValue.serverTimestamp(),
                }, { merge: true });
            }

            res.status(200).send('OK');
        } catch (error) {
            console.error('PayPal webhook error:', error);
            res.status(500).send('PayPal webhook processing failed');
        }
    },
);

const assertOwnSubscription = async (uid, subscriptionId) => {
    const snapshot = await getFirestore().doc(`users/${uid}`).get();
    const userData = snapshot.data();
    if (!userData?.paypalSubscriptionId || userData.paypalSubscriptionId !== subscriptionId) {
        throw new HttpsError('permission-denied', 'Esta suscripción no pertenece al usuario actual.');
    }
};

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
        await assertOwnSubscription(request.auth.uid, subscriptionId);

        await callPaypal(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/suspend`, {
            method: 'POST',
            body: { reason: 'Cancelado por el usuario desde la app' },
        });

        const subscription = await getSubscription(subscriptionId);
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
        await assertOwnSubscription(request.auth.uid, subscriptionId);

        await callPaypal(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/activate`, {
            method: 'POST',
            body: { reason: 'Reactivado por el usuario desde la app' },
        });

        const subscription = await getSubscription(subscriptionId);
        assertActiveSubscription(subscription);

        await setUserSubscriptionStatus({
            userId: request.auth.uid,
            subscription,
            updates: {
                isPro: true,
                cancelAtPeriodEnd: false,
            },
        });

        return { ok: true, status: subscription.status };
    },
);

export const deleteMyAccountData = onCall(
    {
        region: 'us-central1',
        cors: ALLOWED_CORS_ORIGINS,
        enforceAppCheck: true,
        timeoutSeconds: 120,
        memory: '512MiB',
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'Debes iniciar sesión para eliminar tu cuenta.');
        }

        const uid = request.auth.uid;

        try {
            await deleteUserAvatarFiles(uid);
            await deleteUserFirestoreData(uid);
            await getAuth().deleteUser(uid);

            return { ok: true };
        } catch (error) {
            console.error('deleteMyAccountData error:', { uid, error });
            throw new HttpsError('internal', 'No pudimos eliminar todos los datos de la cuenta. Contacta soporte.');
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
            batches: snapshot.docs.map((doc) => {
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
