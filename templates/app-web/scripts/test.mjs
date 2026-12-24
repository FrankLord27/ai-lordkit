import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnPnpmSync } from './pnpm-command.mjs';
import { projectRoot, readEnvFile } from './project-env.mjs';
import { resolveTestEnv } from './test-env.mjs';

function run(args, env = process.env) {
  const result = spawnPnpmSync(args, { cwd: projectRoot, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Falló: pnpm ${args.join(' ')}`);
}

try {
  run(['--filter', '@app/contracts', 'build']);
  run(['--filter', '@app/api', 'build']);
  run(['test:scripts']);
  const { env, prepareDatabase } = resolveTestEnv(process.env, readEnvFile());
  // migrate deploy crea la base si todavía no existe.
  if (prepareDatabase) run(['db:migrate'], env);
  // Las pruebas nunca envían correo real ni mezclan el suyo con el de desarrollo.
  const mailDir = mkdtempSync(path.join(tmpdir(), 'app-test-mail-'));
  try {
    run(['--filter', '@app/api', 'test'], { ...env, MAIL_MODE: 'local', MAIL_DIR: mailDir });
  } finally {
    rmSync(mailDir, { recursive: true, force: true });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
