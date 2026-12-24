import './mfa-key.mjs';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { AppModule } from '../dist/app.module.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { configureHttpSecurity, parseTrustedProxy } from '../dist/http-security.js';
import { PrismaService } from '../dist/prisma.service.js';
import { createSessionClient, safeInternalPath } from '../../web/session-client.ts';

// El cliente de sesión de la web contra la API real, con un navegador simulado de reloj controlado.
const password = ['integration', 'user', 'example', 'only'].join('-');
const email = `renewal-${randomBytes(8).toString('hex')}@example.test`;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const randomIp = () => `10.${randomInt(1, 255)}.${randomInt(1, 255)}.${randomInt(1, 255)}`;

let app;
let apiUrl;
let webOrigin;
let redis;
let clientIp;
let userId;
const otherEmail = `other-${email}`;

before(async () => {
  assert.equal(process.env.NODE_ENV, 'test', 'La suite exige NODE_ENV=test.');
  // Antes de conectar: esta suite escribe y borra usuarios.
  const databaseName = new URL(process.env.DATABASE_URL ?? 'postgresql://x').pathname.slice(1);
  assert.match(
    decodeURIComponent(databaseName),
    /(?:^|[_-])test(?:$|[_-])/i,
    'La suite exige una base PostgreSQL de pruebas cuyo nombre incluya test.',
  );
  app = await NestFactory.create(AppModule, { logger: false });
  const config = app.get(ConfigService);
  webOrigin = config.getOrThrow('WEB_ORIGIN');
  configureHttpSecurity(app, 'test', webOrigin, parseTrustedProxy('127.0.0.1'));
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  redis = new Redis(config.getOrThrow('REDIS_URL'));
  const register = (address) => app.get(AuthService)
    .register({ email: address, displayName: 'Renewal', password }, randomIp());
  userId = (await register(email)).user.id;
  await register(otherEmail);
  await app.get(PrismaService).user.updateMany({
    where: { email: { in: [email, otherEmail] } },
    data: { emailVerifiedAt: new Date() },
  });
});

beforeEach(() => {
  clientIp = randomIp();
});

after(async () => {
  try {
    await app?.get(PrismaService).user.deleteMany({ where: { email: { in: [email, otherEmail] } } });
  } finally {
    await redis?.quit();
    await app?.close();
  }
});

