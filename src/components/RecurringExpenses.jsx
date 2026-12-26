import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { collection, addDoc, onSnapshot, updateDoc, deleteDoc, doc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { saveMovement, movementError } from '../lib/finance';
import { occurrences, cents, dayKey, cardCommitments } from '../../functions/calendar';
import { parseDopToMinorUnits } from '../utils/money';
import BottomNav from './BottomNav';

const FREQUENCIES = [
    { id: 'weekly', label: 'Semanal', days: 7 },
    { id: 'biweekly', label: 'Quincenal', days: 14 },
    { id: 'monthly', label: 'Mensual', days: 30 },
];

const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

function getUserTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'America/Santo_Domingo'; }
}

/** Generate a month key like "2026-02" */
function monthKey(year, month) {
    return `${year}-${String(month + 1).padStart(2, '0')}`;
}

function getMonthDays(year, month) {
    const first = new Date(year, month, 1);
    const last = new Date(year, month + 1, 0);
    return { startDay: first.getDay(), totalDays: last.getDate() };
}

// ─── Status styling helpers ───
const STATUS_CONFIG = {
    paid: { label: 'Pagado', bg: 'bg-green-100', text: 'text-green-700', icon: 'check_circle', dot: 'bg-green-500' },
    pending: { label: 'Próximo cobro', bg: 'bg-amber-100', text: 'text-amber-700', icon: 'schedule', dot: 'bg-amber-500' },
    overdue: { label: 'Vencido', bg: 'bg-red-100', text: 'text-red-700', icon: 'error', dot: 'bg-red-500' },
    inactive: { label: 'Pausado', bg: 'bg-gray-100', text: 'text-gray-400', icon: 'pause_circle', dot: 'bg-gray-400' },
    'not-due': { label: 'No aplica', bg: 'bg-gray-50', text: 'text-gray-400', icon: 'remove_circle', dot: 'bg-gray-300' },
};

