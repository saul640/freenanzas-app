import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { summarizeTransactions } from '../utils/accounting';

// Keep one live query per account while switching between the dashboard, plan
// and complete exports. Never persist a second copy or reuse it after logout.
const active = new Map();
const sortTime = tx => tx.date ? Date.parse(tx.date + 'T12:00:00') || 0 : tx.createdAt?.getTime?.() || tx.timestamp?.toMillis?.() || 0;
const order = (a, b) => sortTime(b) - sortTime(a) || String(a.id).localeCompare(String(b.id));
function drop(uid, feed) {
    if (active.get(uid) !== feed) return;
    active.delete(uid);
    clearTimeout(feed.timer);
    feed.stop?.();
    feed.listeners.clear();
    feed.rows.clear();
    feed.last = null;
}
export function clearLedgerFeeds() {
    for (const [uid, feed] of active) drop(uid, feed);
}

function update(feed, snap) {
    const changes = snap.docChanges?.();
    if (!feed.last || !changes || changes.length) {
        const add = doc => {
            const data = doc.data();
            feed.rows.set(doc.id, { ...data, id: doc.id, createdAt: data.timestamp?.toDate?.() ?? data.createdAt ?? null });
        };
        if (!feed.last || !changes) {
            feed.rows.clear();
            snap.docs.forEach(add);
        } else {
            for (const { type, doc } of changes) {
                if (type === 'removed') feed.rows.delete(doc.id);
                else add(doc);
            }
        }
        const rows = Array.from(feed.rows.values()).sort(order);
        feed.last = { rows, balances: summarizeTransactions(rows) };
    }
    feed.last.cursor = snap.docs.at(-1) || null;
    feed.last.meta = { fromCache: snap.metadata?.fromCache ?? false, hasPendingWrites: snap.metadata?.hasPendingWrites ?? false };
    for (const listener of feed.listeners) listener.next(feed.last);
}

export function watchLedger(uid, next, onError) {
    const listener = { next, onError };
    let feed = active.get(uid);
    if (!feed) {
        feed = { rows: new Map(), listeners: new Set([listener]) };
        active.set(uid, feed);
        const q = query(collection(db, 'transactions'), where('userId', '==', uid));
        feed.stop = onSnapshot(q, { includeMetadataChanges: true }, snap => {
            if (active.get(uid) === feed) update(feed, snap);
        }, error => {
            const listeners = Array.from(feed.listeners);
            drop(uid, feed);
            for (const target of listeners) target.onError?.(error);
        });
    } else {
        clearTimeout(feed.timer);
        feed.listeners.add(listener);
        if (feed.last) next(feed.last);
    }
    return () => {
        if (!feed.listeners.delete(listener) || feed.listeners.size) return;
        feed.timer = setTimeout(() => drop(uid, feed), 30000);
    };
}
