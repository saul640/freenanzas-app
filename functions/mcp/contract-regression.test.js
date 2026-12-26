import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOperation } from './accounting-domain.js';
import { accountingRepository } from './accounting-repository.js';
import { memoryFirestore } from './test-support-memory.js';
const operation={requestId:'00000000-0000-4000-8000-000000000002',operationType:'expense',amount:'20.00',currency:'USD',category:'Food',merchant:'Test merchant',concept:'Test purchase',date:'2026-10-29',paymentMethod:'cash',status:'authorized',evidence:[{provider:'gmail',reference:'test_message',kind:'approval_notice',assertedStatus:'authorized'}]};
test('missing operation UUID names its field; optional time and conceptConfirmed remain optional',()=>{
 assert.throws(()=>normalizeOperation({...operation,requestId:undefined}),error=>error.code==='INVALID_OPERATION'&&error.message.startsWith('requestId:'));
 assert.equal(normalizeOperation(operation).conceptConfirmed,false);
});
test('valid preview contract still blocks unverified external evidence without financial writes',async()=>{
 const memory=memoryFirestore({});const repo=accountingRepository(memory.db,{enabled:true});
 const result=await repo.preview('alice',{requestId:'00000000-0000-4000-8000-000000000001',sourceId:'test_source',rows:[{rowId:'one',confirmed:true,operation}]});
 const batch=await repo.batch('alice',result.batchId);
 assert.equal(batch.rows[0].status,'blocked');assert.equal(batch.rows[0].code,'EVIDENCE_NOT_VERIFIED');
 assert.equal(memory.financialRecords().length,0);
});
