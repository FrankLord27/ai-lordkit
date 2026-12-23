import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawnPnpmSync } from './pnpm-command.mjs';

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const repositoryRoot = spawnSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: projectRoot,
  encoding: 'utf8',
});

if (repositoryRoot.status === 0) {
  const normalizePath = (value) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  if (normalizePath(repositoryRoot.stdout.trim()) === normalizePath(projectRoot)) {
    const hooks = spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
      cwd: projectRoot,
      stdio: 'inherit',
    });

    if (hooks.status !== 0) {
      console.error('No se pudo activar .githooks en este repo.');
      process.exit(hooks.status ?? 1);
    }
  }
} else {
  console.warn('Git no está inicializado aquí; después de git init ejecuta pnpm prepare para activar .githooks.');
}

const syncInstructions = spawnSync(
  process.execPath,
  [path.join(projectRoot, 'scripts', 'sync-agent-instructions.mjs')],
  { cwd: projectRoot, stdio: 'inherit' },
);
if (syncInstructions.status !== 0) {
  console.error('No se pudieron sincronizar las instrucciones de Copilot desde AGENTS.md.');
  process.exit(syncInstructions.status ?? 1);
}

const generate = spawnPnpmSync(['--filter', '@app/api', 'db:generate'], {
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
