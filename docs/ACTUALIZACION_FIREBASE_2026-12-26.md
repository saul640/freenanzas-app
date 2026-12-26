# Freenanzas · Actualización y pruebas del 26 de diciembre de 2026

La revisión parte de `272e9c6`. Complementa la [verificación anterior](VERIFICACION_2026-12-26.md). La web se publica en [Firebase Hosting](https://freenanzas-app.web.app) y la [guía vigente](https://freenanzas-app.web.app/guia/) contiene las instrucciones para los usuarios.

## Cambios que afectan a los usuarios

- Inicio escucha los cinco movimientos más recientes y un resumen privado por titular. Al abrir una cuenta por primera vez, el servidor calcula sus saldos desde los movimientos. Cada cambio posterior actualiza el resumen dentro de la misma transacción de Firestore. Las exportaciones y la conciliación mantienen acceso al historial completo.
- Si el resumen falla o tarda más de 12 segundos, se consulta el historial completo. Una copia parcial en la caché no se utiliza para calcular el saldo. El documento derivado admite lectura individual del titular y la función de preparación exige autenticación y App Check.
- Las importaciones consultan los índices de referencia externa y huella de fila por usuario. Los reintentos se prueban con historiales de más de 5.000 movimientos.
- El asesor calcula una previsión mensual y avisa sobre gastos y compromisos. El filtro de compra simula el saldo después de obligaciones y reservas. Son estimaciones. La explicación opcional por IA recibe un resumen acotado. Los cálculos siguen disponibles si el proveedor falla.
- Se distinguen pesos y dólares al pagar tarjetas, gestionar préstamos, consultar presupuestos, comparar estrategias de deuda y exportar. Cambiar la moneda de un pago de tarjeta limpia el importe. La tasa en dólares se registra por separado.
- Se revisaron el menú de vencimientos, el acceso desde pantallas pequeñas, la cancelación de borrados y la recuperación ante errores de PayPal. La guía HTML y su PDF usan capturas de cuentas ficticias.

La web instalada vuelve a buscar versiones al recuperar la conexión, al volver a una pestaña activa y de forma periódica mientras está visible. Tras una actualización aparece un aviso. Guarda los datos pendientes antes de elegir «Recargar», o pulsa «Más tarde» para continuar. Si tenías abierta una versión anterior a este aviso, guarda tu trabajo y vuelve a abrir la aplicación cuando tengas conexión.

## Medidas reproducibles

Se compararon dos compilaciones de producción. La tabla suma bytes de archivos sin comprimir. El JavaScript inicial incluye los módulos referenciados directamente por el HTML, incluidos los enlaces de precarga. El inventario de la PWA suma los recursos del manifiesto de precaché. No mide el tiempo que percibe un usuario.

| Medida | Anterior | Actual |
| --- | ---: | ---: |
| JavaScript inicial | 864.942 B | 450.615 B |
| Precaché de la PWA | 3.019.172 B | 1.719.190 B |
| Fuente de símbolos | 5.397.756 B | 37.320 B |

Se midió una proyección de 30.000 filas en memoria. En el emulador local se crearon 2.000 perfiles sintéticos, se registró un movimiento por perfil y se repitió cada solicitud para comprobar que no había duplicados. La tanda final de 2.000 lecturas simultáneas del resumen alcanzó un percentil 95 de 253 ms. El resultado corresponde al emulador en una máquina, sin la latencia ni las cuotas de producción.

## Cómo repetir los controles

Las versiones usadas fueron Node 24 y npm 11.21.3 para la web, Node 22 para Functions, Firebase CLI 16, Java 25 y Playwright 1.65.0. Instala desde los dos archivos de bloqueo. La CLI de Firebase debe estar en la ruta de ejecución para las pruebas con emuladores. Ejecuta cada tanda por separado para liberar los puertos. Todos los escenarios de escritura usan `demo-freenanzas`.

```bash
# Node 22
npm --prefix functions ci
npm --prefix functions run lint
npm --prefix functions run lint:mcp
npm --prefix functions audit

# Node 24 y npm 11
npm ci
npm audit
npm run lint
npm test
npm run build
npm run test:guide
# Si CHROMIUM_PATH no apunta a un Chromium local, instala el del proyecto
npx playwright install chromium
npm run test:browser

# Node 22
npm run test:emulators
firebase emulators:exec --config firebase.test.json --only firestore --project demo-freenanzas "npm --prefix functions run benchmark:overview -- 2000"
```

- Pasaron 96 pruebas de interfaz y lógica, 12 de contabilidad y presupuestos, 6 de la guía y 114 del conjunto de servidor, reglas y MCP. Se verificaron además tres escenarios en Chromium con Auth y Firestore emulados.
- El primer escenario recorre OAuth con PKCE, renovación del acceso, aprobación desde otra pestaña, actualización del saldo, simulación y revocación. También se revisó una compra de USD 10 con una comisión de USD 0,30. La pantalla indica qué fila falta y espera a que el usuario la marque. Tras la aprobación y la confirmación del asistente, ambas filas apuntan a un solo registro de USD 10,30. El segundo escenario comprueba pagos y anulaciones. El tercero comprueba una cuenta vencida, el fallo del proveedor, el reintento y la salida. Los proveedores externos se aíslan durante estas pruebas.
- Las 22 herramientas MCP se probaron mediante HTTP en el entorno de demostración. En producción se verificaron 11 consultas de lectura. Otras aplicaciones cliente pueden requerir consentimiento y permisos propios. El usuario puede gestionar sus permisos en [Conexiones MCP](https://freenanzas-app.web.app/mcp/connect).
- En pruebas adicionales se comprobaron las vistas a 320, 390, 912 y 1.440 píxeles, y se compararon cantidades, referencias de fila y totales de PDF y Excel con 5, 45 y 46 movimientos.
- Para actualizar símbolos, instala `fonttools[woff]` y ejecuta `python3 scripts/subset-symbols.py` antes de compilar. Tras cambiar el manual, regenera el PDF y comprueba sus enlaces antes de publicar.

## Control después del despliegue

Conserva la misma compilación local y ejecuta `npm run verify:hosting` con Node 24 y Chromium. La verificación compara cada archivo por HTTPS con la salida local y comprueba las rutas alternativas, el origen OAuth, PKCE, el rechazo de un intento sin sesión, las cabeceras del SDK de Storage, cuatro tamaños de pantalla y la apertura de la pantalla de acceso sin red. El navegador usa una sesión anónima nueva. La primera instalación de la PWA puede seguir descargando archivos después de mostrar la página.

## Servicios externos

`PAYPAL_ENV=live npm run verify:payments -- .env.local` valida la configuración local. Para consultar los planes desde un entorno de servidor con credenciales ya cargadas, usa `PAYPAL_ENV=live npm run verify:catalog`. Se comprobaron ambos ciclos de facturación activos, la configuración del webhook y la carga del SDK. Se verificó la disponibilidad de los dos modelos de Gemini mediante metadatos, sin generar texto con cargo a la cuenta.

Para completar la prueba comercial aislada se necesita una cuenta de vendedor y otra de comprador de PayPal Sandbox. El verificador admite `PAYPAL_ENV=sandbox npm run verify:catalog` con `PAYPAL_SANDBOX_CLIENT_ID`, `PAYPAL_SANDBOX_SECRET`, `PAYPAL_SANDBOX_PLAN_MONTHLY` y `PAYPAL_SANDBOX_PLAN_ANNUAL` en el servidor. La consulta del catálogo no efectúa cobros. Validar el alta, la notificación firmada, la cancelación y la reactivación en un entorno separado antes de afirmar que se completó el ciclo comercial. Nunca guardar secretos en Git ni en variables `VITE_`.

## Publicación y recuperación

Se verificaron 16 funciones en `us-central1`, cinco índices compuestos, las reglas de Firestore y Storage, y la conservación de la configuración de MCP. Antes de activar una versión de Hosting, se comparan el inventario y la configuración con la versión anterior. Esta entrega preserva los recursos de la versión anterior para las pestañas abiertas.

Si falla la web, restaurar la versión previa de Hosting desde el historial de Firebase y comprobar el inicio, el acceso y las rutas MCP. Mantener los índices y el servidor compatibles con las sesiones activas. Si se necesita retirar el actualizador de saldos, retirar primero la interfaz que consume el resumen. Antes de reactivarla, reconstruir cualquier resumen que haya quedado sin actualizar durante el intervalo. Conservar los movimientos y el registro de operaciones como fuente de datos.
