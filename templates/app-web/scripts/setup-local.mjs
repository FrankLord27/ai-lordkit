import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createLocalEnv } from './local-env.mjs';
import { spawnPnpmSync } from './pnpm-command.mjs';
import { projectRoot, readEnvFile, resolveEndpoints } from './project-env.mjs';

function check(result, message) {
  if (result.error || result.status !== 0) throw new Error(message);
}

try {
  if (!existsSync(path.join(projectRoot, 'node_modules'))) {
    throw new Error('Faltan las dependencias. Ejecuta antes: pnpm install');
  }
  check(
    spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }),
    'No se encontró Docker Compose. Instala Docker (https://docs.docker.com/get-started/get-docker/) y ábrelo.',
  );

  const created = await createLocalEnv(projectRoot);
  console.log(created
    ? '.env creado con claves aleatorias y puertos libres.'
    : '.env ya existía: no se ha modificado.');

  const fileEnv = readEnvFile();
  // Aquí manda .env: una DATABASE_URL del shell no debe recibir las migraciones locales.
  const env = { ...process.env, ...fileEnv };
  const { web, api } = resolveEndpoints(fileEnv);

  check(
    spawnSync('docker', ['compose', 'up', '-d', '--wait'], { cwd: projectRoot, env, stdio: 'inherit' }),
    'No arrancaron PostgreSQL y Redis. Comprueba que Docker está abierto y que POSTGRES_PORT y REDIS_PORT '
    + 'están libres; si los cambias en .env, cambia también DATABASE_URL y REDIS_URL.',
  );
  check(
    spawnPnpmSync(['db:migrate'], { cwd: projectRoot, env, stdio: 'inherit' }),
    'Fallaron las migraciones. Si borraste .env después de crear la base, los contenedores conservan la clave '
    + 'anterior: "docker compose down --volumes" los reinicia, pero borra sus datos.',
  );
  console.log(`\nListo. Inicia la app con: pnpm dev\n  Web: http://${web.host}:${web.port}\n  API: http://${api.host}:${api.port}`
    + '\nSin SMTP, los correos (confirmación y recuperación) quedan en .mail/: abre el .html en el navegador');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
