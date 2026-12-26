# Freenanzas – App de Finanzas Personales

**URL de Producción:** [https://freenanzas-app.web.app](https://freenanzas-app.web.app)

## Guía de usuario

La guía vigente se publica en [https://freenanzas-app.web.app/guia/](https://freenanzas-app.web.app/guia/). Su única fuente editable es `manual_usuario_app.html`; el build la copia a `dist/guia/index.html`. `public/manual_usuario_app.pdf` es una salida generada de esa fuente, con índice enlazado y marcadores; para actualizarla ejecuta `npm run build` y luego `npm run guide:pdf` (requiere WeasyPrint). Las rutas HTML antiguas redirigen a la guía vigente. Los archivos `GUIA_USUARIO.*` y `manual_usuario_app.md` se conservan como versiones históricas y no se publican como guías actuales.

App de finanzas personales construida con React + Vite, Firebase (Auth, Firestore, Hosting, Functions) y Gemini AI.

## Stack Tecnológico

- **Frontend:** React 19 + Vite + Tailwind CSS
- **Backend:** Firebase (Firestore, Auth, Hosting, Cloud Functions)
- **IA:** Google Gemini vía Firebase Cloud Functions
- **PWA:** Vite PWA Plugin

## Operación y control de calidad

La [verificación de la actualización](docs/VERIFICACION_2026-12-26.md) explica los cambios contables, permisos, pruebas y recuperación. El acceso de asistentes se gestiona en [Conexiones MCP](https://freenanzas-app.web.app/mcp/connect). El servidor HTTP es `https://freenanzas-app.web.app/mcp`.

## Desarrollo Local

```bash
npm ci
npm --prefix functions ci
npm run dev
```

Configura Gemini únicamente como secreto del backend:

```bash
npx firebase-tools functions:secrets:set GEMINI_API_KEY
```

## Despliegue

Usa Node 22. Antes de publicar, revisa `functions/.env.example` y mantén las variables de entorno del proyecto fuera de Git. El origen MCP y las opciones de contabilidad y evidencias deben coincidir con la versión ya publicada. Comprueba que los dos planes del servidor coincidan con la web. Los secretos de PayPal y Gemini pertenecen a Secret Manager.

```bash
npm run build
npm run test:guide
npx firebase-tools deploy --only functions --project freenanzas-app
npx firebase-tools deploy --only firestore:rules,storage --project freenanzas-app
npx firebase-tools deploy --only hosting --project freenanzas-app
```

Aplica CORS al bucket de Storage después del primer deploy o cuando cambie `storage.cors.json`:

```bash
gcloud storage buckets update gs://freenanzas-app.firebasestorage.app --cors-file=storage.cors.json
# Alternativa:
gsutil cors set storage.cors.json gs://freenanzas-app.firebasestorage.app
```

## Pagos en Producción

Antes de vender al público, completa y conserva evidencia de la checklist en
[PAYMENTS_PRODUCTION_CHECKLIST.md](PAYMENTS_PRODUCTION_CHECKLIST.md). Incluye
planes reales de PayPal, evento real de webhook, prueba de cancelación/reactivación,
recibo o comprobante y dominio propio.

Para conectar dominio propio, sigue [CUSTOM_DOMAIN_RUNBOOK.md](CUSTOM_DOMAIN_RUNBOOK.md)
y vuelve a probar PayPal, Firebase Auth y App Check desde el dominio final.

Valida la configuración local de producción antes de desplegar:

```bash
PAYPAL_ENV=live npm run verify:payments
```

El verificador no imprime credenciales ni IDs completos; solo confirma presencia,
formato esperado y consistencia básica con la UI y Cloud Functions.

## Arquitectura de Datos (Firestore)

| Ruta | Descripción |
|------|-------------|
| `/transactions/{id}` | Transacciones globales (filtradas por `userId`) |
| `/users/{uid}/` | Perfil del usuario |
| `/users/{uid}/creditCards/` | Tarjetas de crédito |
| `/users/{uid}/recurring/` | Gastos recurrentes |
| `/users/{uid}/categories/` | Categorías personalizadas |
| `/users/{uid}/budgets/` | Límites DOP por mes y USD con el sufijo `_USD` |
| `/users/{uid}/loans/` | Préstamos, capital y cuota vigente |
| `/users/{uid}/financeRequests/` | Control de reintentos de pagos y operaciones de la web |
| `/users/{uid}/aiUsage/` | Uso diario y contadores de tokens |
| `/transactions/{id}/versions/` | Versiones del libro MCP |
| `/users/{uid}/commitmentPayments/` | Vinculación entre compromisos y operaciones MCP |
