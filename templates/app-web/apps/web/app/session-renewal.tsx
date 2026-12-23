'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { sessionClient } from './session-browser';

// Se muestra cuando el servidor no pudo confirmar la sesión. Renueva en el navegador
// y vuelve a pedir la página. Si el servidor sigue sin verla, se detiene: no hay bucle.
export function SessionRenewal() {
  const router = useRouter();
  const [isReloading, startReload] = useTransition();
  const [result, setResult] = useState<'checking' | 'reloaded' | 'unavailable'>('checking');

  useEffect(() => {
    void sessionClient.renew().then((renewal) => {
      if (renewal === 'active') {
        startReload(() => {
          router.refresh();
          setResult('reloaded');
        });
      } else if (renewal === 'unavailable') {
        setResult('unavailable');
      }
    });
  }, [router]);

  const failed = result === 'unavailable' || (result === 'reloaded' && !isReloading);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-4 p-6">
      {failed ? (
        <>
          <p role="alert">No se pudo confirmar tu sesión.</p>
          <Link className="w-fit underline focus-visible:outline-none focus-visible:ring-2" href="/?next=/cuenta">
            Ir a la entrada
          </Link>
        </>
      ) : (
        <p role="status">Comprobando tu sesión…</p>
      )}
    </main>
  );
}
