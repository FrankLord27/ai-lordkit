import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { findFreePort } from './project-env.mjs';

// null quita la clave: en local, la URL de la API se calcula a partir de PORT.
export function renderEnv(template, values) {
  const pending = new Map(Object.entries(values));
  const written = new Set();
  const lines = [];
  for (const line of template.replace(/\s+$/, '').split(/\r?\n/)) {
    const key = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1];
    if (key === undefined || !(key in values)) {
      lines.push(line);
      continue;
    }
    if (values[key] !== null && !written.has(key)) lines.push(`${key}=${values[key]}`);
    written.add(key);
    pending.delete(key);
  }
  for (const [key, value] of pending) {
    if (value !== null) lines.push(`${key}=${value}`);
  }
  return `${lines.join('\n')}\n`;
}

async function localValues(defaults) {
  const taken = new Set();
  const webPort = await findFreePort(3000, taken);
  const apiPort = await findFreePort(3001, taken);
  const postgresPort = await findFreePort(5432, taken);
  const redisPort = await findFreePort(6379, taken);
  const user = defaults.POSTGRES_USER || 'app';
  const database = defaults.POSTGRES_DB || 'app';
  const postgresPassword = randomBytes(24).toString('hex');
  const redisPassword = randomBytes(24).toString('hex');
  const databaseUrl = new URL(`postgresql://127.0.0.1:${postgresPort}`);
  databaseUrl.username = user;
  databaseUrl.password = postgresPassword;
  databaseUrl.pathname = `/${database}`;
  const redisUrl = new URL(`redis://127.0.0.1:${redisPort}`);
  redisUrl.password = redisPassword;
  return {
    PORT: apiPort,
    WEB_ORIGIN: `http://127.0.0.1:${webPort}`,
    NEXT_PUBLIC_API_URL: null,
    POSTGRES_USER: user,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB: database,
    POSTGRES_PORT: postgresPort,
    DATABASE_URL: databaseUrl,
    REDIS_PASSWORD: redisPassword,
    REDIS_PORT: redisPort,
    REDIS_URL: redisUrl,
    MFA_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('hex')}`,
  };
}

export async function createLocalEnv(root) {
  const template = await readFile(path.join(root, '.env.example'), 'utf8');
  const contents = renderEnv(template, await localValues(parseEnv(template)));
  try {
    // wx: si .env ya existe, el sistema rechaza la escritura y no se pisa.
    await writeFile(path.join(root, '.env'), contents, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}
