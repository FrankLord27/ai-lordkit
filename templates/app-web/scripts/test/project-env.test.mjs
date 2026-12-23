import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertPortFree, findFreePort, readProjectEnv, resolveEndpoints } from '../project-env.mjs';

async function withBusyPort(callback) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await callback(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('los puertos de la web, la API y el proxy salen de WEB_ORIGIN y PORT', () => {
  assert.deepEqual(resolveEndpoints({ WEB_ORIGIN: 'http://127.0.0.1:4100/', PORT: '4101' }), {
    web: { host: '127.0.0.1', port: 4100 },
    api: { host: '127.0.0.1', port: 4101 },
    apiUrl: 'http://127.0.0.1:4101',
  });
});

test('la URL de la API usa el mismo nombre de host que la web', () => {
  assert.equal(
    resolveEndpoints({ WEB_ORIGIN: 'http://localhost:4100', PORT: '4101' }).apiUrl,
    'http://localhost:4101',
  );
});

test('en producción se respeta NEXT_PUBLIC_API_URL y el dominio no decide el puerto de Next', () => {
  const { web, apiUrl } = resolveEndpoints({
    WEB_ORIGIN: 'https://app.example.com',
    PORT: '8080',
    NEXT_PUBLIC_API_URL: 'https://api.example.com',
  });
  assert.equal(web.port, 3000);
  assert.equal(apiUrl, 'https://api.example.com');
});

test('dos puertos distintos para la misma API se rechazan con una explicación', () => {
  assert.throws(
    () => resolveEndpoints({ PORT: '4101', NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3001' }),
    /NEXT_PUBLIC_API_URL apunta al puerto 3001.*PORT=4101/,
  );
});

test('un puerto o un origen mal escritos se rechazan nombrando la variable', () => {
  assert.throws(() => resolveEndpoints({ PORT: 'abc' }), /PORT debe ser un puerto/);
  assert.throws(() => resolveEndpoints({ WEB_ORIGIN: 'sin-esquema' }), /WEB_ORIGIN no es una URL/);
});

test('el entorno del proceso gana sobre .env', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'project-env-'));
  try {
    assert.deepEqual(readProjectEnv(root, { PORT: '1' }), { PORT: '1' });
    await writeFile(path.join(root, '.env'), 'PORT=2\nHOST=127.0.0.1\n');
    assert.deepEqual(readProjectEnv(root, { PORT: '1' }), { PORT: '1', HOST: '127.0.0.1' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('un puerto ocupado se explica con su número y la variable que lo cambia', async () => {
  await withBusyPort(async (port) => {
    await assert.rejects(
      assertPortFree({ host: '127.0.0.1', port }, 'la web', 'WEB_ORIGIN'),
      new RegExp(`puerto ${port} de la web está ocupado.*WEB_ORIGIN`),
    );
  });
});

test('la búsqueda de puerto salta los ocupados y los ya repartidos', async () => {
  await withBusyPort(async (port) => {
    const taken = new Set([port + 1]);
    const free = await findFreePort(port, taken);
    assert.ok(free > port + 1);
    assert.ok(taken.has(free));
  });
});
