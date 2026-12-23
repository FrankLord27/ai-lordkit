import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { authResultSchema } from '@app/contracts';
import { AppModule } from '../dist/app.module.js';
import { Roles } from '../dist/auth/auth.decorators.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { configureHttpSecurity, parseTrustedProxy } from '../dist/http-security.js';
import { PrismaService } from '../dist/prisma.service.js';
import { RedisService } from '../dist/redis.service.js';
import { cookieSettings } from '../dist/auth/cookie-settings.js';

let app;
let baseUrl;
let prisma;
let registeredEmail;
let sessionCookie;
const fixtureCredential = ['integration', 'user', 'example', 'only'].join('-');
const webOrigin = 'http://127.0.0.1:3000';

function authHeaders(extra = {}) {
  return {
    'content-type': 'application/json',
    origin: webOrigin,
    ...extra,
  };
}

function setCookieValue(response, name) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
  assert.ok(cookie, `Falta la cookie ${name}.`);
  return cookie.split(';', 1)[0];
}

async function reservePort() {
  const { createServer } = await import('node:net');
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('No se pudo reservar un puerto de prueba.'));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });

  });
}

before(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  const config = app.get(ConfigService);
  configureHttpSecurity(
    app,
    config.getOrThrow('NODE_ENV'),
    config.getOrThrow('WEB_ORIGIN'),
    config.getOrThrow('TRUSTED_PROXY'),
  );
  prisma = app.get(PrismaService);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  registeredEmail = `seed-${randomUUID()}@example.test`;
  await app.get(AuthService).register({
    email: registeredEmail,
    displayName: 'Seed User',
    password: fixtureCredential,
  }, '127.0.0.1');
  const registrationIpHash = createHash('sha256').update('127.0.0.1').digest('hex');
  await app.get(RedisService).delete(`register:ip:${registrationIpHash}`);
});

after(async () => {
  if (app) await app.close();
});

test('five failed attempts for an account and IP block even a correct password', async () => {
  const accountHash = createHash('sha256').update(registeredEmail).digest('hex');
  const ipHash = createHash('sha256').update('127.0.0.1').digest('hex');
  const accountIpKey = `login:account-ip:${accountHash}:${ipHash}`;
  const accountKey = `login:account:${accountHash}`;
  const redis = app.get(RedisService);
  await redis.delete(accountIpKey);
  await redis.delete(accountKey);
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ email: registeredEmail, password: 'wrong-password' }),
      });
      assert.equal(failed.status, 401);
    }

    const correctButBlocked = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
    });
    assert.equal(correctButBlocked.status, 429);
  } finally {
    await redis.delete(accountIpKey);
    await redis.delete(accountKey);
  }
});

test('the higher account-wide limit blocks before password verification', async () => {
  const accountHash = createHash('sha256').update(registeredEmail).digest('hex');
  const accountKey = `login:account:${accountHash}`;
  const redis = app.get(RedisService);
  await redis.delete(accountKey);
  try {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await redis.incrementWindow(accountKey, 15 * 60);
    }
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
    });
    assert.equal(response.status, 429);
  } finally {
    await redis.delete(accountKey);
  }
});

test('CORS allows only the configured web origin with credentialed requests', async () => {
  const allowed = await fetch(`${baseUrl}/auth/me`, {
    method: 'OPTIONS',
    headers: {
      origin: 'http://127.0.0.1:3000',
      'access-control-request-method': 'GET',
    },
  });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3000');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

  const denied = await fetch(`${baseUrl}/auth/me`, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://attacker.example',
      'access-control-request-method': 'GET',
    },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('development Swagger may submit from the API origin', async () => {
  const apiOrigin = new URL(baseUrl).origin;
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders({ origin: apiOrigin }),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  assert.equal(response.status, 200);
});

test('concurrent refresh reuse revokes the winning access and refresh tokens', async () => {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const initialRefresh = setCookieValue(login, 'refresh');
  const requests = await Promise.all([
    fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: authHeaders({ cookie: initialRefresh }),
    }),
    fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: authHeaders({ cookie: initialRefresh }),
    }),
  ]);
  assert.deepEqual(requests.map(({ status }) => status).sort(), [204, 401]);
  const winner = requests.find(({ status }) => status === 204);
  const winnerAccess = setCookieValue(winner, 'session');
  const winnerRefresh = setCookieValue(winner, 'refresh');

  const accessCheck = await fetch(`${baseUrl}/auth/me`, {
    headers: { cookie: winnerAccess },
  });
  assert.equal(accessCheck.status, 401);
  const refreshCheck = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: winnerRefresh }),
  });
  assert.equal(refreshCheck.status, 401);
});

