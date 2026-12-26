import { useState, useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, query, where, onSnapshot, doc } from 'firebase/firestore';
import { useAuth } from '../hooks/useAuth';
import { db } from '../firebase';
import { dayKey, shiftMonth } from '../../functions/calendar';
import { forecastSpending, budgetAlert } from '../utils/spendingForecast';
import { debtRows } from '../utils/planning';
import Explain from './AdvisorExplanation';
import { formatMinorMoney } from '../utils/accounting';
import DebtSimulator from './DebtSimulator';
import BottomNav from './BottomNav';
import PaywallModal from './PaywallModal';

const panel = 'space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800';
const detail = 'text-xs leading-relaxed text-slate-600 dark:text-slate-300';
const link = 'inline-flex items-center min-h-10 text-sm font-bold text-emerald-800 underline-offset-4 hover:underline dark:text-emerald-200';
const monthText = (yearMonth, length = 'long') => new Date(yearMonth + '-01T12:00:00').toLocaleDateString('es-DO', {month:length});
const amounts = currency => value => formatMinorMoney(value, 2, currency);

function Trend({ report }) {
    const {series, method, projected, spent, currency, historyCount, day, days} = report;
    const money = amounts(currency);
    const max = Math.max(1, ...series.map(p => Math.abs(p.spent)), Math.abs(projected || 0));
    const methodLabel = {
        history:'Al consumo actual sumamos la mediana de lo gastado después del día ' + day + ' en ' + historyCount + ' meses con suficiente actividad.',
        pace:'Proyectamos tu promedio de gasto diario desde el inicio del mes hasta el día ' + days + '.',
        close:'Es el último día del mes. Mostramos el consumo contabilizado hasta ahora.',
        insufficient:'Para estimar el cierre necesitamos una semana y gastos de al menos tres días diferentes, o dos meses anteriores con actividad suficiente.',
    }[method];
    return <section className="space-y-4 rounded-3xl bg-emerald-950 p-5 text-white shadow-sm">
        <div>
            <h2 className="text-sm text-emerald-100">Consumo en {monthText(report.month)} · día {day} de {days}</h2>
            <p className="mt-1 text-[clamp(1.4rem,6vw,2rem)] font-bold tracking-tight tabular-nums">{money(spent)}</p>
            <p className="mt-1 text-sm text-emerald-100">{projected == null ? 'Estimación pendiente' :
                (method === 'close' ? 'Cierre de hoy' : 'Cierre estimado') + ' · ' + money(projected)}</p>
        </div>
        <figure className="space-y-3 border-y border-white/20 py-4">
            <figcaption className="sr-only">Consumo de los últimos cuatro meses</figcaption>
            {series.map(point => {
                const current = point.month === report.month;
                return <div key={point.month} className="flex items-center gap-3 text-xs tabular-nums">
                    <span className="w-9 shrink-0 capitalize">{monthText(point.month,'short')}</span>
                    <div aria-hidden="true" className="relative h-2 min-w-5 flex-1 overflow-hidden rounded-full bg-white/10">
                        {current && projected > spent && <div className="absolute h-full rounded-full bg-emerald-300/40" style={{width:projected/max*100+'%'}}/>}
                        <div className={'absolute h-full rounded-full '+(current?'bg-emerald-300':'bg-emerald-50/75')} style={{width:Math.max(0,point.spent)/max*100+'%'}}/>
                    </div>
                    <span className="w-24 max-w-[50%] text-right">{point.hasData || current ? money(point.spent) : 'Sin datos'}</span>
                </div>;
            })}
        </figure>
        <p className="text-xs leading-relaxed text-emerald-50">{methodLabel} Solo contamos gastos netos registrados hasta hoy. Excluimos ahorro y abonos al capital.</p>
    </section>;
}

