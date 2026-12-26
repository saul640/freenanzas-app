import { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../hooks/useAuth';
import { usePlanData } from '../hooks/usePlanData';
import { formatMinorMoney } from '../utils/accounting';
import { purchaseScenario } from '../utils/advisor';
import { parseDopToMinorUnits } from '../utils/money';
import { forecastSpending } from '../utils/spendingForecast';
import Explain from './AdvisorExplanation';

const empty = {};
const detail = 'text-xs leading-relaxed text-slate-600 dark:text-slate-300';
const field = 'mt-1 min-h-12 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base font-semibold dark:border-slate-600';
const invalid = <p role="alert" className="text-sm">No pudimos verificar los importes. Revisa tu conexión y los datos de tu plan.</p>;

function Analysis({ uid, settings, currency, price, premium }) {
    const { transactions, today, plan, failed } = usePlanData(uid, currency, settings);
    const id = today.slice(0,7) + (currency === 'USD' ? '_USD' : '');
    const [budget,setBudget] = useState(null);
    useEffect(() => onSnapshot(doc(db,'users',uid,'budgets',id), {includeMetadataChanges:true}, snap => {
        const limit = snap.data()?.globalLimit ?? 0;
        const error = !Number.isFinite(limit) || limit < 0;
        setBudget(snap.metadata.fromCache || snap.metadata.hasPendingWrites ? null : {id,limit,error});
    }, () => setBudget({id,error:true})), [uid,id]);
    if (failed || (budget?.id === id && budget.error)) return invalid;
    if (!plan || budget?.id !== id) return <p role="status" className={detail}>Verificando tus saldos y pagos. Se necesita conexión para continuar.</p>;

    const money = n => formatMinorMoney(n,2,currency);
    let result;
    try {
        const report = forecastSpending(transactions,{currency,today,limit:budget.limit});
        result = purchaseScenario(plan, report, price);
    } catch {
        return invalid;
    }
    const color = result.state === 'excede' ? 'bg-rose-50 text-rose-950' :
        result.state === 'dentro' ? 'bg-emerald-50 text-emerald-950' : 'bg-amber-50 text-amber-950';
    return <div className="space-y-3">
        <div role="status" className={'space-y-3 rounded-2xl p-4 text-sm '+color}>
            <p className="font-bold">{result.message}</p>
            <dl className="space-y-2">
                {[['Efectivo tras la compra',money(result.cashAfter)],['Límite restante',result.budgetAfter == null ?
                    'Sin definir' : money(result.budgetAfter)]].map(([label,value]) =>
                    <div key={label} className="flex flex-wrap justify-between gap-x-2"><dt>{label}</dt>
                        <dd className="font-bold tabular-nums">{value}</dd></div>)}
            </dl>
        </div>
        <p className={detail}>Del efectivo de {money(plan.cash)} descontamos la compra, {money(plan.reserve)} de reserva,
            {' '}{money(plan.due)} de pagos hasta dentro de 30 días y {money(result.overdue)} de vencimientos anteriores de este mes por revisar.</p>
        {!plan.custom && <p className={detail}>Estimamos el efectivo a partir de tus movimientos. Confirma el saldo en «Mi plan financiero».</p>}
        {!!plan.notices.length && <details className={detail}>
            <summary className="cursor-pointer py-2 font-bold">Avisos del plan ({plan.notices.length})</summary>
            <ul className="list-disc space-y-1 pl-4">{plan.notices.map(note=><li key={note}>{note}</li>)}</ul>
        </details>}
        {premium && <Explain kind="purchase" data={result} premium />}
    </div>;
}

export default function PurchaseCheck({ currency, name, amount, close }) {
    const dialog = useRef(null);
    const { currentUser, userData, isProUser } = useAuth();
    const [code,setCode] = useState(currency);
    const [input,setInput] = useState(amount);
    const [submitted,setSubmitted] = useState(false);
    const price = parseDopToMinorUnits(input);
    useEffect(() => {
        const node = dialog.current;
        node.showModal();
        return () => node.close();
    }, []);
    return <dialog ref={dialog} aria-labelledby="filter-title" onCancel={e=>{e.preventDefault();close();}}
        className="fixed inset-0 m-auto max-h-[88dvh] w-[calc(100%-2rem)] max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-3xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/50 dark:bg-slate-900 dark:text-white">
        <header className="flex items-center justify-between gap-2">
            <h2 className="text-xl font-bold" id="filter-title">Filtro preventivo IA</h2>
            <button type="button" aria-label="Cerrar filtro" onClick={close} className="flex size-11 items-center justify-center rounded-full bg-slate-100 text-slate-900">
                <span aria-hidden="true" className="material-symbols-rounded">close</span>
            </button>
        </header>
        {name && <p className="break-words font-semibold">{name}</p>}
        <p className={detail}>Simula una compra al contado. Comparamos tu efectivo y tu límite mensual por separado. No se guardará ningún movimiento.</p>
        <form className="space-y-3" onSubmit={e=>{e.preventDefault();setSubmitted(true);}}>
            <div className="flex gap-3 text-sm font-semibold">
                <label className="min-w-0 flex-1">Precio
                    <input inputMode="decimal" value={input} onChange={e=>{setInput(e.target.value);setSubmitted(false);}}
                        aria-invalid={submitted && !price} placeholder="0.00" className={field}/>
                </label>
                <label>Moneda
                    <select aria-label="Moneda de la compra" className={field} value={code}
                        onChange={e=>{setCode(e.target.value);setInput('');setSubmitted(false);}}>
                        <option>DOP</option><option>USD</option>
                    </select>
                </label>
            </div>
            {submitted && !price && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">Escribe un precio positivo con hasta dos decimales.</p>}
            {(!submitted || !price) && <button type="submit" className="min-h-12 w-full rounded-2xl bg-emerald-700 px-4 text-sm font-bold text-white">Analizar compra</button>}
        </form>
        {submitted && price && currentUser && <Analysis key={currentUser.uid+code} uid={currentUser.uid} settings={userData?.financialPlan?.[code]||empty}
            currency={code} price={price} premium={isProUser}/>}
    </dialog>;
}
