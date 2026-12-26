import { addAtomic } from './oauth-test-store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createOAuth, OAuthError, hash, validRedirect } from './oauth.js';
import { createMcpApp } from './app.js';

const verifier = 'v'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');
function fixture(origin = 'https://finance.example') {
  let now = 1800000000000; let disabled = false;
  const data = new Map();
  const store = {
    async get(kind, id) { return structuredClone(data.get(`${kind}:${id}`)); },
    async put(kind, id, value) { data.set(`${kind}:${id}`, structuredClone(value)); },
    async update(kind, id, fn) { const next = fn(structuredClone(data.get(`${kind}:${id}`))); data.set(`${kind}:${id}`, structuredClone(next)); return next; },
    async rateLimit() { return true; },
    async connections(uid) { return [...data].filter(([k,v]) => k.startsWith('grants:') && v.uid === uid && !v.revoked).map(([k,v]) => ({ id:k.slice(7), scope:v.scope })); },
  };
  addAtomic(store,data);
  const verifyIdentity = async token => {
    if (!['alice', 'bob'].includes(token)) throw new OAuthError('invalid_token',401);
    return { uid: token, auth_time: 1700000000 };
  };
  const checkUser = async () => { if (disabled) throw new OAuthError('invalid_token',401); };
  const options = { store, origin, verifyIdentity, checkUser, now: () => now };
  return { ...options, oauth: createOAuth(options), data, advance: ms => { now += ms; }, disable: () => { disabled = true; } };
}
async function authorize(f, scope = 'finance:read', who = 'alice') {
  const client = await f.oauth.register({ client_name: 'Test client', redirect_uris: ['http://127.0.0.1:4321/callback'] });
  const p = new URLSearchParams({ response_type: 'code', client_id: client.client_id,
    redirect_uri: client.redirect_uris[0], resource: `${f.origin}/mcp`, scope,
    code_challenge: challenge, code_challenge_method: 'S256', state: 'original-state' });
  const approved = await f.oauth.approve(p.toString(), who, true);
  const redirect = new URL(approved.redirect_url);
  assert.equal(redirect.searchParams.get('state'), 'original-state');
  const body = { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: client.redirect_uris[0], resource: `${f.origin}/mcp`, code: redirect.searchParams.get('code'), code_verifier: verifier };
  return { client, p, body, tokens: await f.oauth.exchange(body) };
}
test('OAuth binds identity, client, resource and scope; persisted bearer secrets are hashed', async () => {
  const f = fixture(); const a = await authorize(f);
  const identity = await f.oauth.authenticate(a.tokens.access_token);
  assert.equal(identity.uid, 'alice'); assert.equal(identity.scope, 'finance:read');
  const persisted = JSON.stringify([...f.data]);
  assert.ok(!persisted.includes(a.tokens.access_token)); assert.ok(!persisted.includes(a.tokens.refresh_token)); assert.ok(!persisted.includes(a.body.code));
});
test('authorization code replay and wrong PKCE fail', async () => {
  const f = fixture(); const a = await authorize(f);
  await assert.rejects(f.oauth.exchange(a.body), /invalid_grant/);
  const second = await f.oauth.approve(a.p.toString(), 'alice', true);
  const b = { ...a.body, code: new URL(second.redirect_url).searchParams.get('code'), code_verifier: 'x'.repeat(64) };
  await assert.rejects(f.oauth.exchange(b), /invalid_grant/);
  await assert.rejects(f.oauth.exchange({ ...b, code_verifier: verifier, resource: 'https://evil.example/mcp' }), /invalid_target/);
});
test('redirect, audience, duplicate parameters, scope escalation and anonymous approval rejected', async () => {
  const f = fixture(); const a = await authorize(f);
  const mutate = async (key, value, pattern) => { const p = new URLSearchParams(a.p); p.set(key, value); await assert.rejects(f.oauth.request(p.toString()), pattern); };
  await mutate('redirect_uri','https://evil.example/', /invalid_request/);
  await mutate('resource','https://evil.example/mcp', /invalid_target/);
  await mutate('scope','admin', /invalid_scope/);
  await mutate('code_challenge_method','plain', /invalid_request/);
  await assert.rejects(f.oauth.request(`${a.p}&client_id=other`), /invalid_request/);
  await assert.rejects(f.oauth.approve(a.p.toString(),'invalid',true), /invalid_token/);
  await assert.rejects(f.oauth.exchange({ grant_type:'refresh_token', client_id:a.client.client_id, refresh_token:a.tokens.refresh_token, resource:f.oauth.resource, scope:'finance:read finance:write' }), /invalid_scope/);
});
test('token expiry, user disablement, connection ownership and revocation enforced', async () => {
  const f = fixture(); const a = await authorize(f); const i = await f.oauth.authenticate(a.tokens.access_token);
  await assert.rejects(f.oauth.revokeConnection(i.grantId,'bob'), /not_found/);
  assert.equal((await f.oauth.authenticate(a.tokens.access_token)).uid,'alice');
  await f.oauth.revokeConnection(i.grantId,'alice');
  await assert.rejects(f.oauth.authenticate(a.tokens.access_token), /invalid_token/);
  const b = await authorize(f); f.advance(3600001);
  await assert.rejects(f.oauth.authenticate(b.tokens.access_token), /invalid_token/);
  const c = await authorize(f); f.disable(); await assert.rejects(f.oauth.authenticate(c.tokens.access_token), /invalid_token/);
});
test('refresh rotation, replay revokes grant, foreign client cannot revoke', async () => {
  const f = fixture(); const a = await authorize(f); const b = await authorize(f);
  await f.oauth.revoke({client_id:b.client.client_id, token:a.tokens.access_token});
  await f.oauth.authenticate(a.tokens.access_token);
  const body = { grant_type:'refresh_token', client_id:a.client.client_id, refresh_token:a.tokens.refresh_token, resource:f.oauth.resource };
  const renewed = await f.oauth.exchange(body); await f.oauth.authenticate(renewed.access_token);
  assert.deepEqual(await f.oauth.exchange(body),renewed);
  f.advance(10001);
  await assert.rejects(f.oauth.exchange(body), /invalid_grant/);
  await assert.rejects(f.oauth.authenticate(renewed.access_token), /invalid_token/);
});
test('unsafe redirect schemes and URL credentials rejected', () => {
  for(const value of ['javascript:alert(1)','https://user:pass@example.com/cb','http://example.com/cb','https://example.com/cb#fragment','https://']) assert.equal(validRedirect(value),false);
  assert.equal(validRedirect('https://client.example/callback'),true);
});
test('HTTP discovery, Origin and identity boundary; actual SDK client initialize/list/call and scope enforcement', async t => {
  const http = createServer(); await new Promise(resolve => http.listen(0,'127.0.0.1',resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const origin = `http://127.0.0.1:${http.address().port}`; const f = fixture(origin); const calls=[];
  const repository = { profile:async uid => ({ name:uid }), list:async (uid,kind,args) => { calls.push({uid,kind,args}); return {items:[{id:uid}],nextCursor:null}; }, createTransaction:async (uid,id,args) => { calls.push({uid,id,args}); return {id,created:true}; } };
  http.on('request',createMcpApp({ ...f, repository }));
  const noToken = await fetch(`${origin}/mcp`,{ method:'POST',headers:{'Content-Type':'application/json'},body:'{}' });
  assert.equal(noToken.status,401); assert.match(noToken.headers.get('www-authenticate'),/resource_metadata/);
  const metadata = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json(); assert.deepEqual(metadata.code_challenge_methods_supported,['S256']);
  assert.equal((await fetch(`${origin}/oauth/register`,{ method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:'{}' })).status,403);
  const a = await authorize(f);
  const approval = await fetch(`${origin}/oauth/approve`,{method:'POST',headers:{Authorization:'Bearer alice','Content-Type':'application/json'},body:JSON.stringify({request:a.p.toString(),approved:true})}); assert.equal(approval.status,403);
  const client = new Client({name:'integration-test',version:'1.0.0'});
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${a.tokens.access_token}`}}}));
  t.after(() => client.close());
  const listed = await client.listTools(); assert.equal(listed.tools.length,8);
  const read = await client.callTool({name:'list_transactions',arguments:{limit:10}}); assert.equal(read.isError,undefined); assert.equal(calls.at(-1).uid,'alice');
  const spoof = await client.callTool({name:'list_transactions',arguments:{limit:10,userId:'bob'}}); assert.equal(spoof.isError,true);
  const args = {requestId:'00000000-0000-4000-8000-000000000001',type:'expense',amount:20,category:'Comida',date:'2026-10-29'};
  const denied = await client.callTool({name:'create_transaction',arguments:args}); assert.equal(denied.isError,true); assert.equal(calls.length,1);
  const b = await authorize(f,'finance:read finance:write');
  const writer = new Client({name:'writer-test',version:'1.0.0'});
  await writer.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${b.tokens.access_token}`}}})); t.after(() => writer.close());
  const write = await writer.callTool({name:'create_transaction',arguments:args}); assert.equal(write.isError,undefined); assert.equal(calls.at(-1).uid,'alice');
  const invalid = await writer.callTool({name:'create_transaction',arguments:{...args,date:'2026-02-30'}}); assert.equal(invalid.isError,true);
  await f.oauth.revoke({client_id:b.client.client_id,token:b.tokens.access_token});
  assert.equal((await fetch(`${origin}/mcp`,{method:'POST',headers:{Authorization:`Bearer ${b.tokens.access_token}`,'Content-Type':'application/json'},body:'{}'})).status,401);
  assert.ok(f.data.has(`access:${hash(a.tokens.access_token)}`));
});

