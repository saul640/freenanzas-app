import { payoff } from './planning.js';
import { formatMinorMoney } from './accounting.js';

// Rates, spending and loan balances are evaluated locally. The optional model
// receives comparison outcomes and percentages only, never user-entered text.
export function debtComparison(debts, extra, strategy) {
    const result = payoff(debts, extra, strategy);
    if (result.error || !extra) return result;
    const base = payoff(debts, 0, strategy);
    if (base.error) return { ...result, baseError: base.error };
    return { ...result, baselineInterest: base.interest, baselineMonths: base.months,
        interestDifference: base.interest - result.interest, monthsDifference: base.months - result.months };
}

export function advisorMetrics(kind, data) {
    if (kind === 'purchase') return {
        tema:'posible compra',
        margenEstimado:data.state,
        limiteDefinido:data.budgetAfter != null,
        superaLimite:data.budgetAfter != null && data.budgetAfter < 0,
        superaEfectivo:data.cashAfter < 0,
        vencimientosPorRevisar:data.overdue > 0,
    };
    if (kind === 'debt') {
        const { avalanche, snowball } = data;
        if (avalanche.error || snowball.error) throw new TypeError('Simulación incompleta.');
        const compare = key => avalanche[key] === snowball[key] ? 'iguales' :
            avalanche[key] < snowball[key] ? 'avalancha' : 'bola de nieve';
        return { tema:'deudas', menorInteres:compare('interest'), menorPlazo:compare('months'),
            incluyeExtra:avalanche.baselineMonths != null || snowball.baselineMonths != null };
    }
    const ratio = (a,b) => b > 0 ? Math.round(a / b * 100) : null;
    return {
        tema:'gasto del mes', consumoSobreIngresoPct:ratio(data.spent, data.income),
        ahorroSobreIngresoPct:ratio(data.savings, data.income),
        consumoSobreLimitePct:ratio(data.spent, data.budget),
        estimadoSobreLimitePct: data.projected == null ? null : ratio(data.projected, data.budget),
        distribucionPct:data.categories.slice(0,5).map(c => ratio(c.amountMinor, data.spent)),
    };
}

export function localAdvice(kind, data) {
    if (kind === 'purchase') return {resumen:data.message,
        tips:['Contrasta el saldo con tu cuenta y revisa los pagos que todavía no hayas registrado.']};
    if (kind === 'debt') {
        const stats = advisorMetrics(kind, data);
        const shorter = stats.menorPlazo === 'iguales' ? 'Ambas opciones terminan en el mismo plazo.' :
            'El plazo más corto corresponde al método de ' + stats.menorPlazo + '.';
        return {
            resumen: (stats.menorInteres === 'iguales' ? 'Ambas opciones tienen el mismo coste estimado.' :
                'El método de ' + stats.menorInteres + ' tiene el menor coste estimado.') + ' ' + shorter,
            tips:['Comprueba con tu entidad cómo se aplica cada pago extra al capital y si hay comisiones.',
                'Revisa primero los mínimos, las fechas de pago y los gastos previstos de este mes.'],
        };
    }
    const main = data.categories[0];
    const money = n => formatMinorMoney(n, 2, data.currency);
    const tips = [];
    if (data.remainingDaily != null) tips.push('Tu límite permite un promedio de ' + money(data.remainingDaily) + ' por día desde hoy hasta fin de mes.');
    if (main) tips.push('Si pudieras reducir un 10 % el consumo de esta categoría en un mes similar, la diferencia sería de ' +
        money(Math.round(main.amountMinor / 10)) + '.');
    if (!data.income) tips.push('Registra tus ingresos para comparar el consumo con el dinero recibido este mes.');
    if (!data.budget) tips.push('Define un límite mensual para recibir avisos de consumo.');
    return { resumen: main ? 'La categoría con más gasto es ' + main.name + ' con ' + money(main.amountMinor) + '.' :
        'Todavía no hay categorías de gasto con consumo neto positivo.', tips };
}

export function parseAdvice(text) {
    const raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    const ok = part => typeof part === 'string' && part.trim() && part.length <= 400 &&
        !/[\d$%]|https?:|www\.|[<>]/i.test(part);
    if (!ok(raw?.resumen) || !Array.isArray(raw?.tips) || !raw.tips.length || !raw.tips.every(ok)) {
        throw new TypeError('No se recibió una explicación válida.');
    }
    return { resumen:raw.resumen.trim(), tips:raw.tips.slice(0,3).map(tip => tip.trim()) };
}

// Spending capacity and cash are different constraints. Compare them
// independently so a payment is never subtracted from a budget twice.
export function purchaseScenario(plan, report, price) {
    if (!Number.isSafeInteger(price) || price <= 0) throw new RangeError('Revisa el importe.');
    const overdue = plan.past.reduce((n,event)=>n+Math.max(0,-event.value),0);
    const cashAfter = plan.free - overdue - price;
    const budgetAfter = report.remaining == null ? null : report.remaining - price;
    if (![price,overdue,cashAfter,plan.free,plan.reserve,plan.due,budgetAfter ?? 0].every(Number.isSafeInteger))
        throw new RangeError('Importe fuera del rango de la simulación.');
    const exceeded = cashAfter < 0 || (budgetAfter != null && budgetAfter < 0);
    const review = !plan.custom || plan.notices.length || budgetAfter == null || !cashAfter || !budgetAfter;
    const state = exceeded ? 'excede' : review ? 'revisar' : 'dentro';
    const message = state === 'excede' ? 'La compra supera el margen registrado.' :
        state === 'revisar' ? 'Revisa los datos antes de decidir.' : 'La compra cabe en el escenario registrado.';
    return {price, cashAfter, budgetAfter, overdue, state, message, currency:report.currency};
}
