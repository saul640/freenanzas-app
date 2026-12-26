import { useEffect, useState } from 'react';

const MIN_INTERVAL = 60_000;

// A new service worker can take over while a form is open. A reload must
// always be a deliberate action, including after the network comes back.
export default function AppUpdateNotice() {
    const [available, setAvailable] = useState(false);

    useEffect(() => {
        let workers;
        try {
            workers = navigator.serviceWorker;
        } catch {
            return; // Some browsers deny service worker access in private tabs.
        }
        if (!workers?.getRegistration) return;

        let current = workers.controller;
        let lastCheck = Date.now();
        let checking = false;
        let active = true;

        function onChange() {
            const next = workers.controller;
            if (current && next && current !== next) setAvailable(true);
            current = next;
        }

        async function check() {
            if (!active || checking || document.hidden || !navigator.onLine) return;
            if (Date.now() - lastCheck < MIN_INTERVAL) return;
            lastCheck = Date.now();
            checking = true;
            try {
                const registration = await workers.getRegistration('/');
                if (active && registration?.active && !registration.installing) {
                    await registration.update();
                }
            } catch {
                // A transient connection failure must not block the current app.
            } finally {
                checking = false;
            }
        }

        function online() {
            lastCheck = 0;
            void check();
        }

        workers.addEventListener('controllerchange', onChange);
        document.addEventListener('visibilitychange', check);
        window.addEventListener('online', online);
        window.addEventListener('pageshow', check);
        // A tab opened during publication can initially see the old response.
        const retry = window.setTimeout(check, 2 * MIN_INTERVAL);
        const interval = window.setInterval(check, 30 * MIN_INTERVAL);
        return () => {
            active = false;
            window.clearTimeout(retry);
            window.clearInterval(interval);
            workers.removeEventListener('controllerchange', onChange);
            document.removeEventListener('visibilitychange', check);
            window.removeEventListener('online', online);
            window.removeEventListener('pageshow', check);
        };
    }, []);

    if (!available) return null;
    return (
        <aside aria-label="Actualización de Freenanzas" className="fixed inset-x-3 bottom-24 z-50 mx-auto max-w-sm rounded-2xl border border-emerald-200 bg-white p-4 text-slate-900 shadow-xl">
            <p role="status" className="text-sm font-semibold">Hay una nueva versión de Freenanzas.</p>
            <p className="mt-1 text-sm text-slate-700">Guarda los cambios pendientes antes de recargar.</p>
            <div className="mt-2 flex justify-end gap-2 text-sm font-semibold">
                <button type="button" className="min-h-11 rounded-xl px-3" onClick={() => setAvailable(false)}>Más tarde</button>
                <button type="button" className="min-h-11 rounded-xl bg-emerald-800 px-4 text-white" onClick={() => window.location.reload()}>Recargar</button>
            </div>
        </aside>
    );
}
