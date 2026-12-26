import { useRef, useState } from 'react';

// Keyed by uid by the caller: switching accounts clears drafts and results.
export default function McpPrivateEvidence({ user }) {
    const [text, setText] = useState('');
    const [accepted, setAccepted] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const inFlight = useRef(false);
    async function save() {
        if (!accepted || inFlight.current) return;
        inFlight.current = true;
        setBusy(true); setError(''); setResult(null);
        try {
            const token = await user.getIdToken();
            const response = await fetch('/oauth/evidence/private-copy', {
                method: 'POST', credentials: 'omit', cache: 'no-store',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ text, accepted: true }),
            });
            const value = await response.json();
            if (!response.ok || !value.evidence?.sha256) throw new Error('save_failed');
            setResult(value.evidence); setText(''); setAccepted(false);
        } catch { setError('No se confirmó la copia. Si hubo un corte, puedes repetir exactamente el mismo texto: no se duplica. Comprueba también que esta función esté habilitada.'); }
        finally { inFlight.current = false; setBusy(false); }
    }
    return <details className="mt-6 rounded-xl border p-4">
        <summary className="cursor-pointer font-semibold">Preparar copia privada de un aviso</summary>
        <p className="mt-3 text-sm">Pega solo una reproducción mínima del aviso de autorización que has revisado. Se guardará en tu cuenta de Freenanzas. No incluyas contraseñas, números completos de tarjetas o cuentas, ni datos de otras personas.</p>
        <p className="mt-3 text-sm">Esta copia no es una factura fiscal ni verifica el emisor, Gmail o Drive. Tampoco acredita liquidación. No registra gastos ni aprueba importaciones.</p>
        <fieldset disabled={busy}>
            <label className="mt-3 block text-sm">Texto revisado<textarea className="mt-2 w-full rounded border p-2 text-black" rows={5} maxLength={8000} value={text} onChange={event => { setText(event.target.value); setAccepted(false); setResult(null); setError(''); }} /></label>
            <label className="mt-3 flex gap-2 text-sm"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />He revisado esta reproducción y autorizo guardar este texto concreto de forma privada en Freenanzas. Entiendo que solo respalda un aviso de autorización.</label>
            <button type="button" className="mt-3 rounded bg-emerald-700 px-4 py-2 text-white disabled:opacity-50" disabled={busy || !accepted || text.trim().length < 20 || new TextEncoder().encode(text).length > 8000} onClick={save}>{busy ? 'Guardando…' : 'Guardar copia privada'}</button>
            <button type="button" className="mt-3 ml-3 rounded border px-4 py-2 disabled:opacity-50" disabled={busy || (!text && !accepted && !error)} onClick={() => { setText(''); setAccepted(false); setError(''); }}>Descartar texto local</button>
        </fieldset>
        <p className="mt-2 text-xs">Descartar borra solo este formulario; no elimina una copia que el servidor ya pudiera haber guardado.</p>
        {error && <p role="alert" className="mt-3 text-sm">{error}</p>}
        {result && <div role="status" translate="no" className="mt-3 break-all text-sm"><p>Copia guardada. Comparte estos datos con tu asistente para preparar una nueva vista previa. Las referencias externas no verificadas siguen bloqueadas. No se ha creado ningún gasto.</p><p>Proveedor: {result.provider}</p><p>Referencia: {result.reference}</p><p>SHA-256: {result.sha256}</p><p>Tipo: approval_notice. Estado: authorized.</p></div>}
    </details>;
}
