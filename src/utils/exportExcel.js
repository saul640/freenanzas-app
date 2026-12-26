import { makeWorkbook } from './workbook.js';
import { summarizeTransactions, formatMinorMoney, formatTransactionMoney, getTransactionStatus, getOperationLabel, getAccountingEffect } from './accounting.js';

export function buildReport(transactions) {
    const summary = [], detail = [];
    summary.push(['Moneda', 'Ingresos contabilizados', 'Gastos contabilizados', 'Neto']);
    for (const group of summarizeTransactions(transactions)) summary.push([group.currency || 'Sin registrar', ...['incomeMinor', 'expenseMinor', 'availableMinor'].map(field => formatMinorMoney(group[field], group.scale, group.currency))]);
    summary.push(['Los importes se conservan como texto decimal exacto. Sin conversión entre monedas.']);
    detail.push(['Fecha', 'Operación', 'Estado', 'Monto original', 'Moneda', 'Escala', 'Efecto ingreso (unidades menores)', 'Efecto gasto (unidades menores)', 'Categoría', 'Nota', 'ID']);
    for (const tx of transactions) {
        const effect = getAccountingEffect(tx);
        detail.push([tx.date || tx.timestamp?.toDate?.().toLocaleDateString('es-DO') || 'Sin fecha', getOperationLabel(tx), getTransactionStatus(tx) || 'Histórico', formatTransactionMoney(tx), tx.currency || 'Sin registrar', effect?.scale ?? '', String(effect?.incomeMinor ?? 0n), String(effect?.expenseMinor ?? 0n), tx.category || 'Sin clasificar', tx.note || '', tx.id || '']);
    }
    return makeWorkbook([
        {name: 'Resumen', widths: [19, 29, 29, 29], rows: summary},
        {name: 'Detalle', widths: [17, 23, 21, 26, 13, 10, 39, 38, 22, 45, 42], rows: detail, filter: true},
    ]);
}

export const exportExpensesToExcel = async transactions => {
    const buffer = buildReport(transactions);
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `Reporte_Financiero_${new Date().toISOString().slice(0, 10)}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
};
