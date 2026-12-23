// Renovación de la sesión desde el navegador. Sin importaciones para poder probarlo contra la API real.
export type RenewalResult = 'active' | 'ended' | 'unavailable';

export interface SessionClientOptions {
  apiUrl: string;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  /** Exclusión entre pestañas: la API toma dos renovaciones a la vez como robo del token. */
  withLock: <T>(run: () => Promise<T>) => Promise<T>;
  /** La sesión ya no se puede renovar. */
  onEnded: () => void;
}

export function createSessionClient({ apiUrl, fetch, withLock, onEnded }: SessionClientOptions) {
  let renewal: Promise<RenewalResult> | null = null;
  let ended = false;

  function send(path: string, init: RequestInit = {}, timeoutMs = 5_000): Promise<Response> {
    return fetch(`${apiUrl}${path}`, {
      ...init,
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  // Las cookies no se ven desde aquí: solo la API sabe de quién es ahora la sesión.
  async function isSessionOf(userId: string): Promise<boolean> {
    try {
      const response = await send('/auth/me');
      const body: unknown = response.ok ? await response.json() : null;
      return typeof body === 'object' && body !== null && 'user' in body
        && typeof body.user === 'object' && body.user !== null && 'id' in body.user
        && body.user.id === userId;
    } catch {
      return false;
    }
  }

  async function renewUnderLock(): Promise<RenewalResult> {
    // Otra pestaña pudo renovar mientras esta esperaba el turno.
    const current = await send('/auth/me');
    if (current.ok) return 'active';
    if (current.status !== 401) return 'unavailable';
    // Plazo holgado: abortar cuando la API ya rotó perdería la cookie nueva.
    const refreshed = await send('/auth/refresh', { method: 'POST' }, 15_000);
    if (refreshed.ok) return 'active';
    return refreshed.status === 401 ? 'ended' : 'unavailable';
  }

  function renew(): Promise<RenewalResult> {
    renewal ??= withLock(renewUnderLock)
      .catch((): RenewalResult => 'unavailable')
      .then((result) => {
        if (result === 'active') ended = false;
        if (result === 'ended' && !ended) {
          ended = true;
          onEnded();
        }
        return result;
      })
      .finally(() => { renewal = null; });
    return renewal;
  }

  /**
   * Para rutas protegidas, en nombre de `userId`: ante un 401 renueva una vez y repite la
   * petición solo si la sesión sigue siendo suya; otra pestaña pudo entrar con otra cuenta.
   */
  async function request(path: string, userId: string, init?: RequestInit): Promise<Response> {
    const response = await send(path, init);
    if (response.status !== 401 || await renew() !== 'active') return response;
    // Con el turno tomado, nadie cambia de cuenta entre la comprobación y la repetición.
    return withLock(async () => (await isSessionOf(userId) ? send(path, init) : response));
  }

  return { request, renew };
}

/** El destino tras entrar solo puede ser una ruta de esta web. */
export function safeInternalPath(value: string | null): string | null {
  if (!value?.startsWith('/') || /[\u0000-\u001F\u007F\\]/.test(value)) return null;
  const base = 'http://internal.invalid';
  if (!URL.canParse(value, base)) return null;
  const url = new URL(value, base);
  if (url.origin !== base || url.pathname.startsWith('//')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
