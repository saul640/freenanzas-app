// Post-deploy check for the actual Firebase project. No tokens or account needed.
// Only public files, metadata, browser preflights and one anonymous MCP ping.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const site = 'https://freenanzas-app.web.app';
const dist = 'dist';
const digest = data => createHash('sha256').update(data).digest('hex');
const request = (url, init = {}) => fetch(url, {
    signal: AbortSignal.timeout(45000), redirect: 'error', ...init,
});

async function get(path) {
    const response = await request(site + path, {headers: {'cache-control': 'no-cache'}});
    assert.equal(response.status, 200, path);
    return response;
}

async function checkBuild() {
    const files = readdirSync(dist, {recursive:true, withFileTypes:true})
        .filter(file => file.isFile())
        .map(file => join(file.parentPath, file.name).slice(dist.length + 1).replaceAll('\\', '/'));
    for (const file of ['index.html','mcp-ui/mcp.html','guia/index.html','sw.js','manual_usuario_app.pdf','manifest.webmanifest']) {
        assert.ok(files.includes(file), 'Vuelve a compilar. Falta ' + file);
    }
    const routes = new Map(files.map(file => ['/' + file, file]));
    for (const path of ['/','/plan','/transactions/import','/privacy']) routes.set(path, 'index.html');
    for (const path of ['/mcp/connect','/mcp/reconcile']) routes.set(path, 'mcp-ui/mcp.html');
    routes.set('/guia/', 'guia/index.html');
    const queue = [...routes];
    async function worker() {
        while (queue.length) {
            const [path, file] = queue.shift();
            const res = await get(path);
            const content = Buffer.from(await res.arrayBuffer());
            assert.equal(digest(content), digest(readFileSync(join(dist, file))), path + ' difiere de la compilación local');
        }
    }
    await Promise.all(Array.from({length:4}, worker));
    console.log(files.length, 'archivos idénticos y', routes.size - files.length, 'rutas de la web verificadas.');
}

async function checkServices() {
    const meta = await (await get('/.well-known/oauth-authorization-server')).json();
    assert.equal(meta.issuer, site);
    assert.ok(meta.code_challenge_methods_supported.includes('S256'));
    const resource = await (await get('/.well-known/oauth-protected-resource/mcp')).json();
    assert.equal(resource.resource, site + '/mcp');
    assert.ok(resource.authorization_servers.includes(site));
    const ping = await request(site + '/mcp', {
        method:'POST', headers:{'Content-Type':'application/json', Accept:'application/json, text/event-stream'},
        body:JSON.stringify({jsonrpc:'2.0',method:'ping',id:1}),
    });
    assert.equal(ping.status, 401);
    assert.ok(ping.headers.get('www-authenticate')?.includes('/.well-known/oauth-protected-resource/mcp'));
    await ping.body?.cancel();
    const storage = 'https://firebasestorage.googleapis.com/v0/b/freenanzas-app.firebasestorage.app/o';
    const headers = ['authorization','content-type','x-firebase-storage-version','x-firebase-appcheck'];
    const preflight = await request(storage, {
        method:'OPTIONS', headers:{ Origin:site, 'access-control-request-method':'POST',
            'access-control-request-headers':headers.join(', ') },
    });
    assert.ok(preflight.ok);
    assert.ok([site,'*'].includes(preflight.headers.get('access-control-allow-origin')));
    const allowed = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase().split(/,\s*/);
    for (const header of headers) assert.ok(allowed.includes(header), 'Storage no admite ' + header);
    await preflight.body?.cancel();
    console.log('OAuth con PKCE, acceso privado de MCP y cabeceras del SDK de Storage verificados.');
}

async function checkBrowser() {
    const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH || undefined});
    try {
        const context = await browser.newContext({viewport:{width:390,height:844},locale:'es-DO'});
        const page = await context.newPage();
        const issues = [];
        page.on('pageerror', error => issues.push(error.name));
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin === site && response.status() >= 400) issues.push(response.status() + ' ' + url.pathname);
        });
        await page.goto(site + '/');
        await page.waitForURL('**/onboarding');
        await page.evaluate(() => localStorage.setItem('hasSeenOnboarding','true'));
        // The application can render before the browser completes the first install.
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout:90000});
        for (const width of [320,390,912,1440]) {
            await page.setViewportSize({width,height:900});
            for (const [route,selector] of [
                ['/plan','input[type=email]'], ['/mcp/connect','#mcp-email'],
                ['/mcp/reconcile','#mcp-email'], ['/guia/#plan-financiero','#plan-financiero'],
            ]) {
                const response = await page.goto(site + route,{waitUntil:'domcontentloaded'});
                assert.equal(response.status(),200,route);
                await page.locator(selector).first().waitFor();
                const state = await page.evaluate(async () => {
                    await document.fonts.ready;
                    return {path:location.pathname,width:document.documentElement.scrollWidth};
                });
                assert.ok(state.width <= width + 1, 'Contenido fuera de la pantalla en ' + route + ' a ' + width);
                assert.equal(state.path,route === '/plan' ? '/onboarding' : route.split('#')[0]);
                if (route !== '/plan') assert.equal(response.fromServiceWorker(),false,route);
            }
        }
        await page.goto(site + '/plan');
        await page.locator('input[type=email]').waitFor();
        await context.setOffline(true);
        const reload = await page.reload({waitUntil:'domcontentloaded'});
        assert.ok(reload.fromServiceWorker());
        await page.locator('input[type=email]').waitFor();
        await page.waitForFunction(() => document.querySelector('img[src="/piggy-bank.png"]')?.naturalWidth > 0);
        assert.deepEqual(issues,[]);
        console.log('Acceso, guía y MCP verificados en cuatro anchos. La pantalla de acceso abre sin red.');
    } finally {
        await browser.close();
    }
}

await checkBuild();
await checkServices();
await checkBrowser();
