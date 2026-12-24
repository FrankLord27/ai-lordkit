import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerSession } from '../../../session-server';
import { linkClass } from '../../email-forms';
import { SessionRenewal } from '../../session-renewal';
import { SecurityPanel } from './security-panel';

export const metadata: Metadata = {
  title: 'Verificación en dos pasos',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function SecurityPage() {
  const session = await getServerSession();
  if (session.status === 'renew') return <SessionRenewal />;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Verificación en dos pasos</h1>
        <p className="mt-2">Además de tu contraseña, pide un código de tu teléfono al entrar.</p>
      </header>
      {session.status === 'active' ? (
        <SecurityPanel userId={session.user.id} />
      ) : (
        <p role="alert">No se pudo conectar con el servicio. Recarga la página.</p>
      )}
      <Link className={linkClass} href="/cuenta">Volver a mi cuenta</Link>
    </main>
  );
}
