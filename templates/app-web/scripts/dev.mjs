import { spawnPnpm } from './pnpm-command.mjs';
import { assertPortFree, projectRoot, readProjectEnv, resolveEndpoints } from './project-env.mjs';

try {
  const { web, api } = resolveEndpoints(readProjectEnv());
  await assertPortFree(web, 'la web', 'WEB_ORIGIN');
  await assertPortFree(api, 'la API', 'PORT');

  // loose: turbo descarta por defecto las variables del shell, que deben ganar sobre .env.
  const turbo = spawnPnpm(['exec', 'turbo', 'run', 'dev', '--env-mode=loose'], {
    cwd: projectRoot,
    stdio: 'inherit',
  });
  // Ctrl+C ya llega a todo el grupo: aquí solo se espera a que turbo cierre los servidores.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => turbo.kill('SIGTERM'));
  process.exitCode = await new Promise((resolve, reject) => {
    turbo.once('error', reject);
    turbo.once('exit', (code) => resolve(code ?? 1));
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
