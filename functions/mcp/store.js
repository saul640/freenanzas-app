import { FieldPath, Timestamp } from 'firebase-admin/firestore';
export function firestoreStore(db) {
  const ref = (kind, id) => db.collection(`mcp_${kind}`).doc(id);
  const ttl = value => ({ ...value, deleteAfter: Timestamp.fromMillis(value.expiresAt || Date.now() + 86400000) });
  return {
    async atomic(fn) {
      return db.runTransaction(async tx => fn({
        async get(kind, id) { return (await tx.get(ref(kind, id))).data(); },
        put(kind, id, value) { tx.set(ref(kind, id), ttl(value)); },
      }));
    },
    async get(kind, id) { return (await ref(kind, id).get()).data(); },
    async put(kind, id, value) { await ref(kind, id).set(ttl(value)); },
    async update(kind, id, fn) {
      return db.runTransaction(async tx => {
        const doc = ref(kind, id); const next = fn((await tx.get(doc)).data());
        tx.set(doc, ttl(next)); return next;
      });
    },
    async connections(uid, cursor) {
      let query = db.collection('mcp_grants').where('uid', '==', uid).where('revoked', '==', false)
        .where('expiresAt', '>', Date.now()).orderBy('expiresAt').orderBy(FieldPath.documentId());
      if (cursor) {
        const doc = await ref('grants', cursor).get();
        if (!doc.exists || doc.data().uid !== uid) throw new Error('Invalid cursor');
        query = query.startAfter(doc);
      }
      const snap = await query.limit(51).get();
      const docs = snap.docs.slice(0, 50);
      return { connections: docs.map(d => ({ id: d.id, clientName: d.data().clientName, scope: d.data().scope, createdAt: d.data().createdAt })),
        nextCursor: snap.size > 50 ? docs.at(-1).id : null };
    },
    async rateLimit(key, maximum) {
      const now = Date.now(); const window = Math.floor(now / 60000);
      return db.runTransaction(async tx => {
        const doc = ref('limits', key); const old = (await tx.get(doc)).data();
        const count = old?.window === window ? old.count + 1 : 1;
        if (count > maximum) return false;
        tx.set(doc, ttl({ count, window, expiresAt: now + 120000 })); return true;
      });
    },
  };
}