test('refresh accepts an explicitly requested subset without regaining broader grant scopes', async()=>{
 const f=fixture();const a=await authorize(f,'finance:read finance:write');
 const body={grant_type:'refresh_token',client_id:a.client.client_id,resource:f.oauth.resource,refresh_token:a.tokens.refresh_token,scope:'finance:read'};
 const token=await f.oauth.exchange(body);assert.equal(token.scope,'finance:read');assert.equal((await f.oauth.authenticate(token.access_token)).scope,'finance:read');
 await assert.rejects(f.oauth.exchange({...body,refresh_token:token.refresh_token,scope:'finance:read finance:write'}),/invalid_scope/);
});
test('secure owner grant upgrade preserves duration and refresh of the earlier scope stays valid',async()=>{
 const f=fixture();const a=await authorize(f,'finance:read finance:write');const before=await f.oauth.authenticate(a.tokens.access_token);
 await assert.rejects(f.oauth.addScopes(before.grantId,'bob',['transactions:read']),/not_found/);
 const upgraded=await f.oauth.addScopes(before.grantId,'alice',['transactions:read']);assert.equal(upgraded.expiresAt,before.expiresAt);assert.equal(upgraded.readBackVerified,true);
 assert.ok((await f.oauth.authenticate(a.tokens.access_token)).scope.includes('transactions:read'));
 const token=await f.oauth.exchange({grant_type:'refresh_token',client_id:a.client.client_id,resource:f.oauth.resource,refresh_token:a.tokens.refresh_token,scope:'finance:read finance:write'});
 assert.equal(token.scope,'finance:read finance:write');assert.ok(!(await f.oauth.authenticate(token.access_token)).scope.includes('transactions:read'));
});

