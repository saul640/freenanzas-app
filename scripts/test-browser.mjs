// Run with npm run test:browser. This server is never imported by the app.
// Firebase Auth and Firestore run locally. PayPal and Gemini are not contacted.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { dayKey, shiftMonth } from '../functions/calendar.js';
import { createMcpApp } from '../functions/mcp/app.js';
import { financeRepository } from '../functions/mcp/repository.js';
import { accountingRepository } from '../functions/mcp/accounting-repository.js';
import { firestoreStore } from '../functions/mcp/store.js';
import { SCOPES, OAuthError } from '../functions/mcp/oauth.js';

const requireServer = createRequire(new URL('../functions/package.json', import.meta.url));
const {Client} = requireServer('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport} = requireServer('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {getAuth} = requireServer('firebase-admin/auth');
const {getFirestore, Timestamp} = requireServer('firebase-admin/firestore');
const {deleteApp, getApp} = requireServer('firebase-admin/app');
const origin = 'http://127.0.0.1:15676';
const resource = origin + '/mcp';

function emulatorOnly() {
  for (const [name, value] of Object.entries({
    GCLOUD_PROJECT:'demo-freenanzas',
    FIREBASE_AUTH_EMULATOR_HOST:'127.0.0.1:19099',
    FIRESTORE_EMULATOR_HOST:'127.0.0.1:18288',
    FIREBASE_STORAGE_EMULATOR_HOST:'127.0.0.1:19199',
  })) {
    assert.equal(process.env[name], value, 'Arranca los emuladores de demo-freenanzas antes de probar '+name);
  }
  process.env.VITE_DISABLE_PWA = 'true';
  process.env.FIREBASE_STORAGE_BUCKET = 'demo-freenanzas.appspot.com';
}

async function seed(auth, db, active) {
  const email = 'demo-'+randomUUID()+'@example.com', password = randomUUID();
  const {uid} = await auth.createUser({email,password,displayName:'Demo',emailVerified:true});
  await db.doc('users/'+uid).set({
    uid, name:'Demo', isPro:active, trialEndsAt:Timestamp.fromMillis(Date.now()-60000),
    createdAt:Timestamp.fromMillis(Date.now()-90*86400000),
    dailyInsight:{lastUpdated:dayKey(),currentText:'Consejo de demostración'},
  });
  if (active) {
    for (const [currency,amountMinor] of [['DOP',150000],['USD',10000]]) {
      await db.collection('transactions').add({userId:uid,type:'income',date:dayKey(),currency,
        amount:amountMinor/100,amountMinor,category:'Salario',note:'Ingreso de prueba',timestamp:Timestamp.now()});
    }
  }
  return {uid,email,password};
}

async function serverFor(db, auth, callables, timers) {
  const store=firestoreStore(db);
  const rateLimit=async(key,max)=>{
    const task=store.rateLimit(key,max);
    timers.add(task);
    try {return await task;} finally {timers.delete(task);}
  };
  const handler=createMcpApp({origin,store:{...store,rateLimit},repository:financeRepository(db),ledger:accountingRepository(db,{enabled:true}),
   verifyIdentity:token=>auth.verifyIdToken(token,true),
   checkUser:async(uid,t)=>{
    const u=await auth.getUser(uid);
    if(!Number.isFinite(t)||u.disabled||Math.floor(Date.parse(u.tokensValidAfterTime)/1000)>t)throw new OAuthError('invalid_token',401);
   }});
  const testEnv={VITE_FIREBASE_API_KEY:'demo',VITE_FIREBASE_AUTH_DOMAIN:'localhost',VITE_FIREBASE_PROJECT_ID:'demo-freenanzas',
    VITE_FIREBASE_STORAGE_BUCKET:'demo-freenanzas.appspot.com',VITE_FIREBASE_APP_ID:'demo',VITE_FIREBASE_MESSAGING_SENDER_ID:'demo',
    VITE_PAYPAL_CLIENT_ID:'demo-merchant-qa',VITE_PAYPAL_PLAN_ID_MONTHLY:'P-DEMO01',VITE_PAYPAL_PLAN_ID_ANNUAL:'P-DEMO02',VITE_RECAPTCHA_ENTERPRISE_SITE_KEY:''};
  const server=await createServer({envFile:false,root:process.cwd(),cacheDir:"node_modules/.vite-browser-tests",
    define:Object.fromEntries(Object.entries(testEnv).map(([k,v])=>['import.meta.env.'+k,JSON.stringify(v)])),
    server:{host:'127.0.0.1',port:15676,strictPort:true,hmr:false},
    plugins:[{name:'use-private-emulators',enforce:'pre',load(id){
      id=id.replaceAll('\\','/');
      if(id.endsWith('/src/firebaseCore.js'))return fs.readFileSync(id,'utf-8')+`
      import {connectAuthEmulator} from 'firebase/auth';
      import {connectFunctionsEmulator} from 'firebase/functions';
      connectAuthEmulator(auth,'http://127.0.0.1:19099',{disableWarnings:true});
      connectFunctionsEmulator(functions,'127.0.0.1',15676);`;
      if(id.endsWith('/src/firebase.js'))return fs.readFileSync(id,'utf-8')+`
      import {connectFirestoreEmulator} from 'firebase/firestore';
      connectFirestoreEmulator(db,'127.0.0.1',18288);`;
      if(id.endsWith('/src/firebaseStorage.js'))return fs.readFileSync(id,'utf-8')+`
      import {connectStorageEmulator} from 'firebase/storage';
      connectStorageEmulator(storage,'127.0.0.1',19199);`;
    },configureServer(v){

        for (const [name,handler] of Object.entries(callables)) {
          v.middlewares.use('/demo-freenanzas/us-central1/'+name,async(req,res)=>{
          res.setHeader('Content-Type','application/json');
          try {
            const token=await auth.verifyIdToken(req.headers.authorization.slice(7));
            let body='';
            for await (const chunk of req) body+=chunk;
            const result=await handler.run({auth:{uid:token.uid,token},data:JSON.parse(body).data});
            res.end(JSON.stringify({result}));
          } catch {
            res.statusCode=400;
            res.end(JSON.stringify({error:{status:'FAILED_PRECONDITION',message:'Solicitud de prueba rechazada'}}));
          }
          });
        }
        v.middlewares.use((req,res,next)=>{
          const url=new URL(req.url,origin);
          if (['/mcp/connect','/mcp/reconcile'].includes(url.pathname)) { req.url='/mcp.html'; return next() }
          if (url.pathname==='/callback') {res.setHeader('Content-Type','text/plain');return res.end('App connected.');}
          if (url.pathname==='/mcp'||url.pathname.startsWith('/oauth/')||url.pathname.startsWith('/.well-known/'))return handler(req,res);
          next();
        });
      }}]});
  return server;
}

async function jsonPost(url,data,encoded=false) {
 const response=await fetch(origin+url,{method:'POST',body:encoded?new URLSearchParams(data):JSON.stringify(data),
 headers:{'Content-Type':encoded?'application/x-www-form-urlencoded':'application/json'}});
 assert.ok(response.ok,url+' '+response.status);return response.json();
}

async function checkConnection(page,user,db) {
  let client;
  try {
    const redirect_uri=origin+'/callback';
    const displayName='Asistente QA '+randomUUID().slice(0,5);
    const {client_id}=await jsonPost('/oauth/register',{client_name:displayName,redirect_uris:[redirect_uri]});
    const code_verifier=randomUUID()+randomUUID();
    const params=new URLSearchParams({response_type:'code',client_id,redirect_uri,resource,scope:SCOPES.join(' '),
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url'),state:'browser-qa'});
    await page.goto(origin+'/oauth/authorize?'+params.toString());
    await page.locator('input[type=email]').fill(user.email);
    await page.locator('input[type=password]').fill(user.password);
    await page.getByRole('button',{name:'Iniciar sesión',exact:true}).click();
    const allow=page.getByRole('button',{name:/Autorizar c/i});
    await allow.waitFor();
    await allow.click();
    await page.waitForURL(origin+'/callback**');
    const result=new URL(page.url());
    assert.equal(result.searchParams.get('state'),'browser-qa');
    const code=result.searchParams.get('code');assert.ok(code);
    const token=await jsonPost('/oauth/token',{client_id,grant_type:'authorization_code',code,redirect_uri,code_verifier,resource},true);

    const rotated=await jsonPost('/oauth/token',{client_id,grant_type:'refresh_token',refresh_token:token.refresh_token,resource},true);
    assert.ok(rotated.access_token&&rotated.access_token!==token.access_token);
    const headers={Authorization:'Bearer '+rotated.access_token};
    client=new Client({name:'browser-qa',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers}}));
    const catalog=await client.listTools();assert.equal(catalog.tools.length,22);
    const invoke=async(name,args={})=>{
      const r=await client.callTool({name,arguments:args});
      assert.ok(!r.isError,'tool rejected '+name);
      return JSON.parse(r.content[0].text);
    };
    assert.equal((await invoke('get_profile')).name,'Demo');

    // Another tab uses the same demo account and reads the real summary.
    const overview=await page.context().newPage();
    await overview.goto(origin+'/');
    await overview.getByLabel('Moneda del resumen').selectOption('USD');
    await overview.getByText('USD 100.00',{exact:true}).first().waitFor();
    const summary=db.doc('users/'+user.uid+'/ledgerViews/current');
    assert.equal((await summary.get()).data().count,2);
    const operation={operationType:'expense',merchant:'Tienda de control '+randomUUID().slice(0,6),amount:'27.34',currency:'USD',category:'Casa',
       concept:'Prueba de autorización',date:dayKey(),paymentMethod:'cash',status:'settled',
       evidence:[{provider:'manual',reference:'confirmation_local',kind:'manual_confirmation'}],requestId:randomUUID()};
    const preview=await invoke('preview_import',{sourceId:'test_'+randomUUID(),requestId:randomUUID(),rows:[{rowId:'one',confirmed:true,operation}]});
    const {batchId,digest}=preview;
    assert.equal(preview.rows[0].status,'ready');
    const early=await client.callTool({name:'confirm_import',arguments:{batchId,digest}});
    assert.equal(early.isError,true);
    assert.equal((await summary.get()).data().count,2);
    await page.goto(origin+'/mcp/reconcile?batchId='+batchId);
    await page.getByText('Revisar lote contable').waitFor();
    const checkbox=page.getByRole('group',{name:'Filas del lote'}).getByRole('checkbox').first();
    await page.getByText('Tipo de movimiento · Gasto',{exact:true}).waitFor();
    await page.getByText('Método de pago · Efectivo',{exact:true}).waitFor();
    await page.getByText('Estado de la operación · Liquidada',{exact:true}).waitFor();
    await checkbox.check();
    await page.getByRole('button',{name:/Aprobar/}).first().click();
    await page.getByText(/Aprobación manual confirmada/).first().waitFor();
    const saved=await invoke('confirm_import',{batchId,digest});
    const entry=saved.results[0];assert.equal(entry.status,'imported');
    const item=await invoke('get_transaction',{transactionId:entry.transactionId});
    assert.equal(item.amountMinor,'2734');assert.equal(item.currency,'USD');

    await overview.getByText('USD 72.66',{exact:true}).first().waitFor();
    assert.equal((await summary.get()).data().count,3);
    await overview.getByText('Filtro IA',{exact:true}).click();
    const dialog=overview.getByRole('dialog');
    assert.equal(await dialog.getByLabel('Moneda de la compra').inputValue(),'USD');
    await dialog.getByLabel('Precio').fill('25,25');
    await dialog.getByText('Analizar compra').click();
    await dialog.getByText('USD 47.41',{exact:true}).waitFor();
    await dialog.getByLabel('Moneda de la compra').selectOption('DOP');
    assert.equal(await dialog.getByText('Efectivo tras la compra').count(),0);
    await overview.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await overview.goto(origin+'/');
    await overview.getByLabel('Moneda del resumen').selectOption('USD');
    await overview.getByText('USD 72.66',{exact:true}).first().waitFor();

    // A fee and its base amount are one movement. Never opt in to the
    // related row implicitly, even when the server requires both.
    const sourceId='group_'+randomUUID();
    const components=[
      {sourceId,rowId:'pago_'+randomUUID()+'_'+randomUUID(),allocationIndex:0},
      {sourceId,rowId:'comision',allocationIndex:1},
    ];
    const combined={...operation,requestId:randomUUID(),amount:'10.30',sourceRows:components,
      merchant:'Compra con comisión',concept:'Compra agrupada',conceptConfirmed:true,
      evidence:[{provider:'manual',reference:'group_'+randomUUID(),kind:'manual_confirmation'}],
      allocations:[{amount:'10.00',category:'Casa',concept:'Pago'},{amount:'0.30',category:'Otros',concept:'Comisión'}]};
    const group=await invoke('preview_import',{sourceId,requestId:randomUUID(),
      rows:components.map(({rowId})=>({rowId,confirmed:true,operation:combined}))});
    assert.deepEqual(group.rows.map(row=>row.status),['ready','ready']);
    await page.setViewportSize({width:320,height:780});
    await page.goto(origin+'/mcp/reconcile?batchId='+group.batchId);
    const rows=page.getByRole('group',{name:'Filas del lote'}).getByRole('checkbox');
    const approve=page.getByRole('button',{name:/Aprobar selección/});
    await rows.first().check();
    await page.getByText(/Falta la fila comision/).waitFor();
    assert.ok(await approve.isDisabled());
    assert.equal(await rows.last().isChecked(),false);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=320));
    assert.equal((await summary.get()).data().count,3);
    await rows.last().check();
    assert.equal(await page.getByText(/Falta la fila/).count(),0);
    await approve.click();
    await page.getByText(/Aprobación manual confirmada para 2 filas/).waitFor();
    assert.equal((await summary.get()).data().count,3);
    const imported=await invoke('confirm_import',{batchId:group.batchId,digest:group.digest});
    assert.deepEqual(imported.results.map(row=>row.status),['imported','imported']);
    assert.equal(imported.results[0].transactionId,imported.results[1].transactionId);
    const afterGroup=(await summary.get()).data();
    assert.equal(afterGroup.count,4);
    assert.equal(afterGroup.balances.find(b=>b.currency==='USD').availableMinor,'6236');
    await overview.getByText('USD 62.36',{exact:true}).first().waitFor();
    await overview.close();

    await page.goto(origin+'/mcp/connect');
    const currentCard=page.locator('article').filter({hasText:displayName});
    await currentCard.waitFor();
    await currentCard.getByRole('button',{name:'Revocar acceso'}).click();
    await currentCard.waitFor({state:'hidden'});
    const blocked=await fetch(resource,{method:'POST',headers});assert.equal(blocked.status,401);await blocked.text();
    const refresh=await fetch(origin+'/oauth/token',{method:'POST',body:new URLSearchParams({client_id,grant_type:'refresh_token',refresh_token:rotated.refresh_token,resource})});
    assert.ok([400,401].includes(refresh.status));await refresh.text();
  } finally {
    await client?.close();
  }
}