export default function RecurringExpenses() {
    const navigate = useNavigate();
    const { currentUser } = useAuth();

    const [currency,setCurrency]=useState('DOP');
    const [notice, setNotice] = useState('');
    const [processing, setProcessing] = useState(false);
    const [recurring, setRecurring] = useState([]);
    const [showForm, setShowForm] = useState(false);
    const [editingItem, setEditingItem] = useState(null);
    const [formData, setFormData] = useState({ name: '', amount: '', category: 'Servicios', frequency: 'monthly', startDate: dayKey() });
    const [saving, setSaving] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(null);
    const [openMenu, setOpenMenu] = useState(null);

    const [todayKey,setTodayKey] = useState(()=>dayKey());
    useEffect(()=>{
        const timer=setInterval(()=>setTodayKey(dayKey()),60000);
        return ()=>clearInterval(timer);
    },[]);
    const today = new Date(todayKey+'T12:00:00');
    const [viewMonth, setViewMonth] = useState(today.getMonth());
    const [viewYear, setViewYear] = useState(today.getFullYear());

    const [creditCards, setCreditCards] = useState([]);

    // ─── Listen to recurring items ───
    useEffect(() => {
        if (!currentUser || !db) return;
        const ref = collection(db, 'users', currentUser.uid, 'recurring');
        const unsub = onSnapshot(ref, snap => {
            setRecurring(snap.docs.map(d => ({ ...d.data(), id:d.id })).filter(r => r.name));
        }, () => setNotice('No pudimos actualizar tus vencimientos. Revisa la conexión.'));
        return unsub;
    }, [currentUser]);

    // ─── Listen to credit cards ───
    useEffect(() => {
        if (!currentUser || !db) return;
        return onSnapshot(collection(db, 'users', currentUser.uid, 'creditCards'), snap => {
            setCreditCards(snap.docs.map(d => ({ ...d.data(), id:d.id })));
        }, () => setNotice('No pudimos verificar los pagos de tarjeta. Revisa la conexión.'));
    }, [currentUser]);

    const selectedMonth = monthKey(viewYear, viewMonth);
    const enrichedItems = useMemo(() => {
        const items = selectedMonth === todayKey.slice(0,7) ? cardCommitments(recurring, creditCards, selectedMonth, currency)
            : recurring.filter(item => item.type !== 'credit_card');
        return items.filter(item => !item.isDeleted && (item.currency || 'DOP') === currency).map(item => {
            const dues = occurrences(item, selectedMonth);
            const open = dues.filter(due => !due.paid);
            const status = !item.active ? 'inactive' : !dues.length ? 'not-due' : !open.length ? 'paid'
                : open.some(due => due.date < todayKey) ? 'overdue' : 'pending';
            return { ...item, status, dues, pendingMinor: open.reduce((sum, x) => sum + cents(x.pendingAmount), 0) };
        });
    }, [recurring, creditCards, selectedMonth, todayKey, currency]);

    const calendarDots = useMemo(() => {
        const dots = {};
        for (const row of enrichedItems) {
            for (const due of row.dues) {
                const day = Number(due.date.slice(-2));
                (dots[day] ||= []).push({ name: row.name, status: due.paid ? 'paid' : due.date < todayKey ? 'overdue' : 'pending' });
            }
        }
        return dots;
    }, [enrichedItems, todayKey]);

    const { startDay, totalDays } = getMonthDays(viewYear, viewMonth);

    const formatMoney = useCallback(n => new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n), []);

    const resetForm = () => {
        setFormData({ name: '', amount: '', category: 'Servicios', frequency: 'monthly', startDate: dayKey() });
        setEditingItem(null);
        setShowForm(false);
    };

    // ─── Open edit mode ───
    const startEdit = (item) => {
        setEditingItem(item);
        setFormData({
            name: item.name || '',
            amount: String(item.amount || ''),
            category: item.category || 'Servicios',
            frequency: item.frequency || 'monthly',
            startDate: item.startDate || dayKey(),
        });
        setShowForm(true);
    };

    // ─── Save (create or update) ───
    const handleSave = async () => {
        if (!formData.name.trim() || !formData.amount || !currentUser) return;
        if (!parseDopToMinorUnits(formData.amount) || !formData.startDate) {
            setNotice('Indica una fecha y un importe positivo con hasta dos decimales.');
            return;
        }
        setNotice('');
        setSaving(true);
        try {
            const payload = {
                name: formData.name.trim(),
                amount: parseDopToMinorUnits(formData.amount) / 100,
                currency,
                category: formData.category,
                frequency: formData.frequency,
                startDate: formData.startDate,
                timezone: getUserTimezone(),
            };

            if (editingItem) {
                await updateDoc(doc(db, 'users', currentUser.uid, 'recurring', editingItem.id), payload);
            } else {
                await addDoc(collection(db, 'users', currentUser.uid, 'recurring'), {
                    ...payload,
                    active: true,
                    paidMonths: [],
                    createdAt: serverTimestamp(),
                });
            }
            resetForm();
        } catch { setNotice('No pudimos guardar los cambios. Inténtalo de nuevo.'); }
        setSaving(false);
    };

    // ─── Delete recurring ───
    const handleDelete = async (itemId) => {
        if (!currentUser || !db || saving || processing) return;
        const item = recurring.find(r => r.id === itemId);
        setSaving(true);
        setNotice('');
        try {
            const ref = doc(db, 'users', currentUser.uid, 'recurring', itemId);
            if (item?.type === 'credit_card') await updateDoc(ref, { isDeleted: true });
            else await deleteDoc(ref);
            setConfirmDelete(null);
        } catch {
            setNotice('No pudimos eliminar el pago recurrente. Comprueba la conexión.');
        } finally {
            setSaving(false);
        }
    };

    const togglePaid = async (item, due) => {
        if (processing || saving || !currentUser) return;
        const existing = due.paid && item.paymentsByDate?.[due.date]?.transactionId;
        const message = existing ? '¿Anular el registro de este pago?'
            : '¿Registrar hoy ' + currency + ' ' + formatMoney(due.pendingAmount) + ' por el vencimiento del ' + due.date + '?';
        if (!window.confirm(message + ' Solo cambia tus registros en Freenanzas.')) return;
        setConfirmDelete(null);
        setProcessing({id:item.id,date:due.date,undo:!!existing});
        setNotice('');
        try {
            await saveMovement(existing ? { action: 'undo', transactionId: existing }
                : { action: 'recurring', currency, sourceId: item.id, dueDate: due.date, amountMinor: cents(due.pendingAmount) });
        } catch (error) { setNotice(movementError(error)); }
        finally { setProcessing(false); }
    };

    const prevMonth = () => { if (viewMonth === 0) { setViewMonth(11); setViewYear(viewYear - 1); } else setViewMonth(viewMonth - 1); };
    const nextMonth = () => { if (viewMonth === 11) { setViewMonth(0); setViewYear(viewYear + 1); } else setViewMonth(viewMonth + 1); };

    const allDues = enrichedItems.flatMap(r => r.dues);
    const totalMonthly = allDues.reduce((sum, d) => sum + cents(d.amount), 0) / 100;
    const totalPending = allDues.reduce((sum, d) => sum + cents(d.pendingAmount), 0) / 100;
    const overdueCount = allDues.filter(d => !d.paid && d.date < todayKey).length;

    return (
        <div className="flex flex-col min-h-screen bg-[#f5f7f6]">
            <header className="fixed top-0 left-0 right-0 max-w-md mx-auto z-20 bg-[#f5f7f6]/90 backdrop-blur-md px-6 pt-12 pb-4 flex items-center justify-between">
                <button onClick={() => navigate(-1)} className="w-10 h-10 flex items-center justify-center rounded-xl hover:bg-black/5 active:scale-95 transition-all">
                    <span className="material-symbols-rounded text-2xl text-gray-800">arrow_back_ios_new</span>
                </button>
                <h1 className="text-xl font-bold text-gray-900">Pagos Recurrentes</h1>
                <button disabled={saving || !!processing} onClick={() => { if (showForm) resetForm(); else setShowForm(true); }} className="w-10 h-10 flex items-center justify-center rounded-xl bg-primary/10 hover:bg-primary/20 active:scale-95 transition-all">
                    <span className="material-symbols-rounded text-2xl text-primary">{showForm ? 'close' : 'add'}</span>
                </button>
            </header>

            <div className="pt-28 pb-28 px-5 space-y-5">
                <label className="flex items-center justify-between text-sm text-slate-800">Calendario por moneda
                    <select className="rounded-xl border-slate-200" disabled={showForm||saving||!!processing} value={currency} onChange={e=>{setCurrency(e.target.value);setNotice('');}}>
                        <option>DOP</option><option>USD</option>
                    </select>
                </label>
                {/* Calendar */}
                <div className="bg-white rounded-[28px] p-5 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)]">
                    <div className="flex items-center justify-between mb-4">
                        <button disabled={!!processing} aria-label="Mes anterior" onClick={prevMonth} className="p-2 rounded-xl hover:bg-gray-100 active:scale-95"><span className="material-symbols-rounded text-gray-600">chevron_left</span></button>
                        <h3 className="text-lg font-bold text-gray-900">{MONTHS[viewMonth]} {viewYear}</h3>
                        <button disabled={!!processing} aria-label="Mes siguiente" onClick={nextMonth} className="p-2 rounded-xl hover:bg-gray-100 active:scale-95"><span className="material-symbols-rounded text-gray-600">chevron_right</span></button>
                    </div>

                    {/* Weekday headers */}
                    <div className="grid grid-cols-7 gap-1 mb-2">
                        {WEEKDAYS.map(d => <div key={d} className="text-center text-[11px] font-bold text-gray-400 uppercase">{d}</div>)}
                    </div>

                    {/* Days grid — dots colored by status */}
                    <div className="grid grid-cols-7 gap-1">
                        {Array.from({ length: startDay }).map((_, i) => <div key={`e-${i}`} />)}
                        {Array.from({ length: totalDays }).map((_, i) => {
                            const day = i + 1;
                            const isToday = day === today.getDate() && viewMonth === today.getMonth() && viewYear === today.getFullYear();
                            const dotItems = calendarDots[day];
                            const hasOverdue = dotItems?.some(d => d.status === 'overdue');
                            return (
                                <div key={day} className={`relative flex flex-col items-center justify-center h-10 rounded-xl text-sm font-semibold transition-colors ${isToday ? 'bg-primary text-black' : hasOverdue ? 'bg-red-50 text-red-700 ring-1 ring-red-200' : dotItems ? 'bg-indigo-50 text-gray-900' : 'text-gray-600 hover:bg-gray-50'}`}>
                                    {day}
                                    {dotItems && (
                                        <div className="flex gap-0.5 absolute bottom-0.5">
                                            {dotItems.slice(0, 3).map((d, di) => (
                                                <span key={di} className={`w-1.5 h-1.5 rounded-full ${d.status === 'overdue' ? 'bg-red-500' : d.status === 'paid' ? 'bg-green-500' : isToday ? 'bg-black/60' : 'bg-indigo-400'}`} />
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* Summary Card */}
                <div className={`rounded-3xl p-5 shadow-lg ${overdueCount > 0 ? 'bg-gradient-to-r from-red-500 to-rose-600' : 'bg-gradient-to-r from-indigo-500 to-purple-600'}`}>
                    <p className="text-white/80 text-xs font-bold uppercase tracking-wider mb-1">Total Comprometido Mensual</p>
                    <p className="text-3xl font-extrabold text-white">{currency} {formatMoney(totalMonthly)}</p>
                    <p className="text-white/70 text-xs mt-1">{enrichedItems.filter(r => r.active).length} pagos activos · TZ: {getUserTimezone()}</p>

                    <p className="mt-2 font-bold text-white">Por registrar · {currency} {formatMoney(totalPending)}</p>
                    <p className="text-xs text-white/90">Cambia de mes para consultar otros vencimientos. Las fechas pendientes no acreditan una deuda.</p>
                    {overdueCount > 0 && (
                        <p className="text-white text-xs font-bold mt-2">🔴 {overdueCount} pago{overdueCount > 1 ? 's' : ''} vencido{overdueCount > 1 ? 's' : ''} este mes</p>
                    )}
                </div>

                {/* Create Form */}
                {showForm && (
                    <div className="bg-white rounded-[28px] p-5 shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05)] space-y-4 animate-in slide-in-from-top duration-300">
                        <h3 className="font-bold text-gray-900">{editingItem ? 'Editar Pago Recurrente' : 'Nuevo Pago Recurrente'}</h3>
                        <input value={formData.name} onChange={e => setFormData({ ...formData, name: e.target.value })} placeholder="Nombre (ej. Netflix, Luz)" className="w-full bg-gray-50 rounded-2xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-primary/30 outline-none border-none" />
                        <input type="number" value={formData.amount} onChange={e => setFormData({ ...formData, amount: e.target.value })} placeholder={'Monto ('+currency+')'} className="w-full bg-gray-50 rounded-2xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-primary/30 outline-none border-none" />
                        <select value={formData.category} onChange={e => setFormData({ ...formData, category: e.target.value })} className="w-full bg-gray-50 rounded-2xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-primary/30 outline-none border-none">
                            {['Servicios', 'Renta', 'Transporte', 'Educación', 'Salud', 'Ocio', 'Comida', 'Otros'].map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <div className="flex gap-2">
                            {FREQUENCIES.map(f => (
                                <button key={f.id} type="button" onClick={() => setFormData({ ...formData, frequency: f.id })} className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition-all ${formData.frequency === f.id ? 'bg-primary text-black' : 'bg-gray-100 text-gray-500'}`}>{f.label}</button>
                            ))}
                        </div>
                        <div className="flex flex-col">
                            <label className="text-[10px] font-bold text-gray-400 uppercase mb-1 block px-1">Fecha inicio / Pago</label>
                            <input type="date" value={formData.startDate} onChange={e => setFormData({ ...formData, startDate: e.target.value })} className="w-full bg-gray-50 rounded-2xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-primary/30 outline-none border-none" />
                        </div>
                        <button onClick={handleSave} disabled={saving || !formData.name.trim() || !formData.amount} className="w-full bg-primary text-black font-bold py-3.5 rounded-2xl disabled:opacity-50 active:scale-[0.98] transition-transform">{saving ? 'Guardando...' : editingItem ? 'Actualizar' : 'Guardar Recurrente'}</button>
                        {editingItem && <button onClick={resetForm} className="w-full text-gray-400 font-bold py-2 text-sm">Cancelar</button>}
                    </div>
                )}

                {notice && <p role="alert" className="sticky top-24 z-20 rounded-xl bg-red-50 p-3 text-red-800">{notice}</p>}
                {/* List with statuses */}
                <div>
                    {(() => {
                        const creditCardItems = enrichedItems.filter(r => r.type === 'credit_card');
                        const regularItems = enrichedItems.filter(r => r.type !== 'credit_card');

                        const renderItem = (r) => {
                            const cfg = STATUS_CONFIG[r.status] || STATUS_CONFIG.pending;
                            const isPaidThisMonth = r.status === 'paid';
                            const isOverdue = r.status === 'overdue';
                            const menuOpen = openMenu === r.id;

                            return (
                                <div key={r.id} className={`bg-white rounded-[24px] p-5 shadow-sm transition-all ${isOverdue ? 'ring-2 ring-red-300 bg-red-50/40' : isPaidThisMonth ? 'ring-1 ring-green-200 bg-green-50/30' : ''} ${!r.active ? 'opacity-50' : ''}`}>
                                    <div className="flex items-center gap-4">
                                        <span className="material-symbols-rounded text-emerald-700">{isPaidThisMonth ? 'check_circle' : 'event'}</span>
                                        <div className="flex-1 min-w-0">
                                            <h4 className="font-bold text-gray-900 truncate">{r.name}</h4>
                                            <p className="text-xs text-gray-400">{FREQUENCIES.find(f => f.id === r.frequency)?.label || r.frequency} · {r.category} · {isOverdue ? 'Vencido el día' : 'Próximo cobro el día'} {r.startDate ? new Date(r.startDate + 'T12:00:00').getDate() : '?'}</p>
                                            <span className={`inline-flex items-center gap-1 mt-1.5 text-[10px] font-bold px-2 py-0.5 rounded-full ${cfg.bg} ${cfg.text}`}>
                                                <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
                                                {cfg.label}
                                            </span>
                                        </div>

                                        <div className="text-right shrink-0 flex flex-col items-end gap-1">
                                            <p className={`font-extrabold ${isOverdue ? 'text-red-600' : 'text-gray-900'}`}>{currency} {formatMoney(r.amount)}</p>
                                            <div className={r.type === 'credit_card' ? 'hidden' : 'relative'}
                                                onKeyDown={event => {
                                                    if (menuOpen && event.key === 'Escape') {
                                                        event.preventDefault();
                                                        setOpenMenu(null);
                                                        event.currentTarget.querySelector('button[aria-expanded]')?.focus();
                                                    }
                                                }}
                                                onBlur={event => {
                                                    if (menuOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                                                        setOpenMenu(null);
                                                    }
                                                }}>
                                                <button
                                                    disabled={saving || !!processing}
                                                    aria-label={'Opciones de ' + r.name}
                                                    aria-expanded={menuOpen}
                                                    onClick={(e) => { e.stopPropagation(); setOpenMenu(menuOpen ? null : r.id); }}
                                                    className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 active:scale-90 transition-all"
                                                >
                                                    <span className="material-symbols-rounded text-xl text-gray-400">more_vert</span>
                                                </button>
                                                {menuOpen && (
                                                    <>
                                                        <div className="fixed inset-0 z-30" onClick={() => setOpenMenu(null)} />
                                                        <div className="absolute right-0 top-9 z-40 w-44 bg-white rounded-2xl shadow-[0_8px_30px_-4px_rgba(0,0,0,0.15)] border border-gray-100 py-1.5 animate-in fade-in slide-in-from-top-2 duration-200">
                                                            <button
                                                                onClick={() => { setOpenMenu(null); startEdit(r); }}
                                                                className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-indigo-50 transition-colors"
                                                            >
                                                                <span className="material-symbols-rounded text-lg text-indigo-500">edit</span>
                                                                Editar
                                                            </button>
                                                            <button
                                                                onClick={() => { setOpenMenu(null); setConfirmDelete(r.id); }}
                                                                className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors"
                                                            >
                                                                <span className="material-symbols-rounded text-lg">delete</span>
                                                                Eliminar
                                                            </button>
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {r.dues.map(due => (
                                        <div key={due.date} className="mt-2 flex items-center justify-between border-t pt-2 gap-2 text-sm">
                                            <span>{due.date.slice(8)} {MONTHS[viewMonth].slice(0,3)} · {currency} {formatMoney(due.paid ? due.amount : due.pendingAmount)}</span>
                                            {r.type === 'credit_card'
                                                ? <button onClick={() => navigate('/cards')} className="py-2 font-bold text-indigo-700">Ver tarjeta</button>
                                                : <button onClick={() => togglePaid(r, due)}
                                                    disabled={saving || !!processing || (due.paid && !r.paymentsByDate?.[due.date])}
                                                    className="rounded-xl px-3 py-2 font-semibold bg-emerald-50 text-emerald-800 disabled:opacity-60">
                                                    {processing?.id === r.id && processing.date === due.date
                                                        ? <span role="status">{processing.undo ? 'Anulando…' : 'Registrando…'}</span>
                                                        : due.paid ? (r.paymentsByDate?.[due.date] ? 'Deshacer pago' : 'Registrado') : 'Registrar pago'}
                                                </button>}
                                        </div>
                                    ))}
                                    {confirmDelete === r.id && (
                                        <div className="mt-3 bg-gradient-to-b from-red-50 to-white rounded-2xl px-5 py-4 border border-red-200 shadow-sm">
                                            <div className="flex items-center gap-2 mb-2">
                                                <span className="material-symbols-rounded text-red-500 text-xl">warning</span>
                                                <p className="text-sm text-red-800 font-bold">¿Eliminar "{r.name}"?</p>
                                            </div>
                                            <p className="text-xs text-gray-500 mb-3">El historial se conservará. Si eliminas este compromiso, ya no podrás deshacer sus pagos desde el calendario.</p>
                                            <div className="flex gap-2">
                                                <button onClick={() => setConfirmDelete(null)} className="flex-1 text-sm font-bold py-2.5 rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200 active:scale-[0.98] transition-all">Cancelar</button>
                                                <button disabled={saving || !!processing} onClick={() => handleDelete(r.id)} className="flex-1 text-sm font-bold py-2.5 rounded-xl bg-red-600 text-white hover:bg-red-700 active:scale-[0.98] transition-all">Sí, eliminar</button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        };

                        return (
                            <>
                                {creditCardItems.length > 0 && (
                                    <div className="mb-6">
                                        <h3 className="text-[17px] font-bold text-gray-900 mb-3 px-1">Tarjetas de Crédito</h3>
                                        <div className="space-y-3">
                                            {creditCardItems.map(renderItem)}
                                        </div>
                                    </div>
                                )}
                                <div>
                                    <h3 className="text-[17px] font-bold text-gray-900 mb-3 px-1">Mis Pagos Fijos</h3>
                                    {regularItems.length === 0 ? (
                                        <p className="text-center text-sm text-gray-400 py-8">Aún no tienes pagos recurrentes.</p>
                                    ) : (
                                        <div className="space-y-3">
                                            {regularItems.map(renderItem)}
                                        </div>
                                    )}
                                </div>
                            </>
                        );
                    })()}
                </div>
            </div>
            <BottomNav />
        </div>
    );
}
