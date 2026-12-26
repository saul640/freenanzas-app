// Checks the configured product and plans without opening a subscription.
// Live credentials must not be used in the Sandbox and vice versa.
import { pathToFileURL } from 'node:url';
import { validateCatalog } from '../src/lib/planPrices.js';

export async function verifyCatalog(env, request = fetch) {
    const mode = env.PAYPAL_ENV;
    if (!['sandbox', 'live'].includes(mode)) throw new Error('Selecciona PAYPAL_ENV sandbox o live.');
    const prefix = mode === 'sandbox' ? 'PAYPAL_SANDBOX_' : 'PAYPAL_';
    const client = env[prefix + 'CLIENT_ID'], secret = env[prefix + 'SECRET'];
    const ids = ['MONTHLY','ANNUAL'].map(k => env[prefix + 'PLAN_' + k]);
    if (!client || !secret || ids.some(id => !/^P-[A-Z0-9]+$/.test(id || ''))) {
        throw new Error('Se necesitan credenciales y planes del entorno elegido.');
    }
    const origin = mode === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com';
    const getData = async (path, options) => {
        const res = await request(origin + path, { ...options, redirect:'error', signal:AbortSignal.timeout(12000) });
        if (!res.ok) throw new Error('Consulta a PayPal no disponible.');
        return res.json();
    };
    const auth = Buffer.from(client + ':' + secret).toString('base64');
    const token = await getData('/v1/oauth2/token', {
        method: 'POST', headers: { Authorization: 'Basic ' + auth, 'Content-Type':'application/x-www-form-urlencoded' },
        body:'grant_type=client_credentials',
    });
    if (!token.access_token) throw new Error('Falta la sesión del proveedor.');
    const plans = await Promise.all(ids.map(id => getData('/v1/billing/plans/' + id, {
        method: 'GET', headers: { Authorization: 'Bearer ' + token.access_token },
    })));
    if (plans.some((plan, i) => plan.id !== ids[i])) throw new Error('El proveedor devolvió otro plan.');
    return validateCatalog(...plans);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await verifyCatalog(process.env);
        console.log('El catálogo de PayPal coincide con la oferta en pantalla.');
    } catch {
        console.error('No se pudo confirmar el catálogo. Revisa entorno, credenciales del servidor, precios y ciclos.');
        process.exitCode = 1;
    }
}