async function checkPayments(page,user,db) {
  const owner=db.doc('users/'+user.uid);
  const card=owner.collection('creditCards').doc('demo-card');
  const loan=owner.collection('loans').doc('demo-loan');
  const recurring=owner.collection('recurring').doc('demo-bill');
  await card.set({name:'Tarjeta demo',limitDOP:5000,balanceDOP:300,minPaymentDOP:50,
    limitUSD:500,balanceUSD:100,fechaLimitePago:15});
  await loan.set({nombrePrestamo:'Equipo',montoTotalAcordado:1000,cuotaMensual:500,
    balancePendiente:300,currency:'DOP',tasaInteres:12,diaDePago:28});
  await recurring.set({name:'Luz',amount:45,active:true,currency:'DOP',frequency:'monthly',
    startDate:dayKey(),paidMonths:[],category:'Servicios'});
  await page.goto(origin+'/onboarding');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill(user.password);
  await page.locator('button[type=submit]').click();
  await page.getByLabel('Moneda del resumen').waitFor();
  await page.goto(origin+'/cards');
  await page.getByLabel('Editar tarjeta Tarjeta demo').click();
  await page.getByText('Eliminar Tarjeta',{exact:true}).click();
  await page.getByText('Actualizar Tarjeta',{exact:true}).waitFor();
  assert.ok((await card.get()).exists);
  await page.reload();
  await page.getByRole('button',{name:/payments/}).first().click();
  const input=page.locator('input[type=number][placeholder="0"]');
  await input.fill('50');
  await page.getByRole('button',{name:'USD',exact:true}).click();
  assert.equal(await input.inputValue(),'');
  await page.getByLabel('Cerrar pago').click();

  await page.goto(origin+'/loans');
  await page.getByLabel('Eliminar préstamo Equipo').click();
  await page.getByRole('button',{name:'Cancelar',exact:true}).click();
  assert.ok((await loan.get()).exists);
  await page.getByRole('button',{name:/Registrar pago/}).click();
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await page.getByRole('button',{name:/Deshacer pago/}).waitFor();
  assert.equal((await loan.get()).data().balancePendiente,0);
  await page.getByRole('button',{name:/Deshacer pago/}).click();
  await page.getByRole('button',{name:'Confirmar',exact:true}).click();
  await page.getByRole('button',{name:/Registrar pago/}).waitFor();
  assert.equal((await loan.get()).data().balancePendiente,300);

  await page.goto(origin+'/recurring');
  const options = page.getByRole('button',{name:'Opciones de Luz',exact:true});
  await options.waitFor();
  assert.equal(await options.getAttribute('aria-expanded'), 'false');
  await options.click();
  assert.equal(await options.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Opciones de Luz',expanded:false}).waitFor();
  assert.ok(await options.evaluate(el => el === document.activeElement));
  assert.equal(await options.getAttribute('aria-expanded'), 'false');
  await page.getByRole('button',{name:'Registrar pago',exact:true}).first().click();
  await page.getByRole('button',{name:'Deshacer pago',exact:true}).first().click();
  await page.getByRole('button',{name:'Registrar pago',exact:true}).first().waitFor();
  await page.goto(origin+'/transactions');
  await page.getByText(/Anulado/).first().waitFor();
  assert.equal(await page.getByText(/Anulado/).count(),2);
  const view=(await owner.collection('ledgerViews').doc('current').get()).data();
  assert.equal(view.balances.find(b=>b.currency==='DOP').availableMinor,'150000');
}

async function checkCardReminders(page,user,db) {
  const owner=db.doc('users/'+user.uid);
  const card=owner.collection('creditCards').doc('reminder-card');
  const due=shiftMonth(dayKey().slice(0,7),1)+'-14';
  await card.set({name:'Tarjeta de prueba',limitDOP:5000,balanceDOP:500,minPaymentDOP:0,
    limitUSD:500,balanceUSD:100,minPaymentUSD:15,fechaLimitePago:14,cutoffDay:23});
  await owner.collection('recurring').doc('old-card-reminder').set({name:'TC Tarjeta de prueba',type:'credit_card',cardId:card.id,
    amount:500,active:true,category:'Tarjetas',frequency:'monthly',startDate:dayKey().slice(0,7)+'-14'});
  await owner.collection('recurring').doc('unrelated-bill').set({name:'Servicio de control',amount:20,active:true,category:'Servicios',frequency:'monthly',startDate:dayKey()});
  await page.goto(origin+'/onboarding');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill(user.password);
  await page.locator('button[type=submit]').click();
  await page.getByLabel('Moneda del resumen').waitFor();
  await page.goto(origin+'/cards');
  await page.getByLabel('Editar tarjeta Tarjeta de prueba').click();
  await page.getByLabel('Fecha límite del estado de cuenta',{exact:false}).fill(due);
  const saveCard=page.getByRole('button',{name:'Actualizar Tarjeta',exact:true});
  await saveCard.click();
  await page.getByRole('heading',{name:'Editar Tarjeta',exact:true}).waitFor({state:'hidden'});
  await page.getByLabel('Editar tarjeta Tarjeta de prueba').waitFor();
  const saved=(await card.get()).data();
  assert.equal(saved.statementDueDate,due);
  assert.equal(saved.balanceDOP,500);assert.equal(saved.balanceUSD,100);
  assert.equal(saved.minPaymentDOP,0);assert.equal(saved.minPaymentUSD,15);
  await page.goto(origin+'/recurring');
  await page.getByRole('heading',{name:'Servicio de control'}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'TC Tarjeta de prueba'}).count(),0);
  await page.getByLabel('Calendario por moneda').selectOption('USD');
  assert.equal(await page.getByRole('heading',{name:'TC Tarjeta de prueba'}).count(),0);
  await page.getByRole('button',{name:'Mes siguiente'}).click();
  await page.getByRole('heading',{name:'TC Tarjeta de prueba'}).waitFor();
  await page.getByText('USD 15.00',{exact:true}).first().waitFor();
  await page.goto(origin+'/budget');
  const section=page.getByRole('region',{name:'Pagos recurrentes del mes'});
  await section.getByText('Servicio de control',{exact:true}).waitFor();
  assert.equal(await section.getByText('TC Tarjeta de prueba',{exact:true}).count(),0);
  const legacy=(await owner.collection('recurring').doc('old-card-reminder').get()).data();
  assert.equal(legacy.amount,500);
  assert.equal((await owner.collection('creditCards').doc(card.id).get()).data().balanceDOP,500);
}

