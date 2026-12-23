import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertPortFree, projectRoot, readProjectEnv, resolveEndpoints } from './project-env.mjs';

const [command, ...extraArgs] = process.argv.slice(2);
const webRoot = path.join(projectRoot, 'apps', 'web');

try {
  if (!['dev', 'build', 'start'].includes(command)) {
    throw new Error('Uso: node scripts/next.mjs dev|build|start [opciones de Next]');
  }
  const projectEnv = readProjectEnv();
  const { web, apiUrl } = resolveEndpoints(projectEnv);
  const args = [command];
  if (command !== 'build') {
    args.push('--hostname', web.host, '--port', String(web.port));
    if (extraArgs.length === 0) await assertPortFree(web, 'la web', 'WEB_ORIGIN');
  }

  // A la web solo llegan las variables públicas de .env, nunca las claves de la base ni de Redis.
  const publicEnv = Object.fromEntries(
    Object.entries(projectEnv).filter(([key]) => key.startsWith('NEXT_PUBLIC_')),
  );
  const next = spawn(
    process.execPath,
    [createRequire(path.join(webRoot, 'package.json')).resolve('next/dist/bin/next'), ...args, ...extraArgs],
    {
      cwd: webRoot,
      env: { ...process.env, ...publicEnv, NEXT_PUBLIC_API_URL: apiUrl },
      stdio: 'inherit',
    },
  );
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => next.kill('SIGTERM'));
  process.exitCode = await new Promise((resolve, reject) => {
    next.once('error', reject);
    next.once('exit', (code) => resolve(code ?? 1));
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
