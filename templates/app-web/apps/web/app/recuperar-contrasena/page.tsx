import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { EmailRequestForm, linkClass } from '../email-forms';

export const metadata: Metadata = {
  title: 'Recuperar contraseña',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function PasswordRecoveryPage() {
  await connection();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Recuperar contraseña</h1>
        <p className="mt-2">Te enviaremos un enlace de un solo uso.</p>
      </header>
      <EmailRequestForm kind="reset" />
      <Link className={linkClass} href="/">Volver al inicio</Link>
    </main>
  );
}
