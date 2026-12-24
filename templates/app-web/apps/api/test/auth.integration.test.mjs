import './mfa-key.mjs';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { authResultSchema } from '@app/contracts';
import { AppModule } from '../dist/app.module.js';
import { Redis } from 'ioredis';
import { Roles } from '../dist/auth/auth.decorators.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { createFirstAdmin } from '../dist/auth/first-admin.js';
import { configureHttpSecurity, parseTrustedProxy } from '../dist/http-security.js';
import { PrismaService } from '../dist/prisma.service.js';
import { RedisService } from '../dist/redis.service.js';
import { cookieSettings } from '../dist/auth/cookie-settings.js';

let app;
let baseUrl;
let prisma;
let registeredEmail;
let sessionCookie;
let webOrigin;
const fixtureCredential = ['integration', 'user', 'example', 'only'].join('-');
const runId = randomBytes(6).toString('hex');
const usedClientIps = new Set();
const activeRuntimes = new Set();
let testClientIp;

function testEmail(prefix) {
  return `${prefix}-${randomUUID()}-${runId}@example.test`;
}

function nextClientIp() {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const octets = randomBytes(3).map((value) => (value % 254) + 1);
    const candidate = `10.${octets[0]}.${octets[1]}.${octets[2]}`;
    if (!usedClientIps.has(candidate)) {
      usedClientIps.add(candidate);
      return candidate;
    }
  }
  throw new Error('No se pudo generar una IP de cliente única para la prueba.');
}

function fetchAsClient(input, init = {}, clientIp = testClientIp) {
  const headers = new Headers(init.headers);
  if (!headers.has('x-forwarded-for')) {
    headers.set('x-forwarded-for', clientIp);
  }
  return globalThis.fetch(input, { ...init, headers });
}

function fetch(input, init = {}) {
  return fetchAsClient(input, init, testClientIp);
}

function readEffectiveTestConfig() {
  let nodeEnv = process.env.NODE_ENV;
  let databaseUrl = process.env.DATABASE_URL;
  if (nodeEnv === undefined || databaseUrl === undefined) {
    const envFilePath = fileURLToPath(new URL('../../../.env', import.meta.url));
    if (existsSync(envFilePath)) {
      const fileValues = dotenv.parse(readFileSync(envFilePath, 'utf8'));
      nodeEnv ??= fileValues.NODE_ENV;
      databaseUrl ??= fileValues.DATABASE_URL;
    }
  }
  return {
    nodeEnv: nodeEnv ?? 'development',
    databaseUrl,
  };
}

function cleanupActiveRuntimesSync() {
  for (const runtime of [...activeRuntimes]) {
    activeRuntimes.delete(runtime);
    if (runtime.server && runtime.server.exitCode === null && runtime.server.signalCode === null) {
      try {
        runtime.server.kill('SIGKILL');
      } catch {
        // La API hija ya terminó.
      }
    }
    try {
      rmSync(runtime.runtimeRoot, { recursive: true, force: true });
    } catch {
      // El directorio temporal ya fue eliminado.
    }
  }
}

async function cleanupRuntime(runtime) {
  activeRuntimes.delete(runtime);
  if (runtime.server) await stopServer(runtime.server);
  await rm(runtime.runtimeRoot, { recursive: true, force: true });
}

let handlingTerminationSignal = false;
function handleTerminationSignal(signal) {
  if (handlingTerminationSignal) return;
  handlingTerminationSignal = true;
  cleanupActiveRuntimesSync();
  process.removeListener('SIGINT', onSigInt);
  process.removeListener('SIGTERM', onSigTerm);
  process.kill(process.pid, signal);
}

const onSigInt = () => {
  handleTerminationSignal('SIGINT');
};
const onSigTerm = () => {
  handleTerminationSignal('SIGTERM');
};
process.on('SIGINT', onSigInt);
process.on('SIGTERM', onSigTerm);
process.on('exit', cleanupActiveRuntimesSync);

