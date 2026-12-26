import { addAtomic } from './oauth-test-store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createOAuth } from './oauth.js';

// Synthetic atomic store: callbacks execute synchronously, as serialized transactions.
function memoryStore() {
  const values = new Map();
  return addAtomic({
    async get(kind, key) { return structuredClone(values.get(`${kind}:${key}`)); },
    async put(kind, key, value) { values.set(`${kind}:${key}`, structuredClone(value)); },
    async update(kind, key, fn) {
      const next = fn(structuredClone(values.get(`${kind}:${key}`)));
      values.set(`${kind}:${key}`, structuredClone(next)); return next;
    },
    async connections() { return []; },
  },values);
}
async function fixture() {
  let currentTime=1800000000000;
  const store=memoryStore();
  const oauth = createOAuth({ store, now:()=>currentTime, origin: 'https://example.test',
    verifyIdentity: async () => ({ uid: 'owner-a', auth_time: 1 }), checkUser: async () => {} });
  const client = await oauth.register({ client_name: 'Synthetic', redirect_uris: ['https://client.test/callback'] });
  const verifier = 'a'.repeat(43);
  const query = new URLSearchParams({ client_id: client.client_id, response_type: 'code', redirect_uri: client.redirect_uris[0],
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    resource: oauth.resource, scope: 'finance:read', state: 'synthetic' }).toString();
  const approval = await oauth.approve(query, 'synthetic-identity', true);
  const body = { client_id: client.client_id, resource: oauth.resource, grant_type: 'authorization_code',
    code: new URL(approval.redirect_url).searchParams.get('code'), code_verifier: verifier, redirect_uri: client.redirect_uris[0] };
  return { oauth, client, body, store, now:()=>currentTime, advance:ms=>{currentTime+=ms;}, tokens: await oauth.exchange(body) };
}
test('PKCE authorization code is single use and token audience is required', async () => {
  const { oauth, body, tokens } = await fixture();
  await assert.rejects(oauth.exchange(body), /invalid_grant/);
  await assert.rejects(oauth.exchange({ ...body, resource: 'https://other.test/mcp' }), /invalid_target/);
  assert.equal((await oauth.authenticate(tokens.access_token)).uid, 'owner-a');
});
test('refresh lost-response recovery is bounded; late replay revokes entire grant', async () => {
  const { oauth, client, tokens, advance } = await fixture();
  const body = { client_id: client.client_id, resource: oauth.resource, grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  const rotated = await oauth.exchange(body);
  assert.deepEqual(await oauth.exchange(body),rotated);
  advance(10001);
  await assert.rejects(oauth.exchange(body), /invalid_grant/);
  await assert.rejects(oauth.authenticate(rotated.access_token), /invalid_token/);
});
test('concurrent identical refresh recovers one successor without disconnecting the winner', async () => {
  const { oauth, client, tokens } = await fixture();
  const body = { client_id: client.client_id, resource: oauth.resource, grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  const outcomes = await Promise.all(Array.from({length:8},()=>oauth.exchange(body)));
  for(const result of outcomes) assert.deepEqual(result,outcomes[0]);
  assert.equal((await oauth.authenticate(outcomes[0].access_token)).uid,'owner-a');
});
test('using a successor ends predecessor recovery and detected reuse revokes the family', async () => {
  const { oauth,client,tokens }=await fixture();
  const body={client_id:client.client_id,resource:oauth.resource,grant_type:'refresh_token',refresh_token:tokens.refresh_token};
  const first=await oauth.exchange(body);const second=await oauth.exchange({...body,refresh_token:first.refresh_token});
  await assert.rejects(oauth.exchange(body),/invalid_grant/);
  await assert.rejects(oauth.authenticate(second.access_token),/invalid_token/);
});
test('refresh transaction failure rolls back consumption, allowing same-credential recovery',async()=>{
 const {oauth,client,tokens,store}=await fixture();const atomic=store.atomic;
 store.atomic=fn=>atomic(async tx=>{await fn(tx);throw Error('simulated storage outage');});
 const body={client_id:client.client_id,resource:oauth.resource,grant_type:'refresh_token',refresh_token:tokens.refresh_token};
 await assert.rejects(oauth.exchange(body),/storage outage/);store.atomic=atomic;
 const result=await oauth.exchange(body);assert.equal((await oauth.authenticate(result.access_token)).uid,'owner-a');
});
test('a response lost after durable commit recovers the same tokens without persisting plaintext',async()=>{
 const {oauth,client,tokens,store}=await fixture();const atomic=store.atomic;let committed;
 store.atomic=async fn=>{committed=await atomic(fn);throw Error('simulated response loss');};
 const body={client_id:client.client_id,resource:oauth.resource,grant_type:'refresh_token',refresh_token:tokens.refresh_token};
 await assert.rejects(oauth.exchange(body),/response loss/);store.atomic=atomic;
 const recovered=await oauth.exchange(body);assert.deepEqual(recovered,committed.response);
 const old=await store.get('refresh',createHash('sha256').update(tokens.refresh_token).digest('hex'));
 assert.ok(!JSON.stringify(old).includes(recovered.access_token));assert.ok(!JSON.stringify(old).includes(recovered.refresh_token));
});
test('independent gateway instances coordinate refresh through durable storage',async()=>{
 const {oauth,client,tokens,store,now}=await fixture();
 const other=createOAuth({store,now,origin:'https://example.test',verifyIdentity:async()=>({uid:'owner-a',auth_time:1}),checkUser:async()=>{}});
 const body={client_id:client.client_id,resource:oauth.resource,grant_type:'refresh_token',refresh_token:tokens.refresh_token};
 const [a,b]=await Promise.all([oauth.exchange(body),other.exchange(body)]);
 assert.equal(a.access_token,b.access_token);assert.equal(a.refresh_token,b.refresh_token);
 await other.authenticate(a.access_token);
});
