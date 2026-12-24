'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { ReactNode } from 'react';
import {
  messageResultSchema,
  mfaBackupCodesSchema,
  mfaManageSchema,
  mfaSetupSchema,
  mfaStatusSchema,
} from '@app/contracts';
import type { MfaManageInput, MfaSetup, MfaStatus } from '@app/contracts';
import { buttonClass, Field } from '../../email-forms';
import { apiMessage, postAuth, sessionClient } from '../../session-browser';

const offline = 'No se pudo conectar con el servicio.';
type View =
  | { name: 'loading' }
  | { name: 'error'; message: string }
  | { name: 'status'; status: MfaStatus; notice?: string }
  | { name: 'setup'; setup: MfaSetup }
  | { name: 'codes'; codes: string[] };

/** Devuelve los datos o lanza con el texto para el usuario. Antes renueva la sesión si hace falta. */
async function post<T>(action: string, schema: { parse: (value: unknown) => T }, input?: MfaManageInput): Promise<T> {
  let response: Response;
  try {
    await sessionClient.renew();
    response = await postAuth(`mfa/${action}`, input);
  } catch {
    throw new Error(offline);
  }
  if (!response.ok) throw new Error(await apiMessage(response));
  return schema.parse(await response.json());
}

const textOf = (error: unknown): string => (error instanceof Error ? error.message : offline);

/** Al cambiar de paso, el foco va a su título: quien usa lector de pantalla se entera del cambio. */
function StepTitle({ children }: Readonly<{ children: ReactNode }>) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return <h2 className="text-xl font-medium outline-none" ref={ref} tabIndex={-1}>{children}</h2>;
}

function CopyButton({ value, label }: Readonly<{ value: string; label: string }>) {
  const [status, setStatus] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-4">
      <button
        className={buttonClass}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setStatus('Copiado.'),
            () => setStatus('No se pudo copiar. Selecciónalo y cópialo a mano.'),
          );
        }}
        type="button"
      >
        {label}
      </button>
      <span aria-live="polite" role="status">{status}</span>
    </div>
  );
}

function ManageForm({ id, codeLabel, onlyApp = false, primary = false, button, busy, onSubmit }: Readonly<{
  id: string;
  codeLabel: string;
  onlyApp?: boolean;
  primary?: boolean;
  button: string;
  busy: string;
  onSubmit: (input: MfaManageInput) => Promise<void>;
}>) {
  const [error, setError] = useState('');
  const form = useForm<MfaManageInput>({ resolver: zodResolver(mfaManageSchema) });
  const { errors, isSubmitting: pending } = form.formState;

  return (
    <form
      className="flex flex-col gap-4"
      method="post"
      noValidate
      onSubmit={form.handleSubmit(async (input) => {
        setError('');
        try {
          await onSubmit(input);
        } catch (cause) {
          setError(textOf(cause));
        }
      })}
    >
      <Field
        id={`${id}-code`}
        label={codeLabel}
        type="text"
        inputMode={onlyApp ? 'numeric' : 'text'}
        autoComplete="one-time-code"
        spellCheck={false}
        error={errors.code?.message}
        {...form.register('code')}
      />
      <Field
        id={`${id}-password`}
        label="Tu contraseña"
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      <button
        aria-busy={pending}
        className={buttonClass}
        data-primary-action={primary || undefined}
        disabled={pending}
        type="submit"
      >
        {pending ? busy : button}
      </button>
      <p aria-live="polite" role="status">{error && <span role="alert">{error}</span>}</p>
    </form>
  );
}

