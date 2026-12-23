import { connection } from 'next/server';
import { AuthForms } from './auth-forms';

export default async function HomePage() {
  await connection();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-8 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Cuenta de usuario</h1>
        <p className="mt-2">Regístrate o inicia sesión.</p>
      </header>
      <AuthForms />
    </main>
  );
}