test('refresh rejects old tokens after losing indexes, revoking, and issuing again', async () => {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const refresh = setCookieValue(login, 'refresh');
  assert.equal(login.status, 200);
  const user = await prisma.user.findUnique({
    where: { email: registeredEmail },
    select: { id: true },
  });
  const redis = app.get(RedisService);
  const oldGeneration = await redis.getUserGeneration(user.id);
  const refreshKey = `rt:${createHash('sha256').update(refresh.split('=')[1]).digest('hex')}`;
  assert.ok(oldGeneration);
  assert.ok(await redis.get(refreshKey));
  await redis.delete(`rt:user:${user.id}`);
  await redis.delete(`session:user:${user.id}`);
  await redis.delete(`rt:user_gen:${user.id}`);

  const missingGeneration = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: refresh }),
  });
  assert.equal(missingGeneration.status, 401);
  assert.ok(await redis.get(refreshKey));

  await redis.revokeAllUserSessions(user.id);
  const revokedGeneration = await redis.getUserGeneration(user.id);
  assert.ok(revokedGeneration);
  assert.notEqual(revokedGeneration, oldGeneration);
  const newLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  assert.equal(newLogin.status, 200);
  const newRefresh = setCookieValue(newLogin, 'refresh');

  const oldTokenAfterReissue = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: refresh }),
  });
  assert.equal(oldTokenAfterReissue.status, 401);
  const newToken = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: newRefresh }),
  });
  assert.equal(newToken.status, 204);
});

test('40 concurrent rotations racing revocation never leave refresh or access keys alive', async () => {
  const redis = app.get(RedisService);
  const userId = `redis-race-${randomUUID()}`;
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const familyId = randomUUID();
    const oldRefresh = randomUUID();
    const newRefresh = randomUUID();
    const newAccess = randomUUID();
    await redis.issueSession(
      hash(randomUUID()),
      hash(oldRefresh),
      userId,
      familyId,
      60,
      120,
      randomUUID(),
    );
    const results = await Promise.allSettled([
      redis.revokeAllUserSessions(userId),
      redis.rotateRefreshToken(hash(oldRefresh), hash(newRefresh), hash(newAccess), 120, 60),
    ]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(await redis.get(`session:${hash(newAccess)}`), null);
    assert.equal(await redis.get(`rt:${hash(newRefresh)}`), null);
  }
});

test('logout with only the access cookie revokes its refresh-token family', async () => {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const access = setCookieValue(login, 'session');
  const refresh = setCookieValue(login, 'refresh');

  const logout = await fetch(`${baseUrl}/auth/logout`, {
    method: 'POST',
    headers: authHeaders({ cookie: access }),
  });
  assert.equal(logout.status, 204);
  const refreshCheck = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: refresh }),
  });
  assert.equal(refreshCheck.status, 401);
});

test('refresh requests are limited by client IP', async () => {
  const ipHash = createHash('sha256').update('127.0.0.1').digest('hex');
  const ipKey = `refresh:ip:${ipHash}`;
  const redis = app.get(RedisService);
  await redis.delete(ipKey);
  try {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await redis.incrementWindow(ipKey, 15 * 60);
    }
    const response = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: authHeaders({ cookie: `refresh=${'A'.repeat(43)}` }),
    });
    assert.equal(response.status, 429);
  } finally {
    await redis.delete(ipKey);
  }
});

