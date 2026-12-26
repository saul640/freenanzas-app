import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

const PENDING_REQUEST_KEY = 'freenanzas.mcp.pending-request';
const buttonClass = 'w-full rounded-xl px-4 py-3 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed';
const scopeLabels = {
    'finance:read': 'Consultar tus datos financieros',
    'finance:write': 'Registrar ingresos y gastos en efectivo',
    'transactions:read': 'Consultar operaciones, historial y estado de solicitudes',
    'transactions:write': 'Registrar, corregir, revertir o anular movimientos; adjuntar evidencias y conciliar',
    'accounts:read': 'Consultar cuentas internas sin números completos',
    'commitments:read': 'Consultar compromisos y calendarios existentes; no implica que estén pagados',
    'imports:write': 'Preparar y confirmar lotes de importación con aprobación humana previa',
};
const accountingScopes = ['transactions:read', 'transactions:write', 'accounts:read', 'commitments:read', 'imports:write'];

async function api(path, user, options = {}) {
    const headers = { ...options.headers };
    if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
    const response = await fetch(path, { ...options, headers, credentials: 'omit', cache: 'no-store' });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error('No pudimos completar la solicitud. Vuelve a intentarlo.');
    return data;
}

function scopes(value) {
    return Array.isArray(value) ? value : String(value || '').split(/\s+/).filter(Boolean);
}

function callbackAddress(value) {
    try {
        const url = new URL(value);
        return url.origin;
    } catch {
        return 'Dirección no disponible';
    }
}

