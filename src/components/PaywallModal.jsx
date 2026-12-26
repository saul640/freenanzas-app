import React, { useState, useEffect } from 'react';
import { useAuth } from '../hooks/useAuth';
import { FaCrown, FaTimes } from 'react-icons/fa';
import { PayPalScriptProvider, PayPalButtons, usePayPalScriptReducer, DISPATCH_ACTION } from "@paypal/react-paypal-js";
import { httpsCallable } from 'firebase/functions';
import { toast } from 'react-hot-toast';
import { SUPPORT_EMAIL } from '../data/legalPolicies';
import { functions, db } from '../firebase';
import { doc, getDocFromServer } from 'firebase/firestore';
import { annualSavingPercent, planCents, priceText } from '../lib/planPrices';
import { billingChoice, startBilling } from '../lib/paypalFlow';

const getEnv = (...names) => {
    for (const name of names) {
        const value = import.meta.env[name];
        if (value) return value;
    }
    return "";
};

const isPlaceholder = (value) => (
    !value || /TODO|TEST|AQUI|YOUR_|PLAN_ID|CLIENT_ID/i.test(value)
);

function PaywallModalContent({ onClose }) {
    const { currentUser, userData, userDataLoading } = useAuth();
    const [{ isPending, isRejected }, dispatch] = usePayPalScriptReducer();
    const [loading, setLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState("");
    const [billingCycle, setBillingCycle] = useState(() => userData?.paypalStatus === 'ACTIVE' && userData.planType === 'monthly' ? 'annual' : 'monthly');
    const mode = billingChoice(userData, billingCycle);
    const canProceed = ['new','revise'].includes(mode);

    const planIdMonthly = getEnv('VITE_PAYPAL_PLAN_ID_MONTHLY', 'VITE_PAYPAL_PLAN_MONTHLY');
    const planIdAnnual = getEnv('VITE_PAYPAL_PLAN_ID_ANNUAL', 'VITE_PAYPAL_PLAN_ANNUAL');
    const currentPlanId = billingCycle === "annual" ? planIdAnnual : planIdMonthly;
    const hasValidPlans = !isPlaceholder(planIdMonthly) && !isPlaceholder(planIdAnnual);

    const closeButton = React.useRef(null);
    useEffect(() => {
        const previous = document.activeElement;
        closeButton.current?.focus();
        return () => previous?.focus();
    }, []);
    const handleClose = onClose;
    const dialog = React.useRef(null);
    useEffect(() => {
        const keydown = event => {
            if (event.key === 'Escape' && !loading) {
                event.preventDefault();
                onClose();
            }
            if (event.key !== 'Tab' || !dialog.current) return;
            const items = [...dialog.current.querySelectorAll('a[href],button:not(:disabled),iframe,[tabindex="0"]')].filter(el=>el.getClientRects().length);
            if (!items.length) return;
            const first=items[0], last=items.at(-1);
            if (!dialog.current.contains(document.activeElement) || (event.shiftKey ? document.activeElement===first : document.activeElement===last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        };
        document.addEventListener('keydown',keydown);
        return () => document.removeEventListener('keydown',keydown);
    }, [loading,onClose]);

    // ─── Auth + SDK readiness guard ───
    const isReady = !!currentUser && canProceed && !userDataLoading && hasValidPlans && !isPending && !isRejected;

    const handleApprove = async (data, _actions) => {
        if (!currentUser) {
            setErrorMsg("Tu sesión ha expirado. Por favor, recarga la página e inténtalo de nuevo.");
            return;
        }
        setLoading(true);
        setErrorMsg("");
        try {
            if (!data?.subscriptionID) {
                throw new Error('PayPal no devolvió el ID de suscripción.');
            }

            const syncSubscription = httpsCallable(functions, 'syncPayPalSubscription');
            if (mode === 'revise' && data.subscriptionID !== userData.paypalSubscriptionId) throw new Error('subscription_changed');
            await syncSubscription({ subscriptionId: data.subscriptionID, expectedPlan: billingCycle });

            toast.success(mode === 'revise' ? 'PayPal confirmó el cambio de ciclo.' : 'Suscripción PRO activada. PayPal confirmó tu acceso.', { duration: 6000 });
            handleClose();
        } catch {
            setErrorMsg("PayPal aprobó el flujo, pero no pudimos validar tu suscripción automáticamente. Espera unos minutos o contacta a soporte.");
        } finally {
            setLoading(false);
        }
    };

    const handleError = (err) => {
        const msg = err?.message || String(err);
        if (mode === 'revise' || msg.includes('subscription_changed')) {
            setErrorMsg('No se confirmó el cambio. Comprueba el plan en Perfil y en PayPal antes de reintentar.');
        } else if (msg.includes('INSTRUMENT_DECLINED') || msg.includes('funding')) {
            setErrorMsg("Tu método de pago fue rechazado. Verifica tus fondos o intenta con otro método.");
        } else if (msg.includes('popup') || msg.includes('window')) {
            setErrorMsg("La ventana de PayPal se cerró antes de completar el pago. Intenta de nuevo.");
        } else {
            setErrorMsg("En este momento estamos experimentando intermitencias con PayPal. Intenta de nuevo en unos minutos.");
        }
    };

    const handleCancel = (_data) => {
        setErrorMsg("El pago fue cancelado. Inténtalo de nuevo cuando estés listo.");
    };

    // ─── Reset PayPal state without page reload ───
    const resetPaymentState = () => {
        closeButton.current?.focus({preventScroll:true});
        setErrorMsg("");
        setLoading(false);
        dispatch({
            type: DISPATCH_ACTION.RESET_OPTIONS,
            value: {
                "client-id": import.meta.env.VITE_PAYPAL_CLIENT_ID,
                currency: "USD",
                intent: "subscription",
                vault: true,
                components: "buttons",
            },
        });
    };

    return (
        <div ref={dialog} role="dialog" aria-modal="true" aria-label="Suscripción a Freenanzas Pro"
            className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-black/50 p-4">
            {/* ── Full-screen loading overlay during payment processing ── */}
            {loading && (
                <div className="fixed inset-0 bg-black/60 z-[80] flex flex-col items-center justify-center gap-4">
                    <span className="material-symbols-rounded text-5xl text-white animate-spin">progress_activity</span>
                    <p className="text-white text-lg font-semibold animate-pulse">Procesando tu suscripción…</p>
                    <p className="text-white/60 text-sm">No cierres esta ventana</p>
                </div>
            )}

            <div className="relative my-auto max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-6 shadow-2xl sm:p-8 dark:bg-gray-800">
                <button ref={closeButton} aria-label="Cerrar planes"
                    onClick={handleClose}
                    disabled={loading}
                    className="absolute top-2 right-2 grid size-11 place-items-center text-gray-600 hover:text-gray-800 dark:hover:text-gray-200 transition-colors disabled:opacity-30"
                >
                    <FaTimes size={20} />
                </button>

                <div className="flex flex-col items-center text-center">
                    <div className="w-16 h-16 bg-gradient-to-br from-yellow-400 to-yellow-600 rounded-full flex items-center justify-center mb-6 shadow-lg shadow-yellow-500/30">
                        <FaCrown className="text-white text-3xl" />
                    </div>

                    <h2 className="text-3xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-yellow-500 to-amber-600 mb-3">
                        Hazte PRO
                    </h2>

                    <p className="text-gray-600 dark:text-gray-300 mb-6 font-medium">
                        Desbloquea el poder de la Inteligencia Artificial y lleva tus finanzas al siguiente nivel.
                    </p>

                    <div className="bg-gray-50 dark:bg-gray-700/50 rounded-2xl p-4 w-full mb-8 border border-gray-100 dark:border-gray-700">
                        <ul className="text-left space-y-4">
                            <li className="flex items-center text-sm font-medium text-gray-800 dark:text-gray-200">
                                <span className="bg-green-100 dark:bg-green-900/50 text-green-600 dark:text-green-400 p-1 rounded-full mr-3">✔</span>
                                Escaneo de recibos analizados con IA
                            </li>
                            <li className="flex items-center text-sm font-medium text-gray-800 dark:text-gray-200">
                                <span className="bg-green-100 dark:bg-green-900/50 text-green-600 dark:text-green-400 p-1 rounded-full mr-3">✔</span>
                                Consultas directas al Asesor Financiero IA
                            </li>
                            <li className="flex items-center text-sm font-medium text-gray-800 dark:text-gray-200">
                                <span className="bg-green-100 dark:bg-green-900/50 text-green-600 dark:text-green-400 p-1 rounded-full mr-3">✔</span>
                                Exportaciones avanzadas a PDF y Excel
                            </li>
                            <li className="flex items-center text-sm font-medium text-gray-800 dark:text-gray-200">
                                <span className="bg-green-100 dark:bg-green-900/50 text-green-600 dark:text-green-400 p-1 rounded-full mr-3">✔</span>
                                Soporte prioritario
                            </li>
                        </ul>
                    </div>

                    {errorMsg && (
                        <div className="bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 p-3 rounded-lg w-full mb-4 text-sm font-medium flex items-start gap-2">
                            <span className="material-symbols-rounded text-[18px] mt-0.5 shrink-0">error</span>
                            <span>{errorMsg}</span>
                        </div>
                    )}

                    <div className="w-full mb-6">
                        <div className="flex justify-center bg-gray-100 dark:bg-gray-700/50 p-1 rounded-xl w-full mb-4">
                            <button
                                aria-pressed={billingCycle === "monthly"} onClick={() => setBillingCycle("monthly")}
                                className={`flex-1 min-h-11 py-2 text-sm font-bold rounded-lg transition-all ${billingCycle === "monthly"
                                    ? "bg-white dark:bg-gray-600 shadow text-gray-800 dark:text-slate-300"
                                    : "text-slate-600 dark:text-slate-300 hover:text-gray-700 dark:hover:text-gray-200"
                                    }`}
                            >
                                Mensual
                            </button>
                            <button
                                aria-pressed={billingCycle === "annual"} onClick={() => setBillingCycle("annual")}
                                className={`flex-1 min-h-11 py-2 text-sm font-bold rounded-lg transition-all ${billingCycle === "annual"
                                    ? "bg-amber-300 shadow text-slate-950"
                                    : "text-slate-600 dark:text-slate-300 hover:text-gray-700 dark:hover:text-gray-200"
                                    }`}
                            >
                                Anual (-{annualSavingPercent}%)
                            </button>
                        </div>

                        {/* Pricing Display */}
                        <div className="text-center py-2">
                            {billingCycle === "monthly" ? (
                                <div>
                                    <span className="text-4xl font-extrabold text-gray-900 dark:text-slate-300">{priceText(planCents.monthly)}</span>
                                    <span className="text-gray-500 dark:text-gray-400 font-medium ml-1">USD / mes</span>
                                </div>
                            ) : (
                                <div>
                                    <div className="flex items-center justify-center space-x-2 mb-1">
                                        <span className="text-lg line-through text-slate-600 dark:text-slate-300 font-medium">{priceText(12 * planCents.monthly)} USD</span>
                                        <span className="bg-green-100 text-green-700 text-xs font-bold px-2 py-0.5 rounded-full dark:bg-green-900/30 dark:text-green-400">
                                            Ahorra un {annualSavingPercent}%
                                        </span>
                                    </div>
                                    <span className="text-4xl font-extrabold text-gray-900 dark:text-slate-300">{priceText(planCents.annual)}</span>
                                    <span className="text-gray-500 dark:text-gray-400 font-medium ml-1">USD / año</span>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="w-full relative z-0">
                        {/* Auth/SDK not ready — show loading */}
                        {mode === 'revise' && <p className="mb-3 text-sm text-slate-600 dark:text-slate-200">Vas a cambiar el ciclo de tu suscripción actual. Comprueba el importe y la fecha en PayPal antes de aceptar.</p>}
                        {mode === 'current' && <p className="mb-3 text-sm">Este es tu plan actual. Selecciona el otro ciclo para cambiarlo.</p>}
                        {mode === 'manage' && <p className="mb-3 text-sm">Ya tienes una suscripción vinculada. Comprueba su estado o reactívala desde Perfil antes de continuar.</p>}
                        {!isReady && !isRejected && (canProceed || mode === 'wait') && (
                            <div className="flex flex-col items-center gap-2 py-6">
                                <span className="material-symbols-rounded text-3xl text-gray-400 animate-spin">progress_activity</span>
                                <p className="text-gray-500 text-sm">Preparando métodos de pago…</p>
                            </div>
                        )}

                        {isRejected && (
                            <div className="flex flex-col items-center gap-3 py-6 bg-red-50 dark:bg-red-900/30 rounded-xl p-4">
                                <p className="text-red-500 text-sm text-center font-medium">
                                    No pudimos conectar con PayPal.
                                </p>
                                <p className="text-center text-xs text-gray-700 dark:text-gray-200">
                                    Reintenta desde esta cuenta para que PayPal pueda vincular tu suscripción. Si ya aprobaste un pago, comprueba su estado antes de repetirlo.
                                </p>
                                <button type="button" onClick={resetPaymentState} className="rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white">
                                    Reintentar
                                </button>
                            </div>
                        )}

                        {/* PayPal buttons ONLY when auth + SDK are both ready */}
                        {isReady && (
                            <div key={billingCycle}>
                                <PayPalButtons
                                    style={{ layout: "vertical", shape: "pill", color: "gold", label: "subscribe" }}
                                    createSubscription={(data, actions) => {
                                        setErrorMsg("");
                                        if (isPlaceholder(currentPlanId)) {
                                            setErrorMsg("Este plan PRO todavía no está disponible. Contacta a soporte para ayudarte con la suscripción.");
                                            return Promise.reject(new Error('Missing PayPal plan ID'));
                                        }
                                        return startBilling(actions, {
                                            plan_id: currentPlanId,
                                            custom_id: `${currentUser.uid}|${billingCycle}`,
                                        }, billingCycle, userData, async () => (await getDocFromServer(doc(db, 'users', currentUser.uid))).data());
                                    }}
                                    onApprove={handleApprove}
                                    onError={handleError}
                                    onCancel={handleCancel}
                                />
                            </div>
                        )}

                        {!hasValidPlans && (
                            <div className="flex flex-col items-center gap-3 py-6 bg-amber-50 dark:bg-amber-900/30 rounded-xl p-4">
                                <span className="material-symbols-rounded text-3xl text-amber-500">construction</span>
                                <p className="text-amber-700 dark:text-amber-300 text-sm text-center font-medium">
                                    Las suscripciones PRO todavía no están disponibles para cobro público.
                                </p>
                                <p className="text-gray-600 dark:text-gray-300 text-xs text-center">
                                    Falta configurar los planes reales de PayPal. Escríbenos a {SUPPORT_EMAIL}.
                                </p>
                            </div>
                        )}
                    </div>

                    <p className="text-xs text-gray-600 dark:text-gray-300 mt-4 pb-2">
                        Cancela en cualquier momento. Cobro seguro mediante PayPal.
                    </p>

                    <div className="text-xs leading-5 text-gray-600 dark:text-gray-300 px-1">
                        La IA ofrece orientación educativa, no asesoría financiera profesional. Al suscribirte aceptas los{' '}
                        <a href="/terms" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Términos</a>, la{' '}
                        <a href="/privacy" target="_blank" rel="noopener noreferrer" className="font-semibold underline">Privacidad</a> y la{' '}
                        <a href="/refunds-cancellation" target="_blank" rel="noopener noreferrer" className="font-semibold underline">política de reembolsos</a>.
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function PaywallModal({ isOpen, onClose }) {
    if (!isOpen) return null;

    const clientId = import.meta.env.VITE_PAYPAL_CLIENT_ID;

    if (isPlaceholder(clientId)) {
        return (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl w-full max-w-sm text-center">
                    <p className="text-red-500 font-bold mb-4">Error de Configuración</p>
                    <p className="text-gray-700 dark:text-gray-300 text-sm mb-6">
                        El Client ID de PayPal no está configurado. Por favor, comunícate con soporte técnico: {SUPPORT_EMAIL}.
                    </p>
                    <button onClick={onClose} className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 px-4 py-2 rounded-lg font-medium">Cerrar</button>
                </div>
            </div>
        );
    }

    const initialOptions = {
        "client-id": clientId,
        currency: "USD",
        intent: "subscription",
        vault: true,
        components: "buttons"
    };

    return (
        <PayPalScriptProvider options={initialOptions}>
            <PaywallModalContent onClose={onClose} />
        </PayPalScriptProvider>
    );
}
