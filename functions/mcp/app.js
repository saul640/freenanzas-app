import express from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createOAuth, OAuthError, SCOPES, hash } from './oauth.js';
import { DomainError } from './accounting-domain.js';
import { createFinanceServer } from './tools.js';

export function createMcpApp({ store, verifyIdentity, checkUser, repository, ledger, privateEvidence, origin, audit, now }) {
  const base = new URL(origin);
  if (base.origin !== origin || (base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname))) throw new Error('MCP_PUBLIC_ORIGIN must be a canonical HTTPS origin');
  const oauth = createOAuth({ store, verifyIdentity, checkUser, origin, now });
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const incoming = req.get('Origin');
    // Native clients generally send no Origin. Browser clients use their backend OAuth bridge.
    if (incoming && incoming !== origin) return res.status(403).json({ error: 'origin_not_allowed' });
    if (incoming) res.set({ 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Mcp-Method, Mcp-Name',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version' });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(async (req, res, next) => {
    const key = hash(req.ip || req.socket.remoteAddress || 'unknown');
    try {
      if (!await store.rateLimit(key, 120)) return res.set('Retry-After','60').status(429).json({ error: 'rate_limit_exceeded' });
      if (req.aborted || res.destroyed) return;
      next();
    } catch { res.set('Retry-After','5').status(503).json({ error: 'temporarily_unavailable' }); }
  });
  const bearer = req => req.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  const metadata = { resource: oauth.resource, authorization_servers: [origin], scopes_supported: SCOPES,
    bearer_methods_supported: ['header'], resource_name: 'Freenanzas' };
  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req, res) => res.json(metadata));
  app.get('/.well-known/oauth-authorization-server', (_req, res) => res.json({ issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`, registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'], scopes_supported: SCOPES }));
  app.post('/oauth/register', async (req, res) => {
    // Public registration receives a stricter shared durable rate budget.
    if (!await store.rateLimit(`register_${hash(req.ip || req.socket.remoteAddress || 'unknown')}`, 10)) return res.status(429).json({ error: 'rate_limit_exceeded' });
    res.status(201).json(await oauth.register(req.body));
  });
  app.get('/oauth/authorize', async (req, res) => {
    const raw = req.originalUrl.split('?')[1] || '';
    await oauth.request(raw); // Never redirect invalid client/redirect parameters.
    res.redirect(302, `${origin}/mcp/connect?${raw}`);
  });
  app.get('/oauth/request', async (req, res) => {
    const { challenge: _challenge, state: _state, ...safe } = await oauth.request(req.originalUrl.split('?')[1] || '');
    res.json(safe);
  });
  app.post('/oauth/approve', async (req, res) => {
    if (req.get('Origin') !== origin) throw new OAuthError('origin_required', 403);
    if (typeof req.body?.approved !== 'boolean') throw new OAuthError('invalid_request');
    res.json(await oauth.approve(req.body.request, bearer(req), req.body.approved));
  });
  app.post('/oauth/token', async (req, res, next) => {
    try { res.json(await oauth.exchange(req.body)); }
    catch(error) {
      if(error instanceof OAuthError)return next(error);
      res.set('Retry-After','5').status(503).json({error:'temporarily_unavailable'});
    }
  });
  app.post('/oauth/revoke', async (req, res) => { await oauth.revoke(req.body); res.json({ revoked: true }); });
  app.get('/oauth/connections', async (req, res) => res.json(await oauth.connections(bearer(req), req.query.cursor)));
  app.delete('/oauth/connections/:id', async (req, res) => { await oauth.revokeConnection(req.params.id, bearer(req)); res.json({ revoked: true }); });
  app.post('/oauth/connections/:id/scopes', async (req,res) => {
    if (req.get('Origin') !== origin) throw new OAuthError('origin_required',403);
    res.json(await oauth.addScopes(req.params.id,bearer(req),req.body?.scopes));
  });
  app.post('/oauth/evidence/private-copy', async (req,res) => {
    if (req.get('Origin') !== origin) throw new OAuthError('origin_required',403);
    const user = await oauth.assertIdentity(bearer(req));
    if (!privateEvidence) throw new OAuthError('evidence_unavailable',503);
    if (!await store.rateLimit(`evidence_${hash(user.uid)}`,5)) return res.status(429).set('Retry-After','60').json({error:'rate_limit_exceeded'});
    res.json(await privateEvidence.register(user.uid,req.body));
  });
  app.get('/oauth/imports/:id', async (req,res) => {
    const user = await oauth.assertIdentity(bearer(req));
    if (!ledger) throw new OAuthError('accounting_unavailable',503);
    res.json(await ledger.batch(user.uid,req.params.id));
  });
  app.post('/oauth/imports/:id/approve', async (req,res) => {
    if (req.get('Origin') !== origin) throw new OAuthError('origin_required',403);
    const user = await oauth.assertIdentity(bearer(req));
    if (!ledger) throw new OAuthError('accounting_unavailable',503);
    res.json(await ledger.approve(user.uid,{...req.body,batchId:req.params.id}));
  });
  app.all('/mcp', async (req, res) => {
    let identity;
    try { identity = await oauth.authenticate(bearer(req)); }
    catch (error) {
      if (!(error instanceof OAuthError) || error.status !== 401) return res.set('Retry-After','5').status(503).json({ error: 'temporarily_unavailable' });
      res.set('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
      return res.status(401).json({ error: 'invalid_token' });
    }
    if (req.aborted || res.destroyed) return;
    try {
      if (!await store.rateLimit(`user_${hash(identity.uid)}`, 60)) return res.set('Retry-After','60').status(429).json({ error: 'rate_limit_exceeded' });
    } catch {
      return res.set('Retry-After','5').status(503).json({ error:'temporarily_unavailable' });
    }
    if (req.aborted || res.destroyed) return;
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').end();
    // Protocol-only diagnostics: never record payloads, raw headers, URL queries or tokens.
    const methods=new Set(['initialize','server/discover','ping','tools/list','tools/call','notifications/initialized','notifications/cancelled','resources/list','resources/templates/list','prompts/list']);
    const method=methods.has(req.body?.method)?req.body.method:'other';
    let reason='unknown';
    res.on('finish',()=>{
      if(res.statusCode>=400)void Promise.resolve(audit?.({tool:'mcp_transport',outcome:`http_${res.statusCode}`,
        grantId:identity.grantId,method,reason,protocol:/^\d{4}-\d{2}-\d{2}$/.test(req.get('MCP-Protocol-Version')||'')?req.get('MCP-Protocol-Version'):'missing_or_invalid'})).catch(()=>{});
    });
    const handler=createMcpHandler(()=>createFinanceServer({identity,repository,ledger,origin,audit}),{
      // One official factory defines all tools and ownership checks for both revisions.
      legacy:'stateless',responseMode:'json',maxRequestBodySize:32768,
      onerror:error=>{
        const message=String(error?.message||'');
        reason=message.includes('Unsupported protocol version')?'unsupported_protocol':
          message.includes('Invalid JSON-RPC')?'invalid_rpc':message.includes('Parse error')?'parse_error':'transport_error';
      },
    });
    res.on('close',()=>{void handler.close();});
    await toNodeHandler(handler,{maxRequestBodySize:32768})(req,res,req.body);
  });
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    if (error instanceof DomainError) return res.status(error.code==='NOT_FOUND'?404:409).json({error:error.code,message:error.message});
    if (error instanceof OAuthError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'request_too_large' });
    if (error instanceof SyntaxError) return res.status(400).json({ error: 'invalid_request' });
    res.status(500).json({ error: 'server_error' });
  });
  return app;
}
