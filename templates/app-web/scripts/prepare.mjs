import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const gitRoot = spawnSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: projectRoot,
  encoding: 'utf8',
});

if (gitRoot.status === 0) {
  if (path.resolve(gitRoot.stdout.trim()) === projectRoot) {
    const hooks = spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
      cwd: projectRoot,
      stdio: 'inherit',
    });

    if (hooks.status !== 0) {
      console.error('No se pudo activar .githooks en este repo.');
      process.exit(hooks.status ?? 1);
    }
  }
}

const generate = spawnSync('pnpm', ['--filter', '@app/api', 'db:generate'], {
  cwd: projectRoot,
  env: {
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:5432/template',
  },
  stdio: 'inherit',
});

if (generate.status !== 0) {
  console.error('Falló la generación del cliente Prisma.');
  process.exit(generate.status ?? 1);
}
