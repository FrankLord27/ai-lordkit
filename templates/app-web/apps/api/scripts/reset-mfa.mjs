import path from 'node:path';
import { userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { emailRequestSchema } from '@app/contracts';

export async function askResetData(input, output) {
  const terminal = createInterface({ input, output, terminal: true, historySize: 0 });
  const cancelled = new AbortController();
  terminal.once('SIGINT', () => cancelled.abort());
  terminal.once('close', () => cancelled.abort());
  const ask = async (label) => (await terminal.question(label, { signal: cancelled.signal })).trim();

  try {
    const parsed = emailRequestSchema.safeParse({ email: await ask('Correo de la cuenta: ') });
    if (!parsed.success) throw new Error(parsed.error.issues[0].message);
    const { email } = parsed.data;
    const reason = await ask('Motivo (queda registrado): ');
    if (reason.length < 5 || reason.length > 500) throw new Error('Escribe un motivo de 5 a 500 caracteres.');
    const answer = await ask(
      `Se quitará el segundo paso de ${email} y se cerrarán sus sesiones: hasta que lo active otra vez, `
      + 'bastará su contraseña. Comprueba antes, por otro medio, que lo pide su dueño.\n'
      + 'Escribe el correo de nuevo para confirmar: ',
    );
    if (answer.toLowerCase() !== email) throw new Error('El correo no coincide: no se cambió nada.');
    return { email, reason };
  } catch (error) {
    if (cancelled.signal.aborted) throw new Error('Cancelado: no se cambió nada.');
    throw error;
  } finally {
    terminal.close();
  }
}

async function main() {
  if (process.argv.length > 2) {
    throw new Error('Este comando no acepta argumentos: pide los datos en la terminal.');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Ejecuta este comando a mano en una terminal del servidor.');
  }
  const { email, reason } = await askResetData(process.stdin, process.stdout);
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../dist/app.module.js');
  const { MfaService } = await import('../dist/auth/mfa.service.js');
  // Con la aplicación entera: usa la misma base, el mismo Redis y el mismo correo que la API.
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'], abortOnError: false });
  try {
    await app.get(MfaService).resetByOperator(email, `servidor:${userInfo().username}`, reason);
  } finally {
    await app.close();
  }
  console.log('Listo: esa cuenta ya no tiene segundo paso ni sesiones abiertas. Pídele que entre y lo active de nuevo.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
