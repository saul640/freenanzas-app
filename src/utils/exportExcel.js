import ExcelJS from 'exceljs';
import { summarizeTransactions, formatMinorMoney, formatTransactionMoney, getOperationLabel, getAccountingEffect } from './accounting';

export const exportExpensesToExcel = async (transactions, sheetName = 'Detalle') => {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Freenanzas App';
    workbook.created = new Date();
    const summary = workbook.addWorksheet('Resumen');
    summary.addRow(['Moneda', 'Ingresos contabilizados', 'Gastos contabilizados', 'Neto']);
    for (const group of summarizeTransactions(transactions)) summary.addRow([group.currency || 'Sin registrar', ...['incomeMinor', 'expenseMinor', 'availableMinor'].map(field => formatMinorMoney(group[field], group.scale, group.currency))]);
    summary.addRow(['Los importes se conservan como texto decimal exacto. Sin conversión entre monedas.']);
    const detail = workbook.addWorksheet(sheetName);
    detail.addRow(['Fecha', 'Operación', 'Estado', 'Monto original', 'Moneda', 'Escala', 'Efecto ingreso (unidades menores)', 'Efecto gasto (unidades menores)', 'Categoría', 'Nota', 'ID']);
    for (const tx of transactions) {
        const effect = getAccountingEffect(tx);
        detail.addRow([tx.date || tx.timestamp?.toDate?.().toLocaleDateString('es-DO') || 'Sin fecha', getOperationLabel(tx), tx.status || tx.estado || 'Histórico', formatTransactionMoney(tx), tx.currency || 'Sin registrar', effect?.scale ?? '', String(effect?.incomeMinor ?? 0n), String(effect?.expenseMinor ?? 0n), tx.category || 'Sin clasificar', tx.note || '', tx.id || '']);
    }
    for (const sheet of [summary, detail]) {
        sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFF' } };
        sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '166534' } };
        sheet.columns.forEach(column => { column.width = 27; });
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
    }
    const buffer = await workbook.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `Reporte_Financiero_${new Date().toISOString().slice(0, 10)}.xlsx`;
    link.click();
    URL.revokeObjectURL(url);
};
