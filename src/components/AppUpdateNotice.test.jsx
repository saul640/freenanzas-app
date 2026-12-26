// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import AppUpdateNotice from './AppUpdateNotice';

const previous = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
let workers, registration;
const open = () => render(<StrictMode><input aria-label="Concepto" /><AppUpdateNotice /></StrictMode>);
function activate() {
    workers.controller = {};
    act(() => workers.dispatchEvent(new Event('controllerchange')));
}

describe('Aviso de nueva versión', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        registration = {active:{}, update:vi.fn().mockResolvedValue(undefined)};
        workers = Object.assign(new EventTarget(), {
            controller:null, getRegistration:vi.fn().mockResolvedValue(registration),
        });
        Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:workers});
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.useRealTimers();
        if (previous) Object.defineProperty(navigator,'serviceWorker',previous);
        else delete navigator.serviceWorker;
    });

    it('distingue instalación y cambio, conserva el borrador y permite posponer', () => {
        open();
        activate();
        expect(screen.queryByRole('status')).toBeNull();
        const draft = screen.getByLabelText('Concepto');
        fireEvent.change(draft,{target:{value:'Pago por revisar'}});
        activate();
        expect(screen.getByRole('button',{name:'Recargar'})).toBeTruthy();
        fireEvent.click(screen.getByRole('button',{name:'Más tarde'}));
        expect(screen.queryByRole('status')).toBeNull();
        expect(draft.value).toBe('Pago por revisar');
    });

    it('reintenta tras la publicación y evita solicitudes seguidas al volver', async () => {
        open();
        await act(() => vi.advanceTimersByTimeAsync(120000));
        expect(registration.update).toHaveBeenCalledTimes(1);
        document.dispatchEvent(new Event('visibilitychange'));
        expect(workers.getRegistration).toHaveBeenCalledTimes(1);
        await act(() => vi.advanceTimersByTimeAsync(60000));
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));
        expect(registration.update).toHaveBeenCalledTimes(2);
    });

    it('omite la pestaña oculta, tolera un fallo de red y consulta al reconectar', async () => {
        const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(true);
        open();
        await act(() => vi.advanceTimersByTimeAsync(120000));
        expect(workers.getRegistration).not.toHaveBeenCalled();
        hidden.mockReturnValue(false);
        registration.update.mockRejectedValueOnce(new Error('Sin red'));
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));
        await act(async () => window.dispatchEvent(new Event('online')));
        expect(registration.update).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('libera los eventos y los temporizadores al cerrar la pantalla', async () => {
        const {unmount} = open();
        unmount();
        window.dispatchEvent(new Event('online'));
        await act(() => vi.advanceTimersByTimeAsync(1800000));
        expect(workers.getRegistration).not.toHaveBeenCalled();
    });

    it('continúa si el navegador prohíbe el acceso a la instalación', () => {
        Object.defineProperty(navigator,'serviceWorker',{configurable:true,get(){throw new Error('Acceso desactivado');}});
        open();
        expect(screen.getByLabelText('Concepto')).toBeTruthy();
        expect(screen.queryByRole('status')).toBeNull();
    });
});
