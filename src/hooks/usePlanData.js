import { useState, useEffect, useMemo } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useTransactions } from './useTransactions';
import { dayKey } from '../../functions/calendar';
import { planForCurrency } from '../utils/planning';

// Both screens must reconcile the same cash, scheduled payments and reserves.
// Only a server-confirmed set of inputs can produce a result.
export function usePlanData(uid, currency, settings) {
    const {transactions,complete,error}=useTransactions(uid,{all:true});
    const [today,setToday]=useState(()=>dayKey());
    const [rows,setRows]=useState({});
    const [problem,setProblem]=useState('');
    useEffect(()=>{
        const timer=setInterval(()=>setToday(dayKey()),60000);
        const off=['creditCards','recurring','loans','accounts'].map(key=>onSnapshot(collection(db,'users',uid,key),{includeMetadataChanges:true},snapshot=>{
            setRows(prev=>({...prev,[key]:snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites ? null : snapshot.docs.map(d=>({...d.data(),id:d.id}))}));
        },()=>setProblem('No se pudieron verificar los compromisos.')));
        return ()=>{ clearInterval(timer);off.forEach(f=>f()); };
    },[uid]);
    const ready=complete && rows.creditCards && rows.recurring && rows.loans && rows.accounts;
    const plan=useMemo(()=>{
        if (!ready) return null;
        try {return planForCurrency({today,transactions,cards:rows.creditCards,loans:rows.loans,recurring:rows.recurring,settings,currency});}
        catch {return null;}
    },[ready,today,transactions,rows,settings,currency]);
    return {transactions, today, rows, plan, failed:Boolean(error || problem || (ready && !plan))};
}
