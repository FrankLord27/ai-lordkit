import { isLoopbackUrl } from './project-env.mjs';

const testDatabaseName = /(?:^|[_-])test(?:$|[_-])/i;

// Con DATABASE_URL en el proceso (CI) se respeta tal cual y la suite rechaza las bases que no sean de pruebas.
// Sin ella, se usa el servidor local de .env con bases aparte, para no tocar los datos de desarrollo.
export function resolveTestEnv(processEnv, fileEnv) {
  if (processEnv.DATABASE_URL) {
    return { env: { ...fileEnv, ...processEnv }, prepareDatabase: false };
  }
  if (!fileEnv.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Prepara el entorno local con: pnpm setup:local');
  }
  const databaseUrl = new URL(fileEnv.DATABASE_URL);
  if (!isLoopbackUrl(databaseUrl)) {
    throw new Error(
      'DATABASE_URL de .env no es una base local, así que no se crea ahí una base de pruebas. '
      + 'Define DATABASE_URL en el proceso con una base cuyo nombre incluya test.',
    );
  }
  if (!testDatabaseName.test(decodeURIComponent(databaseUrl.pathname.slice(1)))) {
    databaseUrl.pathname += '_test';
  }
  const env = { ...fileEnv, ...processEnv, NODE_ENV: 'test', DATABASE_URL: databaseUrl.toString() };
  if (!processEnv.REDIS_URL && fileEnv.REDIS_URL) {
    // Otra base lógica: los intentos hechos en desarrollo no deben contar en las pruebas, ni al revés.
    const redisUrl = new URL(fileEnv.REDIS_URL);
    redisUrl.pathname = '/15';
    env.REDIS_URL = redisUrl.toString();
  }
  return { env, prepareDatabase: true };
}
