// Exercise the public MCP contract with the official client, real HTTP and
// the local Firestore emulator only. No production accounts or network keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {initializeApp, deleteApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {createMcpApp} from './mcp/app.js';
import {createOAuth, SCOPES} from './mcp/oauth.js';
import {financeRepository} from './mcp/repository.js';
import {accountingRepository} from './mcp/accounting-repository.js';
import {firestoreStore} from './mcp/store.js';
import {applyFinanceCommand} from './finance.js';

test('MCP over HTTP with real repositories, 22 tools, import approval, replay and revocation',async t=>{
  assert.match(process.env.FIRESTORE_EMULATOR_HOST||'',/^127\.0\.0\.1:\d+$/);
  const app=initializeApp({projectId:'demo-freenanzas'});
  const db=getFirestore(app),uid=randomUUID(),user=db.collection('users').doc(uid);
  let client;
  const pendingLimits=new Set();
  const http=createServer();
  t.after(async()=>{
    await client?.close();
    if (http.listening) await new Promise(resolve=>http.close(resolve));
    // Aborted SDK listeners can close their sockets during a Firestore retry.
    // Drain those in-flight counters before terminating the Admin client.
    await Promise.all([...pendingLimits]);
    await db.terminate();
    await deleteApp(app);
  });
  await user.set({name:'Prueba',currency:'DOP',isPro:true});
  await user.collection('recurring').doc('renta').set({active:true,name:'Renta',amount:79.42,currency:'DOP',frequency:'monthly',startDate:'2026-01-01'});
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+http.address().port,resource=origin+'/mcp';
  // All suites use loopback. Give each independent fixture a distinct limit
  // namespace while preserving the real transactional counters and ceilings.
  const store=firestoreStore(db);
  const rateLimit=async(key,max)=>{
    const job=store.rateLimit(uid+'_'+key,max);
    pendingLimits.add(job);
    try { return await job; } finally { pendingLimits.delete(job); }
  };
  const opts={origin,store:{...store,rateLimit},repository:financeRepository(db),ledger:accountingRepository(db,{enabled:true}),
    verifyIdentity:async value=>{assert.equal(value,'demo');return {uid,auth_time:Math.floor(Date.now()/1000)};},
    checkUser:async owner=>assert.equal(owner,uid)};
  http.on('request',createMcpApp(opts));
  const oauth=createOAuth(opts);
  const {client_id,redirect_uris}=await oauth.register({client_name:'Local QA',redirect_uris:[origin+'/callback']});
  const code_verifier='j'.repeat(64),redirect_uri=redirect_uris[0];
  const params=new URLSearchParams({response_type:'code',client_id,redirect_uri,resource,scope:SCOPES.join(' '),
    code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url'),state:'synthetic'});
  const approval=await oauth.approve(params.toString(),'demo',true);
  const code=new URL(approval.redirect_url).searchParams.get('code');
  const {access_token}=await oauth.exchange({client_id,grant_type:'authorization_code',code,redirect_uri,code_verifier,resource});
  client=new Client({name:'qa-sdk',version:'1'});
  const headers={Authorization:'Bearer '+access_token};
  await client.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers}}));
  const catalog=(await client.listTools()).tools;
  assert.equal(catalog.length,22);
  const completed=new Set();
  const invoke=async(name,args={})=>{
    const result=await client.callTool({name,arguments:args});
    assert.ok(!result.isError,name+' '+result.content[0].text.slice(0,600));
    completed.add(name);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await invoke('get_profile')).name,'Prueba');
  for(const key of ['categories','budgets','loans','credit_cards','recurring_expenses','accounts'])assert.ok(Array.isArray((await invoke('list_'+key)).items));
  const date='2026-10-29';
  const evidence=[{provider:'manual',reference:'confirmation_local',kind:'manual_confirmation'}];
  const operation={operationType:'expense',merchant:'Comercio Demo',amount:'79.42',currency:'DOP',category:'Casa',
    concept:'Renta de prueba',date,paymentMethod:'cash',status:'settled',evidence};
  const args={requestId:randomUUID(),...operation};
  const first=await invoke('create_transaction',args);
  assert.equal(first.readBackVerified,true);
  assert.equal((await invoke('create_transaction',args)).replayed,true);
  const transactionId=first.transactionId;
  assert.equal((await invoke('get_transaction',{transactionId})).amountMinor,'7942');
  await invoke('get_request_status',{requestId:args.requestId});
  const plan=await invoke('list_commitments',{kind:'recurring',period:'2026-10'});
  await invoke('link_commitment_payment',{requestId:randomUUID(),transactionId,expectedVersion:1,commitmentId:'renta',kind:'recurring',period:'2026-10',
    expectedCommitmentFingerprint:plan.items[0].commitmentFingerprint});
  const recurring={action:'recurring',sourceId:'renta',date,amountMinor:7942,dueDate:'2026-10-01'};
  await assert.rejects(applyFinanceCommand(db,uid,{requestId:randomUUID(),command:recurring}),/MCP/);
  const undone=await invoke('reverse_operation',{requestId:randomUUID(),transactionId,expectedVersion:2,date,reason:'Pago revertido',evidence});
  assert.equal(undone.operation.accountingEffect.expenseMinor,'-7942');
  await applyFinanceCommand(db,uid,{requestId:randomUUID(),command:recurring});
  assert.equal((await invoke('list_commitments',{kind:'recurring',period:'2026-10'})).items[0].schedule[0].appPaymentRecorded,true);
  const pending={...operation,merchant:'Prueba sin pagar',amount:'11.05',status:'pending',evidence:[]};
  const draft=await invoke('create_transaction',{...pending,requestId:randomUUID()});
  const target=v=>({requestId:randomUUID(),transactionId:draft.transactionId,expectedVersion:v});
  await invoke('correct_transaction',{...target(1),operation:{...pending,category:'Otros'},reason:'Categoría verificada de prueba'});
  await invoke('attach_evidence',{...target(2),evidence});
  await invoke('void_transaction',{...target(3),reason:'Descarte verificado'});
  const history=await invoke('get_transaction_history',{transactionId:draft.transactionId});
  assert.equal(history.items.length,4);
  const preview=await invoke('preview_import',{sourceId:'synthetic',requestId:randomUUID(),rows:[
    {rowId:'one',confirmed:true,operation:{...operation,requestId:randomUUID(),amount:'13.27',merchant:'Base Demo'}},
    {rowId:'two',confirmed:true,operation:{...operation,requestId:randomUUID(),amount:'2.39',merchant:'Impuesto Demo'}}
  ]});
  const {batchId,digest}=preview;
  assert.equal((await invoke('get_import_batch',{batchId})).rows.length,2);
  const request=await fetch(origin+'/oauth/imports/'+batchId+'/approve',{method:'POST',
    headers:{'Content-Type':'application/json',Origin:origin,Authorization:'Bearer demo'},
    body:JSON.stringify({expectedVersion:1,digest,rowIds:['one','two']})});
  assert.equal(request.status,200);
  const saved=await invoke('confirm_import',{batchId,digest});
  assert.ok(saved.results.every(r=>r.status==='imported'),JSON.stringify(saved.results));
  const ids=saved.results.map(r=>r.transactionId);
  const reconciled=await invoke('reconcile_transactions',{transactionIds:ids,kind:'tax_components',evidence,requestId:randomUUID(),
    expectedVersions:Object.fromEntries(ids.map(id=>[id,1]))});
  assert.equal(reconciled.createsFinancialTransaction,false);
  const page=await invoke('list_transactions',{limit:2});
  const next=await invoke('list_transactions',{cursor:page.nextCursor,limit:2});
  assert.equal(new Set([...page.items,...next.items].map(r=>r.id)).size,4);
  assert.deepEqual([...completed].sort(),catalog.map(tool=>tool.name).sort());
  const connections=await oauth.connections('demo');
  await oauth.revokeConnection(connections.connections[0].id,'demo');
  const denied=await fetch(resource,{method:'POST',headers});
  assert.equal(denied.status,401);
  assert.equal((await denied.json()).error,'invalid_token');
});
