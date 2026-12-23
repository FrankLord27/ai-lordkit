import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { VerifyEmailForm, linkClass } from '../email-forms';

export const metadata: Metadata = {
  title: 'Confirmar correo',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function VerifyEmailPage() {
  await connection();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Confirmar correo</h1>
        <p className="mt-2">La cuenta se activa cuando confirmas tu dirección.</p>
      </header>
      <VerifyEmailForm />
      <Link className={linkClass} href="/">Volver al inicio</Link>
    </main>
  );
}
