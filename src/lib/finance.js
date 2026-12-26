import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../firebase';
import { localDateKey } from '../utils/date';

// Retain the same intent across a lost response and page reload. Never store
// financial fields or credentials as part of the browser key.
const pending = new Map();
export async function saveMovement(command) {
  const uid = auth?.currentUser?.uid;
  if (!uid || !functions) throw new Error('Inicia sesión de nuevo.');
  const payload = { date: localDateKey(), ...command };
  if (command.action === 'undo') delete payload.date;
  const bytes = new TextEncoder().encode(JSON.stringify([uid, payload]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const key = 'freenanzas:intent:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (pending.has(key)) return pending.get(key);
  let requestId;
  try { requestId = sessionStorage.getItem(key); } catch { /* Memory fallback below. */ }
  requestId ||= crypto.randomUUID();
  try { sessionStorage.setItem(key, requestId); } catch { /* Private mode. */ }
  const task = httpsCallable(functions, 'saveFinanceMovement')({ requestId, command: payload })
    .then(({ data }) => {
      if (!data?.transactionId) throw new Error('El guardado no fue confirmado. Revisa el historial.');
      try { sessionStorage.removeItem(key); } catch { /* Private mode. */ }
      return data;
    }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
export const movementError = e => ['functions/failed-precondition','functions/invalid-argument'].includes(e?.code)
  ? e.message : 'No pudimos confirmar el cambio. Revisa tu conexión y el historial antes de repetirlo.';
