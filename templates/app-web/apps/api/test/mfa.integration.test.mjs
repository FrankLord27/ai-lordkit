import './mfa-key.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Controller, Get, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
assert.equal(process.env.NODE_ENV, 'test', 'La suite requiere NODE_ENV=test.');
assert.match(new URL(process.env.DATABASE_URL).pathname, /(?:^\/|[_-])test(?:$|[_-])/i);

const mailDir = await mkdtemp(path.join(os.tmpdir(), 'app-mfa-mail-test-'));
process.env.MAIL_DIR = mailDir;
process.env.MAIL_MODE = 'local';

const { AppModule } = await import('../dist/app.module.js');
const { Roles } = await import('../dist/auth/auth.decorators.js');
const { configureHttpSecurity, parseTrustedProxy } = await import('../dist/http-security.js');
const { PrismaService } = await import('../dist/prisma.service.js');
const { RedisService } = await import('../dist/redis.service.js');

const runId = randomBytes(6).toString('hex');
const password = ['second', 'factor', 'example', 'only'].join('-');
const nextPassword = ['second', 'factor', 'changed', 'only'].join('-');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
/** Todo lo que no puede aparecer en logs, correos ni claves de Redis. */
const seenSecrets = new Set();
const logs = [];

let app;
let baseUrl;
let webOrigin;
let prisma;
let redis;
let queue;
let usedIps = 0;

const nextIp = () => {
  usedIps += 1;
  return `10.${200 + (parseInt(runId.slice(0, 2), 16) % 50)}.${Math.floor(usedIps / 250)}.${(usedIps % 250) + 1}`;
};
const testEmail = (prefix) => `${prefix}-${randomBytes(4).toString('hex')}-${runId}@example.test`;

