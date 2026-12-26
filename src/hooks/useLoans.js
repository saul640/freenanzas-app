import { useState, useEffect, useCallback } from 'react';
import { collection, doc, addDoc, deleteDoc, deleteField, onSnapshot, serverTimestamp, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { saveMovement } from '../lib/finance';
import { period, cents, installment, loanPaid } from '../../functions/calendar';

/**
 * Custom hook for managing loans in Firestore.
 * Collection: users/{uid}/loans
 */
export function useLoans(userId, currency = 'DOP') {
    const [records, setLoans] = useState([]);
    const [month, setMonth] = useState(() => period());
    useEffect(() => {
        const timer = setInterval(() => setMonth(period()), 60000);
        return () => clearInterval(timer);
    }, []);
    const loans = records.filter(l=>(l.currency || 'DOP')===currency).map(item => ({ ...item, pagadoEsteMes: loanPaid(item, month) }));
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);

    // Real-time subscription
    useEffect(() => {
        if (!userId || !db) return;

        const colRef = collection(db, 'users', userId, 'loans');
        const unsub = onSnapshot(colRef, (snap) => {
            const data = snap.docs.map(d => ({ ...d.data(), id: d.id }));
            // Sort by diaDePago ascending
            data.sort((a, b) => (a.diaDePago || 0) - (b.diaDePago || 0));
            setLoans(data);
            setLoadError(false);
            setLoading(false);
        }, () => {
            setLoadError(true);
            setLoading(false);
        });

        return unsub;
    }, [userId]);

    const addLoan = useCallback(async (loan) => {
        if (!userId || !db) return;
        const colRef = collection(db, 'users', userId, 'loans');
        await addDoc(colRef, {
            nombrePrestamo: loan.nombrePrestamo || '',
            montoTotalAcordado: Number(loan.montoTotalAcordado) || 0,
            balancePendiente: Number(loan.balancePendiente === '' ? loan.montoTotalAcordado : loan.balancePendiente ?? loan.montoTotalAcordado),
            currency,
            ...(loan.tasaInteres === '' || loan.tasaInteres == null ? {} : {tasaInteres:Number(loan.tasaInteres)}),
            cuotaMensual: Number(loan.cuotaMensual) || 0,
            diaDePago: Number(loan.diaDePago) || 1,
            pagadoEsteMes: false,
            fechaUltimoPago: null,
            createdAt: serverTimestamp(),
        });
    }, [userId,currency]);

    const updateLoan = useCallback(async (loanId, updates, original) => {
        if (!userId || !db) return;
        const ref = doc(db, 'users', userId, 'loans', loanId);
        if (!original) throw new Error('Vuelve a abrir el préstamo.');
        await runTransaction(db,async t=>{
            const current=(await t.get(ref)).data();
            if (!current || current.balancePendiente !== original.balancePendiente || current.lastPaymentId !== original.lastPaymentId) {
                throw new Error('El préstamo cambió. Vuelve a abrir la ficha para editarlo.');
            }
            t.update(ref, updates.tasaInteres === null ? {...updates, tasaInteres:deleteField()} : updates);
        });
    }, [userId]);

    const deleteLoan = useCallback(async (loanId) => {
        if (!userId || !db) return;
        const ref = doc(db, 'users', userId, 'loans', loanId);
        await deleteDoc(ref);
    }, [userId]);

    const markAsPaid = useCallback((loan, interestMinor = 0) => saveMovement({
        action: 'loan', currency:loan.currency || 'DOP', sourceId: loan.id, expectedBalance: cents(loan.balancePendiente),
        expectedInstallment: cents(loan.cuotaMensual), interestMinor,
    }), []);

    const undoPaid = useCallback(loan => saveMovement({
        action: 'undo', transactionId: loan.lastPaymentId,
    }), []);

    const totalDeuda = loans.reduce((s, l) => s + cents(l.balancePendiente || 0), 0) / 100;
    const totalCuotasMensuales = loans.reduce((s, l) => s + cents(installment(l)), 0) / 100;
    const totalCuotasPendientes = loans.filter(l => !l.pagadoEsteMes).reduce((s, l) => s + cents(installment(l)), 0) / 100;

    return {
        loans,
        loading,
        loadError,
        addLoan,
        updateLoan,
        deleteLoan,
        markAsPaid,
        undoPaid,
        totalDeuda,
        totalCuotasMensuales,
        totalCuotasPendientes,
    };
}