test('registration rejects privilege fields without changing PostgreSQL', async () => {
  const email = `mass-assignment-${randomUUID()}@example.test`;
  const countBefore = await prisma.user.count();
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email,
      displayName: 'Test User',
      password: fixtureCredential,
      role: 'ADMIN',
      status: 'DISABLED',
      isActive: false,
      tenantId: 'attacker-tenant',
      permissions: ['*'],
    }),
  });

  assert.equal(response.status, 400);
  assert.equal(await prisma.user.count(), countBefore);
  assert.equal(await prisma.user.findUnique({ where: { email } }), null);
});

test('registration rejects control characters in displayName before touching PostgreSQL', async () => {
  const email = `control-character-${randomUUID()}@example.test`;
  const countBefore = await prisma.user.count();
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email,
      displayName: `bad\u0000name`,
      password: fixtureCredential,
    }),
  });
  assert.equal(response.status, 400);
  assert.equal(await prisma.user.count(), countBefore);
});

test('registration assigns privileges on the server and returns only public fields', async () => {
  registeredEmail = `new-user-${randomUUID()}@example.test`;
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: registeredEmail,
      displayName: 'Test User',
      password: fixtureCredential,
    }),
  });
  const body = await response.json();
  const parsed = authResultSchema.safeParse(body);

  assert.equal(response.status, 201);
  assert.equal(parsed.success, true);
  assert.deepEqual(Object.keys(parsed.data), ['user']);
  assert.deepEqual(Object.keys(parsed.data.user).sort(), [
    'createdAt',
    'displayName',
    'email',
    'id',
    'isActive',
    'role',
    'status',
  ]);
  assert.equal(parsed.data.user.role, 'USER');
  assert.equal(parsed.data.user.status, 'ACTIVE');
  assert.equal(parsed.data.user.isActive, true);
  const storedPassword = await prisma.user.findUnique({
    where: { email: registeredEmail },
    select: { passwordHash: true },
  });
  assert.match(storedPassword.passwordHash, /^argon2id\$1\$/);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('duplicate registration keeps the approved generic 409 response', async () => {
  const countBefore = await prisma.user.count();
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: registeredEmail,
      displayName: 'Different display name',
      password: fixtureCredential,
    }),
  });
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.message, 'No se pudo completar el registro.');
  assert.equal(await prisma.user.count(), countBefore);
});

test('login validates strictly, sets the session cookie, and omits the password hash', async () => {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: registeredEmail,
      password: fixtureCredential,
    }),
  });
  const body = await response.json();
  const parsed = authResultSchema.safeParse(body);

  assert.equal(response.status, 200);
  assert.equal(parsed.success, true);
  const setCookies = response.headers.getSetCookie();
  assert.ok(setCookies.some((cookie) => /HttpOnly/i.test(cookie)));
  assert.equal(parsed.data.user.email, registeredEmail);
  assert.equal(JSON.stringify(body).includes('passwordHash'), false);
  sessionCookie = setCookieValue(response, 'session');
  const refreshCookie = setCookieValue(response, 'refresh');
  assert.ok(refreshCookie);

  const user = await prisma.user.findUnique({
    where: { email: registeredEmail },
    select: { id: true },
  });
  assert.ok(user);
  const redis = app.get(RedisService);
  const refreshHash = createHash('sha256').update(refreshCookie.split('=')[1]).digest('hex');
  const accessHash = createHash('sha256').update(sessionCookie.split('=')[1]).digest('hex');
  const refreshRaw = await redis.get(`rt:${refreshHash}`);
  assert.ok(refreshRaw);
  const refreshSession = JSON.parse(refreshRaw);
  assert.equal(typeof refreshSession.familyId, 'string');

  const refreshTtl = await redis.ttl(`rt:${refreshHash}`);
  const accessTtl = await redis.ttl(`session:${accessHash}`);
  const familyTtl = await redis.ttl(`rt:family:${refreshSession.familyId}`);
  const familyMetaTtl = await redis.ttl(`rt:family-meta:${refreshSession.familyId}`);
  const userRefreshTtl = await redis.ttl(`rt:user:${user.id}`);
  const sessionUserTtl = await redis.ttl(`session:user:${user.id}`);
  const generationTtl = await redis.ttl(`rt:user_gen:${user.id}`);
  assert.ok(refreshTtl > 604700, `refresh TTL debe superar 604700 s: ${refreshTtl}`);
  assert.ok(accessTtl > 895 && accessTtl <= 900, `access TTL debe ser 900 s: ${accessTtl}`);
  for (const [name, ttl] of [
    ['familia', familyTtl],
    ['metadatos de familia', familyMetaTtl],
    ['índice de refresh por usuario', userRefreshTtl],
    ['índice de sesiones por usuario', sessionUserTtl],
    ['generación por usuario', generationTtl],
  ]) {
    assert.ok(ttl >= refreshTtl - 5, `${name} caduca antes del refresh: ${ttl}`);
  }

  const invalid = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: registeredEmail,
      password: fixtureCredential,
      role: 'ADMIN',
    }),
  });
  assert.equal(invalid.status, 400);
});