// Generador propio: si la implementación se equivoca, no se equivoca igual aquí.
const currentStep = () => Math.floor(Date.now() / 30_000);
function totp(secret, step = currentStep()) {
  const bits = [...secret]
    .map((char) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const number = (mac.readUInt32BE(mac.at(-1) & 0xf) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, '0');
}
/** Un código que no vale ahora mismo. */
function wrongCode(secret) {
  const valid = [-2, -1, 0, 1, 2].map((offset) => totp(secret, currentStep() + offset));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((code) => !valid.includes(code));
}

/** Navegador mínimo: guarda las cookies que recibe. */
function createBrowser(clientIp = nextIp()) {
  const jar = new Map();
  const send = async (method, route, body, origin = baseUrl) => {
    const response = await fetch(`${origin}${route}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        origin: webOrigin,
        'x-forwarded-for': clientIp,
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const separator = pair.indexOf('=');
      const value = pair.slice(separator + 1);
      if (value && !/expires=Thu, 01 Jan 1970/i.test(header)) jar.set(pair.slice(0, separator), value);
      else jar.delete(pair.slice(0, separator));
    }
    return response;
  };
  return {
    jar,
    get: (route, origin) => send('GET', route, undefined, origin),
    post: (route, body = {}) => send('POST', route, body),
    login: (email, value = password) => send('POST', '/auth/login', { email, password: value }),
    code: (code) => send('POST', '/auth/login/mfa', { code }),
  };
}

async function drain() {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
    if (Object.values(counts).every((count) => count === 0)) return;
    await delay(25);
  }
  throw new Error('La cola de correo no terminó.');
}

async function allMails() {
  await drain();
  const names = (await readdir(mailDir)).sort();
  return Promise.all(names.map((name) => readFile(path.join(mailDir, name), 'utf8')));
}
const mailsTo = async (email, text) => (await allMails())
  .filter((mail) => mail.startsWith(`Para: ${email}\n`) && mail.includes(text));

async function register(prefix, role = 'USER') {
  const email = testEmail(prefix);
  const response = await createBrowser().post('/auth/register', { email, displayName: 'Persona', password });
  assert.equal(response.status, 201);
  const { id } = await prisma.user.update({
    where: { email }, data: { emailVerifiedAt: new Date(), role }, select: { id: true },
  });
  return { email, id };
}

/** Como si hubiera pasado el tiempo: el código actual vuelve a estar sin usar. */
const forgetUsedCode = (userId) => prisma.mfaFactor.update({ where: { userId }, data: { lastUsedStep: 0 } });

async function setup(browser) {
  const response = await browser.post('/auth/mfa/setup');
  assert.equal(response.status, 200);
  const body = await response.json();
  seenSecrets.add(body.secret);
  return { ...body, response };
}

/** Cuenta con el segundo paso activo y su navegador dentro. */
async function enrolled(prefix, role) {
  const account = await register(prefix, role);
  const browser = createBrowser();
  assert.equal((await browser.login(account.email)).status, 200);
  const { secret } = await setup(browser);
  const response = await browser.post('/auth/mfa/enable', { password, code: totp(secret) });
  assert.equal(response.status, 200);
  const { backupCodes } = await response.json();
  for (const code of backupCodes) seenSecrets.add(code);
  await forgetUsedCode(account.id);
  return { ...account, browser, secret, backupCodes };
}

async function challenge(account, browser = createBrowser(), value = password) {
  const response = await browser.login(account.email, value);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { mfaRequired: true });
  return browser;
}

const isInside = async (browser) => (await browser.get('/auth/me')).status === 200;
const statuses = (responses) => responses.map(({ status }) => status).sort();

before(async () => {
  const record = (...values) => { logs.push(values.map(String).join(' ')); };
  app = await NestFactory.create(AppModule, {
    logger: { log: record, error: record, warn: record, debug: record, verbose: record, fatal: record },
  });
  webOrigin = app.get(ConfigService).getOrThrow('WEB_ORIGIN');
  configureHttpSecurity(app, 'test', webOrigin, parseTrustedProxy('127.0.0.1'));
  prisma = app.get(PrismaService);
  redis = new Redis(process.env.REDIS_URL);
  queue = new Queue('mail', { connection: redis });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

after(async () => {
  try {
    const users = await prisma.user.findMany({
      where: { email: { endsWith: `-${runId}@example.test` } }, select: { id: true },
    });
    const ids = users.map(({ id }) => id);
    await prisma.securityEvent?.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  } finally {
    await queue?.close();
    redis?.disconnect();
    await app?.close();
    await rm(mailDir, { recursive: true, force: true });
  }
});

test('nothing changes for an account without the second step', async () => {
  const account = await register('optional');
  const browser = createBrowser();
  const response = await browser.login(account.email);
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(await response.json()), ['user']);
  assert.ok(await isInside(browser));
  const status = await browser.get('/auth/mfa');
  assert.deepEqual(await status.json(), { enabled: false, required: false, backupCodesLeft: 0 });
});

test('it only turns on after confirming a code, with the secret encrypted and the codes hashed', async () => {
  const account = await register('enable');
  const browser = createBrowser();
  await browser.login(account.email);
  const { secret, otpauthUrl, response } = await setup(browser);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(secret, /^[A-Z2-7]{32}$/);
  const url = new URL(otpauthUrl);
  assert.equal(`${url.protocol}//${url.host}`, 'otpauth://totp');
  assert.equal(url.searchParams.get('secret'), secret);
  assert.ok(decodeURIComponent(url.pathname).endsWith(`:${account.email}`));

  // Pendiente: la contraseña sigue bastando y nada legible queda guardado.
  assert.ok((await (await createBrowser().login(account.email)).json()).user);
  assert.equal(await prisma.mfaFactor.count({ where: { userId: account.id } }), 0);

  assert.equal((await browser.post('/auth/mfa/enable', { password, code: wrongCode(secret) })).status, 400);
  assert.equal((await browser.post('/auth/mfa/enable', { password: nextPassword, code: totp(secret) })).status, 400);
  assert.equal(await prisma.mfaFactor.count({ where: { userId: account.id } }), 0);

  const enabled = await browser.post('/auth/mfa/enable', { password, code: totp(secret) });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.headers.get('cache-control'), 'no-store');
  const { backupCodes } = await enabled.json();
  for (const code of backupCodes) seenSecrets.add(code);
  assert.equal(new Set(backupCodes).size, 10);
  const factor = await prisma.mfaFactor.findUnique({ where: { userId: account.id }, include: { backupCodes: true } });
  const stored = JSON.stringify(factor);
  assert.equal(factor.backupCodes.length, 10);
  for (const value of [secret, ...backupCodes, ...backupCodes.map((code) => code.replaceAll('-', ''))]) {
    assert.ok(!stored.includes(value));
  }
  assert.equal((await browser.post('/auth/mfa/setup')).status, 409);
});

test('two confirmations at once turn it on once', async () => {
  const account = await register('enable-race');
  const browser = createBrowser();
  await browser.login(account.email);
  const { secret } = await setup(browser);
  const cookies = new Map(browser.jar);
  const tabs = Array.from({ length: 4 }, () => {
    const tab = createBrowser();
    for (const [name, value] of cookies) tab.jar.set(name, value);
    return tab;
  });
  const results = await Promise.all(tabs.map((tab) => tab.post('/auth/mfa/enable', { password, code: totp(secret) })));
  assert.equal(results.filter(({ status }) => status === 200).length, 1);
  assert.equal(await prisma.mfaBackupCode.count({ where: { userId: account.id } }), 10);
});

test('a pending setup belongs to the session that asked for it', async () => {
  const account = await register('foreign-setup');
  const [owner, thief] = [createBrowser(), createBrowser()];
  await owner.login(account.email);
  await thief.login(account.email);
  const mine = await setup(owner);
  const theirs = await setup(thief);
  assert.equal((await owner.post('/auth/mfa/enable', { password, code: totp(theirs.secret) })).status, 400);
  assert.equal((await owner.post('/auth/mfa/enable', { password, code: totp(mine.secret) })).status, 200);
});

test('the right password alone gives no session, only an opaque short-lived state', async () => {
  const account = await enrolled('pending');
  const browser = createBrowser();
  const response = await browser.login(account.email);
  assert.deepEqual(await response.json(), { mfaRequired: true });
  assert.deepEqual([...browser.jar.keys()], ['mfa']);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith('mfa='));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  assert.ok(Number(/Max-Age=(\d+)/i.exec(cookie)[1]) <= 300);

  const [, token] = /^mfa=([A-Za-z0-9_-]{43});/.exec(cookie);
  const key = `mfa:challenge:${sha256(token)}`;
  const ttl = await redis.ttl(key);
  assert.ok(ttl > 0 && ttl <= 300);
  assert.equal((await redis.keys(`*${token}*`)).length, 0);

  // No sirve como sesión, ni como actualización, ni como marca de navegador.
  const forged = createBrowser();
  for (const name of ['session', 'refresh', 'device']) forged.jar.set(name, token);
  assert.equal((await forged.get('/auth/me')).status, 401);
  assert.equal((await forged.get('/auth/mfa')).status, 401);
  assert.equal((await forged.post('/auth/refresh')).status, 401);
  await browser.post('/auth/logout');
  assert.equal((await browser.get('/auth/me')).status, 401);
});

