import { privateEvidenceRepository } from './private-evidence.js';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { createMcpApp } from './app.js';
import { OAuthError } from './oauth.js';
import { firestoreStore } from './store.js';
import { financeRepository } from './repository.js';
import { accountingRepository } from './accounting-repository.js';

let handler;
export const mcpGateway = onRequest({ region: 'us-central1', maxInstances: 10, timeoutSeconds: 60, memory: '256MiB', invoker: 'public' }, (req, res) => {
  const origin = process.env.MCP_PUBLIC_ORIGIN;
  // Explicit configuration prevents deriving OAuth issuer/audience from Host or forwarded headers.
  if (!origin) return res.status(503).json({ error: 'mcp_not_configured' });
  if (!handler) {
    const db = getFirestore();
    handler = createMcpApp({ origin, store: firestoreStore(db), repository: financeRepository(db), privateEvidence: process.env.MCP_PRIVATE_EVIDENCE_ENABLED==='true' ? privateEvidenceRepository(db) : undefined, ledger: accountingRepository(db,{enabled:process.env.MCP_ACCOUNTING_ENABLED==='true'}),
      verifyIdentity: token => getAuth().verifyIdToken(token, true),
      checkUser: async (uid, authTime) => {
        if ((await db.collection('accountClosures').doc(uid).get()).exists) throw new OAuthError('invalid_token', 401);
        const user = await getAuth().getUser(uid);
        if (!Number.isFinite(authTime) || user.disabled || Math.floor(Date.parse(user.tokensValidAfterTime) / 1000) > authTime) throw new OAuthError('invalid_token', 401);
      },
      audit: async event => {
        // No financial payload, tokens, IP addresses, or names enter application audit records.
        await db.collection('mcp_audit').add({ ...event, at: Date.now() });
      },
    });
  }
  return handler(req, res);
});