// Un bote de cookies compartido por todas las pestañas, como en un navegador.
function createBrowser() {
  const jar = new Map();
  let now = Date.now();
  let queue = Promise.resolve();
  const calls = [];

  const browserFetch = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    const cookie = [...jar]
      .filter(([, entry]) => entry.expiresAt > now)
      .map(([name, entry]) => `${name}=${entry.value}`)
      .join('; ');
    if (cookie) headers.set('cookie', cookie);
    headers.set('origin', webOrigin);
    headers.set('x-forwarded-for', clientIp);
    calls.push(`${init.method ?? 'GET'} ${new URL(input).pathname}`);
    const response = await fetch(input, { ...init, headers });
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(';');
      const [name, value] = pair.split('=');
      const maxAge = attributes.map((item) => /^\s*Max-Age=(\d+)/i.exec(item)).find(Boolean);
      if (value && maxAge) jar.set(name, { value, expiresAt: now + Number(maxAge[1]) * 1000 });
      else jar.delete(name);
    }
    return response;
  };

  const browser = {
    jar,
    calls,
    fetch: browserFetch,
    refreshCalls: () => calls.filter((call) => call === 'POST /auth/refresh').length,
    // Web Locks: una sola operación a la vez para todo el origen.
    withLock: (run) => {
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
    async login(address = email) {
      const response = await browserFetch(`${apiUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: address, password }),
      });
      assert.equal(response.status, 200);
    },
    // Pasan 16 minutos: el navegador descarta el acceso y Redis ya lo habría borrado.
    async expireAccess() {
      const access = jar.get('session');
      if (access) await redis.del(`session:${sha256(access.value)}`);
      now += 16 * 60 * 1000;
    },
    openTab() {
      const tab = { ended: 0 };
      tab.client = createSessionClient({
        apiUrl,
        fetch: browserFetch,
        withLock: browser.withLock,
        onEnded: () => { tab.ended += 1; },
      });
      return tab;
    },
  };
  return browser;
}

test('an expired access is renewed without the user noticing', async () => {
  const browser = createBrowser();
  await browser.login();
  const tab = browser.openTab();
  await browser.expireAccess();

  assert.equal((await tab.client.request('/auth/me', userId)).status, 200);
  assert.equal(browser.refreshCalls(), 1);
  assert.equal(tab.ended, 0);
});

test('simultaneous requests and tabs renew once and do not trigger reuse detection', async () => {
  const browser = createBrowser();
  await browser.login();
  const tabs = [browser.openTab(), browser.openTab(), browser.openTab()];
  await browser.expireAccess();

  const responses = await Promise.all(
    tabs.flatMap((tab) => [tab.client.request('/auth/me', userId), tab.client.request('/auth/me', userId)]),
  );
  assert.deepEqual(responses.map(({ status }) => status), Array(6).fill(200));
  assert.equal(browser.refreshCalls(), 1);
  await browser.expireAccess();
  assert.equal((await tabs[0].client.request('/auth/me', userId)).status, 200, 'la sesión debe seguir viva');
  assert.equal(tabs.reduce((total, tab) => total + tab.ended, 0), 0);
});

test('past the absolute limit the tab goes to the entry page only once', async () => {
  const browser = createBrowser();
  await browser.login();
  const tab = browser.openTab();
  const key = `rt:${sha256(browser.jar.get('refresh').value)}`;
  const session = JSON.parse(await redis.get(key));
  const [seconds] = await redis.time();
  await redis.set(key, JSON.stringify({ ...session, expiresAt: Number(seconds) - 1 }), 'KEEPTTL');
  await browser.expireAccess();

  const responses = await Promise.all([1, 2, 3].map(() => tab.client.request('/auth/me', userId)));
  assert.deepEqual(responses.map(({ status }) => status), [401, 401, 401]);
  assert.equal((await tab.client.request('/auth/me', userId)).status, 401);
  assert.equal(tab.ended, 1);
});

test('a reused refresh token still revokes the whole session', async () => {
  const browser = createBrowser();
  await browser.login();
  const tab = browser.openTab();
  const stolen = browser.jar.get('refresh').value;
  await browser.expireAccess();
  assert.equal((await tab.client.request('/auth/me', userId)).status, 200);

  const replay = await fetch(`${apiUrl}/auth/refresh`, {
    method: 'POST',
    headers: { origin: webOrigin, cookie: `refresh=${stolen}`, 'x-forwarded-for': randomIp() },
  });
  assert.equal(replay.status, 401);
  assert.equal((await tab.client.request('/auth/me', userId)).status, 401);
  assert.equal(tab.ended, 1);
});

for (const status of [429, 500]) {
  test(`a ${status} while renewing keeps the user on the page`, async () => {
    let ended = 0;
    const client = createSessionClient({
      apiUrl: 'http://api.test',
      fetch: async (input) => new Response(null, { status: input.endsWith('/auth/refresh') ? status : 401 }),
      withLock: (run) => run(),
      onEnded: () => { ended += 1; },
    });
    assert.equal(await client.renew(), 'unavailable');
    assert.equal((await client.request('/auth/me', userId)).status, 401);
    assert.equal(ended, 0);
  });
}

test('a request is never repeated as the account that entered in another tab', async () => {
  const browser = createBrowser();
  await browser.login();
  const tab = browser.openTab();
  await browser.expireAccess();

  // La otra pestaña tiene el turno: entra con otra cuenta cuando estas ya recibieron su 401.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const otherTab = browser.withLock(async () => {
    await gate;
    await browser.login(otherEmail);
  });
  const pending = [1, 2].map(() => tab.client.request('/auth/me', userId));
  while (browser.calls.filter((call) => call === 'GET /auth/me').length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  release();
  await otherTab;

  assert.deepEqual((await Promise.all(pending)).map(({ status }) => status), [401, 401]);
  assert.equal(tab.ended, 0);
});

test('only internal routes are kept as destination', () => {
  assert.equal(safeInternalPath('/cuenta?pestana=2'), '/cuenta?pestana=2');
  for (const value of [
    null, '', 'cuenta', '//', 'https://evil.example', '//evil.example', '/\\evil.example',
    '/\t/evil.example', '/\n//evil.example', 'javascript:alert(1)', '/..//evil.example', '/.//evil.example',
  ]) {
    assert.equal(safeInternalPath(value), null, JSON.stringify(value));
  }
});