test('completing the second step opens a new session and burns the pending state', async () => {
  const account = await enrolled('complete');
  const browser = createBrowser();
  await challenge(account, browser);
  const token = browser.jar.get('mfa');
  const response = await browser.code(totp(account.secret));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.email, account.email);
  assert.ok(await isInside(browser));
  assert.ok(!browser.jar.has('mfa'));
  assert.notEqual(browser.jar.get('session'), token);

  await forgetUsedCode(account.id);
  const replay = createBrowser();
  replay.jar.set('mfa', token);
  assert.equal((await replay.code(totp(account.secret))).status, 401);
  assert.equal((await createBrowser().code(totp(account.secret))).status, 401);
});

test('one pending state opens a single session even with two valid codes at once', async () => {
  const account = await enrolled('state-race');
  const first = await challenge(account);
  const token = first.jar.get('mfa');
  const results = await Promise.all(account.backupCodes.slice(0, 4).map((code) => {
    const browser = createBrowser();
    browser.jar.set('mfa', token);
    return browser.code(code);
  }));
  assert.equal(results.filter(({ status }) => status === 200).length, 1);
});

test('a code works once, also across simultaneous logins, and never an older one', async () => {
  const account = await enrolled('replay');
  const code = totp(account.secret);
  const browsers = await Promise.all(Array.from({ length: 6 }, () => challenge(account)));
  const results = await Promise.all(browsers.map((browser) => browser.code(code)));
  assert.deepEqual(statuses(results), [200, 400, 400, 400, 400, 400]);
  const later = await challenge(account);
  assert.equal((await later.code(code)).status, 400);
  assert.equal((await later.code(totp(account.secret, currentStep() - 1))).status, 400);
});

