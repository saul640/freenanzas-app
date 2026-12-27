import test from 'node:test';
import assert from 'node:assert/strict';
import { financeRepository } from './repository.js';

function fixture() {
  const records = new Map(); const paths = []; let docs = [];
  const ref = path => ({ id:path.split('/').at(-1), path, collection:name => ref(`${path}/${name}`), doc:id => ref(`${path}/${id}`),
    where(field,op,value) { paths.push({path,field,op,value});return this; }, orderBy() {return this;},startAfter() {return this;},limit() {return this;},
    async get() {return {docs,size:docs.length,data:() => records.get(path)};} });
  const db = {doc:ref,collection:name => ref(name),async runTransaction(fn) {return fn({get:async r => ({data:() => records.get(r.path)}), create:(r,value) => records.set(r.path,value)});} };
  return {repository:financeRepository(db),records,paths,setDocs:values => {docs=values.map(([id,data])=>({id,data:()=>data}));}};
}
test('real repository code constrains root transactions to uid and subcollections to own path',async () => {
  const f=fixture();
  f.setDocs([['own',{userId:'alice',amount:2,type:'expense',note:'allowed',privateSecret:'hidden'}]]);
  const data=await f.repository.list('alice','transactions',{limit:25});
  assert.deepEqual(f.paths[0],{path:'transactions',field:'userId',op:'==',value:'alice'});
  assert.equal(data.items[0].userId,undefined);assert.equal(data.items[0].privateSecret,undefined);
  await assert.rejects(f.repository.list('alice','mcp_access',{limit:25}));
  await f.repository.list('alice','loans',{limit:25});
});
test('cash transaction is idempotent, conflict safe and never updates cards or loans',async () => {
  const f=fixture();const data={requestId:'test',type:'expense',amount:100,category:'Comida',date:'2026-10-29',note:'',merchant:''};
  const first=await f.repository.createTransaction('alice','operation',data);
  const second=await f.repository.createTransaction('alice','operation',data);
  assert.equal(first.created,true);assert.equal(second.created,false);assert.equal(f.records.size,1);
  const stored=f.records.get('transactions/mcp_operation');assert.equal(stored.userId,'alice');assert.equal(stored.metodoPago,'efectivo');assert.equal(stored.monthKey,'2026-10');
  await assert.rejects(f.repository.createTransaction('alice','operation',{...data,amount:200}),/Idempotency conflict/);
  await assert.rejects(f.repository.createTransaction('bob','operation',data),/Idempotency conflict/);
});
test('recurring projection excludes soft deleted items, preserves payment data and flags truncation',async () => {
  const f=fixture();f.setDocs([['old',{isDeleted:true,name:'deleted'}],['active',{name:'rent',paidMonths:['2026-09'],startDate:'2026-01-01',pagos_abonados:50,isDeleted:false,type:'monthly',cardId:'card'}],['long',{paidMonths:Array(101).fill('2026-01')}]]);
  const data=await f.repository.list('alice','recurring',{limit:25});
  assert.deepEqual(data.items.map(x=>x.id),['active','long']);assert.deepEqual(data.items[0].paidMonths,['2026-09']);assert.equal(data.items[0].pagos_abonados,50);assert.deepEqual(data.items[1].truncatedFields,['paidMonths']);
});

test('los datos propios de tarjeta conservan mínimo cero y fecha bancaria sin números ni secretos',async()=>{
  const f=fixture();f.setDocs([['card',{name:'Tarjeta de prueba',balanceDOP:500,minPaymentDOP:0,minPaymentUSD:15,statementDueDate:'2027-01-14',cardNumber:'omit',privateSecret:'omit'}]]);
  const {items}=await f.repository.list('alice','creditCards',{limit:25});
  assert.deepEqual(items,[{id:'card',name:'Tarjeta de prueba',balanceDOP:500,minPaymentDOP:0,minPaymentUSD:15,statementDueDate:'2027-01-14'}]);
});