test('temporary identity and storage failures fail closed without false reauthentication', async t => {
 const http=createServer(); await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
 t.after(()=>{http.closeAllConnections();http.close();});
 const origin=`http://127.0.0.1:${http.address().port}`;const f=fixture(origin);const a=await authorize(f);
 let mode='ok'; const store={...f.store,async get(kind,id){if(mode==='storage')throw Error('offline');return f.store.get(kind,id);}};
 const app=createMcpApp({...f,store,checkUser:async()=>{if(mode==='identity')throw Error('network outage');if(mode==='revoked')throw new OAuthError('invalid_token',401);},repository:{}});
 http.on('request',app);
 const call=()=>fetch(`${origin}/mcp`,{method:'POST',headers:{Authorization:`Bearer ${a.tokens.access_token}`,'Content-Type':'application/json'},body:'{}'});
 for(const failure of ['storage','identity']) {mode=failure;const r=await call();assert.equal(r.status,503);assert.equal((await r.json()).error,'temporarily_unavailable');assert.equal(r.headers.get('www-authenticate'),null);}
 mode='revoked';const r=await call();assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate'),/resource_metadata/);
});

test('v2 rejects legacy cash format without invoking repository', async t => {
 const http=createServer();await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));t.after(()=>{http.closeAllConnections();http.close();});
 const origin=`http://127.0.0.1:${http.address().port}`;const f=fixture(origin);let writes=0;
 http.on('request',createMcpApp({...f,repository:{},ledger:{create:async(_uid,operation)=>{writes++;return {requestId:operation.requestId};}},origin}));
 const a=await authorize(f,'transactions:write');const client=new Client({name:'v2-fixture',version:'1'});
 await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${a.tokens.access_token}`}}}));t.after(()=>client.close());
 const catalog=await client.listTools();
 const create=catalog.tools.find(t=>t.name==='create_transaction').inputSchema;
 assert.equal(create.properties.amount.type,'string');
 assert.equal(create.properties.type,undefined);assert.equal(create.properties.note,undefined);
 for(const key of ['requestId','operationType','currency','date','category','concept','paymentMethod','status'])assert.ok(create.required.includes(key),key);
 const preview=catalog.tools.find(t=>t.name==='preview_import').inputSchema;
 const operation=preview.properties.rows.items.properties.operation;
 assert.ok(operation.required.includes('requestId'));
 assert.equal(operation.properties.amount.type,'string');assert.equal(operation.additionalProperties,false);
 const result=await client.callTool({name:'create_transaction',arguments:{requestId:'00000000-0000-4000-8000-000000000001',type:'expense',amount:20,category:'Food',date:'2026-10-29'}});
 assert.equal(result.isError,true);assert.match(result.content[0].text,/validation|invalid/i);assert.equal(writes,0);
 const modern={requestId:'00000000-0000-4000-8000-000000000002',operationType:'expense',amount:'20.00',currency:'USD',category:'Food',merchant:'Test merchant',concept:'Test purchase',date:'2026-10-29',paymentMethod:'cash',status:'pending'};
 const accepted=await client.callTool({name:'create_transaction',arguments:modern});
 assert.equal(accepted.isError,undefined);assert.equal(writes,1);
 for(const changes of [{note:'legacy'},{amount:20},{currency:undefined}]){
   const rejected=await client.callTool({name:'create_transaction',arguments:{...modern,...changes}});
   assert.equal(rejected.isError,true);assert.equal(writes,1);
 }
 const invalidPreview=await client.callTool({name:'preview_import',arguments:{requestId:modern.requestId,sourceId:'test_source',rows:[{rowId:'one',confirmed:true,operation:{...modern,requestId:undefined}}]}});
 assert.equal(invalidPreview.isError,true);assert.match(invalidPreview.content[0].text,/requestId/);

});

test('missing scope is distinctly signalled without expanding permissions', async () => {
 const { needScopes } = await import('./accounting-tools.js');
 const result=needScopes({scope:'finance:read'},['transactions:write'],'https://finance.example');
 assert.equal(JSON.parse(result.content[0].text).error.code,'INSUFFICIENT_SCOPE');
 assert.match(result._meta['mcp/www_authenticate'][0],/error="insufficient_scope"/);
 assert.match(result._meta['mcp/www_authenticate'][0],/transactions:write/);
});
test('one official factory serves 2026 discovery/tools and earlier SDK clients; mismatched and unknown revisions fail closed',async t=>{
 const http=createServer();await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));t.after(()=>{http.closeAllConnections();http.close();});
 const origin=`http://127.0.0.1:${http.address().port}`,f=fixture(origin);const a=await authorize(f);
 http.on('request',createMcpApp({...f,repository:{profile:async uid=>({name:uid})}}));
 const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'protocol-test',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}};
 const post=(method,params={},version='2026-07-28')=>fetch(`${origin}/mcp`,{method:'POST',headers:{Authorization:`Bearer ${a.tokens.access_token}`,'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':version,'Mcp-Method':method,...(params.name?{'Mcp-Name':params.name}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:meta}})});
 const discovery=await post('server/discover');const discovered=await discovery.json();assert.equal(discovery.status,200,JSON.stringify(discovered));assert.ok(discovered.result);assert.notEqual(discovered.result.capabilities?.tools?.listChanged,true);
 const listed=await post('tools/list');assert.equal(listed.status,200);assert.equal((await listed.json()).result.tools.length,8);
 const read=await post('tools/call',{name:'get_profile',arguments:{}});assert.equal(read.status,200);assert.match(JSON.stringify(await read.json()),/alice/);
 assert.equal((await post('tools/list',{},'2025-11-25')).status,400);
 assert.equal((await post('tools/list',{},'2099-01-01')).status,400);
});
