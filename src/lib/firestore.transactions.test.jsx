import { describe, expect, it, vi } from 'vitest';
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
        expect(subscribeTransactions('owner', onData, vi.fn(), null)).toBe(unsubscribe);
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
    });
});