test('session endpoint requires the server-issued cookie', async () => {
  const unauthenticated = await fetch(`${baseUrl}/auth/me`);
  assert.equal(unauthenticated.status, 401);

  const response = await fetch(`${baseUrl}/auth/me`, {
    headers: { cookie: sessionCookie },
  });
  assert.equal(response.status, 200);
  const parsed = authResultSchema.safeParse(await response.json());
  assert.equal(parsed.success, true);
});

test('login attempts are limited per IP and account in Redis', async () => {
  const email = `missing-${randomUUID()}@example.test`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email, password: 'bad-password' }),
    });
    assert.equal(response.status, 401);
  }

  const blocked = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password: 'bad-password' }),
  });
  assert.equal(blocked.status, 429);
});

test('login IP limit still applies across distinct email addresses', async () => {
  const redis = app.get(RedisService);
  const ipHash = createHash('sha256').update('127.0.0.1').digest('hex');
  const ipLimitKey = `login:ip:${ipHash}`;
  await redis.delete(ipLimitKey);
  try {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          email: `ip-limit-${randomUUID()}@example.test`,
          password: 'wrong-password',
        }),
      });
      assert.equal(response.status, 401);
    }
    const blocked = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        email: `ip-limit-${randomUUID()}@example.test`,
        password: 'wrong-password',
      }),
    });
    assert.equal(blocked.status, 429);
  } finally {
    await redis.delete(ipLimitKey);
  }
});

test('production cookies are Secure and use the __Host- prefix', () => {
  const production = cookieSettings('production');
  assert.equal(production.access.name, '__Host-session');
  assert.equal(production.access.options.secure, true);
  assert.equal(production.access.options.path, '/');
  assert.equal(production.refresh.name, '__Host-refresh');
  assert.equal(production.refresh.options.secure, true);
  assert.equal(production.refresh.options.path, '/');

  const development = cookieSettings('development');
  assert.equal(development.access.name, 'session');
  assert.equal(development.access.options.secure, false);
});

test('login derives Secure cookies from the loaded production configuration', async () => {
  const config = app.get(ConfigService);
  config.set('NODE_ENV', 'production');
  try {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
    });
    assert.equal(response.status, 200);
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => cookie.startsWith('__Host-session=') && /; Secure/i.test(cookie)));
    assert.ok(cookies.some((cookie) => cookie.startsWith('__Host-refresh=') && /; Secure/i.test(cookie)));
  } finally {
    config.set('NODE_ENV', 'test');
  }
});

