'use client';

import { useState } from 'react';
import { sessionClient } from '../session-browser';

// Ejemplo de petición privada desde el navegador: usa sessionClient.request.
export function CheckSession({ userId }: Readonly<{ userId: string }>) {
  const [status, setStatus] = useState('');
  const [isChecking, setIsChecking] = useState(false);

  async function check() {
    setIsChecking(true);
    setStatus('');
    try {
      const response = await sessionClient.request('/auth/me', userId);
      setStatus(response.ok ? 'Tu sesión sigue activa.' : 'No se pudo comprobar la sesión.');
    } catch {
      setStatus('No se pudo conectar con el servicio.');
    } finally {
      setIsChecking(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        aria-busy={isChecking}
        className="min-h-11 w-fit rounded border px-4 py-2 focus-visible:outline-none focus-visible:ring-2"
        disabled={isChecking}
        onClick={check}
        type="button"
      >
        {isChecking ? 'Comprobando…' : 'Comprobar sesión'}
      </button>
      <p aria-live="polite" role="status">{status}</p>
    </div>
  );
}
