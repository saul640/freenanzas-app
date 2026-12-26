import { createHash } from 'node:crypto';
import { DomainError, SafeText, fingerprint } from './accounting-domain.js';

const check = (ok, code) => { if (!ok) throw new DomainError(code, 'La copia privada no pudo verificarse.'); };
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const method = 'authenticated_owner_copy_v1';
// This verifies custody of a private reproduction, NOT Gmail/Drive ownership,
// issuer authenticity, factual accuracy, or settlement. No external document is fetched.
export function privateEvidenceRepository(db, { now = Date.now } = {}) {
  return {
    async register(uid, input) {
      check(typeof uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(uid), 'INVALID_OWNER');
      check(input && Object.keys(input).every(k => ['text', 'accepted'].includes(k)) && input.accepted === true, 'EXPLICIT_ACCEPTANCE_REQUIRED');
      check(typeof input.text === 'string' && input.text.trim().length >= 20 && Buffer.byteLength(input.text, 'utf8') <= 8000 && SafeText(8000).safeParse(input.text).success && !/<\/?[A-Za-z][^>]*>/.test(input.text), 'INVALID_PRIVATE_COPY');
      const text = input.text.trim(), sha256 = digest(text);
      const reference = `users/${uid}/evidenceCopies/${sha256}`;
      const evidence = { provider: 'storage', reference, kind: 'approval_notice', assertedStatus: 'authorized', sha256 };
      const blobRef = db.collection('users').doc(uid).collection('evidenceCopies').doc(sha256);
      const sourceRef = db.collection('users').doc(uid).collection('evidenceSources').doc(fingerprint(['storage', reference]));
      await db.runTransaction(async t => {
        check(!(await t.get(db.collection('accountClosures').doc(uid))).exists, 'ACCOUNT_CLOSING');
        const blob = await t.get(blobRef), source = await t.get(sourceRef);
        if (blob.exists || source.exists) {
          check(blob.exists && source.exists && blob.data().userId === uid && blob.data().text === text && source.data().verificationMethod === method && source.data().sha256 === sha256 && source.data().verified === true, 'PRIVATE_COPY_CONFLICT');
          return;
        }
        t.create(blobRef, { userId: uid, text, sha256, contentType: 'text/plain', provenance: 'owner_reproduction', createdAt: now() });
        t.create(sourceRef, { userId: uid, provider: 'storage', reference, access: 'private', verified: true, verificationMethod: method, sha256, acceptedAt: now(), allowedKind: 'approval_notice', allowedStatus: 'authorized' });
      });
      return { evidence, provenance: 'owner_reproduction', verifies: 'private_custody_only', createsFinancialTransaction: false };
    },
  };
}
export async function verifyPrivateCopy(t, db, uid, evidence, source) {
  if (source.verificationMethod !== method) return;
  check(evidence.provider === 'storage' && evidence.reference === `users/${uid}/evidenceCopies/${source.sha256}` && evidence.sha256 === source.sha256 && evidence.kind === 'approval_notice' && evidence.assertedStatus === 'authorized', 'PRIVATE_COPY_MISMATCH');
  const blob = await t.get(db.collection('users').doc(uid).collection('evidenceCopies').doc(source.sha256));
  check(blob.exists && blob.data().userId === uid && typeof blob.data().text === 'string' && digest(blob.data().text) === source.sha256, 'PRIVATE_COPY_MISMATCH');
}
