import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { registerSchema } from '@app/contracts';
import { ConfigService } from '@nestjs/config';
import { projectRoot, readProjectEnv } from '../../../scripts/project-env.mjs';

export async function askAdminData(input, output) {
  let hidden = false;
  const screen = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) output.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input, output: screen, terminal: true, historySize: 0 });
  const cancelled = new AbortController();
  terminal.once('SIGINT', () => cancelled.abort());
  terminal.once('close', () => cancelled.abort());

  const ask = async (label, field) => {
    for (;;) {
      const parsed = registerSchema.shape[field].safeParse(
        await terminal.question(label, { signal: cancelled.signal }),
      );
      if (parsed.success) return parsed.data;
      output.write(`${parsed.error.issues[0].message}\n`);
    }
  };
  const askHidden = async (label, question) => {
    output.write(label);
    hidden = true;
    try {
      return await question();
    } finally {
      hidden = false;
      output.write('\n');
    }
  };

  try {
    const email = await ask('Correo: ', 'email');
    const displayName = await ask('Nombre: ', 'displayName');
    for (;;) {
      const first = await askHidden('Contraseña (no se muestra): ', () => (
        terminal.question('', { signal: cancelled.signal })
      ));
      const parsed = registerSchema.shape.password.safeParse(first);
      if (!parsed.success) {
        output.write(`${parsed.error.issues[0].message}\n`);
        continue;
      }
      const second = await askHidden('Repite la contraseña: ', () => (
        terminal.question('', { signal: cancelled.signal })
      ));
      if (first === second) return { email, displayName, password: parsed.data };
      output.write('Las contraseñas no coinciden.\n');
    }
  } catch (error) {
    if (cancelled.signal.aborted) throw new Error('Cancelado: no se creó ningún administrador.');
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
    throw new Error('Ejecuta este comando a mano en una terminal: pide la contraseña sin mostrarla.');
  }
  const { DATABASE_URL: databaseUrl } = readProjectEnv(projectRoot);
  if (!databaseUrl) throw new Error('Falta DATABASE_URL. Prepara el entorno local con: pnpm setup:local');
  const { host, pathname } = new URL(databaseUrl);
  console.log(`Primer administrador en la base ${decodeURIComponent(pathname.slice(1))} de ${host}`);

  const { createFirstAdmin } = await import('../dist/auth/first-admin.js');
  const { PrismaService } = await import('../dist/prisma.service.js');
  const input = await askAdminData(process.stdin, process.stdout);
  const prisma = new PrismaService(new ConfigService({ DATABASE_URL: databaseUrl }));
  try {
    await createFirstAdmin(prisma, input);
  } finally {
    await prisma.$disconnect();
  }
  console.log('Administrador creado. Al entrar tendrá que activar la verificación en dos pasos.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
