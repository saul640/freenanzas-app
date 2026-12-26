// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTransactions } from './useTransactions';

const { subscriptions } = vi.hoisted(() => ({ subscriptions: [] }));
vi.mock('../lib/firestore', () => ({
    subscribeTransactions: vi.fn((uid, onData, onError, limit) => {
        const subscription = { uid, onData, onError, limit, unsubscribe: vi.fn() };
        subscriptions.push(subscription);
        return subscription.unsubscribe;
    }),
}));
const server = { fromCache: false, hasPendingWrites: false };
const rows = (count, prefix = '') => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, amount: index + 1 }));
const latest = () => subscriptions[subscriptions.length - 1];

describe('useTransactions session and realtime window', () => {
    beforeEach(() => { subscriptions.length = 0; });
    afterEach(cleanup);

    it('rejects old UID callbacks/errors and old load actions after account changes', async () => {
        const { result, rerender } = renderHook(({ uid }) => useTransactions(uid), { initialProps: { uid: 'A' } });
        await act(async () => {});
        const firstA = latest();
        act(() => firstA.onData(rows(20, 'A'), {}, false, server));
        const oldLoadMore = result.current.loadMore;
        act(() => result.current.loadMore());
        const expandedA = latest();
        expect(expandedA.limit).toBe(40);
        rerender({ uid: 'B' });
        // Ownership filtering hides A even before B's first response.
        expect(result.current.transactions).toEqual([]);
        await act(async () => {});
        const currentB = latest();
        act(() => currentB.onData([{ id: 'B-only' }], {}, true, server));
        act(() => {
            expandedA.onData(rows(40, 'A'), {}, false, server);
            firstA.onError(new Error('stale A error'));
            oldLoadMore();
        });
        expect(result.current.transactions).toEqual([{ id: 'B-only' }]);
        expect(result.current.error).toBeNull();
        expect(result.current.loadingMore).toBe(false);
        expect(result.current.complete).toBe(true);
        expect(latest()).toBe(currentB);
        expect(firstA.unsubscribe).toHaveBeenCalledOnce();
        expect(expandedA.unsubscribe).toHaveBeenCalledOnce();
    });

    it('retains loaded history on insert and reconciles edits, deletions and duplicate IDs', async () => {
        const { result } = renderHook(() => useTransactions('A'));
        await act(async () => {});
        const firstPage = latest();
        act(() => firstPage.onData(rows(20), {}, false, server));
        act(() => { result.current.loadMore(); result.current.loadMore(); });
        expect(latest().limit).toBe(40);
        const expanded = latest();
        act(() => expanded.onData(rows(25), {}, true, server));
        expect(result.current.transactions).toHaveLength(25);
        const updatedWindow = [{ id: 'new', amount: 1 }, ...rows(25).filter(tx => tx.id !== '8'), { id: '24', amount: 999 }];
        act(() => expanded.onData(updatedWindow, {}, true, server));
        expect(result.current.transactions).toHaveLength(25);
        expect(result.current.transactions.find(tx => tx.id === '24').amount).toBe(999);
        expect(result.current.transactions.find(tx => tx.id === '8')).toBeUndefined();
        expect(result.current.transactions.find(tx => tx.id === '23')).toBeTruthy();
        act(() => firstPage.onData(rows(20), {}, false, server));
        expect(result.current.transactions.find(tx => tx.id === 'new')).toBeTruthy();
        expect(result.current.complete).toBe(true);
    });


    it('grows a full realtime window when head inserts would otherwise evict loaded tail rows', async () => {
        const { result } = renderHook(() => useTransactions('A'));
        await act(async () => {});
        act(() => latest().onData(rows(20), {}, false, server));
        act(() => result.current.loadMore());
        const forty = latest();
        act(() => forty.onData(rows(40), {}, false, server));
        act(() => forty.onData([{ id: 'new-head' }, ...rows(39)], {}, false, server));
        expect(latest().limit).toBe(41);
        expect(result.current.transactions.find(tx => tx.id === '39')).toBeTruthy();
        act(() => latest().onData([{ id: 'new-head' }, ...rows(40).filter(tx => tx.id !== '8'), { id: 'older-tail' }], {}, false, server));
        expect(result.current.transactions.find(tx => tx.id === '39')).toBeTruthy();
        expect(result.current.transactions.find(tx => tx.id === '8')).toBeUndefined();
        expect(result.current.transactions.find(tx => tx.id === 'older-tail')).toBeTruthy();
    });

    it('requests the full report without a limit and waits for server metadata confirmation', async () => {
        const { result } = renderHook(() => useTransactions('A', { all: true }));
        await act(async () => {});
        const subscription = latest();
        expect(subscription.limit).toBeNull();
        act(() => subscription.onData(rows(20), {}, true, { fromCache: true, hasPendingWrites: false }));
        expect(result.current.complete).toBe(false);
        act(() => subscription.onData(rows(42), {}, true, { fromCache: false, hasPendingWrites: true }));
        expect(result.current.complete).toBe(false);
        act(() => subscription.onData(rows(42), {}, true, server));
        expect(result.current.transactions).toHaveLength(42);
        expect(result.current.complete).toBe(true);
        expect(result.current.hasMore).toBe(false);
    });

    it('clears ownership on signout and ignores callbacks after unmount', async () => {
        const { result, rerender, unmount } = renderHook(({ uid }) => useTransactions(uid), { initialProps: { uid: 'A' } });
        await act(async () => {});
        const subscription = latest();
        act(() => subscription.onData([{ id: 'A' }], {}, true, server));
        rerender({ uid: undefined });
        expect(result.current.transactions).toEqual([]);
        act(() => subscription.onData([{ id: 'late-A' }], {}, true, server));
        expect(result.current.transactions).toEqual([]);
        unmount();
        expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    });
});