export default function McpConnections({ loginOnly = false, purposeNote = '' }) {
    const { currentUser, login, loginWithGoogle } = useAuth();
    const location = useLocation();
    const activeUserId = useRef(currentUser?.uid);
    const [request] = useState(() => {
        if (loginOnly) return '';
        const query = location.search.slice(1);
        if (new URLSearchParams(query).has('client_id')) return query;
        // Google redirect can return to the same page without its OAuth query.
        try {
            const saved = sessionStorage.getItem(PENDING_REQUEST_KEY);
            if (!saved) return '';
            const pending = JSON.parse(saved);
            const age = Date.now() - pending.savedAt;
            return age >= 0 && age < 10 * 60 * 1000 && typeof pending.query === 'string' ? pending.query : '';
        } catch { return ''; }
    });
    const [metadata, setMetadata] = useState(null);
    const [connectionData, setConnectionData] = useState({ owner: null, items: [], nextCursor: null });
    const connections = connectionData.owner === currentUser?.uid ? connectionData.items : [];
    const nextCursor = connectionData.owner === currentUser?.uid ? connectionData.nextCursor : null;
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [upgrade, setUpgrade] = useState({ owner: null, id: null, selected: [] });

    useEffect(() => {
        activeUserId.current = currentUser?.uid;
        let active = true;
        async function load() {
            try {
                if (request) {
                    const data = await api(`/oauth/request?${request}`);
                    if (active) setMetadata(data);
                } else if (currentUser && !loginOnly) {
                    const data = await api('/oauth/connections', currentUser);
                    if (active) setConnectionData({ owner: currentUser.uid, items: data.connections || [], nextCursor: data.nextCursor || null });
                }
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }
        }
        load();
        return () => { active = false; };
    }, [request, currentUser, loginOnly]);

    async function extendScopes(connection) {
        const user = currentUser;
        if (!user || busy || upgrade.owner !== user.uid || upgrade.id !== connection.id || !upgrade.selected.length) return;
        const selected = upgrade.selected.filter(scope => accountingScopes.includes(scope) && !scopes(connection.scope).includes(scope));
        if (!selected.length) return;
        setBusy(true);
        setError('');
        try {
            const data = await api(`/oauth/connections/${encodeURIComponent(connection.id)}/scopes`, user, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scopes: selected }),
            });
            if (activeUserId.current !== user.uid) return;
            setConnectionData(previous => previous.owner === user.uid ? { ...previous, items: previous.items.map(item => item.id === connection.id ? { ...item, scope: data.scope } : item) } : previous);
            setUpgrade({ owner: null, id: null, selected: [] });
            setNotice('Permisos seleccionados autorizados. La duración de la conexión se mantiene.');
        } catch (err) {
            if (activeUserId.current === user.uid) setError(err.message);
        } finally { setBusy(false); }
    }

    async function signIn(event) {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
            await login(email, password);
            setPassword('');
        } catch {
            setError('No pudimos iniciar sesión. Revisa tu correo y contraseña.');
        } finally { setBusy(false); }
    }

    async function signInGoogle() {
        setBusy(true);
        setError('');
        try {
            if (request) sessionStorage.setItem(PENDING_REQUEST_KEY, JSON.stringify({ query: request, savedAt: Date.now() }));
            const result = await loginWithGoogle();
            if (result) sessionStorage.removeItem(PENDING_REQUEST_KEY);
        } catch {
            sessionStorage.removeItem(PENDING_REQUEST_KEY);
            setError('No pudimos completar el acceso con Google. Vuelve a intentarlo.');
        } finally { setBusy(false); }
    }

    async function decide(approved) {
        setBusy(true);
        setError('');
        try {
            const data = await api('/oauth/approve', currentUser, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ request, approved }),
            });
            const destination = new URL(data.redirect_url);
            if (destination.protocol !== 'https:' && !(destination.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(destination.hostname))) {
                throw new Error('La dirección de regreso no es válida.');
            }
            sessionStorage.removeItem(PENDING_REQUEST_KEY);
            window.location.assign(destination.href);
        } catch (err) {
            setError(err.message);
            setBusy(false);
        }
    }

    async function loadMoreConnections() {
        if (!currentUser || !nextCursor || busy) return;
        const user = currentUser;
        setBusy(true);
        setError('');
        try {
            const page = await api(`/oauth/connections?cursor=${encodeURIComponent(nextCursor)}`, user);
            if (activeUserId.current !== user.uid) return;
            setConnectionData(data => data.owner === user.uid ? {
                owner: user.uid,
                items: [...new Map([...data.items, ...(page.connections || [])].map(item => [item.id, item])).values()],
                nextCursor: page.nextCursor || null,
            } : data);
        } catch (err) {
            if (activeUserId.current === user.uid) setError(err.message);
        } finally { setBusy(false); }
    }

    async function revoke(id) {
        setBusy(true);
        setError('');
        try {
            await api(`/oauth/connections/${encodeURIComponent(id)}`, currentUser, { method: 'DELETE' });
            setConnectionData(data => ({ ...data, items: data.items.filter(item => item.id !== id) }));
            setNotice('Conexión revocada. Ese cliente ya no puede acceder a tu cuenta.');
        } catch (err) { setError(err.message); }
        finally { setBusy(false); }
    }

    return (
        <div className="min-h-screen px-5 py-8 text-gray-900 dark:text-gray-100">
            <Link reloadDocument to="/profile" className="inline-flex py-2 text-sm text-emerald-700 dark:text-emerald-400 hover:underline focus-visible:outline focus-visible:outline-2">← Volver a mi perfil</Link>
            <div className="mt-6 rounded-3xl border border-gray-100 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
                <span className="material-symbols-rounded mb-3 text-3xl text-emerald-600" aria-hidden="true">hub</span>
                <h1 className="text-2xl font-bold">{loginOnly ? 'Iniciar sesión en Freenanzas' : request ? 'Conectar con tu asistente de IA' : 'Asistentes conectados'}</h1>
                {purposeNote && <p className="mt-3 text-sm leading-relaxed">{purposeNote}</p>}
                <p className="mt-3 text-sm leading-relaxed text-gray-600 dark:text-gray-300">{request ? 'Entra con tu cuenta habitual de Freenanzas y revisa el acceso que solicita este cliente.' : 'Administra qué clientes de IA pueden acceder a tus datos de Freenanzas.'}</p>
                {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
                {notice && <p role="status" className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">{notice}</p>}
                {loading ? <p role="status" className="mt-6 animate-pulse text-sm">Comprobando conexión…</p> : null}
                {!currentUser && <form onSubmit={signIn} className="mt-6 space-y-4">
                    <div><label htmlFor="mcp-email" className="mb-1 block text-sm font-medium">Correo electrónico</label><input id="mcp-email" type="email" required autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} className="w-full rounded-xl border border-gray-300 bg-transparent px-3 py-3 focus:border-emerald-600 focus:outline-none dark:border-slate-600" /></div>
                    <div><label htmlFor="mcp-password" className="mb-1 block text-sm font-medium">Contraseña</label><input id="mcp-password" type="password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} className="w-full rounded-xl border border-gray-300 bg-transparent px-3 py-3 focus:border-emerald-600 focus:outline-none dark:border-slate-600" /></div>
                    <button disabled={busy} className={`${buttonClass} bg-emerald-700 text-white hover:bg-emerald-800 active:bg-emerald-900`}>{busy ? 'Procesando…' : 'Iniciar sesión'}</button>
                    <button type="button" disabled={busy} onClick={signInGoogle} className={`${buttonClass} border border-gray-300 hover:bg-gray-50 active:bg-gray-100 dark:border-slate-600 dark:hover:bg-slate-700 dark:active:bg-slate-600`}>Continuar con Google</button>
                    <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">Tu contraseña se usa para iniciar sesión en Freenanzas. El asistente de IA no la recibe.</p>
                </form>}
                {currentUser && <p className="mt-5 break-all text-sm text-gray-600 dark:text-gray-300">Cuenta: {currentUser.email || 'Tu cuenta de Freenanzas'}</p>}
                {request && metadata && <section className="mt-6 space-y-4" aria-label="Acceso solicitado">
                    <div className="rounded-2xl bg-gray-50 p-4 dark:bg-slate-900">
                        <h2 className="break-words font-semibold">{metadata.client_name || metadata.client_id}</h2>
                        <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-300">El nombre lo proporciona el cliente y no acredita su identidad. Autoriza solo si tú iniciaste esta conexión y reconoces la dirección de regreso.</p>
                        <p className="mt-3 break-all text-xs"><strong>Regresarás a:</strong> {callbackAddress(metadata.redirect_uri)}</p>
                        <p className="mt-1 break-all text-xs text-gray-500 dark:text-gray-400">{metadata.redirect_uri}</p>
                    </div>
                    <div><h2 className="font-semibold">Permisos solicitados</h2><ul className="mt-2 list-disc space-y-2 pl-5 text-sm">{scopes(metadata.scope).map(scope => <li key={scope} className="break-words">{scopeLabels[scope] || scope}</li>)}</ul></div>
                    <p className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">Los datos que compartas podrán ser tratados por ese servicio de IA. Puedes retirar su acceso desde esta pantalla cuando quieras.</p>
                    {currentUser && <div className="space-y-3"><button type="button" disabled={busy || loading} onClick={() => decide(true)} className={`${buttonClass} bg-emerald-700 text-white hover:bg-emerald-800 active:bg-emerald-900`}>{busy ? 'Procesando…' : 'Autorizar conexión'}</button><button type="button" disabled={busy} onClick={() => decide(false)} className={`${buttonClass} border border-gray-300 hover:bg-gray-50 active:bg-gray-100 dark:border-slate-600 dark:hover:bg-slate-700 dark:active:bg-slate-600`}>Rechazar</button></div>}
                </section>}
                {!loginOnly && !request && currentUser && !loading && <section className="mt-6 space-y-4" aria-label="Conexiones activas">
                    {connections.length === 0 ? <p className="rounded-xl bg-gray-50 p-4 text-sm dark:bg-slate-900">No tienes asistentes conectados. Para añadir uno, inicia la conexión a Freenanzas desde tu cliente de IA compatible.</p> : connections.map(connection => <article key={connection.id} className="rounded-2xl border border-gray-200 p-4 dark:border-slate-600"><h2 className="break-words font-semibold">{connection.clientName || 'Cliente de IA'}</h2><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-gray-300">{scopes(connection.scope).map(scope => <li key={scope}>{scopeLabels[scope] || scope}</li>)}</ul>
                        {accountingScopes.some(scope => !scopes(connection.scope).includes(scope)) && <button type="button" disabled={busy} onClick={() => setUpgrade({ owner: currentUser.uid, id: connection.id, selected: [] })} className={`${buttonClass} mt-4 border border-emerald-600 text-emerald-700 dark:text-emerald-300`}>Revisar ampliación contable</button>}
                        {upgrade.owner === currentUser.uid && upgrade.id === connection.id && <section className="mt-4 space-y-3 rounded-xl bg-gray-50 p-4 dark:bg-slate-900" aria-label="Ampliación de permisos contables">
                            <p className="text-sm">Selecciona cada permiso que quieres añadir a esta conexión. Los permisos actuales y su duración se mantienen.</p>
                            <fieldset disabled={busy} className="space-y-3"><legend className="mb-2 font-semibold">Permisos adicionales</legend>{accountingScopes.filter(scope => !scopes(connection.scope).includes(scope)).map(scope => <label key={scope} className="flex items-start gap-3 text-sm"><input type="checkbox" checked={upgrade.selected.includes(scope)} onChange={event => setUpgrade(previous => ({ ...previous, selected: event.target.checked ? [...previous.selected, scope] : previous.selected.filter(item => item !== scope) }))} className="mt-1" /><span>{scopeLabels[scope]}<span className="block text-xs text-gray-500">{scope}</span></span></label>)}</fieldset>
                            <p className="text-sm">Este acceso no ejecuta operaciones bancarias ni cargos a tarjetas. No permite acceder a otros usuarios ni administrar el sistema.</p>
                            <button type="button" disabled={busy || !upgrade.selected.length} onClick={() => extendScopes(connection)} className={`${buttonClass} bg-emerald-700 text-white`}>{busy ? "Procesando…" : "Autorizar permisos seleccionados"}</button>
                            <button type="button" disabled={busy} onClick={() => setUpgrade({ owner: null, id: null, selected: [] })} className={buttonClass}>Cancelar ampliación</button>
                        </section>}
                        <button type="button" disabled={busy} onClick={() => revoke(connection.id)} className="mt-4 rounded-lg px-3 py-2 text-sm font-semibold text-red-700 transition-colors hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-600 active:bg-red-100 disabled:opacity-50 dark:text-red-300 dark:hover:bg-red-950">Revocar acceso</button></article>)}
                    {nextCursor && <button type="button" disabled={busy} onClick={loadMoreConnections} className={`${buttonClass} border border-gray-300 hover:bg-gray-50 active:bg-gray-100 dark:border-slate-600 dark:hover:bg-slate-700 dark:active:bg-slate-600`}>{busy ? 'Cargando…' : 'Cargar más conexiones'}</button>}
                </section>}
            </div>
        </div>
    );
}
