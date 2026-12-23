import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveTestEnv } from '../test-env.mjs';

test('desde .env se usan bases aparte y NODE_ENV=test', () => {
  const { env, prepareDatabase } = resolveTestEnv(
    { NODE_ENV: 'development' },
    {
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://app@127.0.0.1:5432/app?schema=public',
      REDIS_URL: 'redis://127.0.0.1:6379',
    },
  );
  assert.equal(env.DATABASE_URL, 'postgresql://app@127.0.0.1:5432/app_test?schema=public');
  assert.equal(env.REDIS_URL, 'redis://127.0.0.1:6379/15');
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(prepareDatabase, true);
});

test('una base que ya es de pruebas conserva su nombre', () => {
  const { env } = resolveTestEnv({}, { DATABASE_URL: 'postgresql://app@localhost:5432/app_test' });
  assert.equal(env.DATABASE_URL, 'postgresql://app@localhost:5432/app_test');
});

test('una DATABASE_URL del proceso se respeta y nunca se migra sola', () => {
  const { env, prepareDatabase } = resolveTestEnv(
    { DATABASE_URL: 'postgresql://app@db.example.com/app' },
    { DATABASE_URL: 'postgresql://app@127.0.0.1/otra' },
  );
  assert.equal(env.DATABASE_URL, 'postgresql://app@db.example.com/app');
  assert.equal(env.NODE_ENV, undefined);
  assert.equal(prepareDatabase, false);
});

test('no crea bases de pruebas en un servidor remoto ni sin configuración', () => {
  assert.throws(
    () => resolveTestEnv({}, { DATABASE_URL: 'postgresql://app@db.example.com/app' }),
    /no es una base local/,
  );
  assert.throws(() => resolveTestEnv({}, {}), /pnpm setup:local/);
});