test('codes outside the window or from another account are rejected', async () => {
  const account = await enrolled('window');
  const other = await enrolled('window-other');
  const browser = await challenge(account);
  for (const offset of [-3, 3]) {
    assert.equal((await browser.code(totp(account.secret, currentStep() + offset))).status, 400);
  }
  assert.equal((await browser.code(totp(other.secret))).status, 400);
  assert.equal((await browser.code(other.backupCodes[0])).status, 400);
  assert.equal((await browser.code(totp(account.secret))).status, 200);
  assert.equal(await prisma.mfaBackupCode.count({ where: { userId: other.id } }), 10);
});

test('a pending state dies after five wrong codes', async () => {
  const account = await enrolled('five');
  const browser = await challenge(account);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await browser.code(wrongCode(account.secret))).status, 400);
  }
  assert.equal((await browser.code(totp(account.secret))).status, 401);
});

test('someone who knows the password runs out of codes; the owner still enters from a known browser', async () => {
  const account = await enrolled('attack');
  const results = [];
  for (let round = 0; round < 4; round += 1) {
    const attacker = await challenge(account);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      results.push((await attacker.code(wrongCode(account.secret))).status);
    }
  }
  assert.deepEqual(results, [...Array(10).fill(400), ...Array(6).fill(429)]);
  // Ni con el código bueno: el límite se mira antes de comparar.
  const lucky = await challenge(account);
  assert.equal((await lucky.code(totp(account.secret))).status, 429);
  assert.equal((await mailsTo(account.email, 'códigos incorrectos')).length, 1, 'un solo aviso por ventana');

  const owner = account.browser;
  await owner.post('/auth/logout');
  await challenge(account, owner);
  assert.equal((await owner.code(totp(account.secret))).status, 200);
});

test('a known browser does not skip the second step and its limit survives entering another account', async () => {
  const account = await enrolled('known');
  const mine = await register('known-mine');
  const { browser } = account;
  await browser.post('/auth/logout');
  assert.ok(browser.jar.has('device'));
  const results = [];
  for (let round = 0; round < 4; round += 1) {
    const response = await browser.login(account.email);
    if (response.status !== 200) {
      results.push(response.status);
      break;
    }
    assert.deepEqual(await response.json(), { mfaRequired: true });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      results.push((await browser.code(wrongCode(account.secret))).status);
    }
    // Rotar la marca entrando en otra cuenta no puede poner a cero los intentos de esta.
    assert.equal((await browser.login(mine.email)).status, 200);
  }
  assert.ok(results.filter((status) => status === 400).length <= 8, results.join(','));
  assert.equal(results.at(-1), 429);
});

test('right codes do not use up the shared limit', async () => {
  const account = await enrolled('refund');
  for (let round = 0; round < 12; round += 1) {
    await forgetUsedCode(account.id);
    const browser = await challenge(account);
    assert.equal((await browser.code(totp(account.secret))).status, 200);
  }
});

test('a backup code works once, also at the same time, and says so by mail', async () => {
  const account = await enrolled('backup');
  const [code] = account.backupCodes;
  const browsers = await Promise.all(Array.from({ length: 5 }, () => challenge(account)));
  const results = await Promise.all(browsers.map((browser) => browser.code(code.toLowerCase())));
  assert.deepEqual(statuses(results), [200, 400, 400, 400, 400]);
  assert.equal((await (await challenge(account)).code(code)).status, 400);
  assert.equal(await prisma.mfaBackupCode.count({ where: { userId: account.id } }), 9);
  const mails = await mailsTo(account.email, 'código de respaldo');
  assert.equal(mails.length, 1);
  assert.ok(!mails[0].includes(code));
});

function manage(browser, route, body) {
  return browser.post(`/auth/mfa/${route}`, body);
}

