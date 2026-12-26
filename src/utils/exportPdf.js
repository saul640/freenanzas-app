import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { summarizeTransactions, formatMinorMoney, formatTransactionMoney, getTransactionStatus, getOperationLabel } from './accounting';

export const exportExpensesToPdf = (transactions, title = 'Reporte de movimientos') => {
    const doc = new jsPDF();
    const today = new Date();
    doc.setFontSize(18);
    doc.text(title, 14, 20);
    doc.setFontSize(9);
    doc.text(`Generado: ${today.toLocaleString('es-DO')} | ${transactions.length} movimientos`, 14, 28);
    autoTable(doc, {
        startY: 34,
        head: [['Moneda', 'Ingresos contabilizados', 'Gastos contabilizados', 'Neto']],
        body: summarizeTransactions(transactions).map(group => [group.currency || 'Sin registrar', ...['incomeMinor', 'expenseMinor', 'availableMinor'].map(field => formatMinorMoney(group[field], group.scale, group.currency))]),
        styles: { fontSize: 8 },
    });
    autoTable(doc, {
        startY: doc.lastAutoTable.finalY + 8,
        head: [['Fecha', 'Operación', 'Estado', 'Monto original', 'Categoría / Nota']],
        body: transactions.map(tx => [tx.date || tx.timestamp?.toDate?.().toLocaleDateString('es-DO') || 'Sin fecha', getOperationLabel(tx), getTransactionStatus(tx) || 'Histórico', formatTransactionMoney(tx), `${tx.category || 'Sin clasificar'} / ${tx.note || ''}`]),
        styles: { fontSize: 8 },
    });
    doc.save(`Reporte_Movimientos_${today.toISOString().slice(0, 10)}.pdf`);
};
