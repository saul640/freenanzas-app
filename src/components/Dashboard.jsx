import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useLoans } from '../hooks/useLoans';
import { useDailyInsight } from '../hooks/useDailyInsight';
import { watchOverview } from '../lib/overviewFeed';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import BottomNav from './BottomNav';
import PaywallModal from './PaywallModal';
import { formatDate, getCategoryIcon, getCategoryColor } from '../utils/format';
import TransactionDetailModal from './TransactionDetailModal';
import { formatMinorMoney, formatTransactionMoney, getTransactionSign, movementStatusSuffix } from '../utils/accounting';

function AccountAccess() {
    const navigate = useNavigate();
    const { logout } = useAuth();
    const [showPlans,setShowPlans] = useState(false);
    const [error,setError] = useState(false);
    return <div className="flex min-h-dvh items-center justify-center bg-[#f7f9f8] p-5 text-slate-900">
        <section inert={showPlans} className="w-full max-w-sm space-y-5 rounded-3xl bg-white p-7 shadow-sm">
            <img width="64" height="64" src="/piggy-bank.png" className="rounded-2xl" alt="" />
            <h1 className="text-2xl font-bold">Revisa tu acceso a Freenanzas</h1>
            <p className="text-sm leading-relaxed text-slate-600">Tu cuenta no tiene acceso PRO activo. Si ya pagaste, consulta el estado de tu suscripción en Perfil antes de volver a suscribirte.</p>
            <div className="space-y-2">
                <button className="min-h-12 w-full rounded-xl bg-emerald-800 px-3 text-sm font-bold text-white" onClick={()=>setShowPlans(true)}>Ver planes PRO</button>
                <button className="min-h-12 w-full rounded-xl border border-emerald-800 px-3 text-sm font-semibold text-emerald-800" onClick={()=>navigate('/profile')}>Mi perfil y suscripción</button>
                <button className="min-h-11 w-full text-sm font-bold text-slate-700" onClick={async()=>{
                    try { await logout(); } catch { setError(true); }
                }}>Cerrar sesión</button>
            </div>
            {error && <p role="alert" className="text-sm text-rose-800">No pudimos cerrar la sesión. Vuelve a intentarlo.</p>}
        </section>
        <PaywallModal isOpen={showPlans} onClose={()=>setShowPlans(false)} />
    </div>;
}

export default function Dashboard() {
    const { userStatus } = useAuth();
    return userStatus === 'EXPIRED' ? <AccountAccess /> : <Overview />;
}

