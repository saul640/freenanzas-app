import { collection, doc, limitToLast, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../firebase';
import { watchLedger } from './ledgerFeed';

const pending = new Map();
const prepare = uid => {
    if (!pending.has(uid)) {
        const task = httpsCallable(functions, 'prepareLedgerOverview', {timeout: 95000})({})
            .finally(() => pending.delete(uid));
        pending.set(uid, task);
    }
    return pending.get(uid);
};

// The dashboard needs one reconciled summary and the five most recent rows.
// Complete exports and voluntary reconciliation keep their full-ledger feed.
export function watchOverview(uid, next, fail) {
    let active = true, fallback = false, preparing = false;
    let summary, recent, stopView, stopRecent, stopAll, timer;
    const release = () => {
        clearTimeout(timer);
        stopView?.();
        stopRecent?.();
    };
    function armTimeout() {
        if (!timer && !fallback) timer = setTimeout(useFull, 12000);
    }
    function useFull() {
        if (!active || fallback) return;
        fallback = true;
        release();
        stopAll = watchLedger(uid, snapshot => {
            if (!active) return;
            // The cache may contain only the five recent rows. Its sum is
            // never a reliable substitute for the server's complete ledger.
            if (snapshot.meta?.fromCache || snapshot.meta?.hasPendingWrites) {
                fail?.(new Error('El historial completo está pendiente de confirmación.'));
                return;
            }
            next({ ...snapshot, count: snapshot.rows.length, compatibility: true });
        }, error => { if (active) fail?.(error); });
    }
    function emit() {
        if (!active || fallback || !summary || !recent) return;
        clearTimeout(timer);
        timer = null;
        next({
            rows: recent.rows,
            balances: summary.value.balances,
            count: summary.value.count,
            meta: { fromCache: summary.cached || recent.cached },
        });
    }
    const target = doc(db, 'users', uid, 'ledgerViews', 'current');
    const latest = query(collection(db, 'transactions'), where('userId', '==', uid),
        orderBy('date', 'asc'), limitToLast(5));
    const options = { includeMetadataChanges: true };
    stopRecent = onSnapshot(latest, options, snap => {
        if (!active || fallback) return;
        recent = {
            rows: snap.docs.map(d => ({ ...d.data(), id: d.id })).reverse(),
            cached: Boolean(snap.metadata.fromCache || snap.metadata.hasPendingWrites),
        };
        emit();
    }, useFull);
    if (!fallback) stopView = onSnapshot(target, options, snap => {
        if (!active || fallback) return;
        const value = snap.data();
        if (value?.version === 1 && Array.isArray(value.balances)) {
            preparing = false;
            summary = { value, cached: Boolean(snap.metadata.fromCache || snap.metadata.hasPendingWrites) };
            emit();
            return;
        }
        summary = null;
        if (value?.version === -1 || value?.version === 1) return useFull();
        armTimeout();
        if (preparing || snap.metadata.fromCache) return;
        preparing = true;
        Promise.resolve().then(() => active && !fallback ? prepare(uid) : null).then(result => {
            if (!summary && result?.data?.version !== 1) useFull();
        }).catch(useFull);
    }, useFull);
    // Offline devices with no initialized summary can still open prior local data.
    if (!summary || !recent) armTimeout();
    return () => { active = false; release(); stopAll?.(); };
}
