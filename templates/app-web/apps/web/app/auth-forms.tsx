'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { authResultSchema, loginSchema, registerSchema } from '@app/contracts';
import type { LoginInput, RegisterInput } from '@app/contracts';

async function submitAuth(
  action: 'register' | 'login',
  input: RegisterInput | LoginInput,
): Promise<boolean> {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:3001';
  const response = await fetch(`${apiUrl}/auth/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  });

  const result: unknown = await response.json();
  return response.ok && authResultSchema.safeParse(result).success;
}

export function AuthForms() {
  const [registerStatus, setRegisterStatus] = useState('');
  const [loginStatus, setLoginStatus] = useState('');
  const registration = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
  });
  const login = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
  });

  return (
    <section className="grid gap-8 sm:grid-cols-2">
      <form
        className="flex flex-col gap-4"
        onSubmit={registration.handleSubmit(async (input) => {
          try {
            const success = await submitAuth('register', input);
            setRegisterStatus(success ? 'Cuenta creada.' : 'No se pudo crear la cuenta.');
          } catch {
            setRegisterStatus('No se pudo conectar con el servicio.');
          }
        })}
      >
        <h2 className="text-xl font-medium">Registro</h2>
        <label className="flex flex-col gap-1">
          Nombre
          <input autoComplete="name" className="rounded border p-2" {...registration.register('displayName')} />
        </label>
        <label className="flex flex-col gap-1">
          Correo
          <input autoComplete="email" className="rounded border p-2" type="email" {...registration.register('email')} />
        </label>
        <label className="flex flex-col gap-1">
          Contraseña
          <input autoComplete="new-password" className="rounded border p-2" type="password" {...registration.register('password')} />
        </label>
        <button className="w-fit rounded border px-4 py-2" type="submit">Crear cuenta</button>
        <p aria-live="polite" role="status">{registerStatus}</p>
      </form>

      <form
        className="flex flex-col gap-4"
        onSubmit={login.handleSubmit(async (input) => {
          try {
            const success = await submitAuth('login', input);
            setLoginStatus(success ? 'Sesión iniciada.' : 'No se pudo iniciar sesión.');
          } catch {
            setLoginStatus('No se pudo conectar con el servicio.');
          }
        })}
      >
        <h2 className="text-xl font-medium">Inicio de sesión</h2>
        <label className="flex flex-col gap-1">
          Correo
          <input autoComplete="username" className="rounded border p-2" type="email" {...login.register('email')} />
        </label>
        <label className="flex flex-col gap-1">
          Contraseña
          <input autoComplete="current-password" className="rounded border p-2" type="password" {...login.register('password')} />
        </label>
        <button className="w-fit rounded border px-4 py-2" type="submit">Iniciar sesión</button>
        <p aria-live="polite" role="status">{loginStatus}</p>
      </form>
    </section>
  );
}
