import { useState } from 'react';
import { debtComparison } from '../utils/advisor';
import { formatMinorMoney } from '../utils/accounting';
import { parseDopToMinorUnits } from '../utils/money';

export default function DebtSimulator({ debts, currency, explain }) {
    const [extra, setExtra] = useState('0');
    const [rates, setRates] = useState({});
    if (!debts.length) return null;
    const minor = /^0([.,]00?)?$/.test(extra) ? 0 : parseDopToMinorUnits(extra);
    const money = amount => formatMinorMoney(amount, 2, currency);
    const rows = debts.map(d => ({ ...d, rate: rates[d.id] ?? d.rate }));
    const a = debtComparison(rows, minor, 'avalanche');
    const b = debtComparison(rows, minor, 'snowball');
    const difference = value => Math.abs(value) + (Math.abs(value)===1 ? ' mes' : ' meses') +
        (value > 0 ? ' menos' : ' más');
    return <section className="space-y-3 rounded-3xl border border-slate-100 bg-white p-5 text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
        <h2 className="font-bold text-lg">Simular pagos de deuda</h2>
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-300">Comparamos el mismo presupuesto mensual. Al liquidar una deuda, su cuota pasa a la siguiente. Se estima interés mensual sobre el saldo, sin nuevas compras ni comisiones.</p>
        {debts.filter(d => d.rate == null || d.rate === '').map(d => <label className="block text-sm" key={d.id}>
            Tasa anual de {d.name} (%) para esta simulación
            <input type="number" min="0" step="0.01" value={rates[d.id] ?? ''} onChange={e => setRates({...rates,[d.id]:e.target.value})}
                className="block w-full rounded-xl border-slate-300 bg-transparent p-2"/>
        </label>)}
        <label className="block text-sm font-semibold">
            Extra mensual en {currency}
            <input type="number" inputMode="decimal" min="0" step="0.01" value={extra} onChange={e => setExtra(e.target.value)}
                className="mt-1 block w-full rounded-xl border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-900" />
        </label>
        {minor == null ? <p role="alert">Usa cero o un importe positivo con hasta dos decimales.</p> : <>
            {!a.error && <p className="text-sm">Presupuesto mensual de <b>{money(a.budget)}</b></p>}
            <div className="grid grid-cols-2 gap-2" aria-live="polite">
                {[[a,'Avalancha','Mayor tasa'],[b,'Bola de nieve','Menor saldo']].map(([result,title,order]) =>
                    <div key={title} className="min-w-0 rounded-2xl bg-emerald-50 p-3 text-emerald-950 last:bg-indigo-50 last:text-indigo-950 [overflow-wrap:anywhere]">
                        <h3 className="text-sm font-bold">{title}</h3><p className="text-xs">{order} primero</p>
                        {result.error ? <p className="mt-2 text-xs">{result.error}</p> : <>
                            <p className="mt-3 text-lg font-extrabold">{result.months} {result.months===1?'mes':'meses'}</p>
                            <p className="mt-1 text-xs">{money(result.interest)} de intereses</p>
                            <p className="mt-2 text-xs font-medium">Prioridad inicial · {result.first}</p>
                            {result.baselineMonths != null && <div className="mt-3 border-t border-current/20 pt-2 text-xs leading-relaxed">
                                <p>Sin extra · {result.baselineMonths} {result.baselineMonths===1?'mes':'meses'} e intereses de {money(result.baselineInterest)}.</p>
                                <p className="mt-1 font-semibold">{result.interestDifference === 0 ? 'Mismo interés' :
                                    money(Math.abs(result.interestDifference)) + (result.interestDifference>0 ? ' menos' : ' más') + ' de interés'}
                                    {result.monthsDifference ? ' y ' + difference(result.monthsDifference) : ' y el mismo plazo'}.</p>
                            </div>}
                            {result.baseError && <p className="mt-2 text-xs">Sin extra no hay un plazo comparable. {result.baseError}</p>}
                        </>}
                    </div>)}
            </div>
            {!a.error && !b.error && <p className="text-xs font-semibold">{a.interest===b.interest ? 'Los intereses estimados coinciden.' :
                (a.interest<b.interest?'Avalancha':'Bola de nieve')+' reduce los intereses en '+money(Math.abs(a.interest-b.interest))+' en este escenario.'}</p>}
            {!a.error && !b.error && explain?.({avalanche:a, snowball:b})}
        </>}
    </section>;
}
