import Link from 'next/link';
import { getServerSession } from '../../session-server';
import { linkClass } from '../email-forms';
import { SessionRenewal } from '../session-renewal';
import { CheckSession } from './check-session';

// Ejemplo de página privada: repite este patrón en las tuyas.
export default async function AccountPage() {
  const session = await getServerSession();
  if (session.status === 'renew') return <SessionRenewal />;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">Mi cuenta</h1>
      {session.status === 'active' ? (
        <>
          <p>{session.user.displayName} ({session.user.email})</p>
          {session.mfaSetupRequired && (
            <p role="alert">Activa la verificación en dos pasos para usar la administración.</p>
          )}
          <Link className={linkClass} href="/cuenta/seguridad">Verificación en dos pasos</Link>
          <CheckSession userId={session.user.id} />
        </>
      ) : (
        <p role="alert">No se pudo conectar con el servicio. Recarga la página.</p>
      )}
    </main>
  );
}