async function waitForServerListening(server, output, listeningMarker) {
  await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      server.stdout.off('data', onStdout);
      server.off('error', onError);
      server.off('exit', onExit);
    };
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onStdout = (chunk) => {
      output.stdout += chunk.toString();
      if (output.stdout.includes(listeningMarker)) {
        finishResolve();
      }
    };
    const onError = (error) => {
      finishReject(error);
    };
    const onExit = (code, signal) => {
      finishReject(new Error(
        `La API terminó antes de escuchar (código ${code}, señal ${signal}).\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`,
      ));
    };
    const timeout = setTimeout(() => {
      finishReject(new Error(
        `La API no emitió el evento de escucha (${listeningMarker}) en 15 s (código ${server.exitCode}, señal ${server.signalCode}).\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`,
      ));
    }, 15_000);
    server.stdout.on('data', onStdout);
    server.stderr.on('data', (chunk) => {
      output.stderr += chunk.toString();
    });
    server.once('error', onError);
    server.once('exit', onExit);
  });
}

async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  const stopped = await Promise.race([exited.then(() => true), delay(2_000).then(() => false)]);
  if (!stopped) {
    server.kill('SIGKILL');
    await exited;
  }
}

/** Estas pruebas son de sesiones: la confirmación del correo se prueba en account-email. */
async function markVerified(email) {
  await prisma.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
}

async function createRuntimeProject() {
  const runtimeRoot = await mkdtemp(path.join(os.tmpdir(), 'app-api-config-test-'));
  const runtime = { server: null, runtimeRoot };
  activeRuntimes.add(runtime);
  const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    await mkdir(path.join(runtimeRoot, 'apps', 'api'), { recursive: true });
    await cp(
      path.resolve(fileURLToPath(new URL('../dist', import.meta.url))),
      path.join(runtimeRoot, 'apps', 'api', 'dist'),
      { recursive: true },
    );
    await cp(
      path.resolve(fileURLToPath(new URL('../package.json', import.meta.url))),
      path.join(runtimeRoot, 'apps', 'api', 'package.json'),
    );
    await symlink(
      path.resolve(fileURLToPath(new URL('../node_modules', import.meta.url))),
      path.join(runtimeRoot, 'apps', 'api', 'node_modules'),
      symlinkType,
    );
    await symlink(
      path.resolve(fileURLToPath(new URL('../../../node_modules', import.meta.url))),
      path.join(runtimeRoot, 'node_modules'),
      symlinkType,
    );
    return runtime;
  } catch (error) {
    await cleanupRuntime(runtime);
    throw error;
  }
}

async function startApiFromConfig(nodeEnvironment, route) {
  const runtime = await createRuntimeProject();
  try {
    const port = await reservePort();
    await writeFile(path.join(runtime.runtimeRoot, '.env'), [
      `NODE_ENV=${nodeEnvironment}`,
      `PORT=${port}`,
      'HOST=127.0.0.1',
      `WEB_ORIGIN=${webOrigin}`,
      'SMTP_HOST=smtp.example.com',
      'MAIL_FROM=app@example.com',
      `MFA_ENCRYPTION_KEYS=${process.env.MFA_ENCRYPTION_KEYS}`,
    ].join('\n'));

    const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
      cwd: runtime.runtimeRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        DATABASE_URL: process.env.DATABASE_URL,
        REDIS_URL: process.env.REDIS_URL,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    runtime.server = server;
    const output = { stdout: '', stderr: '' };
    await waitForServerListening(server, output, `API listening on http://127.0.0.1:${port}`);
    return {
      runtime,
      server,
      runtimeRoot: runtime.runtimeRoot,
      url: `http://127.0.0.1:${port}${route}`,
      output,
    };
  } catch (error) {
    await cleanupRuntime(runtime);
    throw error;
  }
}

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
  const { nodeEnv, databaseUrl: rawDatabaseUrl } = readEffectiveTestConfig();
  assert.equal(
    nodeEnv,
    'test',
    'La suite de integración requiere NODE_ENV=test para proteger entornos ajenos.',
  );
  assert.ok(rawDatabaseUrl, 'Falta DATABASE_URL para la suite de integración.');
  const databaseUrl = new URL(rawDatabaseUrl);
  const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
  assert.match(
    databaseName,
    /(?:^|[_-])test(?:$|[_-])/i,
    `La suite exige una base PostgreSQL de pruebas cuyo nombre incluya test: ${databaseName}`,
  );

  app = await NestFactory.create(AppModule, { logger: false });
  const config = app.get(ConfigService);
  webOrigin = config.getOrThrow('WEB_ORIGIN');
  configureHttpSecurity(
    app,
    config.getOrThrow('NODE_ENV'),
    config.getOrThrow('WEB_ORIGIN'),
    parseTrustedProxy('127.0.0.1'),
  );
  prisma = app.get(PrismaService);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  registeredEmail = testEmail('seed');
  await app.get(AuthService).register({
    email: registeredEmail,
    displayName: 'Seed User',
    password: fixtureCredential,
  }, nextClientIp());
  await markVerified(registeredEmail);
});