async function checkExpired(page, user) {
  await page.goto(origin+'/onboarding');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill(user.password);
  await page.locator('button[type=submit]').click();
  await page.getByText('Ver planes PRO').click();
  await page.getByText('No pudimos conectar con PayPal.').waitFor();
  await page.getByText('$4.99',{exact:true}).waitFor();
  await page.getByRole('button',{name:/Anual/}).click();
  await page.getByText('$47.88',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Reintentar'}).click();
  await page.getByText('No pudimos conectar con PayPal.').waitFor();
  await page.keyboard.press('Escape');
  await page.getByLabel('Cerrar planes').waitFor({state:'hidden'});
  await page.getByText('Mi perfil y suscripción').click();
  await page.getByText('Mi Suscripción',{exact:true}).waitFor();
  await page.locator('nav button').filter({hasText:'INICIO'}).click();
  await page.getByText('Cerrar sesión',{exact:true}).click();
  await page.locator('input[type=email]').waitFor();
}

test('Flujos de Freenanzas en navegador con datos sintéticos', {timeout:120000}, async t => {
  emulatorOnly();
  const {prepareLedgerOverview,saveFinanceMovement} = await import('../functions/index.js');
  const db=getFirestore(), auth=getAuth(), timers=new Set();
  const server=await serverFor(db,auth,{prepareLedgerOverview,saveFinanceMovement},timers);
  let browser;
  try {
    await server.listen();
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined});
    const flows = [
      ['OAuth, rotación, aprobación, saldo, filtro de compra y revocación MCP',true,checkConnection],
      ['Préstamo, tarjeta, vencimiento, anulación y cancelación de un borrado',true,checkPayments],
      ['Mínimo cero, fecha bancaria, monedas separadas y presupuesto sin deuda ficticia',true,checkCardReminders],
      ['Cuenta vencida, fallo de PayPal, reintento, perfil y cierre de sesión',false,checkExpired],
    ];
    for (const [label,active,check] of flows) {
      await t.test(label, async () => {
        const user=await seed(auth,db,active);
        const ctx=await browser.newContext({viewport:{width:390,height:844},locale:'es-DO',serviceWorkers:'block'});
        ctx.setDefaultTimeout(15000);
        const issues=[];
        ctx.on('page',page=>{
          page.on('pageerror',e=>issues.push(e.message));
          page.on('dialog',d=>d.message().startsWith('¿Eliminar') ? d.dismiss() : d.accept());
        });
        await ctx.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
        await ctx.addInitScript(allowedOrigin=>{
          if (location.origin === allowedOrigin && window.top === window) {
            localStorage.setItem('hasSeenOnboarding','true');
          }
        },origin);
        try {
          await check(await ctx.newPage(),user,db);
          assert.deepEqual(issues,[]);
        } finally {
          await ctx.close();
        }
      });
    }
  } finally {
    await browser?.close();
    await server.close();
    await Promise.allSettled([...timers]);
    await db.terminate();
    await deleteApp(getApp());
  }
});