test('production config loads .env when dist/main.js starts from the project root', async () => {
  const projectRoot = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
  const port = await reservePort();
  const envFile = path.join(projectRoot, '.env');
  await writeFile(envFile, [
    'NODE_ENV=production',
    `PORT=${port}`,
    'HOST=127.0.0.1',
    'WEB_ORIGIN=http://127.0.0.1:3000',
    `DATABASE_URL=${process.env.DATABASE_URL}`,
    `REDIS_URL=${process.env.REDIS_URL}`,
  ].join('\n'));

  const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: projectRoot,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', (chunk) => {
    errors += chunk.toString();
  });

  try {
    let response;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (server.exitCode !== null) break;
      try {
        response = await fetch(`http://127.0.0.1:${port}/auth/login`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
          signal: AbortSignal.timeout(1_000),
        });
        break;
      } catch {
        await delay(100);
      }
    }
    assert.ok(response, `La API no leyó .env desde la raíz: ${errors}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.getSetCookie().some((cookie) => (
      cookie.startsWith('__Host-session=') && /; Secure/i.test(cookie)
    )));
  } finally {
    server.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => server.once('exit', resolve)),
      delay(2_000),
    ]);
    if (server.exitCode === null) server.kill('SIGKILL');
    await rm(envFile, { force: true });
  }
});

test('development Swagger is reachable through the application bootstrap', async () => {
  const projectRoot = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
  const port = await reservePort();
  const envFile = path.join(projectRoot, '.env');
  await writeFile(envFile, [
    'NODE_ENV=development',
    `PORT=${port}`,
    'HOST=127.0.0.1',
    'WEB_ORIGIN=http://127.0.0.1:3000',
    `DATABASE_URL=${process.env.DATABASE_URL}`,
    `REDIS_URL=${process.env.REDIS_URL}`,
  ].join('\n'));

  const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    cwd: projectRoot,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', (chunk) => {
    errors += chunk.toString();
  });

  try {
    let response;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (server.exitCode !== null) break;
      try {
        response = await fetch(`http://127.0.0.1:${port}/docs`, {
          signal: AbortSignal.timeout(1_000),
        });
        break;
      } catch {
        await delay(100);
      }
    }
    assert.ok(response, `La API no inició Swagger: ${errors}`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /swagger-ui/);
  } finally {
    server.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => server.once('exit', resolve)),
      delay(2_000),
    ]);
    if (server.exitCode === null) server.kill('SIGKILL');
    await rm(envFile, { force: true });
  }
});

test('trusted proxies default to disabled and only accept explicit IP/CIDR values', () => {
  assert.equal(parseTrustedProxy('false'), false);
  assert.deepEqual(parseTrustedProxy('127.0.0.1,10.0.0.0/8'), ['127.0.0.1', '10.0.0.0/8']);
  for (const invalid of ['true', '*', 'loopback', '127.0.0.1/99', '127.0.0.1,']) {
    assert.throws(() => parseTrustedProxy(invalid));
  }
});

test('mutating requests reject an untrusted Origin before executing', async () => {
  const email = `cross-origin-${randomUUID()}@example.test`;
  const countBefore = await prisma.user.count();
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders({ origin: 'https://attacker.example' }),
    body: JSON.stringify({
      email,
      displayName: 'Cross origin',
      password: fixtureCredential,
    }),
  });

  assert.equal(response.status, 403);
  assert.equal(await prisma.user.count(), countBefore);

  const missingOrigin = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: `missing-origin-${randomUUID()}@example.test`,
      displayName: 'No origin',
      password: fixtureCredential,
    }),
  });
  assert.equal(missingOrigin.status, 403);
  assert.equal(await prisma.user.count(), countBefore);
});