beforeEach(() => {
  testClientIp = nextClientIp();
});

after(async () => {
  try {
    if (prisma) {
      await prisma.user.deleteMany({
        where: { email: { endsWith: `-${runId}@example.test` } },
      });
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    process.removeListener('exit', cleanupActiveRuntimesSync);
    if (app) await app.close();
  }
});

test('the first administrator is created once and never by promoting an existing account', async () => {
  const input = (email) => ({ email, displayName: 'First Admin', password: fixtureCredential });
  await assert.rejects(createFirstAdmin(prisma, input(registeredEmail)), /ya tiene una cuenta/);
  assert.equal((await prisma.user.findUnique({ where: { email: registeredEmail } })).role, 'USER');

  const email = testEmail('first-admin');
  const attempts = await Promise.allSettled([
    createFirstAdmin(prisma, input(email)),
    createFirstAdmin(prisma, input(testEmail('first-admin'))),
  ]);
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
  await assert.rejects(
    createFirstAdmin(prisma, input(testEmail('first-admin'))),
    /Ya existe un administrador/,
  );

  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' } });
  const { result } = await app.get(AuthService).login(
    { email: admin.email, password: fixtureCredential },
    nextClientIp(),
  );
  assert.equal(result.user.role, 'ADMIN');
});

test('five failed attempts for an account and IP block even a correct password', async () => {
  const email = testEmail('account-ip-lock');
  await app.get(AuthService).register({
    email,
    displayName: 'Lockout User',
    password: fixtureCredential,
  }, nextClientIp());
  await markVerified(email);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email, password: 'wrong-password' }),
    });
    assert.equal(failed.status, 401);
  }

  const correctButBlocked = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password: fixtureCredential }),
  });
  assert.equal(correctButBlocked.status, 429);
});

test('the higher account-wide limit blocks before password verification', async () => {
  const email = testEmail('account-wide-lock');
  await app.get(AuthService).register({
    email,
    displayName: 'Account Limit User',
    password: fixtureCredential,
  }, nextClientIp());
  await markVerified(email);
  const accountHash = createHash('sha256').update(email).digest('hex');
  const accountKey = `login:account:${accountHash}`;
  const redis = app.get(RedisService);
  try {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await redis.incrementWindow(accountKey, 15 * 60);
    }
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email, password: fixtureCredential }),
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
      origin: webOrigin,
      'access-control-request-method': 'GET',
    },
  });
  assert.equal(allowed.headers.get('access-control-allow-origin'), webOrigin);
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

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const refreshKeyOf = (cookie) => `rt:${sha256(cookie.split('=')[1])}`;
const sevenDays = 7 * 24 * 60 * 60;
const oneDay = 24 * 60 * 60;

function cookieMaxAge(response, name) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
  return Number(/Max-Age=(\d+)/.exec(cookie)[1]);
}