test('regenerating and disabling need password and code, warn by mail and close the other sessions', async () => {
  const account = await enrolled('manage');
  const { browser } = account;
  for (const [route, notice] of [['backup-codes', 'códigos de respaldo nuevos'], ['disable', 'se desactivó']]) {
    const other = await challenge(account);
    assert.equal((await other.code(totp(account.secret))).status, 200);
    await forgetUsedCode(account.id);
    assert.equal((await manage(browser, route, { password, code: wrongCode(account.secret) })).status, 400);
    assert.equal((await manage(browser, route, { password: nextPassword, code: totp(account.secret) })).status, 400);
    assert.equal((await manage(browser, route, { password })).status, 400);
    assert.ok(await isInside(other));

    const before = browser.jar.get('session');
    const response = await manage(browser, route, { password, code: totp(account.secret) });
    assert.equal(response.status, 200);
    const body = await response.json();
    if (route === 'backup-codes') {
      for (const code of body.backupCodes) seenSecrets.add(code);
      assert.equal((await (await challenge(account)).code(account.backupCodes[0])).status, 400);
      const fresh = await challenge(account);
      assert.equal((await fresh.code(body.backupCodes[0])).status, 200);
      await forgetUsedCode(account.id);
    }
    assert.notEqual(browser.jar.get('session'), before, 'el identificador cambia');
    assert.ok(await isInside(browser));
    assert.ok(!await isInside(other));
    assert.equal((await mailsTo(account.email, notice)).length, 1);
  }
  assert.ok((await (await createBrowser().login(account.email)).json()).user);
  assert.equal(await prisma.mfaBackupCode.count({ where: { userId: account.id } }), 0);
  assert.equal((await mailsTo(account.email, 'se activó')).length, 1);
  assert.deepEqual(
    (await prisma.securityEvent.findMany({ where: { userId: account.id }, orderBy: { createdAt: 'asc' } }))
      .map(({ action }) => action),
    ['MFA_ENABLED', 'MFA_CODES_REGENERATED', 'MFA_BACKUP_CODE_USED', 'MFA_DISABLED'],
  );
});

test('turning it on closes the sessions opened with the password alone', async () => {
  const account = await register('close');
  const [browser, other] = [createBrowser(), createBrowser()];
  await browser.login(account.email);
  await other.login(account.email);
  const { secret } = await setup(browser);
  assert.equal((await browser.post('/auth/mfa/enable', { password, code: totp(secret) })).status, 200);
  assert.ok(await isInside(browser));
  assert.ok(!await isInside(other));
  assert.equal((await other.post('/auth/refresh')).status, 401);
});

test('guessing from a stolen session stops, without blocking the owner in another one', async () => {
  const account = await enrolled('stolen');
  const owner = await challenge(account);
  assert.equal((await owner.code(totp(account.secret))).status, 200);
  await forgetUsedCode(account.id);
  const results = [];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    results.push((await manage(account.browser, 'disable', { password: nextPassword, code: '000000' })).status);
  }
  assert.deepEqual(results, [...Array(10).fill(400), 429, 429]);
  assert.equal((await manage(owner, 'disable', { password, code: totp(account.secret) })).status, 200);
});

test('a session that skipped the second step is worthless once the account has it', async () => {
  const account = await enrolled('bypass');
  const [access, refresh] = [randomBytes(32), randomBytes(32)].map((value) => value.toString('base64url'));
  await app.get(RedisService).issueSession(
    sha256(access), sha256(refresh), account.id, randomBytes(8).toString('hex'), 900, 3600, 'generation',
  );
  const browser = createBrowser();
  browser.jar.set('session', access);
  browser.jar.set('refresh', refresh);
  assert.equal((await browser.get('/auth/me')).status, 401);
});

test('recovering the password by mail keeps the second step and kills pending states', async () => {
  const account = await enrolled('recovery');
  const pending = await challenge(account);
  const browser = createBrowser();
  assert.equal((await browser.post('/auth/password-reset/request', { email: account.email })).status, 202);
  const [mail] = await mailsTo(account.email, 'restablecer-contrasena');
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(mail)[1];
  const response = await browser.post('/auth/password-reset/confirm', { token, password: nextPassword });
  assert.equal(response.status, 200);
  assert.ok(browser.jar.has('device'));
  assert.ok(!browser.jar.has('session'));
  assert.equal(await prisma.mfaFactor.count({ where: { userId: account.id } }), 1);

  assert.equal((await pending.code(totp(account.secret))).status, 401, 'nació con la contraseña anterior');
  await forgetUsedCode(account.id);
  await challenge(account, browser, nextPassword);
  assert.ok(!await isInside(browser));
  assert.equal((await browser.code(totp(account.secret))).status, 200);
});

