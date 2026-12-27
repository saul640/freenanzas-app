import { syncOverview } from '../ledgerOverview.js';
import { loanPaid, occurrences, cardCommitments, dayKey } from '../calendar.js';
import { verifyPrivateCopy } from './private-evidence.js';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { normalizeOperation, statementEffects, fingerprint, canonical, DomainError, transitionAllowed, SafeText, EvidenceInput, redactSensitiveText } from './accounting-domain.js';

const assert = (ok, code, message) => { if (!ok) throw new DomainError(code, message); };
const clean = value => Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined));
const idOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const textKey = value => String(value || '').normalize('NFKC').toLocaleLowerCase('es').replace(/[^\p{L}\p{N}]/gu, '');
const revisionOf = data => data.schemaVersion === 2 ? data.version : data.appRevision || 0;
const active = o => !['voided'].includes(o.status);
const publicRecord = (id, d) => {
  if (!d) return null;
  const keys = ['schemaVersion','version','operationType','type','amount','amountDecimal','amountMinor','moneyScale','currency','date','time','monthKey','merchant','category','concept','paymentMethod','status','accountId','cardId','sourceAccountId','destinationAccountId','ownTransfer','reference','linkedOperationId','adjustmentDirection','evidence','sourceRow','sourceRows','allocations','relations','accountingEffect','balanceEffects','reversedBy','commitmentLinks','voidReason','correctionReason','note','metodoPago','estado','paymentSourceType','paymentSourceId','paymentStatus','paymentSourceMonth','tarjetaCreditoId','dueDate','interestMinor','principalMinor'];
  return { id, ...(d.paymentSourceType === 'credit_card' ? {operationType:'card_payment'} : {}), ...Object.fromEntries(keys.filter(k=>d[k]!==undefined).map(k=>[k,['note','merchant','category','categoryLabel','concept','reference','voidReason','correctionReason'].includes(k)?redactSensitiveText(d[k]):d[k]])), ...(d.schemaVersion!==2?{version:revisionOf(d),...(Number.isSafeInteger(d.amountMinor)?{moneyScale:2}:{}),legacy:true,currencyVerification:d.currency?'explicit':'unknown',requiresReconciliation:true}:{}) };
};
export function accountingRepository(db, { now = Date.now, enabled = false } = {}) {
  const txRef = id => { assert(idOK(id),'INVALID_ID','ID de operación inválido'); return db.collection('transactions').doc(id); };
  const userCol = (uid,name) => db.collection('users').doc(uid).collection(name);
  const owner = (uid, snap) => { assert(snap.exists && snap.data().userId===uid,'NOT_FOUND','Operación no accesible');return snap.data(); };
  const requireEnabled = () => assert(enabled,'ACCOUNTING_NOT_ENABLED','La ampliación contable espera la versión compatible de la app');
  const requestRef = (uid,id) => userCol(uid,'operationRequests').doc(fingerprint(id));
  const sourceRef = (uid,source) => userCol(uid,'importRows').doc(fingerprint([source.sourceId,source.rowId]));
  async function get(uid,id) { const snap=await txRef(id).get();return publicRecord(id,owner(uid,snap)); }
  async function readVerified(uid,result) {
    if (!result.transactionId) {
      if(result.batchId){const b=await batch(uid,result.batchId);assert(b.digest===result.digest,'READ_BACK_FAILED','La vista previa guardada no coincide');return {...result,...b,readBackVerified:true};}
      return { ...result,readBackVerified:true };
    }
    const current=await get(uid,result.transactionId);
    assert(current.version >= result.version,'READ_BACK_FAILED','Consulta get_request_status antes de volver a escribir');
    const version=await txRef(result.transactionId).collection('versions').doc(String(result.version)).get();
    assert(version.exists && version.data().requestId===result.requestId,'READ_BACK_FAILED','No se pudo verificar la revisión escrita; consulta get_request_status');
    return { ...result,operation:current,readBackVerified:true };
  }
  async function commit(uid, requestId, payload, build) {
    requireEnabled(); const key=requestRef(uid,requestId),hash=fingerprint(payload);
    const result=await db.runTransaction(async t=>{
      assert(!(await t.get(db.collection('accountClosures').doc(uid))).exists,'ACCOUNT_CLOSING','La cuenta está en proceso de cierre');
      const saved=await t.get(key);
      if(saved.exists) {assert(saved.data().fingerprint===hash,'IDEMPOTENCY_CONFLICT','requestId reutilizado con contenido distinto');return {...saved.data().result,replayed:true};}
      const plan=await build(t);
      await syncOverview(db, t, uid, plan.changes);
      for(const write of plan.writes) write(t);
      const result={...plan.result,requestId};
      t.create(key,{fingerprint:hash,result,createdAt:now()});return result;
    });
    return readVerified(uid,result);
  }
  async function refs(t,uid,o) {
    const refs=[...new Set([o.accountId,o.sourceAccountId,o.destinationAccountId].filter(Boolean))];
    for(const id of refs){const s=await t.get(userCol(uid,'accounts').doc(id));assert(s.exists && (!s.data().userId || s.data().userId===uid),'INVALID_ACCOUNT','La cuenta interna no pertenece al usuario');assert(s.data().currency===o.currency,'CURRENCY_MISMATCH','La moneda de la cuenta debe coincidir; no se convierte automáticamente');if(o.operationType==='withdrawal'&&id===o.destinationAccountId)assert(s.data().type==='cash','INVALID_ACCOUNT','El destino del retiro debe ser una cuenta de efectivo');}
    if(o.cardId){const s=await t.get(userCol(uid,'creditCards').doc(o.cardId));assert(s.exists && (!s.data().userId || s.data().userId===uid),'INVALID_CARD','Tarjeta interna no accesible');const c=s.data();const supported=c.currencies||[...(c.currency?[c.currency]:[]),...(['balanceDOP','balanceALaFecha','limitDOP','limitePesos'].some(k=>Object.hasOwn(c,k))?['DOP']:[]),...(['balanceUSD','balanceDolaresALaFecha','limitUSD','limiteDolares'].some(k=>Object.hasOwn(c,k))?['USD']:[])];assert(supported.includes(o.currency),'CURRENCY_MISMATCH','Moneda de tarjeta sin confirmar');}
    for(const e of o.evidence||[]){
      if(e.provider==='manual')continue; // Owner's explicit attestation, not a claim of ownership of an external document.
      if(e.provider==='storage'){
        assert(e.reference.startsWith(`users/${uid}/`)&&!e.reference.includes('..'),'INVALID_EVIDENCE','Comprobante fuera de la ruta privada del usuario');
      }
      const source=await t.get(userCol(uid,'evidenceSources').doc(fingerprint([e.provider,e.reference])));
      assert(source.exists&&source.data().userId===uid&&source.data().provider===e.provider&&source.data().reference===e.reference&&source.data().access==='private'&&source.data().verified===true,'EVIDENCE_NOT_VERIFIED','La titularidad y el acceso privado del comprobante deben verificarse antes de vincularlo');
      await verifyPrivateCopy(t,db,uid,e,source.data());
    }
    for(const relation of o.relations||[])owner(uid,await t.get(txRef(relation.operationId)));
    if(o.linkedOperationId)owner(uid,await t.get(txRef(o.linkedOperationId)));
  }
  const duplicateKey = o => fingerprint([textKey(o.merchant),o.date,o.time||'',o.amountMinor,o.currency,textKey(o.reference)]);
  async function candidates(t,uid,o,excludeId) {
    // A same amount alone never identifies an operation. A bounded date query must be complete.
    const q=db.collection('transactions').where('userId','==',uid).where('date','==',o.date).limit(101);
    const snap=await t.get(q);assert(snap.size<=100,'RECONCILIATION_REQUIRED','Demasiados movimientos en esta fecha; acota la conciliación antes de crear');
    const matches=snap.docs.filter(d=>d.id!==excludeId&&active(d.data())).filter(d=>{
      const v=d.data();const amount=v.amountMinor!=null ? String(v.amountMinor)===o.amountMinor : Number(v.amount)===o.amount;
      const currency=!v.currency||v.currency===o.currency;
      if(v.time&&o.time&&v.time!==o.time)return false;
      if(v.reference&&o.reference&&textKey(v.reference)!==textKey(o.reference))return false;
      return amount&&currency&&textKey(v.merchant)&&textKey(v.merchant)===textKey(o.merchant);
    });
    return matches.map(d=>({id:d.id,date:d.data().date,time:d.data().time||null,amount:d.data().amountDecimal||String(d.data().amount),currency:d.data().currency||null,reference:d.data().reference||null,reason:'same_merchant_date_amount; time/currency/reference require review'}));
  }
  const effect = o => statementEffects(o);
  const snapshotWrite = (ref,version,requestId,before,after,action) => t=>t.create(ref.collection('versions').doc(String(version)),clean({version,requestId,action,before:before||null,after,recordedAt:now()}));
  function postings(o) {
    if(o.status!=='settled')return [];
    const n=BigInt(o.amountMinor);const list=[];const add=(id,kind,delta)=>{if(id)list.push({referenceId:id,kind,currency:o.currency,deltaMinor:String(delta),baseline:'not_reconciled_with_statement'});};
    if(o.operationType==='expense'){if(o.paymentMethod==='card')add(o.cardId,'card_liability',n);else add(o.accountId||o.sourceAccountId,'account',-n);}
    if(o.operationType==='income')add(o.accountId,'account',n);
    if(o.operationType==='adjustment'){
      const positive=o.adjustmentDirection==='income';
      if(o.accountId)add(o.accountId,'account',positive?n:-n);
      if(o.cardId)add(o.cardId,'card_liability',positive?-n:n);
    }
    if(['transfer','withdrawal'].includes(o.operationType)){add(o.sourceAccountId,'account',-n);add(o.destinationAccountId,'account',n);}
    if(o.operationType==='card_payment'){add(o.sourceAccountId,'account',-n);add(o.cardId,'card_liability',-n);}
    return list;
  }
  async function create(uid,input,{duplicateResolution,importApproval}={}) {
    const o=normalizeOperation(input);assert(o.operationType!=='reversal','USE_REVERSE_TOOL','Utiliza reverse_operation para conservar el vínculo y evitar reversos dobles');
    const id=`mcp2_${fingerprint([uid,o.requestId])}`,ref=txRef(id);
    return commit(uid,o.requestId,{action:'create',operation:o,duplicateResolution},async t=>{
      const existing=await t.get(ref);assert(!existing.exists,'IDEMPOTENCY_CONFLICT','Consulta get_request_status');
      const source=o.source;const sources=o.sourceRows?.length?o.sourceRows.map(({sourceId,rowId})=>({sourceId,rowId})):source?[source]:[];const sourceRefs=[];
      if(sources.length)assert(source&&sources.some(s=>s.sourceId===source.sourceId&&s.rowId===source.rowId),'INVALID_SOURCE_GROUP','La fila primaria debe pertenecer al grupo de origen');
      for(const item of sources){const sr=sourceRef(uid,item),saved=await t.get(sr);assert(!saved.exists,'SOURCE_ALREADY_IMPORTED',saved.exists?`Fila ya vinculada a ${saved.data().transactionId}`:'Fila ya vinculada');sourceRefs.push({ref:sr,source:item});}

      if(source){
        assert(importApproval,'USE_IMPORT_FLOW','Una fila de origen requiere vista previa y aprobación humana antes de confirmarla');
        const approval=await t.get(userCol(uid,'importBatches').doc(importApproval.batchId));
        assert(approval.exists&&approval.data().userId===uid,'HUMAN_APPROVAL_REQUIRED','Lote no aprobado');
        const b=approval.data();
        assert(b.digest===importApproval.digest&&b.approvalDigest===b.digest&&b.version===importApproval.version&&b.approvalExpiresAt>now(),'HUMAN_APPROVAL_REQUIRED','La aprobación cambió o caducó');
        for(const item of sources){const row=b.rows.find(r=>r.rowId===item.rowId);assert(item.sourceId===b.sourceId&&b.approvedRows.includes(item.rowId)&&row?.status==='ready'&&canonical(normalizeOperation(row.operation))===canonical(o),'HUMAN_APPROVAL_REQUIRED','La aprobación debe cubrir todas las filas del mismo registro y su contenido exacto');}

      }else assert(!o.evidence.some(e=>e.kind==='source_row'),'USE_IMPORT_FLOW','Las filas de facturas deben importarse con su vínculo persistente');
      const dr=userCol(uid,'operationDuplicates').doc(duplicateKey(o));const locked=await t.get(dr);
      await refs(t,uid,o);const duplicates=await candidates(t,uid,o);
      const all=[...new Set([...duplicates.map(x=>x.id),...(locked.exists?locked.data().transactionIds:[])])];
      if(all.length)assert(duplicateResolution?.distinct===true&&typeof duplicateResolution.reason==='string'&&SafeText(160).min(10).safeParse(duplicateResolution.reason).success&&all.every(id=>duplicateResolution.candidateIds?.includes(id)),'DUPLICATE_CANDIDATE',`Conciliar antes de crear: ${all.join(',')}`);
      const {source:_source,...base}=o;
      const after=clean({...base,userId:uid,version:1,sourceRow:source||null,...(duplicateResolution?{duplicateResolution}:{}),accountingEffect:effect(o),balanceEffects:postings(o),timestamp:FieldValue.serverTimestamp(),createdAt:now(),updatedAt:now()});
      const history={...after};delete history.timestamp;
      const writes=[t=>t.create(ref,after),snapshotWrite(ref,1,o.requestId,null,history,'create'),t=>t.set(dr,{transactionIds:[...all,id],updatedAt:now()})];
      for(const link of sourceRefs)writes.push(t=>t.create(link.ref,{...link.source,transactionId:id,fingerprint:fingerprint(o),state:'imported',createdAt:now()}));
      return {changes:[{after}],writes,result:{transactionId:id,version:1,created:true}};
    });
  }
  async function amend(uid,{transactionId,expectedVersion,requestId,operation,reason}) {
    const o=normalizeOperation({...operation,requestId});assert(o.operationType!=='reversal','USE_REVERSE_TOOL','Los reversos requieren su herramienta específica');
    const ref=txRef(transactionId);
    return commit(uid,requestId,{action:'correct',transactionId,expectedVersion,operation:o,reason},async t=>{
      const before=owner(uid,await t.get(ref));assert(!before.automaticPayment && !before.tarjetaCreditoId && !before.paymentSourceType && !before.importBatchId,
        'LINKED_PAYMENT_RECONCILIATION_REQUIRED','Corrige el pago, tarjeta o lote en Freenanzas para mantener sus saldos y el historial');
      assert(!before.commitmentLinks?.length,'LINKED_PAYMENT_RECONCILIATION_REQUIRED','Un pago vinculado se corrige mediante reverso documentado y registro nuevo, o revalidación de su vínculo');assert(revisionOf(before)===expectedVersion,'VERSION_CONFLICT','La operación cambió; vuelve a consultarla');assert(!['reversed','voided'].includes(before.status),'FINAL_STATE','No se corrige una operación revertida o anulada');
      assert(SafeText(160).min(10).safeParse(reason).success,'INVALID_REASON','Explica la corrección sin credenciales ni datos personales innecesarios');
      if(before.schemaVersion===2){
        assert(transitionAllowed(before.status,o.status),'INVALID_TRANSITION','Cambio de estado no permitido');
        assert(canonical(o.source||null)===canonical(before.sourceRow||null)&&canonical(o.sourceRows||null)===canonical(before.sourceRows||null),'SOURCE_IMMUTABLE','La fila de origen es inmutable');
        if(o.operationType!==before.operationType)assert(o.conceptConfirmed,'UNCONFIRMED_CLASSIFICATION','Confirma explícitamente el nuevo tipo de operación');
      }else{
        assert(!o.sourceRows?.length,'USE_IMPORT_FLOW','Las fuentes agrupadas se vinculan mediante importación aprobada');
        assert(o.conceptConfirmed&&o.evidence.some(e=>['statement','settlement','manual_confirmation'].includes(e.kind)),'LEGACY_RECONCILIATION_REQUIRED','La migración heredada requiere clasificación y evidencia confirmadas');
      }
      await refs(t,uid,o);
      const duplicates=await candidates(t,uid,o,transactionId);assert(!duplicates.length,'DUPLICATE_CANDIDATE','La corrección coincide con otra operación; concilia primero');
      const oldDr=userCol(uid,'operationDuplicates').doc(duplicateKey(before.schemaVersion===2?before:o));const newDr=userCol(uid,'operationDuplicates').doc(duplicateKey(o));const oldIndex=await t.get(oldDr);const newIndex=oldDr.path===newDr.path?oldIndex:await t.get(newDr);
      assert(!newIndex.exists||newIndex.data().transactionIds.every(id=>id===transactionId),'DUPLICATE_CANDIDATE','La corrección duplica otra huella');
      let sourceLink;
      if(o.source){sourceLink=sourceRef(uid,o.source);const mapping=await t.get(sourceLink);assert(!mapping.exists||mapping.data().transactionId===transactionId,'SOURCE_ALREADY_IMPORTED','La fila ya está vinculada a otra operación');}
      const version=expectedVersion+1;
      const {source:_source,...base}=o;
      // A correction is a complete operation. Retain metadata and snapshots,
      // but remove optional fields that no longer describe the replacement.
      const metadata={...before};
      for(const key of ['time','accountId','cardId','sourceAccountId','destinationAccountId','ownTransfer',
        'reference','linkedOperationId','adjustmentDirection','allocations','relations','appRevision']) delete metadata[key];
      const after=clean({...metadata,...base,sourceRow:before.sourceRow||o.source||null,version,correctionReason:reason,accountingEffect:effect(o),balanceEffects:postings(o),updatedAt:now()});
      const writes=[...(before.schemaVersion!==2?[snapshotWrite(ref,expectedVersion,requestId,null,before,'legacy_snapshot')]:[]),t=>t.set(ref,after),snapshotWrite(ref,version,requestId,before,after,'correct')];
      if(oldDr.path!==newDr.path)writes.push(t=>t.set(oldDr,{transactionIds:(oldIndex.data()?.transactionIds||[]).filter(id=>id!==transactionId),updatedAt:now()}));
      writes.push(t=>t.set(newDr,{transactionIds:[transactionId],updatedAt:now()}));
      if(sourceLink)writes.push(t=>t.set(sourceLink,{...o.source,transactionId,fingerprint:fingerprint(o),state:'imported',updatedAt:now()}));
      return {changes:[{before,after}],writes,result:{transactionId,version,created:false}};
    });
  }
  async function voidOperation(uid,{transactionId,expectedVersion,requestId,reason}) {
    assert(SafeText(160).min(5).safeParse(reason).success,'INVALID_REASON','Motivo de anulación sin credenciales obligatorio');const ref=txRef(transactionId);
    return commit(uid,requestId,{action:'void',transactionId,expectedVersion,reason},async t=>{
      const before=owner(uid,await t.get(ref));assert(before.schemaVersion===2,'LEGACY_RECONCILIATION_REQUIRED','No anules registros heredados sin conciliación');assert(before.version===expectedVersion,'VERSION_CONFLICT','Versión desactualizada');
      assert(['pending','authorized'].includes(before.status),'USE_REVERSAL','Una operación liquidada debe revertirse, no anularse');
      const version=before.version+1,after={...before,status:'voided',estado:'anulado',version,voidReason:reason,updatedAt:now()};
      return {changes:[{before,after}],writes:[t=>t.set(ref,after),snapshotWrite(ref,version,requestId,before,after,'void')],result:{transactionId,version}};
    });
  }
  async function reverse(uid,{transactionId,expectedVersion,requestId,date,evidence,reason}) {
    const ref=txRef(transactionId),reverseId=`mcp2_${fingerprint([uid,requestId])}`,reverseRef=txRef(reverseId);
    return commit(uid,requestId,{action:'reverse',transactionId,expectedVersion,date,evidence,reason},async t=>{
      const before=owner(uid,await t.get(ref));assert(before.schemaVersion===2&&before.status==='settled'&&!before.reversedBy&&before.operationType!=='reversal','INVALID_REVERSAL','Solo se revierte una operación liquidada no revertida');assert(before.version===expectedVersion,'VERSION_CONFLICT','Versión desactualizada');
      const input={requestId,operationType:'reversal',amount:before.amountDecimal,currency:before.currency,date,merchant:before.merchant||'',category:before.category,concept:reason,paymentMethod:before.paymentMethod,status:'settled',linkedOperationId:transactionId,evidence};
      const o=normalizeOperation(input);await refs(t,uid,o);const taken=await t.get(reverseRef);assert(!taken.exists,'IDEMPOTENCY_CONFLICT','ID de reverso ya utilizado');
      const after=clean({...o,userId:uid,version:1,sourceRow:null,accountingEffect:{currency:before.currency,incomeMinor:String(-BigInt(before.accountingEffect.incomeMinor)),expenseMinor:String(-BigInt(before.accountingEffect.expenseMinor))},balanceEffects:(before.balanceEffects||[]).map(p=>({...p,deltaMinor:String(-BigInt(p.deltaMinor))})),timestamp:FieldValue.serverTimestamp(),createdAt:now(),updatedAt:now()});
      const original={...before,status:'reversed',estado:'revertido',reversedBy:reverseId,version:before.version+1,updatedAt:now()};
      const h={...after};delete h.timestamp;
      return {changes:[{before,after:original},{after}],writes:[t=>t.set(ref,original),snapshotWrite(ref,original.version,requestId,before,original,'reverse_original'),t=>t.create(reverseRef,after),snapshotWrite(reverseRef,1,requestId,null,h,'reversal')],result:{transactionId:reverseId,version:1,reversedTransactionId:transactionId}};
    });
  }
  async function attach(uid,{transactionId,expectedVersion,requestId,evidence}) {
    const ref=txRef(transactionId);
    return commit(uid,requestId,{action:'attach',transactionId,expectedVersion,evidence},async t=>{
      const before=owner(uid,await t.get(ref));assert(before.schemaVersion===2,'LEGACY_RECONCILIATION_REQUIRED','Asocia pruebas a registros heredados mediante conciliación');assert(before.version===expectedVersion,'VERSION_CONFLICT','Versión desactualizada');
      const input=Object.fromEntries(['operationType','currency','date','time','merchant','category','concept','conceptConfirmed','paymentMethod','status','accountId','cardId','sourceAccountId','destinationAccountId','ownTransfer','reference','linkedOperationId','adjustmentDirection','allocations','relations'].filter(k=>before[k]!==undefined).map(k=>[k,before[k]]));
      assert(!['reversed','voided'].includes(before.status),'FINAL_STATE','No modifica estados finales');const o=normalizeOperation({...input,requestId,amount:before.amountDecimal,evidence:[...(before.evidence||[]),...evidence]});await refs(t,uid,o);
      const after={...before,evidence:o.evidence,version:before.version+1,updatedAt:now()};return {writes:[t=>t.set(ref,after),snapshotWrite(ref,after.version,requestId,before,after,'attach_evidence')],result:{transactionId,version:after.version}};
    });
  }
  async function preview(uid,{requestId,sourceId,rows}) {
    requireEnabled();assert(idOK(sourceId)&&rows.length>0&&rows.length<=25,'INVALID_BATCH','Lote entre1y25filas con fuente interna');assert(new Set(rows.map(r=>r.rowId)).size===rows.length,'DUPLICATE_ROW','Fila repetida en el mismo lote');
    const ref=userCol(uid,'importBatches').doc(fingerprint(requestId));const digest=fingerprint({sourceId,rows});const existing=await ref.get();if(existing.exists)assert(existing.data().digest===digest,'IDEMPOTENCY_CONFLICT','requestId de lote reutilizado');
    const results=[];
    for(const row of rows){
      assert(idOK(row.rowId),'INVALID_ROW','ID de fila inválido');const source={sourceId,rowId:row.rowId};const mapping=await sourceRef(uid,source).get();
      if(mapping.exists){const mapped=await get(uid,mapping.data().transactionId);results.push({rowId:row.rowId,status:'already_imported',transactionId:mapped.id,version:mapped.version});continue;}
      try{
        assert(row.confirmed===true,'UNCONFIRMED_SOURCE','La moneda, el método, el estado y el concepto requieren confirmación documental');
        let primary=source;
        if(row.operation?.sourceRows?.length){
          const group=row.operation.sourceRows;
          assert(group.some(s=>s.sourceId===sourceId&&s.rowId===row.rowId)&&group.every(s=>s.sourceId===sourceId),'INVALID_SOURCE_GROUP','Las filas agrupadas deben pertenecer a este lote');
          for(const item of group){const other=rows.find(r=>r.rowId===item.rowId);assert(other&&other.confirmed===true&&canonical(other.operation)===canonical(row.operation),'GROUP_INCOMPLETE','Incluye y confirma todas las filas del mismo registro con contenido y requestId idénticos');}
          primary=[...group].sort((a,b)=>a.rowId.localeCompare(b.rowId))[0];primary={sourceId:primary.sourceId,rowId:primary.rowId};
        }
        const o=normalizeOperation({...row.operation,source:primary});assert(o.operationType!=='reversal','USE_REVERSE_TOOL','No se importan reversos sin herramienta contextual');
        const ds=await db.runTransaction(async t=>{await refs(t,uid,o);return candidates(t,uid,o);});
        results.push(ds.length?{rowId:row.rowId,status:'needs_reconciliation',candidates:ds}:{rowId:row.rowId,status:'ready',operation:{...row.operation,source:primary}});
      }catch(e){results.push({rowId:row.rowId,status:'blocked',code:e.code||'INVALID_OPERATION',reason:e.message});}
    }
    const data={userId:uid,version:1,digest,sourceId,rows:results,status:'preview',createdAt:now(),approvedRows:[],results:[]};
    return commit(uid,requestId,{action:'preview_import',sourceId,rows},async t=>{
      const current=await t.get(ref);if(current.exists)assert(current.data().digest===digest,'IDEMPOTENCY_CONFLICT','Lote cambiado');
      return {writes:current.exists?[]:[t=>t.create(ref,data)],result:{batchId:ref.id,digest,approvalPath:`/mcp/reconcile?batchId=${ref.id}`}};
    });
  }

  async function batch(uid,id) {assert(/^[a-f0-9]{64}$/.test(id),'INVALID_ID','ID de lote inválido');const s=await userCol(uid,'importBatches').doc(id).get();assert(s.exists&&s.data().userId===uid&&s.data().sourceType!=='csv','NOT_FOUND','Lote no accesible');return {batchId:id,...s.data()};}
  async function approve(uid,{batchId,expectedVersion,digest,rowIds}) {
    requireEnabled();assert(Array.isArray(rowIds)&&rowIds.length>0&&new Set(rowIds).size===rowIds.length,'INVALID_SELECTION','Selecciona filas únicas');
    const ref=userCol(uid,'importBatches').doc(batchId);
    await db.runTransaction(async t=>{const s=await t.get(ref);assert(s.exists&&s.data().userId===uid&&s.data().sourceType!=='csv','NOT_FOUND','Lote no accesible');const b=s.data();assert(b.version===expectedVersion&&b.digest===digest,'VERSION_CONFLICT','La vista previa cambió');assert(rowIds.every(id=>b.rows.some(r=>r.rowId===id&&r.status==='ready')),'UNRESOLVED_ROWS','No se aprueban filas ambiguas o duplicadas');for(const id of rowIds){const row=b.rows.find(r=>r.rowId===id);if(row.operation?.sourceRows?.length)assert(row.operation.sourceRows.every(s=>rowIds.includes(s.rowId)),'GROUP_APPROVAL_REQUIRED','Aprueba juntas las filas que componen una misma transferencia');}
      t.update(ref,{approvedRows:rowIds,approvalDigest:digest,approvedAt:now(),approvalExpiresAt:now()+15*60000,status:'approved',version:b.version+1});});
    return batch(uid,batchId);
  }
  async function confirm(uid,{batchId,digest}) {
    requireEnabled();const b=await batch(uid,batchId);assert(b.digest===digest&&b.approvalDigest===digest&&b.approvedRows.length&&b.approvalExpiresAt>now(),'HUMAN_APPROVAL_REQUIRED',`Revisa y aprueba en /mcp/reconcile?batchId=${batchId}`);
    const results=[];
    for(const row of b.rows){
      if(!b.approvedRows.includes(row.rowId)){results.push({rowId:row.rowId,status:row.status==='already_imported'?'already_imported':'not_selected',...(row.transactionId?{transactionId:row.transactionId}:{})});continue;}
      try{const r=await create(uid,row.operation,{importApproval:{batchId,digest,version:b.version,rowId:row.rowId}});results.push({rowId:row.rowId,status:'imported',transactionId:r.transactionId,version:r.version,readBackVerified:r.readBackVerified});}
      catch(e){results.push({rowId:row.rowId,status:'error',code:e.code||'WRITE_UNCERTAIN',reason:e.message,requestId:row.operation.requestId,recovery:'get_request_status'});}
    }
    const ref=userCol(uid,'importBatches').doc(batchId);await ref.update({results,status:results.some(r=>r.status==='error')?'partial':'confirmed',lastConfirmedAt:now()});const read=await batch(uid,batchId);assert(canonical(read.results)===canonical(results),'READ_BACK_FAILED','Consulta get_import_batch para recuperar el resultado');return {batchId,results,readBackVerified:true};
  }
  async function reconcile(uid,{requestId,transactionIds,expectedVersions,evidence,kind}) {
    requireEnabled();assert(['same_payment','tax_components','duplicate_documents'].includes(kind)&&transactionIds.length>=2&&transactionIds.length<=10&&new Set(transactionIds).size===transactionIds.length,'INVALID_GROUP','Grupo de conciliación inválido');
    const groupId=fingerprint([uid,requestId]),gr=userCol(uid,'reconciliationGroups').doc(groupId);
    return commit(uid,requestId,{action:'reconcile',transactionIds,expectedVersions,evidence,kind},async t=>{
      const records=[];for(const id of transactionIds){const d=owner(uid,await t.get(txRef(id)));assert(revisionOf(d)===expectedVersions[id],'VERSION_CONFLICT','Un componente cambió');records.push({id,...d});}
      assert(records.every(r=>r.currency&&r.currency===records[0].currency),'CURRENCY_UNCONFIRMED','Confirma moneda de todos los componentes sin inferirla del perfil');
      assert(records.every(r=>r.date===records[0].date),'DATE_MISMATCH','No vincules movimientos de fechas diferentes por importe');
      const parsed=evidence.map(e=>EvidenceInput.parse(e));
      assert(parsed.some(e=>['settlement','statement','receipt','manual_confirmation'].includes(e.kind)&&(!e.assertedStatus||e.assertedStatus==='settled')),'EVIDENCE_REQUIRED','La conciliación requiere prueba suficiente o confirmación explícita del usuario');
      await refs(t,uid,{evidence:parsed,relations:[]});
      const totalMinor=records.reduce((sum,r)=>{assert(r.amountMinor,'LEGACY_RECONCILIATION_REQUIRED','Los registros heredados conservan sus importes originales; confirma su migración antes de agrupar');return sum+BigInt(r.amountMinor);},0n).toString();
      const group={userId:uid,kind,transactionIds,currency:records[0].currency,totalMinor,evidence:parsed,createdAt:now(),createsFinancialTransaction:false};
      return {writes:[t=>t.create(gr,group)],result:{groupId,transactionIds,createsFinancialTransaction:false}};
    });
  }
  async function linkCommitment(uid,{transactionId,expectedVersion,requestId,commitmentId,kind,period,expectedCommitmentFingerprint,allocationIndex}) {
    assert(['recurring','loans'].includes(kind)&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period)&&idOK(commitmentId),'INVALID_COMMITMENT','Tipo,periodo e ID de compromiso inválidos');
    const ref=txRef(transactionId),cr=userCol(uid,kind).doc(commitmentId),lr=userCol(uid,'commitmentPayments').doc(fingerprint([kind,commitmentId,period]));
    return commit(uid,requestId,{action:'link_commitment_payment',transactionId,expectedVersion,commitmentId,kind,period,expectedCommitmentFingerprint,allocationIndex},async t=>{
      const before=owner(uid,await t.get(ref));assert(before.schemaVersion===2&&before.status==='settled'&&['expense','card_payment'].includes(before.operationType),'EVIDENCE_REQUIRED','El pago debe estar liquidado y no revertido');assert(before.version===expectedVersion,'VERSION_CONFLICT','La operación cambió');
      const c=await t.get(cr);assert(c.exists&&(!c.data().userId||c.data().userId===uid),'NOT_FOUND','Compromiso no accesible');assert(fingerprint(c.data())===expectedCommitmentFingerprint,'VERSION_CONFLICT','El compromiso cambió');const d=c.data();
      if(d.cardId)assert(before.cardId===d.cardId,'PAYEE_MISMATCH','El pago no corresponde a la tarjeta vinculada al compromiso');
      assert(d.currency&&d.currency===before.currency,'CURRENCY_UNCONFIRMED','La moneda del compromiso debe estar explícita y coincidir; no se infiere del perfil');assert(before.monthKey===period,'PERIOD_MISMATCH','Confirma la correspondencia del periodo; no se deduce de un evento pasado');
      assert(!d.isDeleted && d.active !== false,'INVALID_COMMITMENT','El compromiso ya no está activo');
      if (kind === 'loans') assert(!loanPaid(d,period),'COMMITMENT_ALREADY_LINKED','La cuota ya consta pagada en la aplicación');
      else {
        const dates=occurrences(d,period);
        assert(dates.length===1,'RECONCILIATION_REQUIRED','Confirma cada vencimiento semanal o quincenal en Freenanzas');
        assert(!dates[0].paid && !dates[0].paidAmount,'COMMITMENT_ALREADY_LINKED','El vencimiento ya tiene pagos en la aplicación');
      }
      const due=String(kind==='loans'?d.cuotaMensual:d.amount);const match=/^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(due);assert(match&&(!match[2]||match[2].length<=before.moneyScale),'RECONCILIATION_REQUIRED','El importe del compromiso requiere conciliación');
      const minor=BigInt(match[1])*10n**BigInt(before.moneyScale)+BigInt((match[2]||'').padEnd(before.moneyScale,'0')||'0');assert(minor>0n&&String(minor)===(allocationIndex===undefined?before.amountMinor:(()=>{const a=before.allocations?.[allocationIndex];assert(a,'INVALID_ALLOCATION','Asignación no accesible');const [w,f='']=a.amount.split('.');return String(BigInt(w)*10n**BigInt(before.moneyScale)+BigInt(f.padEnd(before.moneyScale,'0')||'0'));})()),'AMOUNT_MISMATCH','El enlace exige un pago completo exacto; pagos parciales requieren conciliación');
      assert((before.evidence||[]).some(e=>['settlement','statement','receipt','manual_confirmation'].includes(e.kind)&&(!e.assertedStatus||e.assertedStatus==='settled')),'EVIDENCE_REQUIRED','La programación no es evidencia de pago');await refs(t,uid,before);
      const prior=await t.get(lr);
      if(prior.exists&&prior.data().transactionId!==transactionId){const old=owner(uid,await t.get(txRef(prior.data().transactionId)));assert(old.status==='reversed','COMMITMENT_ALREADY_LINKED','El periodo ya tiene otro pago vigente vinculado');}
      const claims=before.commitmentLinks||[];const matching=claims.find(x=>x.kind===kind&&x.commitmentId===commitmentId&&x.period===period&&x.allocationIndex===allocationIndex);
      if(matching)assert(matching.commitmentFingerprint!==expectedCommitmentFingerprint,'PAYMENT_ALREADY_LINKED','El pago ya está vinculado y no cambió el compromiso');
      const other=claims.filter(x=>x!==matching);
      assert(other.every(x=>allocationIndex!==undefined&&x.allocationIndex!==undefined&&x.allocationIndex!==allocationIndex),'PAYMENT_ALREADY_LINKED','No atribuyas el pago completo o la misma asignación a dos compromisos');

      const paymentFingerprint=fingerprint({operationType:before.operationType,amountMinor:before.amountMinor,currency:before.currency,monthKey:before.monthKey,cardId:before.cardId,allocations:before.allocations||null});
      const link=clean({kind,commitmentId,period,transactionId,currency:before.currency,amountMinor:String(minor),allocationIndex,commitmentFingerprint:expectedCommitmentFingerprint,paymentFingerprint,linkedAt:now()});
      const after={...before,version:before.version+1,commitmentLinks:[...(before.commitmentLinks||[]).filter(x=>!(x.kind===kind&&x.commitmentId===commitmentId&&x.period===period)),link],updatedAt:now()};
      return {writes:[t=>t.set(ref,after),snapshotWrite(ref,after.version,requestId,before,after,'link_commitment_payment'),t=>t.set(lr,{...link,userId:uid})],result:{transactionId,version:after.version,commitmentLinked:true,remindersCreated:0}};
    });
  }
  return {
    get,create,amend,voidOperation,reverse,attach,preview,batch,approve,confirm,reconcile,linkCommitment,
    async requestStatus(uid,requestId){const s=await requestRef(uid,requestId).get();return s.exists?readVerified(uid,{...s.data().result,status:'committed'}):{requestId,status:'not_found',safeToRetrySameRequest:true};},
    async history(uid,id,{limit=25,cursor}={}){await get(uid,id);let q=txRef(id).collection('versions').orderBy('version');if(cursor)q=q.startAfter(Number(cursor));const s=await q.limit(limit+1).get();return {items:s.docs.slice(0,limit).map(d=>({version:d.data().version,action:d.data().action,before:d.data().before?publicRecord(id,d.data().before):null,after:publicRecord(id,d.data().after)})),nextCursor:s.size>limit?String(s.docs[limit-1].data().version):null};},
    async accounts(uid,{limit=25,cursor}={}){let q=userCol(uid,'accounts').orderBy(FieldPath.documentId());if(cursor)q=q.startAfter(cursor);const s=await q.limit(limit+1).get();return {items:s.docs.slice(0,limit).filter(d=>!d.data().userId||d.data().userId===uid).map(d=>({id:d.id,...Object.fromEntries(['name','type','currency'].filter(k=>d.data()[k]!==undefined).map(k=>[k,typeof d.data()[k]==='string'&&!SafeText(160).safeParse(d.data()[k]).success?'[dato sensible omitido]':d.data()[k]]))})),nextCursor:s.size>limit?s.docs[limit-1].id:null};},
    async commitments(uid,{kind='recurring',period,limit=25,cursor}={}){
      assert(['recurring','loans'].includes(kind),'INVALID_COMMITMENT','Tipo de compromiso inválido');
      if(period)assert(/^\d{4}-(?:0[1-9]|1[0-2])$/.test(period),'INVALID_PERIOD','Periodo inválido');
      let q=userCol(uid,kind).orderBy(FieldPath.documentId());if(cursor)q=q.startAfter(cursor);const s=await q.limit(limit+1).get();const items=[];
      const asOf=dayKey(new Date(now())), month=period||asOf.slice(0,7);
      const ownerMatches=doc=>!doc.data().userId||doc.data().userId===uid;
      const owned=doc=>!doc.data().isDeleted&&ownerMatches(doc);
      // Keep legacy recurring documents and payment fingerprints intact. Card
      // schedules are read-only views of the current card snapshot, not debts.
      const cardRows=new Map();
      if(kind==='recurring'){
        const [legacy, cards]=await Promise.all([
          userCol(uid,'recurring').where('type','==','credit_card').orderBy(FieldPath.documentId()).get(),
          userCol(uid,'creditCards').get(),
        ]);
        const schedules=legacy.docs.filter(ownerMatches).map(doc=>({...doc.data(),id:doc.id}));
        const ownedCards=cards.docs.filter(owned).map(doc=>({...doc.data(),id:doc.id}));
        for(const currency of ['DOP','USD']) for(const row of cardCommitments(schedules,ownedCards,month,currency,asOf)){
          cardRows.set(row.currency+'-'+row.id,row);
        }
      }
      const scheduleFor=row=>occurrences(row,month).map(x=>({dueDate:x.date,amount:x.amount,appPaymentRecorded:x.paid,appPaidAmount:x.paidAmount}));
      for(const doc of s.docs.slice(0,limit).filter(owned)){
        const d=doc.data();const fields=kind==='loans'?['nombrePrestamo','cuotaMensual','currency','diaDePago']:['name','amount','currency','startDate','diaDePago','active'];
        const item={id:doc.id,kind,commitmentFingerprint:fingerprint(d),...Object.fromEntries(fields.filter(k=>d[k]!==undefined).map(k=>[k,typeof d[k]==='string'?redactSensitiveText(d[k]):d[k]])),paymentState:'unverified',explanation:'Una fecha o programación no demuestra pago ni deuda vigente'};
        if(period && kind==='loans')item.appPaymentRecorded=loanPaid(d,period);
        if(kind==='recurring' && d.type==='credit_card'){
          const row=cardRows.get((d.currency||'DOP')+'-'+doc.id);
          item.amount=row?.amount??0;
          item.schedule=row?scheduleFor(row):[];
          item.currency=d.currency||'DOP';
          item.cardId=d.cardId;
          item.explanation=row?'Mínimo del estado de cuenta registrado; no prueba deuda ni pago.':'Sin mínimo exigible registrado para este periodo o recordatorio duplicado; no acredita pago.';
          if(row)item.startDate=row.startDate;else delete item.startDate;
        }else if(period && kind==='recurring')item.schedule=scheduleFor(d);
        if(period){const ls=await userCol(uid,'commitmentPayments').doc(fingerprint([kind,doc.id,period])).get();if(ls.exists){try{const op=await get(uid,ls.data().transactionId);item.linkedTransactionId=op.id;const link=ls.data();const current=fingerprint({operationType:op.operationType,amountMinor:op.amountMinor,currency:op.currency,monthKey:op.monthKey,cardId:op.cardId,allocations:op.allocations||null});
          item.paymentState=op.status==='reversed'?'reversed_payment':op.status==='settled'&&['expense','card_payment'].includes(op.operationType)&&link.commitmentFingerprint===fingerprint(d)&&link.paymentFingerprint===current?'evidenced_payment':'needs_reconciliation';}catch{item.paymentState='unverified';}}}
        items.push(item);
      }
      // Card reminders without a stored recurring record (including USD) are
      // not linkable commitments. Return once on the first page, separately.
      const cardReminders=kind==='recurring'&&!cursor?[...cardRows.values()].filter(row=>row.id==='card-'+row.cardId).map(row=>({
        cardId:row.cardId,name:redactSensitiveText(row.name),currency:row.currency,amount:row.amount,schedule:scheduleFor(row),paymentState:'unverified',linkable:false,
      })):[];
      return {items,nextCursor:s.size>limit?s.docs[limit-1].id:null,...(cardReminders.length?{cardReminders}:{})};
    },

  };
}