async function loginFresh() {
  const email = testEmail('deadline');
  await app.get(AuthService).register({
    email,
    displayName: 'Deadline User',
    password: fixtureCredential,
  }, nextClientIp());
  await markVerified(email);
  const login = () => fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password: fixtureCredential }),
  });
  const response = await login();
  assert.equal(response.status, 200);
  return { login, response, refresh: setCookieValue(response, 'refresh') };
}

function postRefresh(cookie) {
  return fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie }),
  });
}

async function withRawRedis(run) {
  const redis = new Redis(app.get(ConfigService).getOrThrow('REDIS_URL'));
  // Acerca o quita la fecha límite de un token sin esperar 7 días.
  const setDeadline = async (cookie, secondsFromNow) => {
    const key = refreshKeyOf(cookie);
    const session = JSON.parse(await redis.get(key));
    const [now] = await redis.time();
    if (secondsFromNow === null) delete session.expiresAt;
    else session.expiresAt = Number(now) + secondsFromNow;
    await redis.set(key, JSON.stringify(session), 'KEEPTTL');
  };
  try {
    await run(redis, setDeadline);
  } finally {
    await redis.quit();
  }
}

test('rotation keeps the absolute deadline fixed at login', async () => {
  const { response, refresh } = await loginFresh();
  assert.equal(cookieMaxAge(response, 'refresh'), oneDay);
  await withRawRedis(async (redis) => {
    const [now] = await redis.time();
    const { expiresAt } = JSON.parse(await redis.get(refreshKeyOf(refresh)));
    assert.ok(Math.abs(expiresAt - Number(now) - sevenDays) <= 5);

    let cookie = refresh;
    for (let rotation = 0; rotation < 3; rotation += 1) {
      const rotated = await postRefresh(cookie);
      assert.equal(rotated.status, 204);
      cookie = setCookieValue(rotated, 'refresh');
      assert.equal(JSON.parse(await redis.get(refreshKeyOf(cookie))).expiresAt, expiresAt);
      assert.ok(await redis.ttl(refreshKeyOf(cookie)) <= oneDay);
    }
  });
});

test('near the deadline neither keys nor cookies outlive it, and past it refresh is rejected', async () => {
  const { refresh } = await loginFresh();
  await withRawRedis(async (redis, setDeadline) => {
    await setDeadline(refresh, 3);
    let cookie = refresh;
    for (let rotation = 0; rotation < 3; rotation += 1) {
      const rotated = await postRefresh(cookie);
      assert.equal(rotated.status, 204);
      cookie = setCookieValue(rotated, 'refresh');
      const access = setCookieValue(rotated, 'session').split('=')[1];
      assert.ok(cookieMaxAge(rotated, 'refresh') <= 3);
      assert.ok(cookieMaxAge(rotated, 'session') <= 3);
      assert.ok(await redis.ttl(refreshKeyOf(cookie)) <= 3);
      assert.ok(await redis.ttl(`session:${sha256(access)}`) <= 3);
    }
    await delay(3_500);
    assert.equal((await postRefresh(cookie)).status, 401);
  });
});

test('a token past its deadline is rejected by the rotation script and its family revoked', async () => {
  const { response, refresh } = await loginFresh();
  const access = setCookieValue(response, 'session');
  await withRawRedis(async (redis, setDeadline) => {
    await setDeadline(refresh, -1);
    assert.equal((await postRefresh(refresh)).status, 401);
    assert.equal(await redis.get(refreshKeyOf(refresh)), null);
  });
  const me = await fetch(`${baseUrl}/auth/me`, { headers: { cookie: access } });
  assert.equal(me.status, 401);
});

test('a session stored without a deadline must log in again', async () => {
  const { refresh } = await loginFresh();
  await withRawRedis(async (redis, setDeadline) => {
    await setDeadline(refresh, null);
    assert.equal((await postRefresh(refresh)).status, 401);
    assert.equal(await redis.get(refreshKeyOf(refresh)), null);
  });
});

