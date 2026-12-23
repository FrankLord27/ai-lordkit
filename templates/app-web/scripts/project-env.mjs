import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopbackUrl(url) {
  return loopbackHosts.has(url.hostname);
}

export function readEnvFile(root = projectRoot) {
  const envPath = path.join(root, '.env');
  return existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
}

// Lo que ya trae el proceso gana sobre .env, igual que en ConfigModule y prisma.config.ts.
export function readProjectEnv(root = projectRoot, processEnv = process.env) {
  return { ...readEnvFile(root), ...processEnv };
}

function parsePort(value, variable) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${variable} debe ser un puerto entre 1 y 65535.`);
  }
  return port;
}

function parseUrl(value, variable) {
  if (!URL.canParse(value)) throw new Error(`${variable} no es una URL válida.`);
  return new URL(value);
}

// Único sitio del que salen las direcciones locales: el puerto web viene de WEB_ORIGIN y el de la API, de PORT.
export function resolveEndpoints(env) {
  const origin = parseUrl(env.WEB_ORIGIN || 'http://127.0.0.1:3000', 'WEB_ORIGIN');
  const localWeb = isLoopbackUrl(origin);
  const web = {
    host: origin.hostname === '[::1]' ? '::1' : '127.0.0.1',
    // Detrás de un dominio, el puerto público no es el puerto en el que escucha Next.
    port: localWeb ? Number(origin.port || (origin.protocol === 'https:' ? 443 : 80)) : 3000,
  };
  const api = { host: env.HOST || '127.0.0.1', port: parsePort(env.PORT || 3001, 'PORT') };

  if (!env.NEXT_PUBLIC_API_URL) {
    // El mismo nombre de host que la web: entre localhost y 127.0.0.1 no viajan las cookies SameSite=Strict.
    const hostname = localWeb ? origin.hostname : '127.0.0.1';
    return { web, api, apiUrl: `http://${hostname}:${api.port}` };
  }

  const apiUrl = parseUrl(env.NEXT_PUBLIC_API_URL, 'NEXT_PUBLIC_API_URL');
  if (env.PORT && apiUrl.protocol === 'http:' && isLoopbackUrl(apiUrl) && Number(apiUrl.port || 80) !== api.port) {
    throw new Error(
      `NEXT_PUBLIC_API_URL apunta al puerto ${apiUrl.port || 80}, pero la API escucha en PORT=${api.port}. `
      + 'En local, quita NEXT_PUBLIC_API_URL de .env: se calcula a partir de PORT.',
    );
  }
  return { web, api, apiUrl: env.NEXT_PUBLIC_API_URL };
}

export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export async function assertPortFree({ host, port }, service, variable) {
  if (await isPortFree(port, host)) return;
  throw new Error(
    `El puerto ${port} de ${service} está ocupado por otro programa o no está permitido. `
    + `Ciérralo o cambia el puerto en ${variable}, dentro de .env.`,
  );
}

export async function findFreePort(start, taken = new Set()) {
  for (let port = start; port < start + 200 && port <= 65_535; port += 1) {
    if (!taken.has(port) && await isPortFree(port)) {
      taken.add(port);
      return port;
    }
  }
  throw new Error(`No hay puertos libres a partir del ${start}.`);
}
