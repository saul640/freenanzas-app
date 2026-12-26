import { projectPostedTransactions } from '../utils/accounting';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useLoans } from '../hooks/useLoans';
import { collection, query, where, onSnapshot, doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { analyzeSpending, analyzeSpendingLocal, analyzeLoanStrategy, analyzeLoanStrategyLocal } from '../lib/gemini';
import BottomNav from './BottomNav';
import PaywallModal from './PaywallModal';
import { getTransactionAmountMinor, sumTransactionAmounts } from '../utils/transactionTotals';
import { shiftMonth } from '../../functions/calendar';
import { getTransactionCalendarParts } from '../utils/date';

const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const CURRENT_MONTH_KEY = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export default function AIAdvisor() {
    const navigate = useNavigate();
    const { currentUser, isProUser: isPro } = useAuth();
    const { loans } = useLoans(currentUser?.uid);

    const [transactions, setTransactions] = useState([]);
    const [analysis, saveAnalysis] = useState(null);
    const [strategy, saveStrategy] = useState(null);
    const [loading, setLoading] = useState(false);
    const [loadingDebt, setLoadingDebt] = useState(false);
    const [budgetLimit, setBudgetLimit] = useState(0);
    const [showPaywall, setShowPaywall] = useState(false);

    useEffect(() => {
        if (!currentUser || !db) return;
        const month = CURRENT_MONTH_KEY();
        const q = query(collection(db, 'transactions'), where('userId', '==', currentUser.uid),
            where('date', '>=', month + '-01'), where('date', '<', shiftMonth(month, 1) + '-01'));
        const unsub = onSnapshot(q, snap => {
            setTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        });
        return unsub;
    }, [currentUser]);

    // Load budget limit
    useEffect(() => {
        if (!currentUser || !db) return;
        const monthKey = CURRENT_MONTH_KEY();
        const budgetRef = doc(db, 'users', currentUser.uid, 'budgets', monthKey);
        getDoc(budgetRef).then(snap => {
            if (snap.exists()) setBudgetLimit(snap.data().globalLimit || 0);
        }).catch(() => { });
    }, [currentUser]);

    const { totalIncome, totalExpense, categories } = useMemo(() => {
        const now = new Date();
        const thisMonth = now.getMonth();
        const thisYear = now.getFullYear();
        const incomes = [];
        const expenses = [];
        const catMap = Object.create(null);
        projectPostedTransactions(transactions).forEach(tx => {
            const txDate = getTransactionCalendarParts(tx);
            if (!txDate || txDate.month !== thisMonth || txDate.year !== thisYear) return;
            if (tx.type === 'income') incomes.push(tx);
            else if (tx.type === 'expense') {
                expenses.push(tx);
                const cat = tx.category || 'Sin clasificar';
                if (!catMap[cat]) catMap[cat] = { name: cat, amountMinor: 0, count: 0 };
                catMap[cat].amountMinor += getTransactionAmountMinor(tx);
                catMap[cat].count++;
            }
        });
        const categories = Object.values(catMap).map((category) => ({ ...category, amount: category.amountMinor / 100 })).sort((a, b) => b.amount - a.amount);
        return { totalIncome: sumTransactionAmounts(incomes), totalExpense: sumTransactionAmounts(expenses), categories };
    }, [transactions]);

    const formatMoney = useCallback(n => new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n), []);

    // Keep results only in this account's mounted view. A late response for
    // previous totals or a previous billing month cannot replace current data.
    const source = JSON.stringify([currentUser?.uid, CURRENT_MONTH_KEY(), isPro, totalIncome, totalExpense, categories, loans, budgetLimit]);
    const insights = analysis?.source === source ? analysis.value : null;
    const debtPlan = strategy?.source === source ? strategy.value : null;
    const setInsights = value => saveAnalysis({ source, value });
    const setDebtPlan = value => saveStrategy({ source, value });

    const handleAnalyze = async () => {
        setLoading(true);
        const monthName = MONTH_NAMES[new Date().getMonth()];
        try {
            if (!isPro) {
                // Modo Freemium: usa cálculo local sin consumir cuota de API
                const local = analyzeSpendingLocal(categories, totalExpense);
                setInsights(local);
            } else {
                const result = await analyzeSpending({ totalIncome, totalExpense, categories, monthName });
                setInsights(result);
            }
        } catch (e) {
            console.warn('Gemini failed, using local analysis:', e.message);
            const local = analyzeSpendingLocal(categories, totalExpense);
            setInsights(local);
        }
        setLoading(false);
    };

    const handleAnalyzeDebt = async () => {
        if (loans.length === 0) return;
        setLoadingDebt(true);
        const monthName = MONTH_NAMES[new Date().getMonth()];
        try {
            if (!isPro) {
                // Modo Freemium: usa cálculo local sin consumir cuota de API
                const local = analyzeLoanStrategyLocal(loans, categories, totalIncome, totalExpense);
                setDebtPlan(local);
            } else {
                const result = await analyzeLoanStrategy({
                    loans, totalIncome, totalExpense, categories, monthName, budgetLimit
                });
                setDebtPlan(result);
            }
        } catch (e) {
            console.warn('Gemini loan analysis failed, using local:', e.message);
            const local = analyzeLoanStrategyLocal(loans, categories, totalIncome, totalExpense);
            setDebtPlan(local);
        }
        setLoadingDebt(false);
    };

    return (
        <div className="flex flex-col min-h-screen bg-[#f5f7f6]">
            <header className="fixed top-0 left-0 right-0 max-w-md mx-auto z-20 bg-[#f5f7f6]/90 backdrop-blur-md px-6 pt-12 pb-4 flex items-center justify-between">
                <button onClick={() => navigate(-1)} className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-black/5 active:scale-95 transition-all"><span className="material-symbols-rounded text-2xl text-gray-800">arrow_back_ios_new</span></button>
                <h1 className="text-xl font-bold text-gray-900">Asesor Financiero IA</h1>
                <div className="w-10" />
            </header>

            <div className="pt-28 pb-28 px-5 space-y-5">
                {/* Analyze Spending Button */}
                <button onClick={handleAnalyze} disabled={loading || categories.length === 0} className="w-full bg-gradient-to-r from-violet-600 to-indigo-600 text-white font-bold py-4 rounded-2xl shadow-lg disabled:opacity-50 active:scale-[0.98] transition-transform flex items-center justify-center gap-3">
                    {loading ? (
                        <><span className="material-symbols-rounded animate-spin">progress_activity</span> Analizando...</>
                    ) : (
                        <><span className="material-symbols-rounded text-2xl">auto_awesome</span> Analizar Mis Gastos</>
                    )}
                </button>

                {/* Analyze Debt Button - only if loans exist */}
                {loans.length > 0 && (
                    <button onClick={handleAnalyzeDebt} disabled={loadingDebt} className="w-full bg-gradient-to-r from-amber-500 to-orange-600 text-white font-bold py-4 rounded-2xl shadow-lg disabled:opacity-50 active:scale-[0.98] transition-transform flex items-center justify-center gap-3">
                        {loadingDebt ? (
                            <><span className="material-symbols-rounded animate-spin">progress_activity</span> Generando Plan...</>
                        ) : (
                            <><span className="material-symbols-rounded text-2xl">account_balance</span> Plan para Saldar Deudas</>
                        )}
                    </button>
                )}

                {/* Banner Upsell PRO */}
                {!isPro && (insights || debtPlan) && (
                    <div className="bg-gradient-to-br from-violet-600 via-indigo-600 to-blue-600 rounded-[28px] p-6 text-white shadow-xl flex flex-col gap-4 animate-in fade-in duration-500 relative overflow-hidden">
                        <div className="absolute -top-10 -right-10 w-28 h-28 bg-white/10 rounded-full blur-xl" />
                        <div className="flex gap-3">
                            <span className="material-symbols-rounded text-3xl text-amber-300 animate-pulse">workspace_premium</span>
                            <div className="flex-1">
                                <h4 className="font-extrabold text-base">Estás usando Análisis Local Básico</h4>
                                <p className="text-xs text-white/90 mt-1 leading-relaxed">
                                    Obtén el poder de la Inteligencia Artificial avanzada con <strong>Gemini Pro</strong>. Análisis ultra-personalizado de tus hábitos, predicciones a futuro y planes dinámicos de ahorro y deudas.
                                </p>
                            </div>
                        </div>
                        <button onClick={() => setShowPaywall(true)} className="w-full bg-white hover:bg-gray-100 text-indigo-700 font-bold py-3 px-4 rounded-xl text-xs transition-colors shadow-sm flex items-center justify-center gap-2">
                            Desbloquear Inteligencia Artificial Pro 🚀
                        </button>
                    </div>
                )}

                {/* ══════════ DEBT PLAN SECTION ══════════ */}
                {debtPlan && (
                    <div className="space-y-4 animate-in fade-in duration-500">
                        {/* Strategy Header */}
                        <div className="bg-gradient-to-br from-amber-500 to-orange-600 rounded-[28px] p-6 shadow-lg relative overflow-hidden">
                            <div className="absolute -top-10 -right-10 w-32 h-32 bg-white/10 rounded-full blur-2xl" />
                            <div className="flex items-start gap-3">
                                <span className="material-symbols-rounded text-3xl text-white/80">
                                    {debtPlan.estrategiaRecomendada === 'avalancha' ? 'trending_down' : 'ac_unit'}
                                </span>
                                <div>
                                    <p className="text-sm font-bold text-white/90">Plan para Saldar Deudas</p>
                                    <p className="text-white font-extrabold text-lg mt-1">
                                        Método {debtPlan.estrategiaRecomendada === 'avalancha' ? 'Avalancha 🏔️' : 'Bola de Nieve ⛄'}
                                    </p>
                                    <p className="text-white/80 text-sm mt-2 leading-relaxed">{debtPlan.razonEstrategia}</p>
                                </div>
                            </div>
                            {/* Quick Stats */}
                            <div className="flex gap-3 mt-4">
                                {debtPlan.dineroExtraDisponible > 0 && (
                                    <div className="bg-white/15 rounded-2xl px-3 py-2 flex-1">
                                        <p className="text-white/70 text-[10px] font-bold uppercase">Extra/Mes</p>
                                        <p className="text-white font-extrabold">RD$ {formatMoney(debtPlan.dineroExtraDisponible)}</p>
                                    </div>
                                )}
                                {debtPlan.ahorroIntereses > 0 && (
                                    <div className="bg-white/15 rounded-2xl px-3 py-2 flex-1">
                                        <p className="text-white/70 text-[10px] font-bold uppercase">Ahorro Int.</p>
                                        <p className="text-white font-extrabold">RD$ {formatMoney(debtPlan.ahorroIntereses)}</p>
                                    </div>
                                )}
                                {debtPlan.mesesAcelerados > 0 && (
                                    <div className="bg-white/15 rounded-2xl px-3 py-2 flex-1">
                                        <p className="text-white/70 text-[10px] font-bold uppercase">Meses Menos</p>
                                        <p className="text-white font-extrabold">{debtPlan.mesesAcelerados}</p>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Payment Order */}
                        {debtPlan.ordenPago?.length > 0 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-amber-500">format_list_numbered</span>
                                    <h3 className="font-bold text-gray-900">Orden de Pago</h3>
                                </div>
                                <div className="space-y-3">
                                    {debtPlan.ordenPago.map((item, i) => (
                                        <div key={i} className={`flex items-center gap-3 p-3 rounded-2xl ${i === 0 ? 'bg-amber-50 border border-amber-100' : 'bg-gray-50'}`}>
                                            <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold ${i === 0 ? 'bg-amber-500 text-white' : 'bg-gray-200 text-gray-500'}`}>
                                                {item.prioridad}
                                            </span>
                                            <div className="flex-1">
                                                <p className="font-bold text-sm text-gray-900">{item.nombre}</p>
                                                <p className="text-[11px] text-gray-400">Tasa: {item.tasa}% · Balance: RD$ {formatMoney(item.balance)}</p>
                                            </div>
                                            {i === 0 && <span className="text-[10px] font-bold text-amber-600 bg-amber-100 px-2 py-1 rounded-lg">PRIORIDAD</span>}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Expenses to Cut */}
                        {debtPlan.gastosRecortables?.length > 0 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-red-500">content_cut</span>
                                    <h3 className="font-bold text-gray-900">Gastos a Recortar</h3>
                                </div>
                                <div className="space-y-3">
                                    {debtPlan.gastosRecortables.map((item, i) => (
                                        <div key={i} className="bg-red-50 rounded-2xl p-4">
                                            <div className="flex justify-between items-center mb-1">
                                                <span className="font-bold text-gray-900">{item.categoria}</span>
                                                <div className="text-right">
                                                    <span className="text-xs text-red-400 line-through">RD$ {formatMoney(item.gastoActual)}</span>
                                                    <span className="text-sm font-extrabold text-green-600 ml-2">RD$ {formatMoney(item.gastoSugerido)}</span>
                                                </div>
                                            </div>
                                            <p className="text-xs text-gray-500">{item.consejo}</p>
                                            <p className="text-[10px] text-green-600 font-bold mt-1">Ahorra RD$ {formatMoney(item.ahorroPotencial)}/mes</p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Action Plan */}
                        {debtPlan.planAccion?.length > 0 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-emerald-500">rocket_launch</span>
                                    <h3 className="font-bold text-gray-900">Plan de Acción</h3>
                                </div>
                                <div className="space-y-3">
                                    {debtPlan.planAccion.map((step, i) => (
                                        <div key={i} className="flex gap-3 items-start">
                                            <span className="w-7 h-7 bg-emerald-100 rounded-full flex items-center justify-center shrink-0 text-xs font-bold text-emerald-600">{i + 1}</span>
                                            <p className="text-sm text-gray-700 leading-relaxed">{step}</p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Motivational Summary */}
                        {debtPlan.resumen && (
                            <div className="bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-100 rounded-2xl p-4 flex items-start gap-3">
                                <span className="material-symbols-rounded text-emerald-500 text-2xl">emoji_objects</span>
                                <p className="text-sm text-emerald-800 font-medium leading-relaxed">{debtPlan.resumen}</p>
                            </div>
                        )}
                    </div>
                )}

                {/* ══════════ SPENDING INSIGHTS SECTION ══════════ */}
                {insights && (
                    <div className="space-y-4 animate-in fade-in duration-500">
                        {/* Summary */}
                        <div className="bg-gradient-to-br from-violet-500 to-indigo-600 rounded-[28px] p-6 shadow-lg relative overflow-hidden">
                            <div className="absolute -top-10 -right-10 w-32 h-32 bg-white/10 rounded-full blur-2xl" />
                            <div className="flex items-start gap-3">
                                <span className="material-symbols-rounded text-3xl text-white/80">psychology</span>
                                <div>
                                    <p className="text-sm font-bold text-white/90">Resumen de IA</p>
                                    <p className="text-white/80 text-sm mt-1 leading-relaxed">{insights.resumen}</p>
                                </div>
                            </div>
                        </div>

                        {/* Alert */}
                        {insights.alerta && (
                            <div className="bg-red-50 border border-red-100 rounded-2xl p-4 flex items-start gap-3">
                                <span className="material-symbols-rounded text-red-500 text-2xl">warning</span>
                                <p className="text-sm text-red-700 font-medium">{insights.alerta}</p>
                            </div>
                        )}

                        {/* 50-30-20 Rule */}
                        {insights.regla503020 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-indigo-500">pie_chart</span>
                                    <h3 className="font-bold text-gray-900">Regla 50-30-20</h3>
                                </div>
                                <div className="space-y-3">
                                    {[
                                        { label: 'Necesidades', ideal: 50, real: insights.regla503020.necesidadesReal, color: 'bg-blue-500' },
                                        { label: 'Deseos', ideal: 30, real: insights.regla503020.deseosReal, color: 'bg-purple-500' },
                                        { label: 'Ahorro', ideal: 20, real: insights.regla503020.ahorroReal, color: 'bg-emerald-500' },
                                    ].map(item => (
                                        <div key={item.label}>
                                            <div className="flex justify-between text-xs mb-1">
                                                <span className="font-bold text-gray-700">{item.label}</span>
                                                <span className="text-gray-400">Real: {item.real || 0}% · Ideal: {item.ideal}%</span>
                                            </div>
                                            <div className="w-full h-2.5 bg-gray-100 rounded-full overflow-hidden relative">
                                                <div className={`h-full rounded-full ${item.color} transition-all duration-700`} style={{ width: `${Math.min(item.real || 0, 100)}%` }} />
                                                <div className="absolute top-0 h-full w-0.5 bg-gray-400" style={{ left: `${item.ideal}%` }} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                {insights.regla503020.veredicto && <p className="text-xs text-gray-500 mt-3 italic">{insights.regla503020.veredicto}</p>}
                            </div>
                        )}

                        {/* Ant/Vampire Expenses */}
                        {insights.gastosHormiga?.length > 0 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-amber-500">pest_control</span>
                                    <h3 className="font-bold text-gray-900">Gastos Hormiga</h3>
                                </div>
                                <div className="space-y-3">
                                    {insights.gastosHormiga.map((ant, i) => (
                                        <div key={i} className="bg-amber-50 rounded-2xl p-4">
                                            <div className="flex justify-between items-center mb-1">
                                                <span className="font-bold text-gray-900">{ant.categoria}</span>
                                                <span className="text-sm font-extrabold text-amber-600">RD$ {formatMoney(ant.monto)}</span>
                                            </div>
                                            <p className="text-xs text-gray-500">{ant.frecuencia} transacciones · {ant.consejo}</p>
                                        </div>
                                    ))}
                                </div>
                                <div className="mt-4 bg-green-50 rounded-2xl p-4 flex items-center gap-3">
                                    <span className="material-symbols-rounded text-green-500 text-2xl">savings</span>
                                    <div>
                                        <p className="text-xs text-gray-500">Potencial de ahorro mensual</p>
                                        <p className="text-xl font-extrabold text-green-600">RD$ {formatMoney(insights.potencialAhorro)}</p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Tips */}
                        {insights.tips?.length > 0 && (
                            <div className="bg-white rounded-[28px] p-6 shadow-sm">
                                <div className="flex items-center gap-2 mb-4">
                                    <span className="material-symbols-rounded text-cyan-500">lightbulb</span>
                                    <h3 className="font-bold text-gray-900">Tips Personalizados</h3>
                                </div>
                                <div className="space-y-3">
                                    {insights.tips.map((tip, i) => (
                                        <div key={i} className="flex gap-3 items-start">
                                            <span className="w-6 h-6 bg-cyan-100 rounded-full flex items-center justify-center shrink-0 text-xs font-bold text-cyan-600">{i + 1}</span>
                                            <p className="text-sm text-gray-700 leading-relaxed">{tip}</p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <PaywallModal isOpen={showPaywall} onClose={() => setShowPaywall(false)} />
            <p className="mx-6 my-4 text-xs text-gray-500">Resumen en DOP de movimientos contabilizados. Otras monedas y registros sin moneda se consultan por separado en Movimientos.</p>
            <BottomNav />
        </div>
    );
}
