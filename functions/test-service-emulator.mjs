import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getApp,deleteApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {getStorage} from 'firebase-admin/storage';
import {accessLevel} from './access.js';
import {processOnce, endBeforeDeletion, subscriptionPatch} from './billing.js';
import {reserveAI} from './aiUsage.js';
for (const key of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST','FIREBASE_STORAGE_EMULATOR_HOST']) {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env[key] || '')) throw Error('Requires local emulator '+key);
}
assert.equal(process.env.GCLOUD_PROJECT,'demo-freenanzas');
Object.assign(process.env, {PAYPAL_ENV:'sandbox', PAYPAL_CLIENT_ID:'fake', PAYPAL_SECRET:'fake',
  PAYPAL_WEBHOOK_ID:'fake',PAYPAL_PLAN_MONTHLY:'P-MONTH',PAYPAL_PLAN_ANNUAL:'P-YEAR',
  GEMINI_API_KEY:'demo', FIREBASE_STORAGE_BUCKET:'demo-freenanzas.appspot.com'});
const handlers=await import('./index.js');
const db=getFirestore(),auth=getAuth(), bucket=getStorage().bucket();
const originalFetch=globalThis.fetch;
after(async () => {globalThis.fetch=originalFetch; await db.terminate(); await deleteApp(getApp());});
const now=Date.now(),end=new Date(now+86400000).toISOString();
const user=async (data={isPro:false})=>{
  const uid=randomUUID(), ref=db.doc('users/'+uid);
  await auth.createUser({uid});
  await ref.set(data);
  return {uid,ref,call:(name,payload,auth_time=Math.floor(Date.now()/1000))=>handlers[name].run({auth:{uid,token:{auth_time}},data:payload})};
};
const code = expected => e => e.code===expected;
function gateway(uid) {
  const state={id:'I-'+randomUUID(),custom_id:uid+'|monthly',plan_id:'P-MONTH',
    status:'ACTIVE',billing_info:{next_billing_time:end}};
  const api={state,done:true,signed:true,calls:[],down:false};
  globalThis.fetch=async (url,opts)=>{
    const parsed=new URL(url);
    if(parsed.hostname==='127.0.0.1')return originalFetch(url,opts);
    assert.equal(parsed.hostname,'api-m.sandbox.paypal.com');
    const endpoint=parsed.pathname.split('/').at(-1);
    if(endpoint==='token')return Response.json({access_token:'demo'});
    if(endpoint==='verify-webhook-signature')return Response.json({verification_status:api.signed?'SUCCESS':'FAILURE'});
    api.calls.push(endpoint);
    if(api.down)return Response.json({},{status:503});
    if(endpoint===state.id)return Response.json(state);
    if(api.done)state.status={cancel:'CANCELLED',suspend:'SUSPENDED',activate:'ACTIVE'}[endpoint];
    return new Response(null,{status:204});
  };
  return api;
}
const express=(await import('express')).default;
const app=express();
app.use(express.json());
app.post('/paypal',handlers.paypalWebhook);
const server=await new Promise(resolve=>{
  const server=app.listen(0,'127.0.0.1',()=>resolve(server));
});
after(()=>server.close());
async function webhook(event) {
  const res=await originalFetch('http://127.0.0.1:'+server.address().port+'/paypal',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(event)});
  await res.text();
  return res.status;
}
test('Activation, retry, payment receipt, signature, delayed event and subscription ownership',async()=>{
  const {uid,ref,call}=await user(),api=gateway(uid),subscriptionId=api.state.id;
  const data={subscriptionId};
  await assert.rejects((await user()).call('syncPayPalSubscription',data),code('permission-denied'));
  api.state.plan_id='P-OTHER';
  await assert.rejects(call('syncPayPalSubscription',data),code('failed-precondition'));
  api.state.plan_id='P-MONTH';
  assert.equal((await call('syncPayPalSubscription',data)).planType,'monthly');
  await call('cancelPayPalSubscription',data);
  api.state.billing_info={};
  await call('cancelPayPalSubscription',data);
  assert.equal(api.calls.filter(x=>x==='suspend').length,1);
  const paused=(await ref.get()).data();
  assert.equal(paused.currentPeriodEnd.toMillis(),Date.parse(end));
  assert.equal(accessLevel(paused,null,now),'PRO');
  assert.equal(accessLevel(paused,null,Date.parse(end)),'FREE');
  await call('reactivatePayPalSubscription',data);
  await call('reactivatePayPalSubscription',data);
  assert.equal(api.calls.filter(x=>x==='activate').length,1);
  const event={id:randomUUID(),event_type:'PAYMENT.SALE.COMPLETED',
    resource:{id:'DEMO-SALE',state:'completed',billing_agreement_id:subscriptionId,amount:{currency:'USD',total:'4.99'}}};
  api.signed=false;
  assert.equal(await webhook(event),400);
  api.signed=true; api.down=true;
  assert.equal(await webhook(event),500);
  api.down=false;
  assert.equal(await webhook(event),200);
  assert.equal(await webhook(event),200);
  assert.equal((await ref.collection('billingReceipts').get()).size,1);
  assert.equal((await ref.collection('billingReceipts').doc('DEMO-SALE').get()).get('paypalSubscriptionId'),subscriptionId);
  await ref.update({paypalSubscriptionId:'I-NEW'});
  assert.equal(await webhook({...event,id:randomUUID()}),200);
  assert.equal((await ref.get()).get('paypalSubscriptionId'),'I-NEW');
});
test('No multiple payments or historical access on out-of-order events and failed providers',async()=>{
  const event={id:randomUUID(),event_type:'demo'};
  let calls=0;
  await assert.rejects(processOnce(db,event,()=>{throw Error('offline');}));
  await processOnce(db,event,()=>{calls++;});
  await processOnce(db,event,()=>{calls++;});
  assert.equal(calls,1);
  const previous={paypalSubscriptionId:'abc',currentPeriodEnd:Timestamp.fromMillis(now)};
  const patch=subscriptionPatch(previous,{id:'abc',status:'ACTIVE',billing_info:{next_billing_time:end}},{paypalStatus:'PAYMENT_FAILED'});
  assert.equal(patch.currentPeriodEnd.toMillis(),now);
  await assert.rejects(endBeforeDeletion('a','sub',async()=>({id:'sub',custom_id:'b|monthly',status:'ACTIVE'}),async()=>assert.fail()),code('failed-precondition'));
  let status='ACTIVE';
  await endBeforeDeletion('a','sub',async()=>({id:'sub',custom_id:'a|monthly',status}),async()=>{status='CANCELLED';throw Error('timeout');});
});
test('Deletion waits for PayPal, retries safely, removes grants, versions, files and ignores late webhooks',async()=>{
  const {uid,ref,call}=await user(),api=gateway(uid),subscriptionId=api.state.id;
  await call('syncPayPalSubscription',{subscriptionId});
  const grant=db.doc('mcp_grants/'+uid),tx=db.doc('transactions/'+uid);
  const receipt=bucket.file('transaction-receipts/'+uid+'/request/file.pdf');
  await Promise.all([grant.set({uid}),tx.set({userId:uid,schemaVersion:2}),
    tx.collection('versions').doc('1').set({version:1}),ref.collection('billingReceipts').doc('1').set({id:'demo'}),
    receipt.save('test',{resumable:false})]);
  await assert.rejects(call('deleteMyAccountData',{},1),code('unauthenticated'));
  api.done=false;
  await assert.rejects(call('deleteMyAccountData',{}),code('failed-precondition'));
  assert.equal((await grant.get()).exists,true);
  assert.equal((await auth.getUser(uid)).uid,uid);
  assert.equal((await ref.get()).exists,true);
  assert.equal((await receipt.exists())[0],true);
  api.done=true;
  assert.equal((await call('deleteMyAccountData',{})).ok,true);
  assert.equal(api.state.status,'CANCELLED');
  await assert.rejects(auth.getUser(uid),code('auth/user-not-found'));
  for(const doc of [ref,grant,tx,tx.collection('versions').doc('1'),ref.collection('billingReceipts').doc('1')])assert.equal((await doc.get()).exists,false);
  assert.equal((await receipt.exists())[0],false);
  assert.equal(await webhook({id:randomUUID(),event_type:'BILLING.SUBSCRIPTION.CANCELLED',resource:{id:subscriptionId}}),200);
  assert.equal((await ref.get()).exists,false);
});
test('Free account, AI quotas, usage and typed provider fallback',async()=>{
  const {uid,ref,call}=await user();
  const data={component:'SpendingAI',contents:[{parts:[{text:'demo'}]}]};
  await assert.rejects(call('generateGeminiContent',data),code('permission-denied'));
  await ref.update({trialEndsAt:Timestamp.fromMillis(now+86400000)});
  for (const item of [{role:'model',parts:[{text:'demo'}]}, {parts:[{text:'demo',extra:true}]},
    {parts:[{text:'a'.repeat(30000)},{text:'x'.repeat(30000)}]}, {parts:[{text:'demo'}],extra:1}])
    await assert.rejects(call('generateGeminiContent',{...data,contents:[item]}),code('invalid-argument'));
  const models=[];
  globalThis.fetch=async(url,opts)=>{
    if (new URL(url).hostname==='127.0.0.1')return originalFetch(url,opts);
    assert.equal(new URL(url).hostname,'generativelanguage.googleapis.com');
    models.push(url);
    if(models.length===1)return Response.json({},{status:503});
    return Response.json({candidates:[{content:{parts:[{text:'demo'}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:5,totalTokenCount:15}});
  };
  assert.equal((await call('generateGeminiContent',data)).text,'demo');
  assert.equal(models.length,2);
  const results=await Promise.allSettled(Array.from({length:6},()=>reserveAI(db,uid,'DailyInsightAI',null,now)));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,2);
  assert.equal((await ref.collection('aiUsage').get()).docs[0].get('total'),3);
  await assert.rejects(reserveAI(db,uid,'unknown',null,now),code('invalid-argument'));
  await ref.collection('aiUsage').doc(new Date(now).toISOString().slice(0,10)).set({total:15},{merge:true});
  await assert.rejects(reserveAI(db,uid,'SpendingAI',null,now),code('resource-exhausted'));
  globalThis.fetch=originalFetch;
  assert.equal((await call('deleteMyAccountData',{})).ok,true);
});

test('Verification checks the identity, ignores client-supplied IDs and reconciles access without charging',async()=>{
  const {uid,ref,call}=await user({name:'demo'});
  assert.equal((await call('verifyAccountAccess',{legacyPro:true})).changed,true);
  assert.equal((await ref.get()).get('legacyPro'),false);
  assert.equal((await call('verifyAccountAccess',{})).changed,false);
  const api=gateway(uid);
  await ref.update({paypalSubscriptionId:api.state.id,isPro:true,paypalStatus:'ACTIVE'});
  assert.equal((await call('verifyAccountAccess',{subscriptionId:'other'})).changed,true);
  assert.equal((await ref.get()).get('currentPeriodEnd').toMillis(),Date.parse(end));
  assert.equal((await call('verifyAccountAccess',{})).changed,false);
  await ref.update({subscriptionUpdatedAt:Timestamp.fromMillis(10),currentPeriodEnd:Timestamp.fromMillis(now-1)});
  api.state.status='CANCELLED';
  await call('verifyAccountAccess',{});
  assert.equal((await ref.get()).get('isPro'),false);
  assert.equal(api.calls.filter(x=>['cancel','activate','suspend'].includes(x)).length,0);
  globalThis.fetch=originalFetch;
});

test('Change plan keeps the provider subscription and verifies the selected plan again',async()=>{
  const {uid,ref,call}=await user(),api=gateway(uid);
  const request={subscriptionId:api.state.id};
  api.state.plan_id='P-YEAR';
  await assert.rejects(call('syncPayPalSubscription',request),code('failed-precondition'));
  api.state.plan_id='P-MONTH';
  await call('syncPayPalSubscription',request);
  await assert.rejects(call('syncPayPalSubscription',{...request,expectedPlan:'annual'}),code('failed-precondition'));
  api.state.plan_id='P-YEAR';
  assert.equal((await call('syncPayPalSubscription',{...request,expectedPlan:'annual'})).planType,'annual');
  const data=(await ref.get()).data();
  assert.equal(data.planType,'annual');
  assert.equal(data.paypalSubscriptionId,request.subscriptionId);
  await ref.update({paypalStatus:'SUSPENDED',currentPeriodEnd:Timestamp.fromMillis(1)});
  api.state.id='I-NEXT';
  await assert.rejects(call('syncPayPalSubscription',{subscriptionId:'I-NEXT'}),code('already-exists'));
  assert.equal((await ref.get()).get('paypalSubscriptionId'),request.subscriptionId);
  globalThis.fetch=originalFetch;
});