export function SecurityPanel({ userId }: Readonly<{ userId: string }>) {
  const [view, setView] = useState<View>({ name: 'loading' });
  const [starting, setStarting] = useState(false);

  const load = useCallback(async (notice?: string) => {
    try {
      const response = await sessionClient.request('/auth/mfa', userId);
      if (!response.ok) throw new Error(await apiMessage(response));
      const status = mfaStatusSchema.parse(await response.json());
      setView({ name: 'status', status, ...(notice ? { notice } : {}) });
    } catch {
      setView({ name: 'error', message: 'No se pudo cargar la seguridad de tu cuenta.' });
    }
  }, [userId]);

  useEffect(() => {
    // Aplazado: la primera pintura es el esqueleto, igual que en el servidor.
    const timer = window.setTimeout(() => void load());
    return () => window.clearTimeout(timer);
  }, [load]);

  async function start() {
    setStarting(true);
    try {
      setView({ name: 'setup', setup: await post('setup', mfaSetupSchema) });
    } catch (error) {
      setView({ name: 'error', message: textOf(error) });
    } finally {
      setStarting(false);
    }
  }

  async function showCodes(action: 'enable' | 'backup-codes', input: MfaManageInput) {
    const { backupCodes } = await post(action, mfaBackupCodesSchema, input);
    setView({ name: 'codes', codes: backupCodes });
  }

  if (view.name === 'loading') {
    return (
      <div role="status">
        <span className="sr-only">Cargando…</span>
        <div aria-hidden className="flex flex-col gap-4 motion-safe:animate-pulse">
          <div className="h-6 w-3/4 rounded bg-current opacity-10" />
          <div className="h-11 w-40 rounded bg-current opacity-10" />
        </div>
        <noscript><p>Activa JavaScript para gestionar la verificación en dos pasos.</p></noscript>
      </div>
    );
  }

  if (view.name === 'error') {
    return (
      <div className="flex flex-col gap-4">
        <p role="alert">{view.message}</p>
        <button
          className={buttonClass}
          data-primary-action
          onClick={() => {
            setView({ name: 'loading' });
            void load();
          }}
          type="button"
        >
          Reintentar
        </button>
      </div>
    );
  }

  if (view.name === 'setup') {
    const { secret, otpauthUrl } = view.setup;
    return (
      <section className="flex flex-col gap-4">
        <StepTitle key="setup">Añade la cuenta a tu app</StepTitle>
        <p>Escanea este código con una app de autenticación, como Google Authenticator, Aegis o 1Password.</p>
        {/* Se dibuja aquí, en el navegador: el secreto no pasa por ningún servicio externo. */}
        <QRCodeSVG
          className="h-auto w-full max-w-56 self-center"
          level="M"
          marginSize={4}
          role="img"
          size={224}
          title="Código QR para la app de autenticación"
          value={otpauthUrl}
        />
        <div className="flex flex-col gap-2">
          <p>¿No puedes escanearlo? Escribe esta clave en la app:</p>
          <code className="break-words" data-testid="mfa-secret">
            {secret.match(/.{4}/g)?.join(' ')}
          </code>
          <CopyButton label="Copiar clave" value={secret} />
        </div>
        <ManageForm
          busy="Activando…"
          button="Activar"
          codeLabel="Código de 6 dígitos que muestra la app"
          id="mfa-enable"
          onlyApp
          onSubmit={(input) => showCodes('enable', input)}
          primary
        />
      </section>
    );
  }

  if (view.name === 'codes') {
    return (
      <section className="flex flex-col gap-4">
        <StepTitle key="backup-codes">Guarda tus códigos de respaldo</StepTitle>
        <p>
          La verificación en dos pasos está activa. Si pierdes el teléfono, cada código te deja entrar una vez.
          No se vuelven a mostrar: guárdalos fuera del teléfono.
        </p>
        <ul className="grid gap-2 font-mono sm:grid-cols-2" data-testid="mfa-backup-codes">
          {view.codes.map((code) => <li key={code}>{code}</li>)}
        </ul>
        <CopyButton label="Copiar códigos" value={view.codes.join('\n')} />
        <button
          className={buttonClass}
          data-primary-action
          onClick={() => {
            setView({ name: 'loading' });
            void load();
          }}
          type="button"
        >
          Ya los guardé
        </button>
      </section>
    );
  }

  const { status, notice } = view;
  return (
    <div className="flex flex-col gap-4">
      <p aria-live="polite" role="status">{notice}</p>
      {status.enabled ? (
        <>
          <p>
            <strong>Activa.</strong>{' '}
            {status.backupCodesLeft === 1
              ? 'Te queda 1 código de respaldo.'
              : `Te quedan ${status.backupCodesLeft} códigos de respaldo.`}
          </p>
          <details>
            <summary className="min-h-11 w-fit cursor-pointer py-2 focus-visible:outline-none focus-visible:ring-2">
              Crear códigos de respaldo nuevos
            </summary>
            <div className="flex flex-col gap-4 py-2">
              <p>Los anteriores dejarán de servir y se cerrarán tus demás sesiones.</p>
              <ManageForm
                busy="Creando…"
                button="Crear códigos"
                codeLabel="Código de tu app o de respaldo"
                id="mfa-codes"
                onSubmit={(input) => showCodes('backup-codes', input)}
              />
            </div>
          </details>
          {status.required ? (
            <p>Tu cuenta es de administrador: no se puede desactivar.</p>
          ) : (
            <details>
              <summary className="min-h-11 w-fit cursor-pointer py-2 focus-visible:outline-none focus-visible:ring-2">
                Desactivar o cambiar de teléfono
              </summary>
              <div className="flex flex-col gap-4 py-2">
                <p>Se cerrarán tus demás sesiones. Para usar otro teléfono, actívala de nuevo después.</p>
                <ManageForm
                  busy="Desactivando…"
                  button="Desactivar"
                  codeLabel="Código de tu app o de respaldo"
                  id="mfa-disable"
                  onSubmit={async (input) => {
                    const { message } = await post('disable', messageResultSchema, input);
                    await load(message);
                  }}
                />
              </div>
            </details>
          )}
        </>
      ) : (
        <>
          <p>
            {status.required
              ? 'Tu cuenta es de administrador: actívala para usar la administración.'
              : 'Desactivada. Actívala para que tu contraseña sola no baste para entrar.'}
          </p>
          <button
            aria-busy={starting}
            className={buttonClass}
            data-primary-action
            disabled={starting}
            onClick={start}
            type="button"
          >
            {starting ? 'Preparando…' : 'Activar'}
          </button>
        </>
      )}
    </div>
  );
}
