import McpPrivateEvidence from './McpPrivateEvidence';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import McpConnections from './McpConnections';

const buttonClass = 'w-full rounded-xl px-4 py-3 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:opacity-50';
const statusLabels = { ready: 'Lista para revisión', already_imported: 'Ya importada', blocked: 'Bloqueada', needs_reconciliation: 'Necesita conciliación' };
const labels = new Map(Object.entries({
    expense: 'Gasto', income: 'Ingreso', withdrawal: 'Retiro', transfer: 'Transferencia',
    card_payment: 'Pago de tarjeta', reversal: 'Reversión', adjustment: 'Ajuste',
    cash: 'Efectivo', card: 'Tarjeta', pending: 'Pendiente', authorized: 'Autorizada',
    settled: 'Liquidada', reversed: 'Revertida', voided: 'Anulada', same_payment: 'Mismo pago',
    tax_of: 'Impuesto de', settles: 'Liquida', reverses: 'Revierte',
    drive: 'Google Drive', gmail: 'Gmail', storage: 'Almacenamiento privado', manual: 'Manual',
    invoice: 'Factura', receipt: 'Recibo', approval_notice: 'Aviso de aprobación',
    settlement: 'Liquidación', statement: 'Estado de cuenta', manual_confirmation: 'Confirmación manual',
    source_row: 'Fila de origen',
}));
const label = code => labels.get(code) ?? code;
const rowCount = count => count === 1 ? '1 fila' : count + ' filas';

function missingLinkedRows(rows, selected) {
    const checked = new Set(selected);
    const missing = new Set();
    for (const row of rows) {
        if (!checked.has(row.rowId)) continue;
        for (const source of row.operation?.sourceRows || []) {
            if (!checked.has(source.rowId)) missing.add(source.rowId);
        }
    }
    return [...missing];
}

const safeMessages = {
    GROUP_APPROVAL_REQUIRED: 'Selecciona juntas las filas de cada movimiento o desmarca ese movimiento.',
    NOT_FOUND: 'No encontramos este lote en tu cuenta.',
    BATCH_NOT_FOUND: 'No encontramos este lote en tu cuenta.',
    VERSION_CONFLICT: 'El lote cambió. Actualiza la vista y revisa de nuevo las filas.',
    STALE_BATCH: 'El lote cambió. Actualiza la vista y revisa de nuevo las filas.',
    DIGEST_MISMATCH: 'El contenido del lote cambió. Actualiza la vista antes de aprobar.',
    APPROVAL_EXPIRED: 'La aprobación caducó. Revisa de nuevo el lote.',
    FORBIDDEN: 'Esta cuenta no tiene acceso a este lote.',
    INVALID_SELECTION: 'Selecciona al menos una fila lista, sin repeticiones.',
    UNRESOLVED_ROWS: 'Hay filas ambiguas o duplicadas. Actualiza el lote y selecciona únicamente las filas listas.',
    HUMAN_APPROVAL_REQUIRED: 'La aprobación no está vigente. Revisa de nuevo el lote.',
};

async function batchApi(path, user, options = {}) {
    const token = await user.getIdToken();
    const response = await fetch(path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store' });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) {
        const code = body?.domain?.code || body?.error?.code || body?.code;
        throw new Error(safeMessages[code] || 'No pudimos completar la solicitud. Actualiza la vista y vuelve a intentarlo.');
    }
    const batch = body.batch || body;
    if (!Array.isArray(batch.rows) || !batch.digest || batch.version === undefined) throw new Error('La respuesta del lote está incompleta. Vuelve a cargarlo.');
    return batch;
}

function snapshotKey(user, batchId, batch) {
    return batch ? `${user?.uid}:${batchId}:${batch.version}:${batch.digest}` : '';
}

