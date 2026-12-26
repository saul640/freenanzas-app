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

La [actualización de Firebase](docs/ACTUALIZACION_FIREBASE_2026-12-26.md) explica el inicio rápido, las pruebas de navegador, las dependencias y la recuperación. La [revisión anterior](docs/VERIFICACION_2026-12-26.md) documenta las reglas contables y los permisos. El acceso de asistentes se gestiona en [Conexiones MCP](https://freenanzas-app.web.app/mcp/connect). El servidor HTTP es `https://freenanzas-app.web.app/mcp`.

## Desarrollo local

Para la web se usaron Node 24 y npm 11.21.3. Functions usa Node 22. Instala cada conjunto de dependencias con su versión de Node y conserva los dos archivos de bloqueo.

```bash
# Con Node 22
npm --prefix functions ci
# Con Node 24 y npm 11
npm ci
npm run dev
```

Configura Gemini únicamente como secreto del backend:

```bash
npx firebase-tools functions:secrets:set GEMINI_API_KEY
```

## Despliegue

Antes de publicar, revisa `functions/.env.example` y mantén las variables de entorno del proyecto fuera de Git. El origen MCP y las opciones de contabilidad y evidencias deben coincidir con la versión ya publicada. Comprueba que los dos planes del servidor coincidan con la web. Los secretos de PayPal y Gemini pertenecen a Secret Manager.

```bash
# Web con Node 24
npm run lint && npm test && npm run build && npm run test:guide
npm run test:browser
# Backend con Node 22
npm run test:emulators
npx firebase-tools deploy --only firestore:indexes --project freenanzas-app
# Espera a que los índices estén listos.
npx firebase-tools deploy --only firestore:rules,storage --project freenanzas-app
npx firebase-tools deploy --only functions --project freenanzas-app
npx firebase-tools deploy --only hosting --project freenanzas-app
# Con Node 24 y Chromium, sobre la misma compilación publicada
npm run verify:hosting
```

La verificación de Hosting compara los archivos publicados con la misma carpeta de compilación y revisa las rutas, el acceso anónimo, OAuth, el SDK de Storage y la instalación de la PWA. Usa un navegador nuevo sin credenciales.

El SDK usa el servicio de Firebase Storage. Si se integra en el futuro el [acceso XML directo a Cloud Storage](https://docs.cloud.google.com/storage/docs/cross-origin), revisa los orígenes y métodos de `storage.cors.json` antes de aplicarlos. Para producción, excluye los orígenes de desarrollo. El despliegue normal de la web no modifica esta política.

## Pagos en Producción

Antes de vender al público, completa y conserva evidencia de la checklist en
[PAYMENTS_PRODUCTION_CHECKLIST.md](PAYMENTS_PRODUCTION_CHECKLIST.md). Incluye
planes reales de PayPal, evento real de webhook, prueba de cancelación/reactivación,
recibo o comprobante y dominio propio.

Para conectar dominio propio, sigue [CUSTOM_DOMAIN_RUNBOOK.md](CUSTOM_DOMAIN_RUNBOOK.md)
y vuelve a probar PayPal, Firebase Auth y App Check desde el dominio final.

Valida la configuración local de producción antes de desplegar:

```bash
PAYPAL_ENV=live npm run verify:payments -- .env.local
```

El verificador no imprime credenciales ni IDs completos; solo confirma presencia,
formato esperado y consistencia básica con la UI y Cloud Functions.

## Arquitectura de Datos (Firestore)

| Ruta | Descripción |
|------|-------------|
| `/transactions/{id}` | Transacciones globales (filtradas por `userId`) |
| `/users/{uid}/` | Perfil del usuario |
| `/users/{uid}/ledgerViews/current` | Saldos por moneda y cantidad de movimientos. Solo el servidor actualiza el resumen. |
| `/users/{uid}/creditCards/` | Tarjetas de crédito |
| `/users/{uid}/recurring/` | Gastos recurrentes |
| `/users/{uid}/categories/` | Categorías personalizadas |
| `/users/{uid}/budgets/` | Límites DOP por mes y USD con el sufijo `_USD` |
| `/users/{uid}/loans/` | Préstamos, capital y cuota vigente |
| `/users/{uid}/financeRequests/` | Control de reintentos de pagos y operaciones de la web |
| `/users/{uid}/aiUsage/` | Uso diario y contadores de tokens |
| `/transactions/{id}/versions/` | Versiones del libro MCP |
| `/users/{uid}/commitmentPayments/` | Vinculación entre compromisos y operaciones MCP |