test('a password change in progress stops whoever is enabling with the old one', async () => {
  const account = await register('overtaken');
  const thief = createBrowser();
  assert.equal((await thief.login(account.email)).status, 200);
  const { secret } = await setup(thief);
  const { hashPassword } = await import('../dist/auth/secrets.js');
  const passwordHash = await hashPassword(nextPassword);

  let enabling;
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: account.id }, data: { passwordHash }, select: { id: true } });
    enabling = thief.post('/auth/mfa/enable', { password, code: totp(secret) });
    // Da tiempo a que compruebe la contraseña anterior, todavía visible fuera de esta transacción.
    await Promise.race([enabling, delay(1_500)]);
  }, { timeout: 10_000 });
  assert.equal((await enabling).status, 401);
  assert.equal(await prisma.mfaFactor.count({ where: { userId: account.id } }), 0);
});

async function recover(account, value, browser = createBrowser()) {
  assert.equal((await browser.post('/auth/password-reset/request', { email: account.email })).status, 202);
  await drain();
  const tokens = (await mailsTo(account.email, 'restablecer-contrasena'))
    .map((mail) => /#token=([A-Za-z0-9_-]{43})/.exec(mail)[1]);
  // Cada cambio anula los enlaces anteriores: solo el último sirve.
  const results = [];
  for (const token of tokens) {
    results.push((await browser.post('/auth/password-reset/confirm', { token, password: value })).status);
  }
  assert.equal(results.filter((status) => status === 200).length, 1);
  return browser;
}

test('whoever controls the mailbox cannot renew the code attempts by recovering again', async () => {
  const account = await enrolled('mailbox');
  const results = [];
  for (let round = 0; round < 3; round += 1) {
    const value = `${nextPassword} ${round}`;
    const thief = await challenge(account, await recover(account, value), value);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      results.push((await thief.code(wrongCode(account.secret))).status);
    }
  }
  assert.deepEqual(results, [...Array(10).fill(400), ...Array(5).fill(429)]);
});

test('an owner blocked by someone with the password gets in after recovering by mail', async () => {
  const account = await enrolled('blocked');
  for (let round = 0; round < 3; round += 1) {
    const attacker = await challenge(account);
    for (let attempt = 0; attempt < 4; attempt += 1) await attacker.code(wrongCode(account.secret));
  }
  assert.equal((await (await challenge(account)).code(totp(account.secret))).status, 429);
  const owner = await challenge(account, await recover(account, nextPassword), nextPassword);
  assert.equal((await owner.code(totp(account.secret))).status, 200);
});

test('a disabled account does not get in with a pending state', async () => {
  const account = await enrolled('disabled');
  const browser = await challenge(account);
  await prisma.user.update({ where: { id: account.id }, data: { isActive: false, status: 'DISABLED' } });
  assert.equal((await browser.code(totp(account.secret))).status, 401);
});

async function withAdminRoutes(run) {
  class ProbeController {
    onlyAdmin() { return { admin: true }; }
    shared() { return { shared: true }; }
  }
  Controller('probe')(ProbeController);
  for (const [method, roles] of [['onlyAdmin', ['ADMIN']], ['shared', ['USER', 'ADMIN']]]) {
    const descriptor = Object.getOwnPropertyDescriptor(ProbeController.prototype, method);
    Get(method)(ProbeController.prototype, method, descriptor);
    Roles(...roles)(ProbeController.prototype, method, descriptor);
  }
  class ProbeModule {}
  Module({ imports: [AppModule], controllers: [ProbeController] })(ProbeModule);
  const probe = await NestFactory.create(ProbeModule, { logger: false });
  configureHttpSecurity(probe, 'test', webOrigin, parseTrustedProxy('127.0.0.1'));
  await probe.listen(0, '127.0.0.1');
  try {
    await run(await probe.getUrl());
  } finally {
    await probe.close();
  }
}

