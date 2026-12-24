'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { loginResultSchema, loginSchema, registerSchema } from '@app/contracts';
import type { LoginInput, LoginResult, RegisterInput } from '@app/contracts';
import { safeInternalPath } from '../session-client';
import { MfaLoginForm } from './mfa-login-form';
import { postAuth } from './session-browser';

const linkClass = 'inline-flex min-h-11 w-fit items-center underline focus-visible:outline-none focus-visible:ring-2';

async function submitAuth(
  action: 'register' | 'login',
  input: RegisterInput | LoginInput,
): Promise<{ result: LoginResult | null; unconfirmed: boolean }> {
  const response = await postAuth(action, input);
  const parsed = loginResultSchema.safeParse(await response.json());
  return {
    result: response.ok && parsed.success ? parsed.data : null,
    // La API solo responde 403 a quien ya puso la contraseña correcta.
    unconfirmed: response.status === 403,
  };
}

export function AuthForms() {
  const [registerStatus, setRegisterStatus] = useState('');
  const [loginStatus, setLoginStatus] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const registration = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
  });
  const login = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
  });

  function enter({ mfaSetupRequired }: LoginResult) {
    setNeedsCode(false);
    setLoginStatus('Sesión iniciada.');
    const next = mfaSetupRequired
      ? '/cuenta/seguridad'
      : safeInternalPath(new URLSearchParams(window.location.search).get('next'));
    if (next) window.location.assign(next);
  }

  async function logout() {
    setIsLoggingOut(true);
    try {
      const response = await postAuth('logout');
      setLoginStatus(response.ok ? 'Sesión cerrada.' : 'No se pudo cerrar la sesión.');
    } catch {
      setLoginStatus('No se pudo conectar con el servicio.');
    } finally {
      setIsLoggingOut(false);
    }
  }

  return (
    <section className="grid gap-8 sm:grid-cols-2">
      <form
        className="flex flex-col gap-4"
        method="post"
        noValidate
        onSubmit={registration.handleSubmit(async (input) => {
          try {
            const { result } = await submitAuth('register', input);
            setRegisterStatus(result
              ? 'Cuenta creada. Revisa tu correo para confirmarla antes de entrar.'
              : 'No se pudo crear la cuenta.');
          } catch {
            setRegisterStatus('No se pudo conectar con el servicio.');
          }
        })}
      >
        <h2 className="text-xl font-medium">Registro</h2>
        <label className="flex flex-col gap-1">
          Nombre
          <input
            id="register-displayName"
            autoComplete="name"
            aria-invalid={Boolean(registration.formState.errors.displayName)}
            aria-describedby={registration.formState.errors.displayName ? 'register-displayName-error' : undefined}
            className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
            {...registration.register('displayName')}
          />
          {registration.formState.errors.displayName && (
            <p id="register-displayName-error" role="alert">
              {registration.formState.errors.displayName.message}
            </p>
          )}
        </label>
        <label className="flex flex-col gap-1">
          Correo
          <input
            id="register-email"
            autoComplete="email"
            aria-invalid={Boolean(registration.formState.errors.email)}
            aria-describedby={registration.formState.errors.email ? 'register-email-error' : undefined}
            className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
            type="email"
            {...registration.register('email')}
          />
          {registration.formState.errors.email && (
            <p id="register-email-error" role="alert">{registration.formState.errors.email.message}</p>
          )}
        </label>
        <label className="flex flex-col gap-1">
          Contraseña
          <input
            id="register-password"
            autoComplete="new-password"
            aria-invalid={Boolean(registration.formState.errors.password)}
            aria-describedby={registration.formState.errors.password ? 'register-password-error' : undefined}
            className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
            type="password"
            {...registration.register('password')}
          />
          {registration.formState.errors.password && (
            <p id="register-password-error" role="alert">
              {registration.formState.errors.password.message}
            </p>
          )}
        </label>
        <button
          aria-busy={registration.formState.isSubmitting}
          className="min-h-11 w-fit rounded border px-4 py-2 focus-visible:outline-none focus-visible:ring-2"
          disabled={registration.formState.isSubmitting}
          type="submit"
        >
          {registration.formState.isSubmitting ? 'Enviando…' : 'Crear cuenta'}
        </button>
        <p aria-live="polite" role="status">{registerStatus}</p>
      </form>

      {needsCode ? (
        <MfaLoginForm
          onDone={enter}
          onRestart={(message) => {
            setNeedsCode(false);
            setLoginStatus(message);
          }}
        />
      ) : <form
        className="flex flex-col gap-4"
        method="post"
        noValidate
        onSubmit={login.handleSubmit(async (input) => {
          try {
            const { result, unconfirmed } = await submitAuth('login', input);
            if (result?.mfaRequired) {
              login.resetField('password');
              setLoginStatus('');
              setNeedsCode(true);
            } else if (result) enter(result);
            else if (unconfirmed) setLoginStatus('Confirma tu correo antes de entrar.');
            else setLoginStatus('No se pudo iniciar sesión.');
          } catch {
            setLoginStatus('No se pudo conectar con el servicio.');
          }
        })}
      >
        <h2 className="text-xl font-medium">Inicio de sesión</h2>
        <label className="flex flex-col gap-1">
          Correo
          <input
            id="login-email"
            autoComplete="username"
            aria-invalid={Boolean(login.formState.errors.email)}
            aria-describedby={login.formState.errors.email ? 'login-email-error' : undefined}
            className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
            type="email"
            {...login.register('email')}
          />
          {login.formState.errors.email && (
            <p id="login-email-error" role="alert">{login.formState.errors.email.message}</p>
          )}
        </label>
        <label className="flex flex-col gap-1">
          Contraseña
          <input
            id="login-password"
            autoComplete="current-password"
            aria-invalid={Boolean(login.formState.errors.password)}
            aria-describedby={login.formState.errors.password ? 'login-password-error' : undefined}
            className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
            type="password"
            {...login.register('password')}
          />
          {login.formState.errors.password && (
            <p id="login-password-error" role="alert">{login.formState.errors.password.message}</p>
          )}
        </label>
        <div className="flex flex-wrap gap-4">
          <button
            aria-busy={login.formState.isSubmitting}
            className="min-h-11 w-fit rounded border px-4 py-2 focus-visible:outline-none focus-visible:ring-2"
            data-primary-action
            disabled={login.formState.isSubmitting || isLoggingOut}
            type="submit"
          >
            {login.formState.isSubmitting ? 'Enviando…' : 'Iniciar sesión'}
          </button>
          <button
            aria-busy={isLoggingOut}
            className="min-h-11 w-fit rounded border px-4 py-2 focus-visible:outline-none focus-visible:ring-2"
            disabled={login.formState.isSubmitting || isLoggingOut}
            onClick={logout}
            type="button"
          >
            {isLoggingOut ? 'Cerrando…' : 'Cerrar sesión'}
          </button>
        </div>
        <p aria-live="polite" role="status">{loginStatus}</p>
        <Link className={linkClass} href="/recuperar-contrasena">¿Olvidaste tu contraseña?</Link>
        <Link className={linkClass} href="/verificar-correo">Reenviar la confirmación del correo</Link>
      </form>}
    </section>
  );
}
