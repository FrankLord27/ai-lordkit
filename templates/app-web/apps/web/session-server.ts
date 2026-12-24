import { cookies } from 'next/headers';
import { authResultSchema } from '@app/contracts';
import type { PublicUser } from '@app/contracts';
import { getApiUrl } from './api-url';

export type ServerSession =
  | { status: 'active'; user: PublicUser; mfaSetupRequired: boolean }
  | { status: 'renew' }
  | { status: 'unavailable' };

// Para componentes de servidor. No renueva: aquí no se pueden guardar cookies y
// competiría con el navegador. Solo reenvía a la API la cookie de acceso.
export async function getServerSession(): Promise<ServerSession> {
  const store = await cookies();
  const access = ['__Host-session', 'session']
    .map((name) => store.get(name))
    .find((cookie) => cookie !== undefined && /^[A-Za-z0-9_-]{43}$/.test(cookie.value));
  if (!access) return { status: 'renew' };

  try {
    const response = await fetch(`${getApiUrl()}/auth/me`, {
      headers: { cookie: `${access.name}=${access.value}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401) return { status: 'renew' };
    if (!response.ok) return { status: 'unavailable' };
    const result = authResultSchema.safeParse(await response.json());
    if (!result.success) return { status: 'unavailable' };
    return {
      status: 'active',
      user: result.data.user,
      mfaSetupRequired: result.data.mfaSetupRequired === true,
    };
  } catch {
    return { status: 'unavailable' };
  }
}
