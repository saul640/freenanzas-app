import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, doc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../hooks/useAuth';
import { useTransactions } from '../hooks/useTransactions';
import { dayKey, shiftMonth } from '../../functions/calendar';
import { formatMinorMoney } from '../utils/accounting';
import { closeMonth, planForCurrency, reviewMonth } from '../utils/planning';
import { parseDopToMinorUnits } from '../utils/money';
import DebtSimulator from './DebtSimulator';
import BottomNav from './BottomNav';

const panel='space-y-3 rounded-3xl border border-slate-100 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800';
const field='mt-1 block w-full min-w-0 rounded-xl border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-900';
const action='w-full rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50';
const empty={};
const numberValue=minor=>minor==null ? '' : (minor/100).toFixed(2);
const cleanMoney=raw=>!raw || /^0([.,]00?)?$/.test(raw) ? 0 : parseDopToMinorUnits(raw);
const shortDay=day=>new Date(day+'T12:00:00').toLocaleDateString('es-DO',{month:'short',day:'numeric'});
function AmountLine({label,value}) {
    return <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-sm">
        <span>{label}</span><b className="tabular-nums [overflow-wrap:anywhere]">{value}</b>
    </div>;
}
function EditPlan({currency,settings,plan,today,save,busy}) {
    const [message,setMessage]=useState('');
    const submit=async event=>{
        event.preventDefault();
        const raw=Object.fromEntries(new FormData(event.currentTarget));
        const updated=Object.fromEntries(['assets','reserve','income','goal'].map(k=>[k,cleanMoney(raw[k])]));
        const amount=cleanMoney(raw.cash);
        if (amount==null || Object.values(updated).includes(null)) return setMessage('Usa importes válidos de hasta dos decimales.');
        if (raw.cash) Object.assign(updated,{cash:amount,baseline:plan.ledgerCash,confirmedOn:today});
        if (updated.income && (!raw.incomeDay || Number(raw.incomeDay)>31 || Number(raw.incomeDay)<1)) return setMessage('Selecciona el día del ingreso mensual.');
        updated.incomeDay=Number(raw.incomeDay)||null;
        updated.goalName=raw.goalName.trim();
        setMessage(await save('financialPlan.'+currency,updated) ? 'Plan actualizado.' : 'No se pudo guardar. Revisa tu conexión.');
    };
    return <details className={panel}>
        <summary className="cursor-pointer text-sm font-bold">Ajustar efectivo, ingresos y meta</summary>
        <p className="text-xs leading-relaxed">Indica el saldo líquido de hoy con tus ahorros incluidos. Ajustamos el saldo por los movimientos posteriores. Deja el efectivo vacío para estimarlo desde todo el historial.</p>
        <form onSubmit={submit} className="space-y-3">
            {[['cash','Efectivo y bancos hoy'],['assets','Otros activos fuera del saldo líquido'],['income','Ingreso mensual previsto']].map(([id,label])=>
                <label key={id} className="block text-sm">{label} · {currency}
                    <input className={field} type="number" min="0" step="0.01" inputMode="decimal" name={id}
                        defaultValue={numberValue(id==='cash' ? plan.custom ? plan.cash : null : settings[id])} />
                </label>)}
            <label className="block text-sm">Día de cobro mensual
                <input className={field} type="number" name="incomeDay" min="1" max="31" defaultValue={settings.incomeDay||''} />
            </label>
            <label className="block text-sm">Nombre de la meta
                <input className={field} name="goalName" maxLength={60} placeholder="Fondo de emergencia" defaultValue={settings.goalName||''} />
            </label>
            <div className="grid grid-cols-2 gap-2">
                {[['goal','Objetivo'],['reserve','Ya reservado']].map(([id,label])=><label key={id} className="min-w-0 text-sm">{label}
                    <input className={field} type="number" min="0" step="0.01" inputMode="decimal" name={id} defaultValue={numberValue(settings[id])} />
                </label>)}
            </div>
            <p className="text-xs">Estos datos sirven para planificar. Guardarlos no crea movimientos ni transfiere dinero.</p>
            <button className={action} disabled={busy}>Guardar plan en {currency}</button>
            <p role="status" className="text-sm font-medium">{message}</p>
        </form>
    </details>;
}
function PeriodReview({transactions,currency,today,saved,save,busy,rows}) {
    const [month,setMonth]=useState(()=>shiftMonth(today.slice(0,7),-1));
    const [message,setMessage]=useState('');
    const selected=month || today.slice(0,7);
    const values=closeMonth(transactions,selected,currency);
    const comparison=reviewMonth(transactions,selected,currency,rows.accounts,rows.creditCards);
    const prior=saved?.[selected];
    const changed=prior&&Object.keys(values).some(k=>values[k]!==prior[k]);
    const record=async()=>{
        if (prior && !window.confirm('¿Actualizar el resumen guardado de este mes? Los movimientos originales se conservan.')) return;
        const ok=await save('monthlyReviews.'+currency+'.'+selected,{...values,reviewedAt:serverTimestamp()});
        setMessage(ok?'Resumen guardado.':'No se pudo guardar el cierre. Revisa la conexión.');
    };
    return <section className={panel}>
        <h2 className="text-lg font-bold">Cierre mensual</h2>
        <input type="month" aria-label="Mes del cierre" className={field} max={today.slice(0,7)} value={month} onChange={e=>{setMonth(e.target.value);setMessage('');}} />
        <p className="text-xs">{values.count} movimientos en {currency} · La fecha del movimiento determina su mes.</p>
        {[['incomeMinor','Ingresos'],['spendingExpenseMinor','Gastos'],['savingsMinor','Ahorro registrado'],['availableMinor','Neto del mes']].map(([key,label])=>
            <AmountLine key={key} label={label} value={formatMinorMoney(values[key],values.scale,currency)} />)}
        <details className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-600">
            <summary className="cursor-pointer font-semibold">Comparar el cálculo anterior por cuenta</summary>
            <p className="my-3 text-xs">Antes, cualquier movimiento distinto de un ingreso restaba del neto. Aquí se compara ese cálculo con el actual por moneda y origen. Una transferencia figura una sola vez. La diferencia no representa dinero que falte en el banco.</p>
            {comparison.groups.map(g=><div key={g.key} className="mb-3 space-y-1 border-t border-slate-200 pt-2">
                <p className="break-words font-bold">{g.label}</p>
                <p className="text-xs">{g.count} movimientos · {g.adjustments} con efecto distinto</p>
                <AmountLine label="Cálculo anterior" value={formatMinorMoney(g.previous,g.scale,currency)} />
                <AmountLine label="Neto actual" value={formatMinorMoney(g.posted,g.scale,currency)} />
                <AmountLine label="Diferencia" value={formatMinorMoney(g.difference,g.scale,currency)} />
            </div>)}
            {!comparison.groups.length && <p>Sin movimientos confirmados para este mes y moneda.</p>}
            {comparison.issues.length>0 && <div className="space-y-1">
                <p className="font-semibold">Por revisar · {comparison.issues.length}</p>
                <p className="text-xs">Los registros sin fecha conocida aparecen en todos los meses. Los que no tienen moneda aparecen en ambas vistas y quedan fuera de los totales por moneda.</p>
                {comparison.issues.slice(0,20).map(row=><p key={row.id} className="text-xs">{row.date} · {row.reason} · {row.id.slice(-6)}</p>)}
                <Link className="block py-2 text-sm underline" to="/transactions">Revisar movimientos en el historial</Link>
            </div>}
        </details>
        {prior && <p className="text-xs font-semibold">{changed ? 'Los totales o la cantidad cambiaron desde el cierre. Neto guardado de '+formatMinorMoney(prior.availableMinor,prior.scale,currency)+'.':'El cierre guardado coincide con los totales actuales.'}</p>}
        {month && selected<today.slice(0,7) ? <button disabled={busy || (prior&&!changed)} onClick={record} className={action}>{prior?'Actualizar cierre':'Guardar cierre'}</button> :
            <p className="text-xs">El cierre se habilita al finalizar el mes.</p>}
        <p role="status" className="text-xs">{message}</p>
    </section>;
}
function Plan({uid,settings,saved,currency}) {
    const {transactions,complete,error}=useTransactions(uid,{all:true});
    const [today,setToday]=useState(()=>dayKey());
    const [rows,setRows]=useState({});
    const [problem,setProblem]=useState('');
    const [saving,setSaving]=useState(false);
    const [days,setDays]=useState(30);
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
    if(error||problem|| (ready&&!plan))return <p role="alert" className={panel}>Revisa los movimientos y tu conexión. No pudimos verificar todos los importes.</p>;
    if (!plan) return <p role="status" className={panel}>Verificando saldos y compromisos con el servidor…</p>;
    const money=value=>formatMinorMoney(value,2,currency);
    const goal=settings.goal||0;
    const progress=goal?Math.min(100,Math.floor(plan.reserve*100/goal)):0;
    const save=async(path,data)=>{
        setSaving(true);
        try {await updateDoc(doc(db,'users',uid),{[path]:data});return true;}
        catch {return false;}
        finally {setSaving(false);}
    };
    const events=plan.upcoming.filter(e=>(Date.parse(e.date)-Date.parse(today))/86400000<=days);
    return <>
        <section className="space-y-3 rounded-3xl bg-emerald-950 p-5 text-white">
            <h2 className="text-sm font-medium text-emerald-100">Disponible después de reservar 30 días</h2>
            <p className="text-3xl font-extrabold tabular-nums [overflow-wrap:anywhere]">{money(plan.free)}</p>
            <div className="space-y-2 border-t border-white/20 pt-3">
                <AmountLine label={plan.custom?'Efectivo ajustado':'Efectivo estimado'} value={money(plan.cash)} />
                <AmountLine label="Ahorro reservado" value={money(plan.reserve)} />
                <AmountLine label="Pagos desde hoy a 30 días" value={money(plan.due)} />
            </div>
            <p className="text-xs leading-relaxed text-emerald-100">{plan.custom?'Saldo confirmado el '+settings.confirmedOn+' y ajustado por cambios del historial.':'Estimación a partir del historial y un saldo inicial de cero. Confirma tu efectivo para afinarla.'} Excluye ingresos futuros.</p>
        </section>
        {plan.notices.length>0&&<aside className="space-y-1 rounded-2xl bg-amber-50 p-4 text-amber-950">
            <h2 className="text-sm font-bold">Conviene revisar</h2>
            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">{plan.notices.map(note=><li key={note}>{note}</li>)}</ul>
        </aside>}
        <EditPlan {...{currency,settings,plan,today,save}} busy={saving} />
        <section className={panel}>
            <h2 className="text-lg font-bold">Patrimonio estimado</h2>
            <AmountLine label="Efectivo y otros activos" value={money(plan.cash+(settings.assets||0))} />
            <AmountLine label="Tarjetas, Credimás y préstamos" value={money(plan.debt)} />
            <AmountLine label="Patrimonio neto" value={money(plan.worth)} />
            <p className="text-xs text-slate-500 dark:text-slate-300">El ahorro reservado ya está incluido en el efectivo. Los saldos de tarjeta se toman del registro de cada tarjeta.</p>
        </section>
        <section className={panel}>
            <h2 className="text-lg font-bold">Meta de ahorro</h2>
            {goal?<><AmountLine label={settings.goalName||'Mi meta'} value={progress+' %'}/>
                <progress aria-label="Progreso de la meta" value={progress} max={100} className="block h-3 w-full accent-emerald-600"/>
                <AmountLine label={money(plan.reserve)+' de '+money(goal)} value={progress===100?'Meta lograda':'Faltan '+money(goal-plan.reserve)} /></>:
                <p className="text-sm">Define un objetivo y lo que ya tienes reservado en «Ajustar efectivo, ingresos y meta».</p>}
        </section>
        <section className={panel}>
            <h2 className="text-lg font-bold">Calendario y proyección</h2>
            <p className="text-xs leading-relaxed">Saldo libre previsto con tus ingresos programados y vencimientos conocidos. No incluye gastos variables futuros. Las cuotas se estiman con la tasa anual registrada.</p>
            <div className="space-y-2">
                {plan.forecast.map(f=><button type="button" key={f.days} aria-pressed={days===f.days} onClick={()=>setDays(f.days)}
                    className={'w-full rounded-xl border p-3 text-left '+(days===f.days?'border-emerald-600 bg-emerald-50 text-emerald-950':'border-slate-200')}>
                    <AmountLine label={'En '+f.days+' días'} value={money(f.balance)}/>
                </button>)}
            </div>
            <h3 className="pt-2 text-sm font-bold">Próximos {days} días</h3>
            {events.length===0&&<p className="text-sm">Sin compromisos previstos para este intervalo.</p>}
            {events.map(e=><AmountLine key={e.id} label={shortDay(e.date)+' · '+e.title} value={money(e.value)}/>)}
            {plan.past.length>0 && <details className="space-y-2 border-t pt-2"><summary className="cursor-pointer text-sm">Fechas anteriores por confirmar</summary>
                {plan.past.map(e=><AmountLine key={e.id} label={shortDay(e.date)+' · '+e.title} value={money(-e.value)}/>)}
            </details>}
            <Link to="/recurring" className="block text-sm font-semibold text-emerald-700 dark:text-emerald-300">Revisar recurrentes →</Link>
        </section>
        <DebtSimulator debts={plan.debts} currency={currency} />
        <PeriodReview {...{transactions,currency,today,saved,save,rows}} busy={saving}/>
    </>;
}
export default function FinancialPlan() {
    const {currentUser,userData}=useAuth();
    const [params,setParams]=useSearchParams();
    const currency=params.get('currency')==='USD'?'USD':'DOP';
    return <div className="min-h-screen space-y-4 bg-slate-50 px-4 pb-32 pt-8 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <header className="flex items-center gap-3">
            <Link to="/" aria-label="Volver al inicio" className="material-symbols-rounded rounded-full bg-white p-2 text-slate-800">arrow_back</Link>
            <h1 className="text-2xl font-bold">Mi plan financiero</h1>
        </header>
        <div className="flex gap-1 rounded-2xl bg-slate-200 p-1 dark:bg-slate-800">{['DOP','USD'].map(code=>
            <button key={code} onClick={()=>setParams({currency:code},{replace:true})} aria-pressed={currency===code}
                className={'flex-1 rounded-xl p-2 font-bold '+(currency===code?'bg-white text-emerald-800 shadow-sm':'')}>{code}</button>)}</div>
        <Plan key={currency} uid={currentUser.uid} currency={currency} settings={userData?.financialPlan?.[currency]||empty} saved={userData?.monthlyReviews?.[currency]} />
        <BottomNav />
    </div>;
}
