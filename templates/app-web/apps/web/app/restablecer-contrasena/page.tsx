import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { ResetPasswordForm, linkClass } from '../email-forms';

export const metadata: Metadata = {
  title: 'Nueva contraseña',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function ResetPasswordPage() {
  await connection();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Nueva contraseña</h1>
        <p className="mt-2">Al cambiarla se cierran todas las sesiones.</p>
      </header>
      <ResetPasswordForm />
      <Link className={linkClass} href="/">Volver al inicio</Link>
    </main>
  );
}
