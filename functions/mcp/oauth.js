import { createHash, createHmac, randomBytes } from 'node:crypto';

export const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export class OAuthError extends Error {
  constructor(code, status = 400) { super(code); this.status = status; }
}
const requireValue = (ok, code = 'invalid_request', status = 400) => {
  if (!ok) throw new OAuthError(code, status);
};
export const SCOPES = ['finance:read','finance:write','transactions:read','transactions:write','accounts:read','commitments:read','imports:write'];
const supportedScope = scope => {
  const parts = (scope || 'finance:read').split(' ');
  requireValue(parts.length > 0 && parts.every(s => SCOPES.includes(s)), 'invalid_scope');
  return [...new Set(parts)].join(' ');
};
export function validRedirect(value) {
  try {
    const u = new URL(value);
    return !u.username && !u.password && !u.hash && value.length <= 2048 &&
      (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)));
  } catch { return false; }
}

// Store implements get, put and atomic update. Only hashes of bearer secrets persist.
export function createOAuth({ store, verifyIdentity, checkUser, origin, now = Date.now }) {
  const resource = `${origin}/mcp`;
  const loadClient = async id => {
    requireValue(typeof id === 'string' && /^[A-Za-z0-9_-]{43}$/.test(id), 'invalid_client');
    const client = await store.get('clients', id);
    requireValue(client && client.expiresAt > now(), 'invalid_client');
    return client;
  };
  const request = async raw => {
    requireValue(typeof raw === 'string' && raw.length <= 8192);
    const p = new URLSearchParams(raw);
    for (const key of new Set(p.keys())) requireValue(p.getAll(key).length === 1);
    const client = await loadClient(p.get('client_id'));
    requireValue(p.get('response_type') === 'code', 'unsupported_response_type');
    requireValue(client.redirect_uris.includes(p.get('redirect_uri')));
    requireValue(p.get('code_challenge_method') === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') || ''));
    requireValue(p.get('resource') === resource, 'invalid_target');
    requireValue((p.get('state') || '').length <= 2048);
    const scope = supportedScope(p.get('scope'));
    return { client_name: client.client_name, client_id: p.get('client_id'), scope,
      redirect_uri: p.get('redirect_uri'), isVerified: false,
      challenge: p.get('code_challenge'), state: p.get('state') };
  };
  const assertIdentity = async token => {
    requireValue(typeof token === 'string' && token.length < 10000, 'invalid_token', 401);
    try { return await verifyIdentity(token); } catch (error) {
      const invalid = new Set(['auth/argument-error', 'auth/invalid-id-token', 'auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/user-not-found']);
      if (error instanceof OAuthError && error.status === 401 || invalid.has(error?.code)) throw new OAuthError('invalid_token', 401);
      throw new OAuthError('temporarily_unavailable', 503);
    }
  };
  const grantValid = async grant => {
    requireValue(grant && !grant.revoked && grant.expiresAt > now(), 'invalid_token', 401);
    try { await checkUser(grant.uid, grant.authTime); } catch (error) {
      if (error instanceof OAuthError && error.status === 401 || error?.code === 'auth/user-not-found') throw new OAuthError('invalid_token', 401);
      throw new OAuthError('temporarily_unavailable', 503);
    }
    return grant;
  };
  const tokens = async (grantId, grant, scopeCeiling) => {
    const access = secret(); const refresh = secret();
    await store.put('access', hash(access), { grantId, expiresAt: now() + 3600000, ...(scopeCeiling?{scopeCeiling}:{}) });
    await store.put('refresh', hash(refresh), { grantId, expiresAt: grant.expiresAt, ...(scopeCeiling?{scopeCeiling}:{}) });
    return { access_token: access, token_type: 'Bearer', expires_in: 3600,
      refresh_token: refresh, scope: scopeCeiling || grant.scope };
  };
  return {
    resource, request, assertIdentity,
    async register(body) {
      requireValue(body && typeof body.client_name === 'string' && body.client_name.trim().length > 0 && body.client_name.length <= 100);
      requireValue(Array.isArray(body.redirect_uris) && body.redirect_uris.length > 0 && body.redirect_uris.length <= 5 && body.redirect_uris.every(validRedirect), 'invalid_redirect_uri');
      requireValue(!body.token_endpoint_auth_method || body.token_endpoint_auth_method === 'none');
      requireValue(!body.grant_types || (Array.isArray(body.grant_types) && body.grant_types.every(g => ['authorization_code', 'refresh_token'].includes(g))));
      requireValue(!body.response_types || (Array.isArray(body.response_types) && body.response_types.every(t => t === 'code')));
      const client_id = secret();
      const client = { client_name: body.client_name.trim(), redirect_uris: body.redirect_uris,
        token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], expiresAt: now() + 365 * 86400000 };
      await store.put('clients', client_id, client);
      return { client_id, ...client };
    },
    async approve(raw, identityToken, approved) {
      const r = await request(raw);
      const identity = await assertIdentity(identityToken);
      const target = new URL(r.redirect_uri);
      if (r.state !== null) target.searchParams.set('state', r.state);
      if (approved !== true) { target.searchParams.set('error', 'access_denied'); return { redirect_url: target.href }; }
      const code = secret();
      await store.put('codes', hash(code), { uid: identity.uid, authTime: identity.auth_time,
        clientId: r.client_id, redirectUri: r.redirect_uri, challenge: r.challenge,
        scope: r.scope, expiresAt: now() + 300000, used: false });
      target.searchParams.set('code', code);
      return { redirect_url: target.href };
    },
    async exchange(body) {
      await loadClient(body.client_id);
      requireValue(body.resource === resource, 'invalid_target');
      if (body.grant_type === 'authorization_code') {
        requireValue(typeof body.code === 'string' && body.code.length <= 128 && /^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier || ''), 'invalid_grant');
        const challenge = createHash('sha256').update(body.code_verifier).digest('base64url');
        const code = await store.update('codes', hash(body.code), value => {
          requireValue(value && !value.used && value.expiresAt > now() && value.clientId === body.client_id && value.redirectUri === body.redirect_uri && value.challenge === challenge, 'invalid_grant');
          return { ...value, used: true };
        });
        await checkUser(code.uid, code.authTime);
        const grantId = secret();
        const grant = { uid: code.uid, authTime: code.authTime, clientId: code.clientId,
          clientName: (await loadClient(code.clientId)).client_name, scope: code.scope,
          resource, createdAt: now(), expiresAt: now() + 30 * 86400000, revoked: false };
        await store.put('grants', grantId, grant);
        return tokens(grantId, grant);
      }
      requireValue(body.grant_type === 'refresh_token', 'unsupported_grant_type');
      requireValue(typeof body.refresh_token === 'string' && body.refresh_token.length <= 128, 'invalid_grant');
      const key = hash(body.refresh_token);
      const existing = await store.get('refresh', key);
      requireValue(existing && existing.expiresAt > now(), 'invalid_grant');
      const grant = await grantValid(await store.get('grants', existing.grantId));
      requireValue(grant.clientId === body.client_id, 'invalid_grant');
      // Check scope before consuming a valid refresh credential.
      const requestedScope = body.scope ?? existing.scopeCeiling ?? grant.scope;
      requireValue(typeof requestedScope==='string' && requestedScope.length>0,'invalid_scope');
      const allowedScope = new Set((existing.scopeCeiling || grant.scope).split(' '));
      requireValue(requestedScope.split(' ').every(s => s && allowedScope.has(s) && grant.scope.split(' ').includes(s)), 'invalid_scope');
      const scopeCeiling = requestedScope===grant.scope && !existing.scopeCeiling ? undefined : [...new Set(requestedScope.split(' '))].join(' ');
      // One durable transaction publishes the successor pair and consumes its predecessor.
      // A lost response / concurrent identical request can recover the SAME pair for 10s,
      // only while that immediate successor is unused. No plaintext bearer is persisted.
      const rotation = await store.atomic(async tx => {
        const value = await tx.get('refresh', key);
        const currentGrant = await tx.get('grants', existing.grantId);
        requireValue(value && value.expiresAt > now(), 'invalid_grant');
        requireValue(currentGrant && !currentGrant.revoked && currentGrant.expiresAt > now(), 'invalid_grant');
        const effectiveScope = scopeCeiling || grant.scope;
        requireValue(effectiveScope.split(' ').every(s => currentGrant.scope.split(' ').includes(s)), 'invalid_scope');
        const successor = value.nextRefreshHash ? await tx.get('refresh', value.nextRefreshHash) : null;
        const retry = value.used && value.rotationNonce && now() - value.rotatedAt <= 10000 &&
          now() >= value.rotatedAt && value.rotationScope === effectiveScope && successor && !successor.used;
        if (value.used && !retry) {
          tx.put('grants', existing.grantId, { ...currentGrant, revoked:true, revocationReason:'refresh_reuse' });
          return { replay:true };
        }
        const nonce = retry ? value.rotationNonce : secret();
        const issuedAt = retry ? value.rotatedAt : now();
        const derive = label => createHmac('sha256', body.refresh_token).update(`freenanzas/refresh/v1/${label}/${nonce}`).digest('base64url');
        const access = derive('access'), refresh = derive('refresh');
        if (!retry) {
          tx.put('refresh', key, { ...value, used:true, rotatedAt:issuedAt, rotationNonce:nonce,
            rotationScope:effectiveScope, nextRefreshHash:hash(refresh), nextAccessHash:hash(access) });
          tx.put('access', hash(access), { grantId:existing.grantId, expiresAt:issuedAt+3600000, ...(scopeCeiling?{scopeCeiling}:{}) });
          tx.put('refresh', hash(refresh), { grantId:existing.grantId, expiresAt:currentGrant.expiresAt, ...(scopeCeiling?{scopeCeiling}:{}) });
        }
        return { response:{ access_token:access, token_type:'Bearer', expires_in:Math.max(0,Math.floor((issuedAt+3600000-now())/1000)),
          refresh_token:refresh, scope:effectiveScope }, recovered:!!retry };
      });
      requireValue(!rotation.replay, 'invalid_grant');
      return rotation.response;
    },
    async authenticate(token) {
      requireValue(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 'invalid_token', 401);
      const access = await store.get('access', hash(token));
      requireValue(access && access.expiresAt > now(), 'invalid_token', 401);
      const grant = await grantValid(await store.get('grants', access.grantId));
      requireValue(grant.resource === resource, 'invalid_token', 401);
      return { ...grant, scope: access.scopeCeiling ? access.scopeCeiling.split(' ').filter(s=>grant.scope.split(' ').includes(s)).join(' ') : grant.scope, grantId: access.grantId };
    },
    async connections(identityToken, cursor) {
      const user = await assertIdentity(identityToken);
      if (cursor) requireValue(/^[A-Za-z0-9_-]{43}$/.test(cursor));
      return store.connections(user.uid, cursor);
    },
    async addScopes(id, identityToken, scopes) {
      const user = await assertIdentity(identityToken);
      requireValue(/^[A-Za-z0-9_-]{43}$/.test(id));
      const allowed = ['transactions:read','transactions:write','accounts:read','commitments:read','imports:write'];
      requireValue(Array.isArray(scopes) && scopes.length > 0 && scopes.every(s => allowed.includes(s)), 'invalid_scope');
      const grant = await store.update('grants', id, g => {
        requireValue(g && g.uid === user.uid && !g.revoked && g.expiresAt > now(), 'not_found', 404);
        return { ...g, scope: [...new Set([...g.scope.split(' '), ...scopes])].join(' '), scopeApprovedAt: now() };
      });
      const persisted = await store.get('grants',id);
      requireValue(persisted && persisted.uid===user.uid && persisted.scope===grant.scope && persisted.expiresAt===grant.expiresAt,'scope_verification_failed',503);
      return { scope: persisted.scope, expiresAt: persisted.expiresAt, readBackVerified:true };
    },
    async revokeConnection(id, identityToken) {
      const user = await assertIdentity(identityToken);
      requireValue(/^[A-Za-z0-9_-]{43}$/.test(id));
      await store.update('grants', id, g => {
        requireValue(g && g.uid === user.uid, 'not_found', 404);
        return { ...g, revoked: true };
      });
    },
    async revoke(body) {
      await loadClient(body.client_id);
      requireValue(typeof body.token === 'string' && body.token.length <= 128);
      const key = hash(body.token);
      const record = await store.get('refresh', key) || await store.get('access', key);
      if (!record) return;
      const grant = await store.get('grants', record.grantId);
      if (grant?.clientId === body.client_id) await store.update('grants', record.grantId, g => ({ ...g, revoked: true }));
    },
  };
}