test('an unannotated route is protected by the global deny-by-default guard', async () => {
  class ProbeController {
    probe() {
      return { exposed: true };
    }
  }
  Controller('probe')(ProbeController);
  Get('unannotated')(
    ProbeController.prototype,
    'probe',
    Object.getOwnPropertyDescriptor(ProbeController.prototype, 'probe'),
  );
  class ProbeModule {}
  Module({ imports: [AppModule], controllers: [ProbeController] })(ProbeModule);

  const probeApp = await NestFactory.create(ProbeModule, { logger: false });
  const config = probeApp.get(ConfigService);
  configureHttpSecurity(
    probeApp,
    config.getOrThrow('NODE_ENV'),
    config.getOrThrow('WEB_ORIGIN'),
    config.getOrThrow('TRUSTED_PROXY'),
  );
  await probeApp.listen(0, '127.0.0.1');
  try {
    const response = await fetch(`${await probeApp.getUrl()}/probe/unannotated`);
    assert.equal(response.status, 401);
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
    });
    const authenticated = await fetch(`${await probeApp.getUrl()}/probe/unannotated`, {
      headers: { cookie: setCookieValue(login, 'session') },
    });
    assert.equal(authenticated.status, 403);
  } finally {
    await probeApp.close();
  }
});

test('the global guard rejects an inactive account on a route with no user lookup', async () => {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const access = setCookieValue(login, 'session');
  await prisma.user.update({
    where: { email: registeredEmail },
    data: { isActive: false, status: 'DISABLED' },
  });
  class ProbeController {
    probe() {
      return { authorized: true };
    }
  }
  Controller('inactive-probe')(ProbeController);
  Get('guard-only')(
    ProbeController.prototype,
    'probe',
    Object.getOwnPropertyDescriptor(ProbeController.prototype, 'probe'),
  );
  Roles('USER')(
    ProbeController.prototype,
    'probe',
    Object.getOwnPropertyDescriptor(ProbeController.prototype, 'probe'),
  );
  class ProbeModule {}
  Module({ imports: [AppModule], controllers: [ProbeController] })(ProbeModule);

  const probeApp = await NestFactory.create(ProbeModule, { logger: false });
  const config = probeApp.get(ConfigService);
  configureHttpSecurity(
    probeApp,
    config.getOrThrow('NODE_ENV'),
    config.getOrThrow('WEB_ORIGIN'),
    config.getOrThrow('TRUSTED_PROXY'),
  );
  await probeApp.listen(0, '127.0.0.1');
  try {
    const response = await fetch(`${await probeApp.getUrl()}/inactive-probe/guard-only`, {
      headers: { cookie: access },
    });
    assert.equal(response.status, 401);
  } finally {
    await probeApp.close();
    await prisma.user.update({
      where: { email: registeredEmail },
      data: { isActive: true, status: 'ACTIVE' },
    });
  }
});