function Spending({report, premium}) {
    const {currency, remaining, income, savings, categories, budget, remainingDaily} = report;
    const money = amounts(currency);
    const alert = budgetAlert(report);
    const half = Math.round(income * .5), reserve = Math.round(income * .2);
    return <>
        <Trend report={report}/>
        <section className={panel}>
            <h2 className="font-bold">Presupuesto mensual</h2>
            {alert && <p role="status" className="rounded-2xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">{alert}</p>}
            {budget ? <>
                <p className="text-sm">Límite de {money(budget)}.{remaining > 0 && <> Quedan <b>{money(remaining)}</b>.</>}</p>
                {remainingDaily != null && <p className={detail}>Promedio diario dentro del límite desde hoy · {money(remainingDaily)}. Comprueba tus compromisos antes de gastar.</p>}
            </> : <p className={detail}>Define un límite en {currency} para recibir avisos si te acercas a él o prevemos que podrías superarlo.</p>}
            <div className="flex flex-wrap justify-between gap-x-2">
                <Link className={link} to={'/budget?currency='+currency}>{budget?'Revisar límite':'Fijar límite'}</Link>
                <Link className={link} to={'/plan?currency='+currency}>Mi plan financiero</Link>
            </div>
        </section>
        <section className={panel}>
            <h2 className="font-bold">¿Dónde se concentra el gasto?</h2>
            {categories.length ? <>
                <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                    {categories.slice(0,5).map(c => <li className="flex flex-wrap justify-between gap-x-2 py-2 text-sm" key={c.name}>
                        <span>{c.name}</span><strong className="tabular-nums">{money(c.amountMinor)}</strong>
                    </li>)}
                </ul>
                <Explain kind="spending" data={report} premium={premium}/>
            </> : <p className={detail}>Cuando registres gastos en {currency}, aquí verás las principales categorías del mes.</p>}
            {income > 0 && <details className="space-y-2 text-sm">
                <summary className="cursor-pointer py-2 font-bold">Referencia del 50/30/20</summary>
                <p>Con ingresos registrados de {money(income)}, una distribución de ejemplo sería de {money(half)} para necesidades, {money(income-half-reserve)} para gustos y {money(reserve)} para ahorro.</p>
                <p className={detail}>Ahorro registrado este mes · {money(savings)}. Ajusta la distribución a tus necesidades.</p>
            </details>}
        </section>
    </>;
}

