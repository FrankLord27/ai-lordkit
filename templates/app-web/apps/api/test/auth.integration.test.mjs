import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { authResultSchema } from '@app/contracts';
import { AppModule } from '../dist/app.module.js';
import { configureHttpSecurity } from '../dist/http-security.js';
import { PrismaService } from '../dist/prisma.service.js';

let app;
let baseUrl;
let prisma;
let registeredEmail;
let sessionCookie;
const fixtureCredential = ['integration', 'user', 'example', 'only'].join('-');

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
});

after(async () => {
  if (app) await app.close();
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

test('registration rejects privilege fields without changing PostgreSQL', async () => {
  const email = `mass-assignment-${randomUUID()}@example.test`;
  const countBefore = await prisma.user.count();
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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

test('registration assigns privileges on the server and returns only public fields', async () => {
  registeredEmail = `new-user-${randomUUID()}@example.test`;
  const response = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('login validates strictly, sets the session cookie, and omits the password hash', async () => {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: registeredEmail,
      password: fixtureCredential,
    }),
  });
  const body = await response.json();
  const parsed = authResultSchema.safeParse(body);

  assert.equal(response.status, 200);
  assert.equal(parsed.success, true);
  assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/i);
  assert.equal(parsed.data.user.email, registeredEmail);
  assert.equal(JSON.stringify(body).includes('passwordHash'), false);
  sessionCookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';

  const invalid = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'incorrect-password' }),
    });
    assert.equal(response.status, 401);
  }

  const blocked = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'incorrect-password' }),
  });
  assert.equal(blocked.status, 429);
});
