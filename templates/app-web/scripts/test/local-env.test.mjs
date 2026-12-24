import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { createLocalEnv, renderEnv } from '../local-env.mjs';

const example = '# Ejemplo\r\nNODE_ENV=development\r\nPOSTGRES_USER=demo\r\nPOSTGRES_PASSWORD=\r\nNEXT_PUBLIC_API_URL=http://127.0.0.1:3001\r\n';

async function withProject(callback) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'local-env-'));
  try {
    await writeFile(path.join(root, '.env.example'), example);
    await callback(root, path.join(root, '.env'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('renderEnv sustituye, añade, quita y conserva comentarios', () => {
  assert.equal(
    renderEnv('# nota\nA=1\nB=2\nA=3\nC=4\n', { A: 'x', B: null, D: 'y' }),
    '# nota\nA=x\nC=4\nD=y\n',
  );
});

test('crea .env con claves aleatorias, distintas en cada proyecto, y URL coherentes', async () => {
  const passwords = new Set();
  for (let index = 0; index < 2; index += 1) {
    await withProject(async (root, envPath) => {
      assert.equal(await createLocalEnv(root), true);
      const env = parseEnv(await readFile(envPath, 'utf8'));
      const databaseUrl = new URL(env.DATABASE_URL);
      const redisUrl = new URL(env.REDIS_URL);
      assert.equal(env.NODE_ENV, 'development');
      assert.equal(env.NEXT_PUBLIC_API_URL, undefined);
      assert.match(env.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/);
      assert.match(env.REDIS_PASSWORD, /^[0-9a-f]{48}$/);
      assert.match(env.MFA_ENCRYPTION_KEYS, /^1:[0-9a-f]{64}$/);
      assert.equal(databaseUrl.username, 'demo');
      assert.equal(databaseUrl.password, env.POSTGRES_PASSWORD);
      assert.equal(databaseUrl.port, env.POSTGRES_PORT);
      assert.equal(databaseUrl.pathname, `/${env.POSTGRES_DB}`);
      assert.equal(redisUrl.password, env.REDIS_PASSWORD);
      assert.equal(redisUrl.port, env.REDIS_PORT);
      assert.notEqual(new URL(env.WEB_ORIGIN).port, env.PORT);
      passwords.add(env.POSTGRES_PASSWORD).add(env.REDIS_PASSWORD).add(env.MFA_ENCRYPTION_KEYS);
      if (process.platform !== 'win32') assert.equal((await stat(envPath)).mode & 0o777, 0o600);
    });
  }
  assert.equal(passwords.size, 6);
});

test('nunca pisa un .env existente', async () => {
  await withProject(async (root, envPath) => {
    await writeFile(envPath, 'PROPIO=intacto');
    assert.equal(await createLocalEnv(root), false);
    assert.equal(await readFile(envPath, 'utf8'), 'PROPIO=intacto');
  });
});
