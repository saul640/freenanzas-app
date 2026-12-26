import { describe, expect, it, vi } from 'vitest';
import { clearLedgerFeeds, watchLedger } from './ledgerFeed';
import { subscribeTransactions } from './firestore';
const mocks = vi.hoisted(() => ({ query: vi.fn(), onSnapshot: vi.fn() }));
vi.mock('firebase/firestore', () => ({
    collection: (_db, path) => ({ collection: path }),
    query: (...args) => { mocks.query(...args); return args; },
    where: (...args) => ({ where: args }),
    orderBy: (...args) => ({ orderBy: args }),
    limit: value => ({ limit: value }),
    onSnapshot: (...args) => mocks.onSnapshot(...args),
    addDoc: vi.fn(), doc: vi.fn(), getDoc: vi.fn(), getDocs: vi.fn(), startAfter: vi.fn(), serverTimestamp: vi.fn(), setDoc: vi.fn(), writeBatch: vi.fn(),
}));
vi.mock('../firebase', () => ({ db: {} }));

describe('complete owned transaction reports', () => {
    it('removes timestamp ordering and limit, preserving records without timestamp and waiting for metadata', () => {
        const onData = vi.fn();
        const unsubscribe = vi.fn();
        mocks.onSnapshot.mockReturnValue(unsubscribe);
        const stop = subscribeTransactions('owner', onData, vi.fn(), null);
        const queryParts = mocks.query.mock.calls.at(-1);
        expect(queryParts).toEqual([{ collection: 'transactions' }, { where: ['userId', '==', 'owner'] }]);
        const [_query, options, callback] = mocks.onSnapshot.mock.calls.at(-1);
        expect(options).toEqual({ includeMetadataChanges: true });
        const docs = Array.from({ length: 21 }, (_, index) => ({ id: `${index}`, data: () => ({ id: 'embedded-id-must-not-hide-other-records', userId: 'owner', date: '2026-10-20', amount: index }) }));
        callback({ docs, metadata: { fromCache: false, hasPendingWrites: false } });
        expect(onData.mock.calls[0][0]).toHaveLength(21);
        expect(new Set(onData.mock.calls[0][0].map(tx => tx.id)).size).toBe(21);
        expect(onData.mock.calls[0][2]).toBe(true);
        expect(onData.mock.calls[0][3]).toEqual({ fromCache: false, hasPendingWrites: false });
        stop();
        const listener = vi.fn();
        const stopRoute = watchLedger('owner', listener, vi.fn());
        expect(mocks.onSnapshot).toHaveBeenCalledTimes(1);
        expect(listener.mock.calls[0][0].rows).toHaveLength(21);
        callback({ docs: docs.slice(1), docChanges: () => [{ type: 'removed', doc: docs[0] }] });
        expect(listener.mock.calls.at(-1)[0].rows).toHaveLength(20);
        expect(onData).toHaveBeenCalledTimes(1);
        stopRoute();
        clearLedgerFeeds();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        callback({ docs });
        expect(listener).toHaveBeenCalledTimes(2);
    });
});