test('a session close to its deadline does not shorten the other sessions of the user', async () => {
  const { login, refresh } = await loginFresh();
  const other = setCookieValue(await login(), 'refresh');
  await withRawRedis(async (redis, setDeadline) => {
    await setDeadline(refresh, 2);
    assert.equal((await postRefresh(refresh)).status, 204);
    await delay(2_500);
    assert.equal((await postRefresh(other)).status, 204);
  });
});

test('refresh requests are limited by client IP', async () => {
  const clientIp = nextClientIp();
  const ipHash = createHash('sha256').update(clientIp).digest('hex');
  const ipKey = `refresh:ip:${ipHash}`;
  const redis = app.get(RedisService);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await redis.incrementWindow(ipKey, 15 * 60);
  }
  const response = await fetchAsClient(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: authHeaders({ cookie: `refresh=${'A'.repeat(43)}` }),
  }, clientIp);
  assert.equal(response.status, 429);
});

test('registration rejects privilege fields without changing PostgreSQL', async () => {
  const email = testEmail('mass-assignment');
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
  const email = testEmail('control-character');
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
  registeredEmail = testEmail('new-user');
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
  await markVerified(registeredEmail);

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
  assert.ok(refreshTtl > 86_300 && refreshTtl <= 86_400, `refresh TTL debe ser 86400 s: ${refreshTtl}`);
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
  const email = testEmail('missing');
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
  const clientIp = nextClientIp();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetchAsClient(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        email: testEmail('ip-limit'),
        password: 'wrong-password',
      }),
    }, clientIp);
    assert.equal(response.status, 401);
  }
  const blocked = await fetchAsClient(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: testEmail('ip-limit'),
      password: 'wrong-password',
    }),
  }, clientIp);
  assert.equal(blocked.status, 429);
});

