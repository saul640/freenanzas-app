// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExpenseDetail from './ExpenseDetail';

const mocks = vi.hoisted(() => ({
    state: null,
    useTransactions: vi.fn(),
    pdf: vi.fn(),
    excel: vi.fn(),
    refresh: vi.fn(),
}));
vi.mock('../hooks/useTransactions', () => ({ useTransactions: (...args) => { mocks.useTransactions(...args); return mocks.state; } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { uid: 'owner' }, isProUser: true }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../utils/exportPdf', () => ({ exportExpensesToPdf: (...args) => mocks.pdf(...args) }));
vi.mock('../utils/exportExcel', () => ({ exportExpensesToExcel: (...args) => mocks.excel(...args) }));
vi.mock('./BottomNav', () => ({ default: () => null }));
vi.mock('./PaywallModal', () => ({ default: () => null }));

const base = { schemaVersion: 2, status: 'settled', currency: 'DOP', moneyScale: 2, date: '2026-10-20', category: 'Comida' };
const fullHistory = [
    { ...base, id: 'original', type: 'expense', status: 'reversed', amountMinor: '10000', accountingEffect: { incomeMinor: '0', expenseMinor: '10000' } },
    ...Array.from({ length: 19 }, (_, index) => ({ ...base, id: `expense-${index}`, type: 'expense', amountMinor: '100' })),
    { ...base, id: 'reversal-after-first-page', type: 'reversal', amountMinor: '10000', accountingEffect: { incomeMinor: '0', expenseMinor: '-10000' } },
];

describe('ExpenseDetail complete-history report', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.state = { transactions: fullHistory, loading: false, loadingMore: false, error: null, complete: true, fromCache: false, refresh: mocks.refresh };
    });
    afterEach(cleanup);

    it('summarizes and exports 21+ rows including an original/reversal across the page boundary', async () => {
        render(<ExpenseDetail />);
        expect(mocks.useTransactions).toHaveBeenCalledWith('owner', { all: true });
        expect(screen.getAllByText('DOP 19.00').length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('button', { name: /PDF/ }));
        fireEvent.click(screen.getByRole('button', { name: /Excel/ }));
        await waitFor(() => expect(mocks.pdf.mock.calls[0]?.[0]).toHaveLength(21));
        await waitFor(() => expect(mocks.excel.mock.calls[0]?.[0]).toHaveLength(21));
        expect(mocks.pdf.mock.calls[0][0].at(-1).id).toBe('reversal-after-first-page');
    });

    it('blocks exports and final totals while cached/partial history is unverified', async () => {
        mocks.state = { ...mocks.state, transactions: fullHistory.slice(0, 20), complete: false, fromCache: true };
        const { rerender } = render(<ExpenseDetail />);
        expect(screen.getByRole('button', { name: /PDF/ }).disabled).toBe(true);
        expect(screen.getByRole('button', { name: /Excel/ }).disabled).toBe(true);
        expect(screen.queryByLabelText('Moneda del reporte')).toBeNull();
        expect(screen.getByRole('status').textContent).toContain('Historial en caché');
        fireEvent.click(screen.getByRole('button', { name: /PDF/ }));
        expect(mocks.pdf).not.toHaveBeenCalled();
        mocks.state = { ...mocks.state, transactions: fullHistory, complete: true, fromCache: false };
        rerender(<ExpenseDetail />);
        expect(screen.getByRole('button', { name: /PDF/ }).disabled).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: /PDF/ }));
        await waitFor(() => expect(mocks.pdf.mock.calls[0]?.[0]).toHaveLength(21));
    });

    it('keeps failed reads blocked and offers a complete-history retry', () => {
        mocks.state = { ...mocks.state, complete: false, error: new Error('network') };
        render(<ExpenseDetail />);
        expect(screen.getByRole('button', { name: /PDF/ }).disabled).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
        expect(mocks.refresh).toHaveBeenCalledOnce();
    });
});
