import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { privateEvidenceRepository } from './private-evidence.js';
import { accountingRepository } from './accounting-repository.js';
import { memoryFirestore } from './test-support-memory.js';
const text = 'Synthetic test only: merchant Example, authorization USD 20, not settlement.';
const operation = evidence => ({requestId:randomUUID(),operationType:'expense',amount:'20.00',currency:'USD',category:'Test',merchant:'Example',concept:'Synthetic authorization, original debit medium noted',date:'2026-11-11',paymentMethod:'cash',status:'authorized',evidence:[evidence]});
async function preview(repo,evidence,uid='alice') {
 const p=await repo.preview(uid,{requestId:randomUUID(),sourceId:'synthetic',rows:[{rowId:'test',confirmed:true,operation:operation(evidence)}]});
 return (await repo.batch(uid,p.batchId)).rows[0];
}
test('private reproduction is atomic, idempotent, owner bound, and makes preview ready without a financial write',async()=>{
 const m=memoryFirestore(), copies=privateEvidenceRepository(m.db), ledger=accountingRepository(m.db,{enabled:true});
 const a=await copies.register('alice',{text,accepted:true});
 assert.deepEqual(await copies.register('alice',{text,accepted:true}),a);assert.equal(m.records.size,2);
 assert.equal((await preview(ledger,a.evidence)).status,'ready');
 assert.equal((await preview(ledger,a.evidence,'bob')).status,'blocked');
 assert.equal(m.financialRecords().length,0);
 const batch=[...m.records.values()].find(v=>v.status==='preview'&&v.userId==='alice');
 assert.deepEqual(batch.approvedRows,[]);
});
test('explicit acceptance, size, fields and secret filtering fail closed',async()=>{
 const m=memoryFirestore(),r=privateEvidenceRepository(m.db);
 for(const input of [{text,accepted:false},{text},{text,accepted:true,verified:true},{text,accepted:true,owner:'bob'},{text,accepted:true,access:'public'},{text,accepted:true,status:'settled'},{text:'<script>alert(1)</script> synthetic',accepted:true},{text:'x'.repeat(8001),accepted:true},{text:'password=abcdefgh123456 this is a test',accepted:true},{text:'Card 1234567890123456 test content',accepted:true}]) await assert.rejects(r.register('alice',input));
 assert.equal(m.records.size,0);
});
test('hash tampering, missing copy, mismatched kind and assertion remain blocked',async()=>{
 const m=memoryFirestore(),copies=privateEvidenceRepository(m.db),ledger=accountingRepository(m.db,{enabled:true});
 const {evidence}=await copies.register('alice',{text,accepted:true});
 for(const changed of [{...evidence,sha256:'0'.repeat(64)},{...evidence,kind:'receipt'},{...evidence,assertedStatus:'settled'}]) assert.equal((await preview(ledger,changed)).status,'blocked');
 const path=evidence.reference;m.seed(path,{...m.read(path),text:'tampered'});
 assert.equal((await preview(ledger,evidence)).code,'PRIVATE_COPY_MISMATCH');m.records.delete(path);
 assert.equal((await preview(ledger,evidence)).code,'PRIVATE_COPY_MISMATCH');assert.equal(m.financialRecords().length,0);
});
test('external Gmail/Drive references are never promoted by a private reproduction',async()=>{
 const m=memoryFirestore(),r=privateEvidenceRepository(m.db),ledger=accountingRepository(m.db,{enabled:true});
 await r.register('alice',{text,accepted:true});
 for(const provider of ['gmail','drive']) assert.equal((await preview(ledger,{provider,reference:'fake_source',kind:'approval_notice',assertedStatus:'authorized'})).code,'EVIDENCE_NOT_VERIFIED');
 assert.equal(m.financialRecords().length,0);
});

test('HTTP requires same origin and Firebase owner identity; respects disabled feature and limits',async t=>{
 const {createServer}=await import('node:http');
 const {createMcpApp}=await import('./app.js');
 const {OAuthError}=await import('./oauth.js');
 const m=memoryFirestore();let enabled=true,limited=false;
 const copies=privateEvidenceRepository(m.db);
 const options={origin:'https://example.test',store:{rateLimit:async key=>!limited||!key.startsWith('evidence_')},verifyIdentity:async token=>{if(token!=='owner')throw new OAuthError('invalid_token',401);return {uid:'alice'};},checkUser:async()=>{},privateEvidence:{register:(...args)=>{if(!enabled)throw new OAuthError('evidence_unavailable',503);return copies.register(...args);}}};
 const app=createMcpApp(options);
 const server=createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const url=`http://127.0.0.1:${server.address().port}/oauth/evidence/private-copy`;
 const send=(body,headers={})=>fetch(url,{method:'POST',headers:{Origin:'https://example.test',Authorization:'Bearer owner','Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 const body={text,accepted:true};
 assert.equal((await send(body,{Origin:'https://evil.test'})).status,403);
 assert.equal((await send(body,{Origin:''})).status,403);
 assert.equal((await send(body,{Authorization:''})).status,401);
 assert.equal((await send(body,{Authorization:'Bearer bad'})).status,401);
 assert.equal((await send({...body,text:'x'.repeat(40000)})).status,413);
 assert.equal((await send({...body,userId:'bob'})).status,409);
 enabled=false;assert.equal((await send(body)).status,503);enabled=true;
 limited=true;assert.equal((await send(body)).status,429);limited=false;
 assert.equal(m.records.size,0);
 const disabledServer=createServer(createMcpApp({...options,privateEvidence:undefined}));
 await new Promise(r=>disabledServer.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>disabledServer.close(r)));
 const disabledResponse=await fetch(`http://127.0.0.1:${disabledServer.address().port}/oauth/evidence/private-copy`,{method:'POST',headers:{Origin:'https://example.test',Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(disabledResponse.status,503);assert.equal(m.records.size,0);
 const [a,b]=await Promise.all([send(body),send(body)]);assert.equal(a.status,200);assert.equal(b.status,200);assert.deepEqual(await a.json(),await b.json());
 assert.equal(m.records.size,2);assert.equal(m.financialRecords().length,0);
});


test('an authorization reproduction alone cannot settle an operation',async()=>{
 const m=memoryFirestore(),copies=privateEvidenceRepository(m.db),ledger=accountingRepository(m.db,{enabled:true});
 const {evidence}=await copies.register('alice',{text,accepted:true});
 const p=await ledger.preview('alice',{requestId:randomUUID(),sourceId:'synthetic_settled',rows:[{rowId:'test',confirmed:true,operation:{...operation(evidence),status:'settled'}}]});
 assert.equal((await ledger.batch('alice',p.batchId)).rows[0].status,'blocked');
 assert.equal((await ledger.batch('alice',p.batchId)).rows[0].code,'INVALID_OPERATION');
 assert.equal(m.financialRecords().length,0);
});