test('login IP limit groups an IPv6 /64 so rotating addresses does not evade it', async () => {
  const network = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}`;
  const attempt = (clientIp) => fetchAsClient(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email: testEmail('ipv6-limit'), password: 'wrong-password' }),
  }, clientIp);
  for (let index = 1; index <= 30; index += 1) {
    assert.equal((await attempt(`${network}::${index}`)).status, 401);
  }
  assert.equal((await attempt(`${network}:ffff::1`)).status, 429);
});

test('a busy API port is reported with its number and the variable that changes it', async () => {
  const address = new URL(baseUrl);
  const server = spawn(process.execPath, [fileURLToPath(new URL('../dist/main.js', import.meta.url))], {
    env: { ...process.env, HOST: address.hostname, PORT: address.port, WEB_ORIGIN: webOrigin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  server.stdout.on('data', (chunk) => { output += chunk.toString(); });
  server.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const timeout = setTimeout(() => server.kill('SIGKILL'), 15_000);
  const code = await new Promise((resolve) => server.once('close', resolve));
  clearTimeout(timeout);
  assert.equal(code, 1, output);
  assert.match(output, new RegExp(`puerto ${address.port} de la API está ocupado.*PORT`));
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

test('production config loads .env from an isolated temporary project root', async () => {
  const api = await startApiFromConfig('production', '/auth/login');
  const loopbackLoginKey = `login:ip:${createHash('sha256').update('127.0.0.1').digest('hex')}`;
  try {
    const response = await globalThis.fetch(api.url, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: registeredEmail, password: fixtureCredential }),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200);
    assert.ok(response.headers.getSetCookie().some((cookie) => (
      cookie.startsWith('__Host-session=') && /; Secure/i.test(cookie)
    )));
  } finally {
    await app.get(RedisService).delete(loopbackLoginKey);
    await cleanupRuntime(api.runtime);
  }
});

test('development Swagger is reachable from an isolated temporary project root', async () => {
  const api = await startApiFromConfig('development', '/docs');
  try {
    const response = await globalThis.fetch(api.url, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /swagger-ui/);
  } finally {
    await cleanupRuntime(api.runtime);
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
  const email = testEmail('cross-origin');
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
      email: testEmail('missing-origin'),
      displayName: 'No origin',
      password: fixtureCredential,
    }),
  });
  assert.equal(missingOrigin.status, 403);
  assert.equal(await prisma.user.count(), countBefore);
});

test('oversized JSON bodies return a generic 413 response', async () => {
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email: testEmail('large'),
      displayName: 'x'.repeat(200_000),
      password: fixtureCredential,
    }),
  });
  const body = await response.json();
  assert.equal(response.status, 413);
  assert.deepEqual(body, { statusCode: 413, message: 'Payload too large' });
  assert.doesNotMatch(
    JSON.stringify(body),
    /entity\.too\.large|PayloadTooLargeError|limit|expected|received|stack/i,
  );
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
  assert.ok(refreshTtl > 86_300 && refreshTtl <= 86_400, `refresh TTL tras rotar debe ser 86400 s: ${refreshTtl}`);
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
  const email = testEmail('account-limit');
  const registration = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, displayName: 'Rate Test', password: fixtureCredential }),
  });
  assert.equal(registration.status, 201);
  await markVerified(email);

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
  const untrustedApp = await NestFactory.create(AppModule, { logger: false });
  const config = untrustedApp.get(ConfigService);
  configureHttpSecurity(
    untrustedApp,
    config.getOrThrow('NODE_ENV'),
    config.getOrThrow('WEB_ORIGIN'),
    parseTrustedProxy('false'),
  );
  assert.equal(untrustedApp.getHttpAdapter().getInstance().get('trust proxy'), false);
  await untrustedApp.listen(0, '127.0.0.1');
  const untrustedUrl = await untrustedApp.getUrl();
  const loopbackRegisterKey = `register:ip:${createHash('sha256').update('127.0.0.1').digest('hex')}`;
  try {
    const results = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await globalThis.fetch(`${untrustedUrl}/auth/register`, {
        method: 'POST',
        headers: authHeaders({ 'x-forwarded-for': `203.0.113.${attempt + 1}` }),
        body: JSON.stringify({
          email: testEmail(`register-limit-${attempt}`),
          displayName: 'Rate Test',
          password: fixtureCredential,
        }),
      });
      results.push(response.status);
    }
    assert.deepEqual(results, [201, 201, 201, 201, 201, 429]);
  } finally {
    await untrustedApp.get(RedisService).delete(loopbackRegisterKey);
    await untrustedApp.close();
  }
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

// Bloqueo de cuentas ajenas: la cookie de dispositivo conocido.
async function registerAccount(prefix) {
  const email = testEmail(prefix);
  await app.get(AuthService).register(
    { email, displayName: 'Device User', password: fixtureCredential },
    nextClientIp(),
  );
  await markVerified(email);
  return email;
}

function postLogin(email, { password = fixtureCredential, device, ip = nextClientIp() } = {}) {
  return fetchAsClient(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: authHeaders(device ? { cookie: device } : {}),
    body: JSON.stringify({ email, password }),
  }, ip);
}

async function knownDevice(email, previous) {
  const response = await postLogin(email, { device: previous });
  assert.equal(response.status, 200);
  return setCookieValue(response, 'device');
}

// Más de 50 fallos repartidos entre muchas IP.
async function attack(email) {
  const statuses = [];
  for (let attempt = 0; attempt < 56; attempt += 1) {
    statuses.push((await postLogin(email, { password: 'wrong-password' })).status);
  }
  assert.deepEqual(statuses.slice(0, 50), Array(50).fill(401));
  assert.deepEqual(statuses.slice(50), Array(6).fill(429));
}

test('a distributed attack cannot lock the owner out of a browser already used', async () => {
  const email = await registerAccount('owner');
  const otherEmail = await registerAccount('other-device');
  const device = await knownDevice(email);
  const otherDevice = await knownDevice(otherEmail);
  await attack(email);

  assert.equal((await postLogin(email)).status, 429, 'un navegador nuevo sigue limitado');
  const forged = `device=${randomBytes(32).toString('base64url')}`;
  const tampered = `${device.slice(0, -1)}${device.endsWith('A') ? 'B' : 'A'}`;
  for (const cookie of [forged, tampered, otherDevice, 'device=x', `${device}; ${device}`]) {
    assert.equal((await postLogin(email, { device: cookie })).status, 429, cookie);
  }
  assert.equal((await postLogin(email, { device })).status, 200);
  assert.equal((await postLogin(email)).status, 429, 'entrar el dueño no reinicia el límite del atacante');
});

test('the device cookie is HttpOnly, rotates, expires and grants nothing on its own', async () => {
  const email = await registerAccount('device-cookie');
  const response = await postLogin(email);
  const header = response.headers.getSetCookie().find((value) => value.startsWith('device='));
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Strict/i);
  assert.equal(cookieMaxAge(response, 'device'), 30 * oneDay);
  const device = setCookieValue(response, 'device');

  assert.equal((await fetch(`${baseUrl}/auth/me`, { headers: { cookie: device } })).status, 401);
  assert.equal((await postRefresh(device)).status, 401);
  assert.equal((await postLogin(email, { device, password: 'wrong-password' })).status, 401);
  const rotated = await knownDevice(email, device);
  assert.notEqual(rotated, device);

  await attack(email);
  assert.equal((await postLogin(email, { device })).status, 429, 'la marca anterior ya no vale');
  await withRawRedis(async (redis) => {
    const key = `device:${sha256(rotated.split('=')[1])}`;
    assert.ok(await redis.ttl(key) <= 30 * oneDay);
    await redis.zadd(key, 1, sha256(email));
  });
  assert.equal((await postLogin(email, { device: rotated })).status, 429, 'caducada');
});

test('a known device has its own limit', async () => {
  const email = await registerAccount('device-limit');
  const device = await knownDevice(email);
  const ip = nextClientIp();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await postLogin(email, { device, ip, password: 'wrong-password' })).status, 401);
  }
  assert.equal((await postLogin(email, { device, ip })).status, 429);
  assert.equal((await postLogin(email)).status, 200, 'otro navegador no se ve afectado');
});

test('successful logins from a known device are still limited', async () => {
  const email = await registerAccount('device-loop');
  let device = await knownDevice(email);
  const ip = nextClientIp();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await postLogin(email, { device, ip });
    assert.equal(response.status, 200);
    device = setCookieValue(response, 'device');
  }
  assert.equal((await postLogin(email, { device, ip })).status, 429);
});

test('an attacker behind the same IP cannot block a known device', async () => {
  const email = await registerAccount('shared-ip');
  const device = await knownDevice(email);
  const ip = nextClientIp();
  for (let attempt = 0; attempt < 31; attempt += 1) {
    await postLogin(attempt < 6 ? email : testEmail('spray'), { ip, password: 'wrong-password' });
  }
  assert.equal((await postLogin(email, { ip })).status, 429);
  assert.equal((await postLogin(email, { device, ip })).status, 200);
});

test('a shared browser stays known for each account that entered on it', async () => {
  const first = await registerAccount('shared-first');
  const second = await registerAccount('shared-second');
  const device = await knownDevice(second, await knownDevice(first));
  await attack(first);
  assert.equal((await postLogin(first, { device })).status, 200);
});

test('entering another account does not reset the device limit of the first one', async () => {
  const first = await registerAccount('rotate-first');
  const second = await registerAccount('rotate-second');
  let device = await knownDevice(first);
  const wrong = { password: 'wrong-password' };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await postLogin(first, { ...wrong, device })).status, 401);
  }
  assert.equal((await postLogin(first, { ...wrong, device })).status, 429);
  // Dos vueltas: el contador sigue a la marca en cada rotación.
  for (let round = 0; round < 2; round += 1) {
    device = await knownDevice(second, device);
    assert.equal((await postLogin(first, { ...wrong, device })).status, 429);
    assert.equal((await postLogin(first, { device })).status, 429);
  }
});
