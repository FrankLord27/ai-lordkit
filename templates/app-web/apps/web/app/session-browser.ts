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
