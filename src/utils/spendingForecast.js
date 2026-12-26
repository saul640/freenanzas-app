import { getAccountingEffect, formatMinorMoney } from './accounting.js';
import { dayKey, dueOn, shiftMonth, validDate } from '../../functions/calendar.js';

// A local estimate with an explicit, reproducible baseline. Only posted effects
// are inputs. Savings and principal payments do not consume a spending limit.
const median = values => {
    const rows = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(rows.length / 2);
    return rows.length % 2 ? rows[middle] : Math.round(rows[middle-1] + (rows[middle] - rows[middle-1]) / 2);
};
const asCents = (value, scale) => {
    const divisor = 10n ** BigInt(Math.max(0, scale-2));
    if (value % divisor) throw new RangeError('Se requieren fracciones de centavo.');
    const cents = Number((value / divisor) * 10n ** BigInt(Math.max(0, 2-scale)));
    if (!Number.isSafeInteger(cents)) throw new RangeError('Importe fuera del rango del asesor.');
    return cents;
};
const safe = value => {
    if (!Number.isSafeInteger(value)) throw new RangeError('Total fuera del rango del asesor.');
    return value;
};

export function forecastSpending(rows, { currency = 'DOP', today = dayKey(), limit = 0 } = {}) {
    if (!validDate(today) || !['DOP', 'USD'].includes(currency)) throw new RangeError('Fecha o moneda inválida.');
    const month = today.slice(0, 7), day = Number(today.slice(8));
    const days = Number(dueOn(month, 31).slice(8));
    const months = [-3,-2,-1,0].map(n => shiftMonth(month, n));
    const points = months.map(key => ({ month: key, spent: 0, tail: 0, days: new Set() }));
    const categories = new Map();
    let income = 0, savings = 0;
    for (const row of rows) {
        if (row.currency !== currency || !validDate(row.date) || row.date > today) continue;
        const point = points[months.indexOf(row.date.slice(0, 7))];
        if (!point) continue;
        const effect = getAccountingEffect(row);
        if (!effect) continue;
        const isThisMonth = point.month === month;
        if (isThisMonth) income = safe(income + asCents(effect.incomeMinor, effect.scale));
        const amount = asCents(effect.expenseMinor, effect.scale);
        if (!amount) continue;
        const name = String(row.category || 'Sin clasificar');
        if (['ahorro', 'ahorro e inversión'].includes(name.toLowerCase())) {
            if (isThisMonth) savings = safe(savings + amount);
            continue;
        }
        point.spent = safe(point.spent + amount);
        if (amount > 0) point.days.add(row.date);
        if (Number(row.date.slice(8)) > day) point.tail = safe(point.tail + amount);
        if (isThisMonth) {
            const group = categories.get(name) || { name, amountMinor: 0, count: 0 };
            group.amountMinor = safe(group.amountMinor + amount);
            group.count += amount > 0 ? 1 : -1;
            categories.set(name, group);
        }
    }
    const current = points.at(-1), spent = current.spent;
    const history = points.slice(0, -1).filter(p => p.spent > 0 && p.days.size >= 3);
    let projected = null, method = 'insufficient';
    if (day === days) {
        projected = spent;
        method = 'close';
    } else if (history.length >= 2) {
        projected = safe(spent + Math.max(0,median(history.map(p => p.tail))));
        method = 'history';
    } else if (day >= 7 && current.days.size >= 3 && spent > 0) {
        projected = safe(Math.round(spent / day * days));
        method = 'pace';
    }
    const budget = limit > 0 ? safe(Math.round(limit * 100)) : 0;
    const remaining = budget ? safe(budget - spent) : null;
    const alert = !budget ? null : spent > budget ? 'over' : spent === budget ? 'reached' :
        projected > budget ? 'forecast' : spent >= budget * 0.9 ? 'near' : null;
    return {
        currency, month, income, savings, spent, budget, projected, method, alert, remaining,
        remainingDaily: remaining > 0 ? Math.floor(remaining / (days - day + 1)) : null,
        historyCount: history.length, days, day,
        series: points.map(p => ({ month: p.month, spent: p.spent, hasData: p.days.size > 0 || p.spent !== 0 })),
        categories: [...categories.values()].filter(c => c.amountMinor > 0)
            .map(c => ({ ...c, count: Math.max(1, c.count), amount: c.amountMinor / 100 }))
            .sort((a,b) => b.amountMinor - a.amountMinor),
    };
}

export function budgetAlert(report) {
    const money = n => formatMinorMoney(n, 2, report.currency);
    if (report.alert === 'over') return 'Superaste el límite del mes en ' + money(-report.remaining) + '.';
    if (report.alert === 'reached') return 'Alcanzaste el límite del mes.';
    if (report.alert === 'forecast') return 'El consumo estimado de ' + money(report.projected) +
        ' superaría el límite en ' + money(safe(report.projected - report.budget)) + '.';
    if (report.alert === 'near') return 'Ya utilizaste al menos el 90 % del límite mensual.';
    return '';
}
