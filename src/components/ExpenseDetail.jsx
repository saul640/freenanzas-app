import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useTransactions } from '../hooks/useTransactions';
import { getCategoryIcon, getCategoryColor } from '../utils/format';
import { localDateKey } from '../utils/date';
import BottomNav from './BottomNav';
import PaywallModal from './PaywallModal';
import { summarizeTransactions, formatMinorMoney, formatTransactionMoney, getTransactionSign, movementStatusSuffix, getAccountingEffect, getOperationLabel } from '../utils/accounting';

export default function ExpenseDetail() {
    const navigate = useNavigate();
    const { currentUser, isProUser: isPro } = useAuth();
    const { transactions, loading, loadingMore, error, complete, fromCache, refresh } = useTransactions(currentUser?.uid, { all: true });
    const [showPaywall, setShowPaywall] = useState(false);

    // ─── Filters ───
    const [typeFilter, setTypeFilter] = useState('all'); // all | expense | income
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [showFilters, setShowFilters] = useState(false);
    const [currency, setCurrency] = useState('DOP');

    // ─── Filtered transactions ───
    const filtered = useMemo(() => {
        return transactions.filter((tx) => {

            // Type filter
            if (typeFilter !== 'all' && !(getAccountingEffect(tx)?.[`${typeFilter}Minor`])) return false;

            // Date filter
            const txDate = tx.date || (tx.timestamp?.toDate ? localDateKey(tx.timestamp.toDate()) : null);
            if ((dateFrom || dateTo) && !txDate) return false;
            if (dateFrom && txDate && txDate < dateFrom) return false;
            if (dateTo && txDate && txDate > dateTo) return false;

            return true;
        });
    }, [transactions, typeFilter, dateFrom, dateTo]);

    // ─── Summary ───
    const summaries = useMemo(() => summarizeTransactions(filtered), [filtered]);
    const summary = summaries.find(item => (item.currency || 'UNKNOWN') === currency) || summaries[0] || { currency: 'DOP', scale: 2, incomeMinor: '0', expenseMinor: '0', availableMinor: '0' };
    const summaryMoney = key => formatMinorMoney(summary[`${key}Minor`], summary.scale, summary.currency);

    // ─── Export handlers ───
    const [exportError, setExportError] = useState('');
    const [exporting, setExporting] = useState({});
    const [view, setView] = useState(null);
    const filterKey = [typeFilter, dateFrom, dateTo].join('|');
    const visibleRows = view?.key === filterKey ? view.rows : 50;
    const download = async format => {
        if (!complete || !filtered.length || exporting[format]) return;
        if (!isPro) { setShowPaywall(true); return; }
        setExportError('');
        setExporting(previous => ({...previous, [format]: true}));
        try {
            if (format === 'pdf') {
                const { exportExpensesToPdf } = await import('../utils/exportPdf');
                await exportExpensesToPdf(filtered);
            } else {
                const { exportExpensesToExcel } = await import('../utils/exportExcel');
                await exportExpensesToExcel(filtered);
            }
        } catch {
            setExportError('No se pudo preparar la descarga. Revisa la conexión y el intervalo de fechas e inténtalo de nuevo.');
        } finally {
            setExporting(previous => ({...previous, [format]: false}));
        }
    };

    const clearFilters = () => {
        setTypeFilter('all');
        setDateFrom('');
        setDateTo('');
    };

    const hasActiveFilters = typeFilter !== 'all' || dateFrom || dateTo;

    const formatTxDate = (tx) => {
        const date = tx.date ? new Date(tx.date + 'T12:00:00') : tx.timestamp?.toDate?.();
        if (date) return date.toLocaleDateString('es-DO', { day: '2-digit', month: 'short', year: 'numeric' });
        return 'Sin fecha';
    };

    return (
        <div className="flex flex-col min-h-screen bg-[#f7f9f8] max-w-md mx-auto relative shadow-2xl overflow-x-hidden pb-40">
            {/* Header */}
            <header className="bg-gradient-to-br from-[#0df259] to-emerald-800 text-black px-6 pt-12 pb-6 rounded-b-[2rem] shadow-lg relative z-10">
                <div className="absolute -top-16 -right-10 w-40 h-40 bg-white/20 rounded-full blur-3xl" aria-hidden="true"></div>
                <div className="absolute -bottom-20 -left-16 w-52 h-52 bg-emerald-900/30 rounded-full blur-3xl" aria-hidden="true"></div>
                <div className="relative z-10">
                    <div className="flex justify-between items-center mb-1">
                        <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-sm font-medium opacity-80 hover:opacity-100 transition-opacity">
                            <span className="material-symbols-rounded text-lg">arrow_back</span>
                            Volver
                        </button>
                    </div>
                    <h1 className="text-2xl font-bold tracking-tight mt-2">Detalle de Gastos</h1>
                    <p className="text-sm opacity-80 mt-1">Visualiza y exporta tus transacciones</p>
                </div>
            </header>

            {/* Export & Filter Buttons */}
            <div className="px-6 -mt-4 relative z-20">
                <div className="bg-white rounded-2xl p-3 shadow-lg border border-gray-100 flex items-center gap-2">
                    <button
                        onClick={() => download('pdf')}
                        aria-busy={Boolean(exporting.pdf)}
                        disabled={exporting.pdf || !complete || filtered.length === 0}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-red-50 text-red-600 font-semibold text-xs transition-all active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                    >
                        <span className="material-symbols-rounded text-base">picture_as_pdf</span>
                        PDF
                    </button>
                    <button
                        onClick={() => download('excel')}
                        aria-busy={Boolean(exporting.excel)}
                        disabled={exporting.excel || !complete || filtered.length === 0}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-green-50 text-green-700 font-semibold text-xs transition-all active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                    >
                        <span className="material-symbols-rounded text-base">table_chart</span>
                        Excel
                    </button>
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl font-semibold text-xs transition-all active:scale-95 ${showFilters || hasActiveFilters ? 'bg-primary/10 text-primary-dark' : 'bg-gray-50 text-gray-600'}`}
                    >
                        <span className="material-symbols-rounded text-base">tune</span>
                        Filtros
                        {hasActiveFilters && (
                            <span className="w-2 h-2 rounded-full bg-primary"></span>
                        )}
                    </button>
                </div>
            </div>

            {exportError && <p className="mx-6 mt-3 text-sm text-red-800" role="alert">{exportError}</p>}
            {/* Filters Panel */}
            {showFilters && (
                <div className="px-6 mt-3 animate-in fade-in slide-in-from-top-2 duration-300">
                    <div className="bg-white rounded-2xl p-4 shadow-sm border border-gray-100 space-y-4">
                        {/* Type Filter */}
                        <div>
                            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Tipo</p>
                            <div className="flex p-1 bg-gray-100 rounded-xl">
                                {[
                                    { key: 'all', label: 'Todos' },
                                    { key: 'expense', label: 'Gastos' },
                                    { key: 'income', label: 'Ingresos' },
                                ].map((opt) => (
                                    <button
                                        key={opt.key}
                                        type="button"
                                        onClick={() => setTypeFilter(opt.key)}
                                        className={`flex-1 py-2 font-semibold rounded-lg transition-all text-xs ${typeFilter === opt.key ? 'bg-white shadow-sm text-gray-900' : 'text-gray-400'}`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Date Range */}
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Desde</p>
                                <input
                                    type="date"
                                    value={dateFrom}
                                    onChange={(e) => setDateFrom(e.target.value)}
                                    className="w-full bg-gray-50 rounded-xl border-none p-2.5 text-sm focus:ring-primary/50"
                                />
                            </div>
                            <div>
                                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Hasta</p>
                                <input
                                    type="date"
                                    value={dateTo}
                                    onChange={(e) => setDateTo(e.target.value)}
                                    className="w-full bg-gray-50 rounded-xl border-none p-2.5 text-sm focus:ring-primary/50"
                                />
                            </div>
                        </div>

                        {hasActiveFilters && (
                            <button
                                onClick={clearFilters}
                                className="w-full text-center text-xs text-red-500 font-medium py-1"
                            >
                                Limpiar filtros
                            </button>
                        )}
                    </div>
                </div>
            )}

            {!complete && (
                <div role="status" className="mx-6 mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
                    {error ? 'No se pudo verificar el historial completo. Los totales y las exportaciones están desactivados.' : loading || loadingMore ? 'Cargando el historial completo antes de calcular y exportar…' : fromCache ? 'Historial en caché. Esperando conexión para verificar todos los movimientos antes de calcular y exportar.' : 'Verificando que todos los movimientos estén guardados antes de calcular y exportar.'}
                    {error && <button type="button" onClick={refresh} className="ml-2 font-bold underline">Reintentar</button>}
                </div>
            )}
            {complete && <>
            <label className="px-6 mt-4 flex items-center gap-3 text-sm">Resumen por moneda
                <select aria-label="Moneda del reporte" value={summary.currency || 'UNKNOWN'} onChange={event => setCurrency(event.target.value)} className="rounded-xl border-gray-200 p-2">
                    {summaries.map(item => <option key={item.currency || 'UNKNOWN'} value={item.currency || 'UNKNOWN'}>{item.currency || 'Moneda sin registrar'}</option>)}
                </select>
            </label>
            {/* Summary Cards */}
            <div className="px-6 mt-4 grid grid-cols-3 gap-2">
                <div className="bg-white rounded-2xl p-3 shadow-sm border border-gray-100 text-center">
                    <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Ingresos</p>
                    <p className="text-sm font-bold text-primary mt-1">{summaryMoney('income')}</p>
                </div>
                <div className="bg-white rounded-2xl p-3 shadow-sm border border-gray-100 text-center">
                    <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Gastos</p>
                    <p className="text-sm font-bold text-red-500 mt-1">{summaryMoney('expense')}</p>
                </div>
                <div className="bg-white rounded-2xl p-3 shadow-sm border border-gray-100 text-center">
                    <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Balance</p>
                    <p className={`text-sm font-bold mt-1 ${BigInt(summary.availableMinor) >= 0n ? 'text-primary-dark' : 'text-red-500'}`}>
                        {summaryMoney('available')}
                    </p>
                </div>
            </div>

            </>}
            {/* Results count */}
            <div className="px-6 mt-4 flex items-center justify-between">
                <p className="text-xs text-gray-400 font-medium">
                    {filtered.length} transaccion{filtered.length !== 1 ? 'es' : ''}
                    {hasActiveFilters && ' (filtradas)'}
                </p>
            </div>

            {/* Transaction List */}
            <div className="flex-1 mt-3 px-6 relative z-10 overflow-y-auto">
                {loading ? (
                    <div className="flex justify-center py-10">
                        <span className="material-symbols-rounded animate-spin text-primary text-3xl">progress_activity</span>
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="text-center py-10 bg-white rounded-2xl border border-dashed border-gray-200">
                        <span className="material-symbols-rounded text-4xl text-gray-300 mb-2">search_off</span>
                        <p className="text-gray-400 text-sm mt-2">
                            {transactions.length === 0
                                ? 'No tienes transacciones aún.'
                                : 'No hay transacciones que coincidan con tus filtros.'}
                        </p>
                        {hasActiveFilters && (
                            <button onClick={clearFilters} className="mt-3 text-primary font-medium text-sm">
                                Limpiar filtros
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="space-y-2">
                        {filtered.slice(0, visibleRows).map((tx) => (
                            <div key={tx.id} className="flex items-center justify-between bg-white rounded-2xl p-4 shadow-sm border border-gray-50 transition-all duration-200 hover:shadow-md">
                                <div className="flex items-center gap-3 flex-1 min-w-0">
                                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${getCategoryColor(tx.category)}`}>
                                        <span className="material-symbols-rounded text-lg">{getCategoryIcon(tx.category)}</span>
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <p className="font-semibold text-sm truncate">{tx.note || tx.category || 'Sin categoría'}</p>
                                        <p className="text-[11px] text-slate-600 mt-0.5 flex items-center gap-1.5">
                                            <span>{formatTxDate(tx)} · {getOperationLabel(tx)}{movementStatusSuffix(tx)}</span>
                                            {tx.merchant && (
                                                <>
                                                    <span className="w-1 h-1 rounded-full bg-gray-300"></span>
                                                    <span className="truncate">{tx.merchant}</span>
                                                </>
                                            )}
                                        </p>
                                    </div>
                                </div>
                                <span className={`font-bold text-sm shrink-0 ml-2 ${tx.type === 'expense' ? 'text-gray-800' : 'text-primary'}`}>
                                    {getTransactionSign(tx)}{formatTransactionMoney(tx)}
                                </span>
                            </div>
                        ))}
                        {visibleRows < filtered.length && <button type="button" className="w-full min-h-12 font-semibold text-emerald-900 bg-emerald-50 rounded-xl"
                            onClick={() => setView({key: filterKey, rows: visibleRows + 50})}>
                            Ver más movimientos ({visibleRows} de {filtered.length})
                        </button>}
                    </div>
                )}
            </div>

            <BottomNav />
            <PaywallModal isOpen={showPaywall} onClose={() => setShowPaywall(false)} />
        </div>
    );
}
