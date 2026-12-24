'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { authResultSchema, mfaLoginSchema } from '@app/contracts';
import type { AuthResult, MfaLoginInput } from '@app/contracts';
import { buttonClass, Field } from './email-forms';
import { apiMessage, postAuth } from './session-browser';

/** Segundo paso de la entrada. El estado pendiente va en una cookie que este código no puede leer. */
export function MfaLoginForm({ onDone, onRestart }: Readonly<{
  onDone: (result: AuthResult) => void;
  onRestart: (message: string) => void;
}>) {
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState('');
  const form = useForm<MfaLoginInput>({ resolver: zodResolver(mfaLoginSchema), defaultValues: { code: '' } });
  const { setFocus } = form;
  const pending = form.formState.isSubmitting;

  useEffect(() => setFocus('code'), [setFocus, useBackup]);

  async function submit(input: MfaLoginInput) {
    setError('');
    try {
      const response = await postAuth('login/mfa', input);
      if (response.ok) {
        onDone(authResultSchema.parse(await response.json()));
        return;
      }
      const message = await apiMessage(response);
      if (response.status === 401) {
        onRestart(message);
        return;
      }
      setError(message);
      form.reset();
      setFocus('code');
    } catch {
      setError('No se pudo conectar con el servicio.');
    }
  }

  return (
    <form className="flex flex-col gap-4" method="post" noValidate onSubmit={form.handleSubmit(submit)}>
      <h2 className="text-xl font-medium">Verificación en dos pasos</h2>
      <p>
        {useBackup
          ? 'Escribe uno de los códigos de respaldo que guardaste. Cada uno sirve una vez.'
          : 'Escribe el código que muestra tu app de autenticación.'}
      </p>
      <Field
        key={useBackup ? 'backup' : 'app'}
        id="login-code"
        label={useBackup ? 'Código de respaldo' : 'Código de 6 dígitos'}
        type="text"
        inputMode={useBackup ? 'text' : 'numeric'}
        autoComplete={useBackup ? 'off' : 'one-time-code'}
        autoCapitalize="characters"
        spellCheck={false}
        error={form.formState.errors.code?.message}
        {...form.register('code')}
      />
      <button aria-busy={pending} className={buttonClass} data-primary-action disabled={pending} type="submit">
        {pending ? 'Comprobando…' : 'Verificar'}
      </button>
      <p aria-live="polite" role="status">{error && <span role="alert">{error}</span>}</p>
      <div className="flex flex-wrap gap-4">
        <button
          className={buttonClass}
          disabled={pending}
          onClick={() => {
            setUseBackup(!useBackup);
            setError('');
            form.reset();
          }}
          type="button"
        >
          {useBackup ? 'Usar la app' : 'Usar un código de respaldo'}
        </button>
        <button className={buttonClass} disabled={pending} onClick={() => onRestart('')} type="button">
          Volver
        </button>
      </div>
    </form>
  );
}
