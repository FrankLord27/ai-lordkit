'use client';

import { getApiUrl } from '../api-url';
import { createSessionClient } from '../session-client';

// Web Locks coordina todas las pestañas del origen. Solo existe en HTTPS y en local.
// atajo: sin Web Locks solo se coordina cada pestaña; ampliar si hay que servir por HTTP fuera de local.
export async function withSessionLock<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request('app-session', run) : await run();
}

export const sessionClient = createSessionClient({
  apiUrl: getApiUrl(),
  fetch: (input, init) => fetch(input, init),
  withLock: withSessionLock,
  onEnded: () => {
    const here = `${window.location.pathname}${window.location.search}`;
    window.location.replace(`/?next=${encodeURIComponent(here)}`);
  },
});

/** Entrar, salir y lo que cambie las cookies: con el mismo turno que la renovación, para que no se pisen. */
export function postAuth(action: string, input?: unknown): Promise<Response> {
  return withSessionLock(() => fetch(`${getApiUrl()}/auth/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    credentials: 'include',
    cache: 'no-store',
    // Con un plazo corto diría que falló lo que la API sí completó.
    signal: AbortSignal.timeout(15_000),
  }));
}

/** Mensaje de la API para los errores que explica al usuario; el resto recibe uno general. */
export async function apiMessage(response: Response): Promise<string> {
  const body: unknown = [400, 401, 403, 409, 429].includes(response.status)
    ? await response.json().catch(() => null)
    : null;
  return typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
    ? body.message
    : 'Tuvimos un problema. Inténtalo de nuevo en unos minutos.';
}