function AdvisorData({ uid, currency, today, premium }) {
    const [state, setState] = useState({});
    const [retry, setRetry] = useState(0);
    const month = today.slice(0,7);
    useEffect(() => {
        let active=true;
        const setPart = (key, value) => {
            if (active) setState(previous => ({...previous, [key]:value}));
        };
        const queries = {
            rows:query(collection(db,'transactions'), where('userId','==',uid),
                where('date','>=',shiftMonth(month,-3)+'-01'), where('date','<=',today)),
            budget:doc(db,'users',uid,'budgets',month+(currency==='USD'?'_USD':'')),
            cards:collection(db,'users',uid,'creditCards'),
            loans:collection(db,'users',uid,'loans'),
        };
        const stops = Object.entries(queries).map(([key, ref]) => onSnapshot(ref,{includeMetadataChanges:true}, snap => {
            const fromCache = snap.metadata.fromCache || snap.metadata.hasPendingWrites;
            const value = key === 'budget' ? snap.data()?.globalLimit || 0 : snap.docs.map(d => ({...d.data(), id:d.id}));
            setPart(key,{value, fromCache});
        }, () => setPart(key, {error:true})));
        return () => {active=false; stops.forEach(stop => stop());};
    },[uid, month, today, currency, retry]);

    const result = useMemo(() => {
        const {rows,budget,cards,loans} = state;
        const available = part => part && !part.error && !part.fromCache;
        const output = {};
        if (available(rows) && available(budget)) {
            try {
                output.report = forecastSpending(rows.value,{currency, today, limit:budget.value});
            } catch { output.spendingError = 'Hay importes que no se pueden representar en centavos. Consulta el historial para ver el valor exacto.'; }
        }
        if (available(cards) && available(loans)) {
            try { output.debts = debtRows(cards.value, loans.value, currency, month); }
            catch { output.loanError = 'Verifica los saldos y las cuotas antes de simular.'; }
        }
        return output;
    },[state, currency, today, month]);
    const error = Object.values(state).some(item => item.error);
    const syncing = Object.values(state).some(item => item.fromCache);
    return <>
        {(error || syncing) && <div role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">
            {error ? 'No se pudo cargar una parte del análisis.' : 'Esperando confirmar los datos con Firebase para actualizar las estimaciones.'}
            <button className="ml-2 min-h-10 font-bold underline" onClick={() => {setState({}); setRetry(n=>n+1);}}>Reintentar</button>
        </div>}
        <div className="advisor-grid grid gap-5">
            <div className="min-w-0 space-y-5">
                {result.report ? <Spending report={result.report} premium={premium}/> :
                    <p role="status" className={panel}>{result.spendingError || (error || syncing ? 'Consumo pendiente de verificación.' : 'Consultando movimientos…')}</p>}
            </div>
            <div className="min-w-0 space-y-5">
                {result.debts?.length ? <DebtSimulator debts={result.debts} currency={currency}
                    explain={data => <Explain kind="debt" data={data} premium={premium}/>}/> :
                    <section className={panel}><h2 className="font-bold">Plan para saldar deudas</h2>
                        <p className={detail}>{result.loanError || (result.debts ? 'No tienes deudas con saldo registrado en '+currency+'.' :
                            error || syncing ? 'Saldos pendientes de verificación.' : 'Consultando deudas…')}</p>
                        <Link className={link} to={'/plan?currency='+currency}>Ver mis compromisos</Link>
                    </section>}
                <p className={detail}>Las estimaciones dependen de los datos registrados y pueden cambiar. Las simulaciones no realizan pagos. <Link className="underline" to="/ai-financial-notice">Uso de la IA</Link></p>
            </div>
        </div>
    </>;
}

export default function AIAdvisor() {
    const { currentUser, isProUser } = useAuth();
    const [params, setParams] = useSearchParams();
    const currency = params.get('currency') === 'USD' ? 'USD' : 'DOP';
    const [today, setToday] = useState(() => dayKey());
    const [paywall, setPaywall] = useState(false);
    useEffect(() => {
        const timer = setInterval(() => setToday(dayKey()), 60000);
        return () => clearInterval(timer);
    }, []);
    return <div className="advisor-screen min-h-screen space-y-5 bg-[#f5f7f6] px-4 pb-32 pt-8 text-slate-900 [overflow-wrap:anywhere] sm:px-6 dark:bg-slate-900 dark:text-slate-100">
        <header className="flex items-center justify-between gap-2">
            <Link to="/" aria-label="Volver al inicio" className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-emerald-900 shadow-sm">
                <span aria-hidden="true" className="material-symbols-rounded">arrow_back_ios_new</span>
            </Link>
            <h1 className="flex-1 text-lg font-extrabold tracking-tight sm:text-xl">Asesor financiero IA</h1>
            <select value={currency} aria-label="Moneda del asesor" onChange={event => setParams({currency:event.target.value},{replace:true})}
                className="min-h-11 rounded-xl border-slate-200 bg-white text-sm font-semibold text-emerald-950">
                <option>DOP</option><option>USD</option>
            </select>
        </header>
        {currentUser && <AdvisorData key={[currentUser.uid,currency,today].join('|')} uid={currentUser.uid} premium={isProUser} currency={currency} today={today}/>}
        {!isProUser && <button className={link} onClick={() => setPaywall(true)}>Ver análisis con Gemini en Pro</button>}
        <PaywallModal isOpen={paywall} onClose={() => setPaywall(false)}/>
        <BottomNav/>
    </div>;
}
