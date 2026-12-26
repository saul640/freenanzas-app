import { z } from 'zod';
import { OperationInput, EvidenceInput, DomainError } from './accounting-domain.js';
export const ACCOUNTING_SCOPES = ['transactions:read','transactions:write','accounts:read','commitments:read','imports:write'];
const id=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),uuid=z.string().uuid(),version=z.number().int().nonnegative();
const page={limit:z.number().int().min(1).max(100).default(25),cursor:id.optional()};
const target={transactionId:id,expectedVersion:version,requestId:uuid};
const evidence=z.array(EvidenceInput).min(1).max(10);
const response = data => ({content:[{type:'text',text:JSON.stringify(data)}]});
export function needScopes(identity,scopes,origin='https://freenanzas-app.web.app'){
  const missing=scopes.filter(s=>!identity.scope.split(' ').includes(s));
  if(!missing.length)return null;
  return {isError:true,content:[{type:'text',text:JSON.stringify({error:{code:'INSUFFICIENT_SCOPE',requiredScopes:missing,approvalUrl:origin+'/mcp/connect',message:'Revisa y aprueba los permisos exactos desde Freenanzas. La conexión actual conserva sus permisos.'}})}],_meta:{'mcp/www_authenticate':[`Bearer error="insufficient_scope", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scopes.join(' ')}"`]}};
}
export function registerAccountingTools(server,{identity,repository,origin,audit=async()=>{}}){
  const register=(name,description,schema,scopes,fn)=>server.registerTool(name,{description,inputSchema:schema,
    annotations:{readOnlyHint:!scopes.some(s=>s.endsWith(':write')),destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{securitySchemes:[{type:'oauth2',scopes}]}},async args=>{
      const denied=needScopes(identity,scopes,origin);if(denied)return denied;
      try{const data=await fn(args);try{await audit({tool:name,outcome:'success',grantId:identity.grantId});}catch{}return response(data);}
      catch(e){try{await audit({tool:name,outcome:'error',grantId:identity.grantId});}catch{}return {isError:true,content:[{type:'text',text:JSON.stringify({error:{code:e instanceof DomainError?e.code:'WRITE_UNCERTAIN',message:e instanceof DomainError?e.message:'Consulta get_request_status con el requestId antes de reintentar.',...(args.requestId?{requestId:args.requestId,recovery:'get_request_status'}:{})}})}]};}
    });
  register('get_transaction','Consulta una operación propia por ID; un registro heredado sin moneda explícita se devuelve como no conciliado.',z.object({transactionId:id}).strict(),['transactions:read'],a=>repository.get(identity.uid,a.transactionId));
  register('get_request_status','Recupera si un requestId ya se confirmó. Consulta esto tras errores o timeouts antes de repetir la escritura.',z.object({requestId:uuid}).strict(),['transactions:read'],a=>repository.requestStatus(identity.uid,a.requestId));
  register('get_transaction_history','Consulta revisiones inmutables de una operación propia por páginas.',z.object({transactionId:id,...page}).strict(),['transactions:read'],a=>repository.history(identity.uid,a.transactionId,a));
  register('correct_transaction','Corrige una operación con versión esperada y motivo; conserva historial. Clasificación, moneda y liquidación heredadas deben confirmarse con evidencia.',z.object({...target,operation:z.object(Object.fromEntries(Object.entries(OperationInput.shape).filter(([key])=>key!=='requestId'))).strict(),reason:z.string().min(10).max(160)}).strict(),['transactions:write'],a=>repository.amend(identity.uid,a));
  register('attach_evidence','Asocia referencias privadas y valores documentales sin reemplazar comprobantes anteriores ni inferir liquidación.',z.object({...target,evidence}).strict(),['transactions:write'],a=>repository.attach(identity.uid,a));
  register('void_transaction','Anula un registro pendiente o autorizado conservando historial. Para una operación liquidada utiliza reverse_operation.',z.object({...target,reason:z.string().min(5).max(160)}).strict(),['transactions:write'],a=>repository.voidOperation(identity.uid,a));
  register('reverse_operation','Registra un reverso completo vinculado con evidencia, conservando el asiento original y su efecto histórico. No ejecuta reembolsos ni pagos.',z.object({...target,date:OperationInput.shape.date,evidence,reason:z.string().min(5).max(160)}).strict(),['transactions:write'],a=>repository.reverse(identity.uid,a));
  register('list_accounts','Consulta referencias internas de cuentas propias y su moneda; nunca devuelve números completos ni realiza movimientos bancarios.',z.object(page).strict(),['accounts:read'],a=>repository.accounts(identity.uid,a));
  register('list_commitments','Consulta compromisos registrados. La programación, la fecha pasada o un recurrente no prueban pago ni deuda; no crea recordatorios.',z.object({...page,kind:z.enum(['recurring','loans']).default('recurring'),period:z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/).optional()}).strict(),['commitments:read'],a=>repository.commitments(identity.uid,a));
  register('link_commitment_payment','Vincula un pago completo liquidado y documentado a un compromiso propio del periodo confirmado; no cambia su agenda ni presupone deuda y no crea recordatorios.',z.object({...target,commitmentId:id,kind:z.enum(['recurring','loans']),period:z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),expectedCommitmentFingerprint:z.string().regex(/^[a-f0-9]{64}$/),allocationIndex:z.number().int().min(0).optional()}).strict(),['transactions:write','commitments:read'],a=>repository.linkCommitment(identity.uid,a));
  register('preview_import','Guarda vista previa de hasta 25 filas. Cada operation requiere su propio requestId UUID estable, distinto del requestId del lote. Bloquea datos no confirmados, duplicados y fuentes ya vinculadas. No crea operaciones ni modifica el archivo de origen.',z.object({requestId:uuid,sourceId:id,rows:z.array(z.object({rowId:id,confirmed:z.boolean().default(false),operation:OperationInput}).strict()).min(1).max(25)}).strict(),['imports:write','transactions:read'],a=>repository.preview(identity.uid,a));
  register('get_import_batch','Recupera la vista previa y resultados individuales de un lote propio.',z.object({batchId:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),['imports:write','transactions:read'],a=>repository.batch(identity.uid,a.batchId));
  register('confirm_import','Confirma solo filas aprobadas previamente por el usuario en la pantalla segura de Freenanzas. Reintentos recuperan los mismosIDs; errores devuelven resultado por fila.',z.object({batchId:z.string().regex(/^[a-f0-9]{64}$/),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),['imports:write','transactions:write'],a=>repository.confirm(identity.uid,a));
  register('reconcile_transactions','Vincula operaciones propias con pruebas como componentes de una misma transferencia o documentos duplicados; no crea un segundo gasto ni modifica pagos bancarios.',z.object({requestId:uuid,transactionIds:z.array(id).min(2).max(10),expectedVersions:z.record(z.string(),version),kind:z.enum(['same_payment','tax_components','duplicate_documents']),evidence}).strict(),['transactions:write'],a=>repository.reconcile(identity.uid,a));
}