function Overview() {
    const navigate = useNavigate();
    const { currentUser, isProUser, isTrialUser, userData, userStatus, trialDaysLeft, trialDays } = useAuth();
    const { insight: dailyInsightText, loading: insightLoading } = useDailyInsight(userData, currentUser, isProUser);
    const canAccessPremium = isProUser || isTrialUser;

    const [report, setReport] = useState(null);
    const [retry, setRetry] = useState(0);
    const { rows: transactions, balances } = report || { rows: [], balances: [] };
    const [selectedCurrency, setSelectedCurrency] = useState('DOP');

    const currentBalance = balances.find(item => (item.currency || 'UNKNOWN') === selectedCurrency) || balances[0] || { currency: 'DOP', scale: 2, incomeMinor: '0', expenseMinor: '0', savingsMinor: '0', spendingExpenseMinor: '0', availableMinor: '0' };
    // Numeric values are only for visual chart ratios; money labels use exact strings.
    const balance = Object.fromEntries(['income', 'expense', 'savings', 'spendingExpense', 'available'].map(key => [key, Number(currentBalance[`${key}Minor`])]));
    balance.unclassifiedCount = currentBalance.unclassifiedCount ?? transactions.filter(tx => (tx.currency || 'UNKNOWN') === (currentBalance.currency || 'UNKNOWN') && (!tx.category || tx.category === 'Sin clasificar')).length;
    const activeCurrency = currentBalance.currency === 'USD' ? 'USD' : 'DOP';
    const { loans } = useLoans(currentUser?.uid, activeCurrency);
    const movementCount = currentBalance.scaleCounts?.reduce((total,n)=>total+n,0) ?? report?.count;
    const [showBalance, setShowBalance] = useState(true);
    const balanceMoney = (key) => !showBalance ? '••••••' : !report || report.error ? '—' : formatMinorMoney(currentBalance[`${key}Minor`], currentBalance.scale, currentBalance.currency);
    const [balanceTab, setBalanceTab] = useState('spending');
    const [selectedTx, setSelectedTx] = useState(null);
    const [creditCards, setCreditCards] = useState([]);
    const [showPaywall, setShowPaywall] = useState(false);
    const [showDebtGuide, setShowDebtGuide] = useState(false);
    const debtGuideCloseButton = useRef(null);

    const daysRemaining = trialDaysLeft !== undefined ? Math.max(0, trialDaysLeft) : trialDays;

    useEffect(() => {
        if (!showDebtGuide) return undefined;
        debtGuideCloseButton.current?.focus();
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') setShowDebtGuide(false);
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [showDebtGuide]);



    useEffect(() => {
        if (!currentUser || !db) return;

        return watchOverview(currentUser.uid, snapshot => setReport({ ...snapshot }), () => {
            setReport({error: true, rows: [], balances: []});
            console.warn('No pudimos actualizar los movimientos.');
        });
    }, [currentUser, retry]);

    // Load credit cards for modal payment method resolution
    useEffect(() => {
        if (!currentUser || !db) return;
        const setCards = (val) => setCreditCards(val); // Defined setCards before usage
        const unsubscribe = onSnapshot(
            collection(db, 'users', currentUser.uid, 'creditCards'),
            (snap) => setCards(snap.docs.map(d => ({ ...d.data(), id: d.id }))),
            (err) => console.error('Error loading cards:', err),
        );
        return unsubscribe;
    }, [currentUser]);

    const userName = currentUser?.displayName?.split(' ')[0] || 'Usuario';
    const scaleTotal = Math.max(1, Math.max(0, balance.income) + Math.max(0, balance.spendingExpense) + Math.max(0, balance.savings));
    const budgetUsed = balance.income > 0 ? Math.round((balance.spendingExpense / balance.income) * 100) : 0;

    // Orientación basada únicamente en la información de deuda que registró la persona.
    const recommendation = useMemo(() => {
        try {
            const highInterestCards = creditCards.map(c => ({
                name:c.name,
                interestRate:activeCurrency==='USD' ? c.interestRateUSD : c.interestRate,
                balance:activeCurrency==='USD' ? c.balanceUSD ?? c.balanceDolaresALaFecha : c.balanceDOP ?? c.balanceALaFecha ?? c.balance,
            })).filter(c => Number(c.interestRate) > 25 && c.balance > 0);
            const highInterestLoans = (loans || []).filter(l => (Number(l.tasaInteres) || 0) > 25 && l.balancePendiente > 0);

            const allDebts = [
                ...highInterestCards.map(c => ({ name: c.name, rate: Number(c.interestRate), type: 'tarjeta' })),
                ...highInterestLoans.map(l => ({ name: l.nombrePrestamo, rate: Number(l.tasaInteres), type: 'préstamo' }))
            ];

            if (allDebts.length > 0) {
                const worstDebt = allDebts.sort((a, b) => b.rate - a.rate)[0];
                return {
                    title: "Revisa el costo de tu deuda",
                    content: `En Freenanzas registraste una tasa de ${worstDebt.rate}% para una deuda. Confirma la tasa y el balance en tu estado de cuenta. Freenanzas no consulta tu banco.`,
                };
            }
        } catch (error) {
            console.error("No se pudo resumir la deuda", error);
        }

        return {
            title: "Guía para manejar deudas",
            content: "Consulta pasos prácticos y fuentes oficiales para revisar el costo de una tarjeta o préstamo.",
        };
    }, [creditCards, loans, activeCurrency]);

    return (
        <div className="dashboard-screen flex flex-col min-h-screen bg-[#f7f9f8] dark:bg-slate-900 transition-colors duration-200">
            {/* Header */}
            <header className="px-4 sm:px-6 pt-6 pb-4">
                <div className="flex justify-between items-center">
                    <div className="min-w-0">
                        <h1 className="text-2xl font-bold flex items-center gap-2 text-slate-900 dark:text-indigo-200 transition-colors duration-200">
                            <span className="truncate">Hola, {userName}</span>
                            {isProUser && !isTrialUser && (
                                <span className="material-symbols-rounded text-amber-500 text-xl" title="Usuario PRO">crown</span>
                            )}
                        </h1>
                        <p className="text-sm text-emerald-800 dark:text-emerald-300 mt-1 transition-colors duration-200">Tu resumen financiero</p>
                    </div>
                    <div className="flex items-center gap-2">

                        <button aria-label="Abrir perfil" onClick={() => navigate('/profile')} className="w-12 h-12 rounded-full bg-orange-100 flex items-center justify-center overflow-hidden">
                            {currentUser?.photoURL ? (
                                <img src={currentUser.photoURL} alt="Avatar" className="w-full h-full object-cover" />
                            ) : (
                                <span className="material-symbols-rounded text-orange-600">person</span>
                            )}
                        </button>
                    </div>
                </div>
            </header>

            {/* Promotional trial banner — no otorga acceso, solo informa */}
            {userStatus === 'TRIAL' && (
                <div className="mx-6 mt-1 flex items-center gap-2 bg-gradient-to-r from-blue-500 to-indigo-600 text-white rounded-2xl px-4 py-3 shadow-md border border-indigo-400/30">
                    <span className="material-symbols-rounded text-xl animate-pulse">auto_awesome</span>
                    <p className="flex-1 text-sm font-medium">
                        🎁 Tienes {daysRemaining} días de prueba PRO restantes. ¡Mejora ahora!
                    </p>
                    <button
                        onClick={() => setShowPaywall(true)}
                        className="bg-white text-indigo-600 text-xs font-bold px-3 py-1.5 rounded-xl active:scale-95 transition-transform whitespace-nowrap"
                    >
                        Ir a PRO
                    </button>
                </div>
            )}

            {/* Content */}
            <div className="dashboard-layout grid items-start gap-5 px-4 sm:px-6 pb-32">
              <div className="min-w-0 space-y-4">
                {!report && <p role="status" className="text-sm text-slate-600">Actualizando saldos…</p>}
                {report?.error && <div role="alert" className="flex flex-wrap justify-between items-center gap-2 p-3 rounded-xl text-sm bg-amber-50 text-amber-950">
                    <span>No se pudieron actualizar los saldos.</span>
                    <button type="button" className="min-h-11 font-bold underline" onClick={() => { setReport(null); setRetry(value => value + 1); }}>Reintentar</button>
                </div>}

                {report?.meta?.fromCache && <p role="status" className="px-6 text-xs">Saldo local pendiente de confirmación con el servidor.</p>}
                {balances.length > 0 && (
                    <label className="flex items-center justify-between gap-3 text-sm text-slate-700 dark:text-slate-200">
                        Resumen por moneda
                        <select aria-label="Moneda del resumen" className="max-w-[54%] min-h-11 font-semibold rounded-xl border border-slate-200 bg-white text-emerald-950 p-2" value={currentBalance.currency || 'UNKNOWN'} onChange={event => setSelectedCurrency(event.target.value)}>
                            {balances.map(item => <option key={item.currency || 'UNKNOWN'} value={item.currency || 'UNKNOWN'}>{item.currency || 'Moneda sin registrar'}</option>)}
                        </select>
                    </label>
                )}
                {currentBalance.missingCurrency && <p className="text-xs text-amber-700">Estos registros antiguos no indican moneda. Se muestran separados hasta que la confirmes.</p>}
                {/* Balance Tabs */}
                <div className="flex p-1 bg-gray-100 dark:bg-slate-800 rounded-2xl shadow-sm border border-gray-200/50 dark:border-slate-700">
                    <button
                        aria-pressed={balanceTab === 'spending'} onClick={() => setBalanceTab('spending')}
                        className={`flex-1 py-2.5 text-sm font-bold rounded-xl transition-all duration-300 flex items-center justify-center gap-1.5 ${balanceTab === 'spending'
                            ? 'bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-400 shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-800'
                            }`}
                    >
                        <span className="material-symbols-rounded text-lg">account_balance_wallet</span>
                        Neto registrado
                    </button>
                    <button
                        aria-pressed={balanceTab === 'savings'} onClick={() => setBalanceTab('savings')}
                        className={`flex-1 py-2.5 text-sm font-bold rounded-xl transition-all duration-300 flex items-center justify-center gap-1.5 ${balanceTab === 'savings'
                            ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-400 shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-800'
                            }`}
                    >
                        <span className="material-symbols-rounded text-lg">savings</span>
                        Mis Ahorros
                    </button>
                </div>

                {/* Balance Cards */}
                <div className="relative">
                    {/* Card: Para Gastar */}
                    <div
                        className={`overflow-hidden rounded-3xl p-5 shadow-sm border border-white/10 transition-all duration-500 ease-in-out ${balanceTab === 'spending'
                            ? 'relative opacity-100 translate-y-0 pointer-events-auto'
                            : 'hidden'
                            } bg-emerald-950`}
                    >
                        <div className="absolute -top-16 -right-10 w-40 h-40 bg-white/20 rounded-full blur-3xl" aria-hidden="true"></div>
                        <div className="absolute -bottom-20 -left-16 w-52 h-52 bg-emerald-900/30 rounded-full blur-3xl" aria-hidden="true"></div>
                        <div className="absolute inset-0 bg-white/10 backdrop-blur-[2px]" aria-hidden="true"></div>
                        <div className="relative z-10 flex justify-between items-center mb-1">
                            <div className="flex items-center gap-2">
                                <span className="material-symbols-rounded text-white/80 text-lg">account_balance_wallet</span>
                                <p className="text-xs text-white/80 font-semibold tracking-wider uppercase">Neto de movimientos</p>
                            </div>
                            <button aria-label={showBalance ? 'Ocultar importes' : 'Mostrar importes'} onClick={() => setShowBalance(!showBalance)} className="text-white/90 hover:text-white transition-colors">
                                <span className="material-symbols-rounded text-xl">{showBalance ? 'visibility' : 'visibility_off'}</span>
                            </button>
                        </div>
                        <h2 className="relative z-10 text-3xl font-bold text-white mt-2 break-words tabular-nums">
                            {showBalance ? (
                                balanceMoney('available')
                            ) : (
                                `${currentBalance.currency || 'Moneda sin registrar'} ••••••`
                            )}
                        </h2>
                        <div className="relative z-10 flex items-center gap-3 mt-3">
                            {showBalance && movementCount > 0 && (
                                <p className="text-sm text-white/90 inline-flex items-center gap-1 bg-white/15 px-2.5 py-1 rounded-full">
                                    <span aria-hidden="true" className="material-symbols-rounded text-sm">receipt_long</span>
                                    {movementCount} {movementCount===1 ? 'movimiento' : 'movimientos'}
                                </p>
                            )}
                            {balance.savings > 0 && (
                                <p className="text-[11px] text-white/70 inline-flex items-center gap-1 bg-white/10 px-2 py-1 rounded-full">
                                    <span className="material-symbols-rounded text-xs">lock</span>
                                    {balanceMoney('savings')} en ahorro
                                </p>
                            )}
                        </div>
                    </div>

                    {/* Card: Mis Ahorros */}
                    <div
                        className={`overflow-hidden rounded-3xl p-5 shadow-sm border border-white/10 transition-all duration-500 ease-in-out ${balanceTab === 'savings'
                            ? 'relative opacity-100 translate-y-0 pointer-events-auto'
                            : 'hidden'
                            } bg-gradient-to-br from-indigo-500 to-violet-800`}
                    >
                        <div className="absolute -top-16 -right-10 w-40 h-40 bg-white/15 rounded-full blur-3xl" aria-hidden="true"></div>
                        <div className="absolute -bottom-20 -left-16 w-52 h-52 bg-violet-900/40 rounded-full blur-3xl" aria-hidden="true"></div>
                        <div className="absolute inset-0 bg-white/5 backdrop-blur-[2px]" aria-hidden="true"></div>
                        <div className="relative z-10 flex justify-between items-center mb-1">
                            <div className="flex items-center gap-2">
                                <span className="material-symbols-rounded text-white/80 text-lg">savings</span>
                                <p className="text-xs text-white/80 font-semibold tracking-wider uppercase">Fondo de Ahorro</p>
                            </div>
                            <button aria-label={showBalance ? 'Ocultar importes' : 'Mostrar importes'} onClick={() => setShowBalance(!showBalance)} className="text-white/90 hover:text-white transition-colors">
                                <span className="material-symbols-rounded text-xl">{showBalance ? 'visibility' : 'visibility_off'}</span>
                            </button>
                        </div>
                        <h2 className="relative z-10 text-3xl font-bold text-white mt-2 break-words tabular-nums">
                            {showBalance ? (
                                balanceMoney('savings')
                            ) : (
                                `${currentBalance.currency || 'Moneda sin registrar'} ••••••`
                            )}
                        </h2>
                        <div className="relative z-10 flex items-center gap-3 mt-3">
                            <p className="text-sm text-white/90 inline-flex items-center gap-1 bg-white/15 px-2.5 py-1 rounded-full">
                                <span className="material-symbols-rounded text-sm">lock</span>
                                Protegido
                            </p>
                            {balance.available > 0 && (
                                <p className="text-[11px] text-white/70 inline-flex items-center gap-1 bg-white/10 px-2 py-1 rounded-full">
                                    <span className="material-symbols-rounded text-xs">account_balance_wallet</span>
                                    {balanceMoney('available')} de neto
                                </p>
                            )}
                        </div>
                    </div>
                </div>

                <button type="button" onClick={() => navigate('/plan?currency=' + activeCurrency)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-emerald-100 bg-white p-4 text-left shadow-sm dark:border-slate-700 dark:bg-slate-800">
                    <span aria-hidden="true" className="material-symbols-rounded rounded-xl bg-emerald-50 p-2 text-emerald-800">calendar_month</span>
                    <span className="flex-1"><strong className="block text-sm">Mi plan financiero</strong>
                        <span className="block text-xs text-slate-500 dark:text-slate-300">Disponible, patrimonio y próximos 90 días</span>
                    </span>
                    <span aria-hidden="true" className="material-symbols-rounded text-emerald-600">chevron_right</span>
                </button>

                {showBalance && balance.unclassifiedCount > 0 && (
                    <div role="status" className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
                        <p className="text-sm font-semibold">{balance.unclassifiedCount} {balance.unclassifiedCount === 1 ? 'movimiento está' : 'movimientos están'} sin clasificar.</p>
                        <button type="button" onClick={() => navigate('/transactions')} className="mt-2 min-h-10 rounded-lg px-2 text-sm font-bold underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-900">Revisar y clasificar</button>
                    </div>
                )}
                <button onClick={() => navigate('/add')} className="min-h-14 w-full rounded-2xl bg-emerald-700 px-5 py-3 text-left text-white shadow-md transition hover:bg-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-900 active:scale-[0.99]">
                    <span className="flex items-center gap-3"><span aria-hidden="true" className="material-symbols-rounded rounded-xl bg-white/15 p-2 text-2xl">add</span><span><span className="block font-bold">Registrar movimiento</span><span className="block text-xs text-white/85">Ingreso o gasto · datos esenciales</span></span></span>
                </button>
                <button type="button" onClick={() => navigate('/transactions/import')} className="min-h-11 w-full rounded-xl border border-emerald-700 bg-white px-4 py-2 text-left text-sm font-semibold text-emerald-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-900 dark:bg-slate-800 dark:text-emerald-100">
                    Importar movimientos desde CSV
                </button>

                {/* Financial Tools Grid */}
                <div>
                    <h3 className="text-lg font-bold text-gray-800 dark:text-indigo-200 mb-3 transition-colors duration-200">Herramientas Financieras</h3>
                    <div className="home-tools grid grid-cols-2 gap-3">
                        <button onClick={() => navigate('/recurring')} className="bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-gray-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left">
                            <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-indigo-500 dark:text-indigo-400">event_repeat</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Recurrentes</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Calendario</p></div>
                        </button>
                        <button onClick={() => navigate('/budget?currency=' + activeCurrency)} className="bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-gray-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left">
                            <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-emerald-500 dark:text-emerald-400">account_balance</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Presupuesto</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Mensual</p></div>
                        </button>
                        <button onClick={() => canAccessPremium ? navigate('/cards') : setShowPaywall(true)} className={`bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-gray-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left relative ${!canAccessPremium ? 'opacity-70' : ''}`}>
                            <div className="w-10 h-10 rounded-xl bg-purple-100 dark:bg-purple-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-purple-500 dark:text-purple-400">credit_card</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Tarjetas</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Crédito</p></div>
                            {!canAccessPremium && <span className="absolute top-2 right-2 material-symbols-rounded text-amber-500 text-sm drop-shadow-md">lock</span>}
                        </button>
                        <button onClick={() => navigate('/advisor?currency=' + activeCurrency)} className="bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-gray-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left">
                            <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-violet-500 dark:text-violet-400">auto_awesome</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Asesor IA</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Proyección</p></div>
                        </button>
                        <button onClick={() => canAccessPremium ? navigate('/loans') : setShowPaywall(true)} className={`bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-gray-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left relative ${!canAccessPremium ? 'opacity-70' : ''}`}>
                            <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-amber-500 dark:text-amber-400">account_balance</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Préstamos</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Deudas</p></div>
                            {!canAccessPremium && <span className="absolute top-2 right-2 material-symbols-rounded text-amber-500 text-sm drop-shadow-md">lock</span>}
                        </button>
                        <button onClick={() => canAccessPremium ? navigate('/add-advanced?consulta=1&currency=' + activeCurrency) : setShowPaywall(true)} className={`bg-white dark:bg-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-sm dark:shadow-indigo-500/10 border border-cyan-100 dark:border-slate-700 active:scale-95 hover:-translate-y-1 hover:shadow-md transition-all duration-300 text-left relative ${!canAccessPremium ? 'opacity-70' : ''}`}>
                            <div className="w-10 h-10 rounded-xl bg-cyan-100 dark:bg-cyan-500/20 flex items-center justify-center transition-colors duration-200"><span className="material-symbols-rounded text-cyan-500 dark:text-cyan-400">smart_toy</span></div>
                            <div><p className="text-sm font-bold text-gray-800 dark:text-slate-300 transition-colors duration-200">Filtro IA</p><p className="text-xs text-slate-600 dark:text-slate-300 transition-colors duration-200">Preventivo</p></div>
                            {!canAccessPremium && <span className="absolute top-2 right-2 material-symbols-rounded text-amber-500 text-sm drop-shadow-md">lock</span>}
                        </button>
                    </div>
                </div>

              </div>
              <div className="min-w-0 space-y-5">
                {/* Recent Transactions */}
                <section>
                    <div className="flex justify-between items-center mb-4">
                        <h3 className="text-lg font-bold">Movimientos Recientes</h3>
                        <button onClick={() => navigate('/transactions')} className="text-emerald-800 dark:text-emerald-300 text-sm font-bold hover:underline transition-all">Ver todo</button>
                    </div>

                    {transactions.length === 0 ? (
                        <div className="text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-dashed border-gray-200 dark:border-slate-700 transition-colors duration-200">
                            <span className="material-symbols-rounded text-4xl text-gray-300 dark:text-slate-600 mb-2">receipt_long</span>
                            <p className="text-slate-600 dark:text-slate-300 text-sm mt-2 transition-colors duration-200">{report?.error ? 'Historial sin confirmar' : !report ? 'Cargando movimientos…' : report.count ? 'Hay movimientos sin fecha. Revisa el historial completo.' : 'No tienes transacciones aún.'}</p>
                            <button onClick={() => navigate('/add')} className="mt-4 text-primary dark:text-primary-dark font-medium text-sm hover:-translate-y-0.5 transition-transform inline-block">+ Agregar primera</button>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-100 rounded-2xl bg-white overflow-hidden border border-slate-100">
                            {transactions.slice(0, 5).map((tx) => (
                                <button
                                    key={tx.id}
                                    onClick={() => setSelectedTx(tx)}
                                    className="recent-row w-full flex items-center justify-between gap-2 bg-white dark:bg-slate-800 px-3 py-4 text-left enabled:hover:bg-emerald-50 dark:enabled:hover:bg-slate-700"
                                    disabled={!showBalance}
                                >
                                    <div className="flex items-center gap-3">
                                        <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${showBalance ? getCategoryColor(tx.category) : 'text-slate-600 bg-slate-100'}`}>
                                            <span className="material-symbols-rounded text-xl">{showBalance ? getCategoryIcon(tx.category) : 'receipt_long'}</span>
                                        </div>
                                        <div>
                                            <p className="font-semibold text-sm dark:text-slate-300">{showBalance ? tx.note || tx.category || 'Sin clasificar' : 'Movimiento'}</p>
                                            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{formatDate(tx.date || tx.timestamp)}{showBalance && movementStatusSuffix(tx)}</p>
                                        </div>
                                    </div>
                                    <span className={`font-bold text-sm ${tx.type === 'expense' ? 'text-gray-800 dark:text-zinc-100' : 'text-emerald-800 dark:text-green-300'}`}>
                                        {showBalance ? getTransactionSign(tx) + formatTransactionMoney(tx) : '••••••'}
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                </section>
                {/* Gastos vs Ingresos Dashboard */}
                <div className="home-totals bg-white rounded-2xl p-4 border border-slate-100">
                    <h3 className="text-lg font-bold text-gray-800 mb-5">Ingresos y gastos acumulados</h3>
                    <div className="flex items-center justify-between mb-5">
                        <div className="flex-1">
                            <p className="text-xs text-gray-500 mb-1 flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-primary shadow-sm shadow-primary/30"></span> Ingresos</p>
                            <p className="font-bold text-xl text-gray-800">{balanceMoney('income')}</p>
                        </div>
                        <div className="w-px h-12 bg-gray-100 mx-4"></div>
                        <div className="flex-1 text-right">
                            <p className="text-xs text-gray-500 mb-1 flex items-center justify-end gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-red-500 shadow-sm shadow-red-500/30"></span> Gastos</p>
                            <p className="font-bold text-xl text-gray-800">{balanceMoney('spendingExpense')}</p>
                        </div>
                    </div>

                    {/* Savings indicator row */}
                    {balance.savings > 0 && (
                        <div className="flex items-center justify-between mb-5 bg-indigo-50 dark:bg-indigo-900/20 rounded-2xl px-4 py-3">
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 shadow-sm shadow-indigo-500/30"></span>
                                <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">Ahorro registrado</p>
                            </div>
                            <p className="font-bold text-indigo-700 dark:text-indigo-300">{balanceMoney('savings')}</p>
                        </div>
                    )}

                    {/* Barra combinada */}
                    <div className="w-full h-3 border border-gray-100/50 bg-gray-50 rounded-full overflow-hidden flex relative shadow-inner">
                        {!showBalance || (balance.income === 0 && balance.spendingExpense === 0 && balance.savings === 0) ? (
                            <div className="w-full h-full bg-gray-100" />
                        ) : (
                            <>
                                <div
                                    className="h-full bg-primary transition-all duration-1000 ease-out"
                                    style={{ width: `${(Math.max(0, balance.income) / scaleTotal) * 100}%` }}
                                />
                                <div
                                    className="h-full bg-red-500 transition-all duration-1000 ease-out"
                                    style={{ width: `${(Math.max(0, balance.spendingExpense) / scaleTotal) * 100}%` }}
                                />
                                {balance.savings > 0 && (
                                    <div
                                        className="h-full bg-indigo-500 transition-all duration-1000 ease-out"
                                        style={{ width: `${(Math.max(0, balance.savings) / scaleTotal) * 100}%` }}
                                    />
                                )}
                            </>
                        )}
                    </div>
                    {showBalance && balance.income > 0 && (
                        <div className="mt-4 flex items-center justify-center gap-2">
                            <div className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${budgetUsed > 90 ? 'bg-red-50 text-red-600' : budgetUsed > 70 ? 'bg-yellow-50 text-yellow-600' : 'bg-primary/10 text-primary-dark'}`}>
                                {budgetUsed}% gastado
                            </div>
                            <span className="text-xs text-gray-400">de tus ingresos</span>
                        </div>
                    )}
                </div>

                {/* Insight del día */}
                <div className="flex items-start gap-3 rounded-2xl border border-amber-100 dark:border-amber-900/50 bg-gradient-to-r from-amber-50 via-amber-50 to-emerald-50 dark:from-slate-800 dark:via-slate-800 dark:to-slate-800 p-4 shadow-sm transition-colors duration-200">
                    <div className="w-11 h-11 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 flex items-center justify-center shadow-sm shrink-0 transition-colors duration-200">
                        {insightLoading ? (
                            <span className="material-symbols-rounded animate-spin opacity-50">sync</span>
                        ) : (
                            <span className="material-symbols-rounded">lightbulb</span>
                        )}
                    </div>
                    <div className="flex-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-700/80 dark:text-amber-400/80 transition-colors duration-200">Consejo del día</p>
                        {insightLoading ? (
                            <p className="text-sm text-amber-900/60 dark:text-slate-400 animate-pulse transition-colors duration-200">Analizando tus finanzas...</p>
                        ) : (
                            <p className="text-sm text-amber-900 dark:text-slate-300 transition-colors duration-200">{!showBalance ? 'Consejo oculto por privacidad' : dailyInsightText || "Un presupuesto es decir a tu dinero a dónde ir en lugar de preguntarte a dónde fue."}</p>
                        )}
                    </div>
                </div>

                {/* Guía de deuda: orientación educativa, sin conexión bancaria ni ofertas */}
                <div className="bg-white dark:bg-slate-800 rounded-3xl p-5 shadow-sm dark:shadow-indigo-500/20 border border-gray-100 dark:border-slate-700 overflow-hidden relative transition-all duration-300 hover:shadow-md">
                    <div className="absolute top-0 right-0 p-3">
                        <span className="material-symbols-rounded text-primary/20 dark:text-primary/10 text-4xl leading-none">request_quote</span>
                    </div>
                    <h3 className="text-xs font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-2 transition-colors duration-200">Orientación financiera</h3>
                    <p className="text-sm font-bold text-gray-800 dark:text-indigo-200 mb-1 transition-colors duration-200">{showBalance ? recommendation.title : 'Guía para manejar deudas'}</p>
                    <p className="text-xs text-gray-500 dark:text-slate-300 mb-4 pr-10 transition-colors duration-200">{showBalance ? recommendation.content : 'Información oculta por privacidad'}</p>

                    <button type="button" onClick={() => setShowDebtGuide(true)} className="inline-flex min-h-11 items-center gap-2 bg-primary text-black text-xs font-bold px-4 py-2.5 rounded-xl active:scale-95 transition-transform shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800">
                        Abrir guía paso a paso
                        <span aria-hidden="true" className="material-symbols-rounded text-sm">arrow_forward</span>
                    </button>
                </div>

                {showDebtGuide && (
                    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowDebtGuide(false); }}>
                        <section role="dialog" aria-modal="true" aria-labelledby="debt-guide-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl dark:bg-slate-800 sm:rounded-3xl sm:p-7">
                            <div className="flex items-start justify-between gap-4">
                                <div>
                                    <p className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Sin conexión bancaria</p>
                                    <h2 id="debt-guide-title" className="mt-1 text-xl font-bold text-slate-900 dark:text-white">Guía para revisar y reducir una deuda</h2>
                                </div>
                                <button ref={debtGuideCloseButton} type="button" aria-label="Cerrar guía" onClick={() => setShowDebtGuide(false)} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-800 dark:text-slate-200 dark:hover:bg-slate-700">
                                    <span aria-hidden="true" className="material-symbols-rounded">close</span>
                                </button>
                            </div>
                            <ol className="mt-5 list-decimal space-y-4 pl-5 text-sm leading-6 text-slate-700 dark:text-slate-200">
                                <li><strong>Confirma los datos.</strong> Revisa el estado de cuenta y contrato: balance al corte, tasa anual, pago mínimo, fecha límite y cargos. Los datos guardados aquí son los que tú registraste; no se actualizan desde el banco.</li>
                                <li><strong>Evita caer en mora.</strong> Si puedes, paga el balance al corte completo antes de la fecha límite. Si no puedes, paga al menos el mínimo a tiempo y calcula cuánto adicional puedes destinar sin dejar de cubrir gastos esenciales.</li>
                                <li><strong>Calcula un plan realista.</strong> Introduce balance, tasa anual y pago mensual en la <a className="font-semibold text-emerald-800 underline dark:text-emerald-300" href="https://prousuario.gob.do/educacion-financiera/calculadoras-financieras/pago-de-tarjeta-de-credito/" target="_blank" rel="noopener noreferrer">calculadora de pago de tarjeta de ProUsuario</a>. Sus resultados son aproximados, no una cotización ni garantía.</li>
                                <li><strong>Compara antes de consolidar o refinanciar.</strong> Solicita condiciones por escrito a entidades reguladas y compara tasa, plazo, cuotas, seguros, comisiones y total a pagar. Usa <a className="font-semibold text-emerald-800 underline dark:text-emerald-300" href="https://simbad.sb.gob.do/" target="_blank" rel="noopener noreferrer">SIMBAD de la Superintendencia de Bancos</a> como referencia de mercado; sus tasas promedio no son ofertas personales. Una cuota menor puede costar más si extiende el plazo.</li>
                                <li><strong>Si no puedes cumplir, contacta a tu entidad</strong> cuanto antes y pide alternativas y el costo total por escrito. Verifica cualquier acuerdo antes de aceptarlo.</li>
                            </ol>
                            <p className="mt-5 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100"><strong>Importante:</strong> estas fuentes permiten verificar datos y comparar opciones, pero ningún método garantiza aprobación, ahorro o una tasa específica. Freenanzas no recomienda ni vende una oferta bancaria en esta pantalla.</p>
                            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                                <a className="text-xs font-semibold text-emerald-800 underline dark:text-emerald-300" href="https://prousuario.gob.do/educacion-financiera/preguntas-frecuentes/" target="_blank" rel="noopener noreferrer">Ayuda y reclamaciones: ProUsuario</a>
                                <button type="button" onClick={() => setShowDebtGuide(false)} className="min-h-11 rounded-xl bg-slate-100 px-5 text-sm font-bold text-slate-800 hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-800 dark:bg-slate-700 dark:text-white dark:hover:bg-slate-600">Cerrar</button>
                            </div>
                        </section>
                    </div>
                )}

              </div>
            </div>

            {/* Transaction Detail Modal */}
            {selectedTx && (
                <TransactionDetailModal
                    transaction={selectedTx}
                    creditCards={creditCards}
                    onClose={() => setSelectedTx(null)}
                />
            )}

            {/* Bottom Navigation */}
            <PaywallModal isOpen={showPaywall} onClose={() => setShowPaywall(false)} />

            <BottomNav />
        </div>
    );
}
