import React, { useState, useEffect, useMemo } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { db } from '../firebase';
import { useAuth } from '../hooks/useAuth';
import { dayKey, occurrences, cardCommitments, cents, validDate } from '../../functions/calendar';
import { saveMovement, movementError } from '../lib/finance';
import { formatMinorMoney } from '../utils/accounting';

const formatMoney = item => formatMinorMoney(cents(item.amount), 2, item.currency);
export default function PendingPayments({ cards = [] }) {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const [recurring, setRecurring] = useState([]);
    const [pending, setPending] = useState({});
    const [error, setError] = useState('');
    const [today, setToday] = useState(() => dayKey());
    useEffect(() => {
        const timer = setInterval(() => setToday(dayKey()), 60000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => {
        if (!currentUser || !db) return;
        const failed = () => setError('No pudimos verificar todos los vencimientos. Revisa la conexión.');
        const off = onSnapshot(collection(db, 'users', currentUser.uid, 'recurring'), snap => {
            setRecurring(snap.docs.map(d => ({ ...d.data(), id: d.id })));
        }, failed);
        const unsubs = ['estado','status'].map(field => onSnapshot(
            query(collection(db, 'transactions'), where('userId', '==', currentUser.uid), where(field,'==','pendiente')),
            snap => setPending(prev => ({ ...prev, [field]: snap.docs.map(d => ({ ...d.data(), id: d.id })) })), failed));
        return () => { off(); unsubs.forEach(unsub => unsub()); };
    }, [currentUser]);

    const pendingItems = useMemo(() => {
        const items = [];
        const month = today.slice(0,7);
        function add(row) {
            const days = Math.round((Date.parse(row.date) - Date.parse(today)) / 86400000);
            items.push({ ...row, isOverdue: days < 0, isNearDue: days <= 3 });
        }
        const statementMonths = new Set([month, ...cards.filter(card=>validDate(card.statementDueDate)).map(card=>card.statementDueDate.slice(0,7))]);
        for (const key of statementMonths) for (const currency of ['DOP','USD']) for (const row of cardCommitments(recurring,cards,key,currency,today)) {
            if (!row.active || (row.currency || 'DOP') !== currency || (key!==month && row.type!=='credit_card')) continue;
            for (const due of occurrences(row,key)) {
                if (due.paid || !due.pendingAmount) continue;
                add({id: currency + '-' + row.id + '-' + due.date, sourceId: row.id, date: due.date, name: row.name,
                    type: row.type === 'credit_card' ? 'card' : 'recurring', amount: due.pendingAmount, currency});
            }
        }
        for (const tx of new Map(Object.values(pending).flat().map(t => [t.id,t])).values()) {
            if (tx.schemaVersion || tx.type !== 'expense' || tx.automaticPayment || tx.importBatchId ||
                tx.tarjetaCreditoId || !['DOP','USD'].includes(tx.currency)) continue;
            const minor = (tx.amountMinor ?? cents(tx.amount)) - cents(tx.pagos_abonados || 0);
            if (minor > 0) add({id:tx.id, sourceId:tx.id, name:tx.merchant || tx.category || 'Gasto pendiente',
                date:tx.date || today, amount:minor/100, type:'pending', currency:tx.currency});
        }
        return items.sort((a,b) => a.date.localeCompare(b.date));
    }, [recurring, cards, pending, today]);

    const [selectedPayment, setSelectedPayment] = useState(null);
    const [paymentAmount, setPaymentAmount] = useState('');
    const [paymentProcessing, setPaymentProcessing] = useState(false);

    const handleOpenPayment = (pItem) => {
        if (pItem.type === 'card') return navigate('/cards');
        setError('');
        setSelectedPayment(pItem);
        setPaymentAmount(pItem.amount.toFixed(2));
    };

    const handleConfirmPayment = async () => {
        if (!currentUser || !selectedPayment || paymentProcessing) return;
        const { amount, sourceId, type, date, currency } = selectedPayment;
        if (!/^\d+(\.\d{1,2})?$/.test(paymentAmount) || Number(paymentAmount) <= 0 || Number(paymentAmount) > amount) {
            setError('Ingresa un importe positivo hasta el pendiente, con dos decimales como máximo.');
            return;
        }
        setPaymentProcessing(true);
        setError('');
        try {
            await saveMovement({ action:type, sourceId, amountMinor:cents(paymentAmount), expectedDue:cents(amount),
                currency, ...(type === 'recurring' ? {dueDate:date} : {}) });
            setSelectedPayment(null);
            setPaymentAmount('');
        } catch (e) {
            setError(movementError(e));
        } finally {
            setPaymentProcessing(false);
        }
    };

    if (!pendingItems.length && !error && !selectedPayment) return null;

    return (
        <div className="bg-white rounded-[28px] py-4 mb-6">
            <div className="flex items-center gap-2 mb-6 px-2">
                <span className="material-symbols-rounded text-orange-500 text-[28px]">schedule</span>
                <h3 className="text-[18px] font-extrabold text-gray-900">Pagos por revisar</h3>
            </div>
            {error && !selectedPayment && <p role="alert" className="text-red-700">{error}</p>}
            <div className="space-y-4">
                {pendingItems.map((pItem) => (
                    <div key={pItem.id} className="bg-gray-50 flex flex-col sm:flex-row sm:items-center justify-between p-5 rounded-[24px]">
                        <div className="flex items-center gap-4">
                            <div className="w-12 h-12 rounded-full flex items-center justify-center bg-gray-200 text-gray-700 shrink-0">
                                <span className="material-symbols-rounded text-[24px]">
                                    receipt_long
                                </span>
                            </div>
                            <div>
                                <p className="text-[15px] font-bold text-gray-900">{pItem.name}</p>
                                <div className="flex items-center gap-3 mt-1.5">
                                    <span className={`text-[11px] font-extrabold px-3 py-0.5 rounded-full ${pItem.isOverdue ? 'bg-red-100 text-red-600' : pItem.isNearDue ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-700'}`}>
                                        {pItem.isOverdue ? 'Revisar' : pItem.isNearDue ? 'Próximo a vencer' : 'Próximo cobro'}
                                    </span>
                                    <span className="text-[12px] text-gray-500 font-medium">{pItem.date}</span>
                                </div>
                            </div>
                        </div>
                        <div className="mt-4 sm:mt-0 flex items-center justify-between sm:justify-end gap-4 w-full sm:w-auto">
                            <div>
                                <p className="text-[16px] font-extrabold text-gray-900">{formatMoney(pItem)}</p>
                            </div>
                            <button aria-label={'Revisar ' + pItem.name + ' del ' + pItem.date} onClick={() => handleOpenPayment(pItem)} className="w-10 h-10 rounded-full bg-green-100 hover:bg-green-200 flex items-center justify-center transition-colors shrink-0">
                                <span className="material-symbols-rounded text-[20px] text-green-600 font-bold">check</span>
                            </button>
                        </div>
                    </div>
                ))}
            </div>

            {selectedPayment && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => !paymentProcessing && setSelectedPayment(null)} />
                    <div className="relative w-full max-w-md bg-white rounded-[32px] p-6 shadow-xl animate-in zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto">
                        <h3 className="text-xl font-extrabold text-gray-900 mb-2">Registrar abono</h3>
                        <p className="text-sm font-medium text-gray-500 mb-6">Estás a punto de abonar a <strong className="text-gray-800">{selectedPayment.name}</strong>.</p>

                        <div className="bg-gray-50 rounded-2xl p-4 mb-6">
                            <p className="text-[13px] font-bold text-gray-500 uppercase tracking-wider mb-2">Pendiente del vencimiento</p>
                            <p className="text-2xl font-extrabold text-gray-900">{formatMoney(selectedPayment)}</p>
                        </div>

                        {error && <p role="alert" className="text-red-700">{error}</p>}
                        <p className="my-3 text-sm text-gray-600">El registro del {selectedPayment.date} no envía dinero.</p>
                        <div className="mb-6">
                            <label className="text-[13px] font-bold text-gray-500 uppercase tracking-wider mb-2 block">¿Cuánto deseas pagar hoy?</label>
                            <div className="flex items-center bg-white border-2 border-primary/20 focus-within:border-primary rounded-2xl px-4 py-3 transition-colors">
                                <span className="text-xl font-bold text-gray-400 mr-2">{selectedPayment.currency}</span>
                                <input
                                    type="number"
                                    value={paymentAmount}
                                    onChange={(e) => setPaymentAmount(e.target.value)}
                                    className="w-full text-xl font-extrabold text-gray-900 bg-transparent border-none p-0 focus:ring-0 outline-none"
                                    autoFocus
                                    disabled={paymentProcessing}
                                />
                            </div>
                        </div>

                        <div className="flex gap-3 mt-8">
                            <button
                                onClick={() => setSelectedPayment(null)}
                                disabled={paymentProcessing}
                                className="flex-1 py-3.5 rounded-2xl font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 transition-colors disabled:opacity-50"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={handleConfirmPayment}
                                disabled={paymentProcessing || !paymentAmount || Number(paymentAmount) <= 0}
                                className="flex-1 py-3.5 rounded-2xl font-bold text-black bg-primary hover:bg-primary-dark transition-colors disabled:opacity-50 flex items-center justify-center"
                            >
                                {paymentProcessing ? <span className="material-symbols-rounded animate-spin">progress_activity</span> : 'Confirmar Pago'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
