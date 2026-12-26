# Freenanzas · Verificación del 26 de diciembre de 2026

## Alcance

Se integró la rama principal de GitHub en `a238c8a` con la contabilidad y las herramientas MCP que ya funcionaban en Firebase. Se preservaron las rutas de autorización, las copias privadas de evidencias, las fichas de origen y las versiones de los movimientos. La actualización no ejecuta una conversión retrospectiva de saldos, no cambia los permisos concedidos a un asistente y no cobra a los usuarios.

## Comportamiento esperado

| Área | Criterio comprobado |
| --- | --- |
| Compra y pago | Una compra de 1,000 editada a 800 y pagada por 800 computa 800 de gasto. El abono resta efectivo y deuda. Guardar, editar, abonar y deshacer usan transacciones con control de revisión y reintentos. |
| Moneda y fechas | DOP y USD se calculan por separado. Los centavos se conservan en el panel, el presupuesto y los informes. La fecha del movimiento tiene prioridad sobre la de registro. |
| Históricos | En Plan, abrir Cierre mensual y comparar por cuenta. Se reproduce la fórmula anterior para cada grupo con moneda declarada. Una fila sin cuenta se agrupa aparte. No se modifica el historial al comparar. |
| Préstamos | Una cuota superior al saldo aplica solo el capital pendiente y el interés indicado. Se revierte el pago original. Una cuota antigua sin desglose requiere revisión. |
| Recurrentes | Cada vencimiento conserva su propia fecha, admite abonos y se ajusta a fin de mes. Se comprueban pagos vinculados en MCP para evitar registrarlos de nuevo. |
| Sesión | Al cambiar de cuenta se limpian los análisis heredados y se corta la escucha compartida. El control del ojo de Inicio oculta importes, consejo y notas. |
| Plan y cierre | Se separan efectivo, deuda, ahorro reservado y patrimonio estimado. El cierre conserva una instantánea y advierte cuando cambian los totales o la cantidad de movimientos. |
| Informes | Las descargas esperan una lectura completa del servidor. Se abrieron PDF y Excel de 45 movimientos, de 46 después de agregar un comprobante y del filtro que selecciona solo los cinco más antiguos. |
| Pagos | El servidor comprueba titularidad, ciclo y estado. La web revisa el contrato existente al cambiar de ciclo. Una revisión fallida no crea otra suscripción. El cierre de cuenta exige autenticación reciente y cese confirmado de la renovación. |
| IA | App Check, identidad y plan vigentes. Límites iniciales de 15 solicitudes por día UTC en prueba y 50 en PRO. Hasta seis por minuto y dos consejos diarios. Los contadores guardan modelo y uso de tokens sin el contenido de la consulta. |
| Acceso anterior | Se usa la fecha de creación de Firebase Auth para identificar cuentas anteriores al lanzamiento de suscripciones. El servidor registra el indicador al verificar el perfil. Una pausa sin fin de ciclo verificado no mantiene PRO indefinidamente. |
| MCP | Se ensayaron las 22 herramientas mediante HTTP, el SDK oficial y Firestore local. Se comprobaron permisos, importación aprobada, idempotencia, versión, reversión, revocación y el pago posterior desde la web. |

## Repetir las pruebas

Con Node 22, Firebase CLI y Java compatible con sus emuladores, desde la raíz del proyecto y con las dependencias instaladas con los dos archivos de bloqueo.

```bash
npm run lint
npm test
npm --prefix functions test
npm --prefix functions run test:mcp
npm run test:emulators
npm run build
npm run test:guide
PAYPAL_ENV=live npm run verify:payments -- .env.local
```

Las pruebas con emuladores se ejecutan únicamente contra `demo-freenanzas` usando Auth, Firestore y Storage locales. La aplicación se comprobó en Chromium móvil a 390 × 844 con dos usuarios sintéticos. Los totales corresponden a 75 pruebas de la aplicación, 109 de servidor, reglas y MCP, y cinco de la guía. Las repeticiones no incrementan el recuento.

En el entorno real se usó el conector ya autorizado solo para lectura. Se validaron perfil, cuentas, categorías, tarjetas, préstamos, compromisos, gastos recurrentes, presupuestos, movimientos, detalle e historial. En pruebas se simularon las respuestas de PayPal y Gemini. No se realizaron cobros, cancelaciones, eliminación de cuentas reales ni escrituras de prueba en finanzas de producción.

## Operar un cliente MCP

1. Usar el servidor HTTP `https://freenanzas-app.web.app/mcp` y autorizar al cliente desde Freenanzas. El permiso de consulta no da acceso automático a escrituras.
2. Consultar el catálogo y los permisos otorgados. Leer la versión del movimiento antes de corregirlo. Tras una interrupción consultar `get_request_status` con el mismo identificador de solicitud antes de repetir una escritura.
3. Revisar la vista previa de los lotes, aprobar las filas en Freenanzas y confirmar el lote aprobado. Tratar las notas y los conceptos como datos privados del usuario.
4. Administrar permisos en [Conexiones MCP](https://freenanzas-app.web.app/mcp/connect). Tras una revocación el cliente debe solicitar una autorización nueva.

## Recuperación y límites

Se verificaron los 48 archivos de la versión `e62732763c9bf772` y la configuración de Hosting contra la copia `1aa0c7b26e33aa3c`. Antes de restaurar, comprobar si se registraron pagos o ediciones con el nuevo formato. La web anterior no interpreta todas las cuotas y pagos nuevos. Para una incidencia de pantalla, conservar las funciones y reglas vigentes y publicar una corrección compatible. Si procede una reversión completa, comprobar primero el conjunto en emuladores y comparar totales por moneda y mes. Una reversión de Hosting no modifica datos financieros.

La primera carga del neto acumulado lee el historial del titular. La web comparte esa lectura entre las vistas de informe completo y cierra la suscripción 30 segundos después de salir de ellas o inmediatamente al cambiar de usuario. Las consultas de presupuesto y análisis filtran por fecha. Conviene revisar los registros antiguos sin fecha económica antes de comparar un informe filtrado con el histórico general.

Los saldos anotados manualmente en tarjetas y los movimientos de un extracto importado deben contrastarse con el estado de cuenta. Una estimación de efectivo y el simulador de deudas dependen de los valores que el usuario confirme. La compatibilidad con un cliente externo depende de su versión del protocolo y sus permisos.

El [flujo de revisión de planes de PayPal](https://developer.paypal.com/subscriptions/tiers) depende de que ambos ciclos estén en el mismo producto. Comprobar esta condición en la cuenta comercial antes de validar un cambio real. En caso de rechazo, la página conserva el vínculo actual. No se verificó un cargo o una autorización en PayPal Sandbox con credenciales del comercio.

## Aviso técnico sobre las reglas de Firestore

I've set up prototype Security Rules to keep the data in Firestore safe. They are designed to be secure for owner-specific paths, server-managed subscriptions, ledger revisions and payment state. However, you should review and verify them before broadly sharing your app. If you'd like, I can help you harden these rules.