export default function McpImportApproval() {
    const { currentUser } = useAuth();
    const location = useLocation();
    const batchId = new URLSearchParams(location.search).get('batchId') || '';
    const validId = /^[a-f0-9]{64}$/.test(batchId);
    const active = useRef({ uid: currentUser?.uid, batchId });
    const [loaded, setLoaded] = useState(null);
    const batch = loaded?.owner === currentUser?.uid && loaded?.batchId === batchId ? loaded.batch : null;
    const [selection, setSelection] = useState({ key: '', rowIds: [] });
    const key = snapshotKey(currentUser, batchId, batch);
    const selected = selection.key === key ? selection.rowIds : [];
    const missing = missingLinkedRows(batch?.rows || [], selected);
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState({ key: '', error: '', notice: '' });
    const [refresh, setRefresh] = useState(0);
    const viewKey = `${currentUser?.uid}:${batchId}`;

    useEffect(() => {
        active.current = { uid: currentUser?.uid, batchId };
        if (!currentUser || !validId) return;
        let cancelled = false;
        const user = currentUser;
        batchApi(`/oauth/imports/${batchId}`, user).then(value => {
            if (!cancelled) setLoaded({ owner: user.uid, batchId, batch: value });
        }).catch(error => {
            if (!cancelled) setFeedback({ key: `${user.uid}:${batchId}`, error: error.message, notice: '' });
        });
        return () => { cancelled = true; };
    }, [currentUser, batchId, validId, refresh]);

    function reload() {
        setLoaded(null);
        setSelection({ key: '', rowIds: [] });
        setFeedback({ key: viewKey, error: '', notice: '' });
        setRefresh(value => value + 1);
    }

    async function approve() {
        const user = currentUser;
        const snapshot = batch;
        const rowIds = selected.filter(id => snapshot?.rows.some(row => row.rowId === id && row.status === 'ready'));
        if (!user || !snapshot || !rowIds.length || missing.length || busy) return;
        setBusy(true);
        setFeedback({ key: viewKey, error: '', notice: '' });
        try {
            const updated = await batchApi(`/oauth/imports/${batchId}/approve`, user, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedVersion: snapshot.version, digest: snapshot.digest, rowIds }),
            });
            if (active.current.uid !== user.uid || active.current.batchId !== batchId) return;
            setLoaded({ owner: user.uid, batchId, batch: updated });
            setSelection({ key: '', rowIds: [] });
            setFeedback({ key: viewKey, error: '', notice: `Aprobación manual confirmada para ${rowCount(rowIds.length)}. Tienes 15 minutos para pedirle al asistente que confirme la importación con confirm_import. Aún no se ha creado ningún movimiento.` });
        } catch (error) {
            if (active.current.uid === user.uid && active.current.batchId === batchId) {
                setLoaded(null);
                setSelection({ key: '', rowIds: [] });
                setFeedback({ key: viewKey, error: error.message, notice: '' });
            }
        } finally { setBusy(false); }
    }

    if (!currentUser) return <McpConnections loginOnly purposeNote="Inicia sesión para revisar el lote y aprobar únicamente las filas que selecciones. La aprobación no crea registros ni ejecuta pagos." />;
    const approvedRows = Array.isArray(batch?.approvedRows) ? batch.approvedRows.map(row => typeof row === 'string' ? row : row.rowId) : [];
    return <div className="min-h-screen px-5 py-8 text-gray-900 dark:text-gray-100">
        <Link to="/mcp/connect" className="text-sm text-emerald-700 underline dark:text-emerald-400">Asistentes conectados</Link>
        <h1 className="mt-6 text-2xl font-bold">Revisar lote contable</h1>
        <McpPrivateEvidence key={currentUser.uid} user={currentUser} />
        <p className="mt-3 text-sm">Selecciona las filas listas que deseas aprobar. La aprobación corresponde a esta versión y su contenido exacto, y dura 15 minutos.</p>
        <p className="mt-3 text-sm">Aprobar no crea registros, no ejecuta transferencias ni cargos a tarjetas. Después, el cliente debe confirmar la importación con los permisos imports:write y transactions:write.</p>
        {!validId && <p role="alert" className="mt-4 text-red-700 dark:text-red-300">El identificador del lote no es válido.</p>}
        {feedback.key === viewKey && feedback.error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{feedback.error}</p>}
        {feedback.key === viewKey && feedback.notice && <p role="status" className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">{feedback.notice}</p>}
        {validId && !batch && !(feedback.key === viewKey && feedback.error) && <p role="status" className="mt-6">Cargando lote…</p>}
        {batch && <>
            <dl className="mt-6 space-y-2 break-all rounded-xl bg-gray-50 p-4 text-xs dark:bg-slate-800"><dt className="font-semibold">Lote</dt><dd>{batchId}</dd><dt className="font-semibold">Versión</dt><dd>{batch.version}</dd><dt className="font-semibold">Huella del contenido</dt><dd>{batch.digest}</dd><dt className="font-semibold">Referencia privada de origen</dt><dd>{batch.sourceId || 'No indicada'}</dd></dl>
            <p className="mt-4 text-sm">Las filas ya importadas, bloqueadas o pendientes de conciliación no se aprueban. Cada importe conserva su moneda.</p>
            {typeof batch.approvalExpiresAt === 'number' && <p className="mt-3 text-sm">La aprobación registrada vence: {new Date(batch.approvalExpiresAt).toLocaleString('es-DO')}. Para confirmar, el servidor comprueba su vigencia.</p>}
            <fieldset disabled={busy} className="mt-5 min-w-0 space-y-4"><legend className="mb-3 font-semibold">Filas del lote</legend>{batch.rows.map(row => {
                const operation = row.operation || {};
                const sourcePart=operation.sourceRows?.find(source=>source.rowId===row.rowId);
                const allocation=sourcePart?.allocationIndex!==undefined?operation.allocations?.[sourcePart.allocationIndex]:null;
                const amount = allocation?.amount ?? operation.amountDecimal ?? operation.amount ?? row.amount;
                const currency = operation.currency ?? row.currency;
                const ready = row.status === 'ready';
                return <article key={row.rowId} className="rounded-2xl border border-gray-200 p-4 [overflow-wrap:anywhere] dark:border-slate-700">
                    <label className="flex items-start gap-3"><input type="checkbox" disabled={!ready} checked={ready && selected.includes(row.rowId)} onChange={event => setSelection({ key, rowIds: event.target.checked ? [...selected, row.rowId] : selected.filter(id => id !== row.rowId) })} className="mt-1" /><span className="min-w-0 font-semibold">{row.rowId}</span></label>
                    <p className="mt-2 font-medium">{amount === undefined || amount === null ? 'Importe no disponible' : String(amount)} {currency || '(moneda no disponible)'}</p>
                    {operation.sourceRows?.length>1&&<p className="mt-1 text-xs">Comparte un único registro de {operation.amount} {operation.currency} con {operation.sourceRows.map(s=>s.rowId).join(', ')}. Selecciona juntas las filas del movimiento. El total se cuenta una sola vez.</p>}
                    <p className="mt-2 text-sm">{statusLabels[row.status] || 'Estado no reconocido: no aprobable'}</p>
                    {operation.concept && <p className="mt-2 break-words text-sm">Concepto: {operation.concept}</p>}
                    {operation.operationType && <p className="mt-1 text-sm">Tipo de movimiento · {label(operation.operationType)}</p>}
                    {operation.merchant && <p className="mt-1 break-words text-sm">Comercio o beneficiario: {operation.merchant}</p>}
                    {operation.time && <p className="mt-1 text-sm">Hora: {operation.time}</p>}
                    {operation.reference && <p className="mt-1 break-all text-xs">Referencia: {operation.reference}</p>}
                    {['accountId','cardId','sourceAccountId','destinationAccountId','adjustmentDirection','linkedOperationId'].filter(field=>operation[field]).map(field=><p key={field} className="mt-1 break-all text-xs">{{accountId:'Cuenta interna',cardId:'Tarjeta interna',sourceAccountId:'Cuenta de origen',destinationAccountId:'Cuenta de destino',adjustmentDirection:'Dirección del ajuste',linkedOperationId:'Operación vinculada'}[field]} · {field === 'adjustmentDirection' ? label(operation[field]) : operation[field]}</p>)}
                    {Array.isArray(operation.allocations) && operation.allocations.length>0 && <details className="mt-2 text-xs"><summary>Desglose sin duplicar el total</summary><ul>{operation.allocations.map((part,index)=><li key={index}>{part.amount} {operation.currency} · {part.category} · {part.concept}</li>)}</ul></details>}
                    {Array.isArray(operation.relations) && operation.relations.length>0 && <details className="mt-2 text-xs"><summary>Relaciones contables</summary><ul>{operation.relations.map((relation,index)=><li key={index} className="break-all">{label(relation.kind)} · {relation.operationId}</li>)}</ul></details>}
                    {operation.category && <p className="mt-1 text-sm">Categoría: {operation.category}</p>}
                    {operation.paymentMethod && <p className="mt-1 text-sm">Método de pago · {label(operation.paymentMethod)}</p>}
                    {operation.date && <p className="mt-1 text-sm">Fecha: {operation.date}</p>}
                    {operation.status && <p className="mt-1 text-sm">Estado de la operación · {label(operation.status)}</p>}
                    {row.reason && <p className="mt-2 break-words text-sm">{row.reason}</p>}
                    {row.code && <p className="mt-1 break-all text-xs">Código: {row.code}</p>}
                    {row.transactionId && <p className="mt-2 break-all text-xs">Registro relacionado: {row.transactionId}</p>}
                    {Array.isArray(row.candidates) && row.candidates.length > 0 && <p className="mt-2 text-xs">Coincidencias posibles: {row.candidates.length}. Requieren conciliación previa.</p>}
                    {Array.isArray(operation.evidence) && operation.evidence.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer">Referencias privadas de evidencia ({operation.evidence.length})</summary><ul className="mt-2 space-y-2">{operation.evidence.map((evidence, index) => <li key={index} className="break-all">{label(evidence.provider)} · {label(evidence.kind)} · <code>{evidence.reference}</code>{evidence.amount !== undefined && <span> — {evidence.amount} {evidence.currency || '(moneda no indicada)'}</span>}</li>)}</ul></details>}
                    {approvedRows.includes(row.rowId) && <p className="mt-2 text-sm">Incluida en la aprobación registrada del lote. La aprobación no acredita importación.</p>}
                </article>;
            })}</fieldset>
            <div role="status" className="mt-4 text-sm">
                <p>{selected.length === 1 ? '1 fila seleccionada' : rowCount(selected.length) + ' seleccionadas'}. Revisa los importes, monedas y estados antes de aprobar.</p>
                {missing.length > 0 && <p className="mt-2 break-all rounded-xl bg-amber-50 p-3 text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                    {missing.length === 1 ? 'Falta la fila ' : 'Faltan las filas '}{missing.join(', ')}. Selecciona todas las filas del mismo movimiento o desmarca las relacionadas.
                </p>}
            </div>
            <button type="button" disabled={busy || !selected.length || missing.length > 0} onClick={approve} className={`${buttonClass} mt-4 bg-emerald-700 text-white`}>{busy ? 'Procesando…' : 'Aprobar selección durante 15 minutos'}</button>
        </>}
        {validId && <button type="button" disabled={busy} onClick={reload} className={`${buttonClass} mt-3 border border-gray-300 dark:border-slate-600`}>Actualizar lote</button>}
    </div>;
}