test('an administrator without the second step reaches nothing but turning it on', async () => {
  const account = await register('admin', 'ADMIN');
  const user = await register('admin-user');
  await withAdminRoutes(async (probeUrl) => {
    const ordinary = createBrowser();
    await ordinary.login(user.email);
    assert.equal((await ordinary.get('/probe/shared', probeUrl)).status, 200);
    assert.equal((await ordinary.get('/probe/onlyAdmin', probeUrl)).status, 403);

    const browser = createBrowser();
    const login = await browser.login(account.email);
    assert.equal((await login.json()).mfaSetupRequired, true);
    for (const route of ['/probe/onlyAdmin', '/probe/shared']) {
      const denied = await browser.get(route, probeUrl);
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).code, 'MFA_SETUP_REQUIRED');
    }
    const me = await browser.get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal((await me.json()).mfaSetupRequired, true);
    assert.deepEqual(await (await browser.get('/auth/mfa')).json(), {
      enabled: false, required: true, backupCodesLeft: 0,
    });

    const { secret } = await setup(browser);
    assert.equal((await browser.post('/auth/mfa/enable', { password, code: totp(secret) })).status, 200);
    assert.equal((await browser.get('/probe/onlyAdmin', probeUrl)).status, 200);
    // Renovar la sesión conserva lo que ya se comprobó.
    assert.equal((await browser.post('/auth/refresh')).status, 204);
    assert.equal((await browser.get('/probe/onlyAdmin', probeUrl)).status, 200);
    await forgetUsedCode(account.id);
    assert.equal((await manage(browser, 'disable', { password, code: totp(secret) })).status, 403);

    // Un usuario que ya estaba dentro sin segundo paso y pasa a administrador tampoco se lo salta.
    await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
    assert.equal((await ordinary.get('/probe/onlyAdmin', probeUrl)).status, 403);
  });
});

test('the server command removes the second step, closes everything and leaves a record', async () => {
  const { MfaService } = await import('../dist/auth/mfa.service.js');
  const account = await enrolled('reset', 'ADMIN');
  const service = app.get(MfaService);
  await assert.rejects(service.resetByOperator(testEmail('nobody'), 'operator', 'Perdió el teléfono'), /No hay/);
  await service.resetByOperator(account.email, 'operator', 'Perdió el teléfono');
  assert.ok(!await isInside(account.browser));
  assert.equal(await prisma.mfaFactor.count({ where: { userId: account.id } }), 0);
  const event = await prisma.securityEvent.findFirst({ where: { userId: account.id, action: 'MFA_RESET' } });
  assert.equal(event.actor, 'operator');
  assert.equal(event.reason, 'Perdió el teléfono');
  assert.equal((await mailsTo(account.email, 'restableció')).length, 1);
  const login = await createBrowser().login(account.email);
  assert.equal((await login.json()).mfaSetupRequired, true);
  await assert.rejects(service.resetByOperator(account.email, 'operator', 'Otra vez'), /no tiene/);
});

test('the API does not start without its own encryption key', () => {
  const key = randomBytes(32).toString('hex');
  const base = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'production',
    PORT: '1',
    WEB_ORIGIN: 'https://app.example.test',
    SMTP_HOST: 'smtp.example.com',
    MAIL_FROM: 'app@example.com',
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
  };
  const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
  for (const env of [
    { MFA_ENCRYPTION_KEYS: '' },
    { MFA_ENCRYPTION_KEYS: `1:${key.slice(4)}` },
    { MFA_ENCRYPTION_KEYS: `1:${key}`, SMTP_PASSWORD: key },
  ]) {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...base, ...env }, encoding: 'utf8', timeout: 20_000,
    });
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0);
    assert.match(output, /MFA_ENCRYPTION_KEYS/);
    assert.ok(!output.includes(key.slice(4)), 'el error no repite la clave');
  }
});

test('neither secrets nor codes reach logs, mail or Redis keys', async () => {
  assert.ok(seenSecrets.size > 100);
  const haystack = [
    ...logs,
    ...await allMails(),
    ...await redis.keys('*'),
    ...(await Promise.all((await redis.keys('mfa:*')).map((key) => redis.dump(key)))).map(String),
  ].join('\n');
  assert.ok(!haystack.includes('otpauth:'));
  for (const secret of seenSecrets) assert.ok(!haystack.includes(secret));
});
