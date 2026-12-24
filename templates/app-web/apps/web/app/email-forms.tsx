'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { InputHTMLAttributes } from 'react';
import { z } from 'zod';
import {
  emailRequestSchema,
  messageResultSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@app/contracts';
import type { EmailRequestInput } from '@app/contracts';
import { getApiUrl } from '../api-url';
import { withSessionLock } from './session-browser';

export const buttonClass = 'min-h-11 w-fit rounded border px-4 py-2 focus-visible:outline-none focus-visible:ring-2 disabled:opacity-60';
export const linkClass = 'inline-flex min-h-11 w-fit items-center underline focus-visible:outline-none focus-visible:ring-2';

interface Outcome {
  ok: boolean;
  message: string;
}

async function send(path: string, body: unknown): Promise<Outcome> {
  try {
    // Con el mismo turno que la renovación: cambiar la contraseña borra las cookies de sesión.
    const response = await withSessionLock(() => fetch(`${getApiUrl()}/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    }));
    const result = messageResultSchema.safeParse(await response.json().then(
      (value: { message?: unknown }) => ({ message: value.message }),
    ));
    if (response.ok && result.success) return { ok: true, message: result.data.message };
    if ((response.status === 400 || response.status === 429) && result.success) {
      return { ok: false, message: result.data.message };
    }
    return { ok: false, message: 'Tuvimos un problema. Inténtalo de nuevo en unos minutos.' };
  } catch {
    return { ok: false, message: 'No se pudo conectar con el servicio.' };
  }
}

export function Field({ id, label, error, ...input }: InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  error: string | undefined;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className="min-h-11 rounded border p-2 focus-visible:outline-none focus-visible:ring-2"
        {...input}
      />
      {error && <p id={`${id}-error`} role="alert">{error}</p>}
    </div>
  );
}

function Result({ outcome }: { outcome: Outcome | null }) {
  return (
    <p aria-live="polite" role="status">
      {outcome?.ok ? outcome.message : ''}
      {outcome && !outcome.ok ? <span role="alert">{outcome.message}</span> : null}
    </p>
  );
}

const requests = {
  reset: { path: 'password-reset/request', button: 'Enviar enlace' },
  verify: { path: 'email-verification/request', button: 'Reenviar confirmación' },
} as const;

export function EmailRequestForm({ kind }: { kind: keyof typeof requests }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const form = useForm<EmailRequestInput>({ resolver: zodResolver(emailRequestSchema) });
  const { path, button } = requests[kind];
  const pending = form.formState.isSubmitting;

  return (
    <form
      className="flex flex-col gap-4"
      method="post"
      noValidate
      onSubmit={form.handleSubmit(async (input) => {
        setOutcome(null);
        setOutcome(await send(path, input));
      })}
    >
      <Field
        id={`${kind}-email`}
        label="Correo de tu cuenta"
        type="email"
        autoComplete="email"
        error={form.formState.errors.email?.message}
        {...form.register('email')}
      />
      <button aria-busy={pending} className={buttonClass} data-primary-action disabled={pending} type="submit">
        {pending ? 'Enviando…' : button}
      </button>
      <Result outcome={outcome} />
      {outcome?.ok && <p>Puede tardar unos minutos; revisa también el correo no deseado y usa el mensaje más reciente.</p>}
    </form>
  );
}

/** El secreto viaja en el fragmento: no llega al servidor, y aquí se quita también del historial. */
function useLinkToken(): string | undefined {
  const [token, setToken] = useState<string>();
  useEffect(() => {
    function read() {
      const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
      if (value) window.history.replaceState(window.history.state, '', window.location.pathname);
      setToken((previous) => value ?? previous ?? '');
    }
    // Aplazado: el HTML del servidor no tiene fragmento y debe coincidir al hidratar.
    const timer = window.setTimeout(read);
    window.addEventListener('hashchange', read);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('hashchange', read);
    };
  }, []);
  return token;
}

const newPasswordSchema = z.object({
  password: resetPasswordSchema.shape.password,
  confirm: z.string(),
}).refine((value) => value.password === value.confirm, {
  message: 'Las contraseñas no coinciden.',
  path: ['confirm'],
});

export function ResetPasswordForm() {
  const token = useLinkToken();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const form = useForm<z.infer<typeof newPasswordSchema>>({ resolver: zodResolver(newPasswordSchema) });
  const pending = form.formState.isSubmitting;

  if (outcome?.ok) {
    return (
      <div className="flex flex-col gap-4">
        <Result outcome={outcome} />
        <Link className={linkClass} data-primary-action href="/">Iniciar sesión</Link>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      method="post"
      noValidate
      onSubmit={form.handleSubmit(async ({ password }) => {
        setOutcome(null);
        setOutcome(await send('password-reset/confirm', { token, password }));
      })}
    >
      {token === '' && <p role="alert">Falta el enlace. Ábrelo desde el correo o pide uno nuevo.</p>}
      <Field
        id="reset-password"
        label="Nueva contraseña (mínimo 12 caracteres)"
        type="password"
        autoComplete="new-password"
        error={form.formState.errors.password?.message}
        {...form.register('password')}
      />
      <Field
        id="reset-confirm"
        label="Repite la contraseña"
        type="password"
        autoComplete="new-password"
        error={form.formState.errors.confirm?.message}
        {...form.register('confirm')}
      />
      {/* Desactivado hasta tener el enlace: sin JavaScript la contraseña no sale del navegador. */}
      <button aria-busy={pending} className={buttonClass} data-primary-action disabled={!token || pending} type="submit">
        {pending ? 'Guardando…' : 'Cambiar contraseña'}
      </button>
      <noscript><p>Activa JavaScript para usar este enlace.</p></noscript>
      <Result outcome={outcome} />
      <Link className={linkClass} href="/recuperar-contrasena">Pedir un enlace nuevo</Link>
    </form>
  );
}

const confirmationSchema = z.object({ password: verifyEmailSchema.shape.password });

export function VerifyEmailForm() {
  const token = useLinkToken();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const form = useForm<z.infer<typeof confirmationSchema>>({ resolver: zodResolver(confirmationSchema) });
  const pending = form.formState.isSubmitting;

  if (token === undefined) {
    return (
      <>
        <p role="status">Comprobando el enlace…</p>
        <noscript><p>Activa JavaScript para confirmar tu correo.</p></noscript>
      </>
    );
  }
  if (token === '') {
    return (
      <div className="flex flex-col gap-4">
        <p>Abre el enlace que te enviamos. Si no lo tienes o ya venció, pide otro.</p>
        <EmailRequestForm kind="verify" />
      </div>
    );
  }
  if (outcome?.ok) {
    return (
      <div className="flex flex-col gap-4">
        <Result outcome={outcome} />
        <Link className={linkClass} data-primary-action href="/">Iniciar sesión</Link>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      <form
        className="flex flex-col gap-4"
        method="post"
        noValidate
        onSubmit={form.handleSubmit(async ({ password }) => {
          setOutcome(null);
          setOutcome(await send('email-verification/confirm', { token, password }));
        })}
      >
        <Field
          id="verify-password"
          label="La contraseña de tu cuenta"
          type="password"
          autoComplete="current-password"
          error={form.formState.errors.password?.message}
          {...form.register('password')}
        />
        <button aria-busy={pending} className={buttonClass} data-primary-action disabled={pending} type="submit">
          {pending ? 'Confirmando…' : 'Confirmar correo'}
        </button>
        <Result outcome={outcome} />
        <Link className={linkClass} href="/recuperar-contrasena">No recuerdo la contraseña</Link>
      </form>
    </div>
  );
}