test('refresh rotation rejects reuse, revokes the token family, and logout clears sessions', async () => {
  const firstLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  assert.equal(firstLogin.status, 200);
  const oldAccessCookie = setCookieValue(firstLogin, 'session');
  const oldRefreshCookie = setCookieValue(firstLogin, 'refresh');

  const rotated = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: oldRefreshCookie }),
  });
  assert.equal(rotated.status, 204);
  const rotatedAccessCookie = setCookieValue(rotated, 'session');
  const rotatedRefreshCookie = setCookieValue(rotated, 'refresh');
  const redis = app.get(RedisService);
  const rotatedRefreshHash = createHash('sha256').update(rotatedRefreshCookie.split('=')[1]).digest('hex');
  const rotatedAccessHash = createHash('sha256').update(rotatedAccessCookie.split('=')[1]).digest('hex');
  const rotatedRaw = await redis.get(`rt:${rotatedRefreshHash}`);
  assert.ok(rotatedRaw);
  const rotatedSession = JSON.parse(rotatedRaw);
  const user = await prisma.user.findUnique({
    where: { email: registeredEmail },
    select: { id: true },
  });
  assert.ok(user);
  const refreshTtl = await redis.ttl(`rt:${rotatedRefreshHash}`);
  assert.ok(refreshTtl > 604700, `refresh TTL tras rotar debe superar 604700 s: ${refreshTtl}`);
  assert.ok((await redis.ttl(`session:${rotatedAccessHash}`)) > 895);
  for (const [name, key] of [
    ['familia', `rt:family:${rotatedSession.familyId}`],
    ['metadatos', `rt:family-meta:${rotatedSession.familyId}`],
    ['índice refresh', `rt:user:${user.id}`],
    ['índice access', `session:user:${user.id}`],
    ['generación', `rt:user_gen:${user.id}`],
  ]) {
    assert.ok((await redis.ttl(key)) >= refreshTtl - 5, `${name} caduca antes del refresh tras rotar: ${key}`);
  }

  const reused = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: oldRefreshCookie }),
  });
  assert.equal(reused.status, 401);

  const revokedFamily = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: rotatedRefreshCookie }),
  });
  assert.equal(revokedFamily.status, 401);

  const logoutLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const logoutAccessCookie = setCookieValue(logoutLogin, 'session');
  const logoutRefreshCookie = setCookieValue(logoutLogin, 'refresh');
  const logout = await fetch(`${baseUrl}/auth/logout`, {
    method: 'POST',
    headers: authHeaders({ cookie: `${logoutAccessCookie}; ${logoutRefreshCookie}` }),
  });
  assert.equal(logout.status, 204);
  const afterLogout = await fetch(`${baseUrl}/auth/me`, {
    headers: { cookie: logoutAccessCookie },
  });
  assert.equal(afterLogout.status, 401);
  const afterLogoutRefresh = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: logoutRefreshCookie }),
  });
  assert.equal(afterLogoutRefresh.status, 401);
  assert.ok(oldAccessCookie);
  assert.ok(rotatedAccessCookie);
});

test('login success clears the failed-attempt account counter', async () => {
  const email = `account-limit-${randomUUID()}@example.test`;
  const registration = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, displayName: 'Rate Test', password: fixtureCredential }),
  });
  assert.equal(registration.status, 201);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const failed = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email, password: 'wrong-password' }),
    });
    assert.equal(failed.status, 401);
  }
  const successful = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password: fixtureCredential }),
  });
  assert.equal(successful.status, 200);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const repeated = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email, password: fixtureCredential }),
    });
    assert.equal(repeated.status, 200);
  }
});

test('register IP limit ignores forged X-Forwarded-For', async () => {
  const results = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: authHeaders({ 'x-forwarded-for': `203.0.113.${attempt + 1}` }),
      body: JSON.stringify({
        email: `register-limit-${attempt}-${randomUUID()}@example.test`,
        displayName: 'Rate Test',
        password: fixtureCredential,
      }),
    });
    results.push(response.status);
  }
  assert.deepEqual(results, [201, 201, 429, 429, 429]);
});

test('duplicate session cookies fail closed regardless of their order', async () => {
  const validToken = sessionCookie.split('=')[1];
  const invalid = `session=${'A'.repeat(43)}`;
  for (const cookie of [`${invalid}; ${sessionCookie}`, `${sessionCookie}; ${invalid}`]) {
    const response = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(response.status, 401);
  }
  assert.equal(validToken.length, 43);
});

test('inactive account revokes access and refresh sessions', async () => {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
  });
  const accessCookie = setCookieValue(response, 'session');
  const refresh = setCookieValue(response, 'refresh');
  await prisma.user.update({
    where: { email: registeredEmail },
    data: { isActive: false, status: 'DISABLED' },
  });

  const denied = await fetch(`${baseUrl}/auth/me`, {
    headers: { cookie: accessCookie },
  });
  assert.equal(denied.status, 401);
  const refreshDenied = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: refresh }),
  });
  assert.equal(refreshDenied.status, 401);

  const token = accessCookie.split('=')[1];
  const sessionKey = `session:${createHash('sha256').update(token).digest('hex')}`;
  assert.equal(await app.get(RedisService).get(sessionKey), null);
});
