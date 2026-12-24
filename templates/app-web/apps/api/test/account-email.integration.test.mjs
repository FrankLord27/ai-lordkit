import './mfa-key.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
assert.equal(process.env.NODE_ENV, 'test', 'La suite requiere NODE_ENV=test.');
assert.match(new URL(process.env.DATABASE_URL).pathname, /(?:^\/|[_-])test(?:$|[_-])/i);

const mailDir = await mkdtemp(path.join(os.tmpdir(), 'app-mail-test-'));
process.env.MAIL_DIR = mailDir;
process.env.MAIL_MODE = 'local';

const { AppModule } = await import('../dist/app.module.js');
const { AccountEmailService } = await import('../dist/auth/account-email.service.js');
const { configureHttpSecurity, parseTrustedProxy } = await import('../dist/http-security.js');
const { createMailTransport } = await import('../dist/mail/mail.transport.js');
const { PrismaService } = await import('../dist/prisma.service.js');

const runId = randomBytes(6).toString('hex');
const password = ['integration', 'user', 'example', 'only'].join('-');
const nextPassword = ['integration', 'changed', 'example', 'only'].join('-');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

let app;
let baseUrl;
let webOrigin;
let prisma;
let redis;
let queue;
let ip;
let usedIps = 0;

const nextIp = () => {
  usedIps += 1;
  return `10.${parseInt(runId.slice(0, 2), 16)}.${Math.floor(usedIps / 250)}.${(usedIps % 250) + 1}`;
};
const testEmail = (prefix) => `${prefix}-${randomBytes(4).toString('hex')}-${runId}@example.test`;

function post(route, body, { cookie, clientIp = ip, headers = {} } = {}) {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: webOrigin,
      'x-forwarded-for': clientIp,
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function cookieOf(response, name) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
  assert.ok(cookie, `Falta la cookie ${name}.`);
  return cookie.split(';', 1)[0];
}

async function drain() {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
    if (Object.values(counts).every((count) => count === 0)) return;
    await delay(25);
  }
  throw new Error('La cola de correo no terminó.');
}

async function mailsTo(email) {
  await drain();
  const names = (await readdir(mailDir)).sort();
  const mails = await Promise.all(names.map((name) => readFile(path.join(mailDir, name), 'utf8')));
  return mails.filter((mail) => mail.startsWith(`Para: ${email}\n`));
}

async function linkFor(email, route) {
  const links = (await mailsTo(email))
    .map((mail) => mail.match(new RegExp(`\\S+/${route}\\S*`))?.[0])
    .filter(Boolean);
  assert.ok(links.length > 0, `No llegó ningún enlace de ${route}.`);
  return new URL(links.at(-1));
}

const tokenFor = async (email, route) => (
  new URLSearchParams((await linkFor(email, route)).hash.slice(1)).get('token')
);
const resetToken = (email) => tokenFor(email, 'restablecer-contrasena');
const verifyToken = (email) => tokenFor(email, 'verificar-correo');

/** El presupuesto de correo de la cuenta vuelve a estar entero, como si hubiera pasado el tiempo. */
const refillBudget = (purpose, email) => redis.del(`mail:budget:${purpose}:${sha256(email)}`);

async function register(prefix, { verified = true } = {}) {
  const email = testEmail(prefix);
  const response = await post('/auth/register', { email, displayName: 'Persona', password }, { clientIp: nextIp() });
  assert.equal(response.status, 201);
  if (verified) await prisma.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  await drain();
  await refillBudget('verify', email);
  return email;
}

async function requestReset(email, options) {
  const response = await post('/auth/password-reset/request', { email }, { clientIp: nextIp(), ...options });
  assert.equal(response.status, 202);
  return response;
}

const confirmReset = (token, value = nextPassword, options) => (
  post('/auth/password-reset/confirm', { token, password: value }, { clientIp: nextIp(), ...options })
);
const confirmEmail = (token, value = password) => (
  post('/auth/email-verification/confirm', { token, password: value }, { clientIp: nextIp() })
);
const login = (email, value = password, options) => (
  post('/auth/login', { email, password: value }, { clientIp: nextIp(), ...options })
);

/** Servidor SMTP mínimo que anota lo que recibe; con `reject`, rechaza a todo destinatario repitiendo su dirección. */
async function startSmtp({ reject = false } = {}) {
  const received = [];
  const server = createServer((socket) => {
    let data = false;
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n')) {
        if (line) received.push(line);
        if (data) {
          if (line === '.') {
            data = false;
            socket.write('250 ok\r\n');
          }
        } else if (reject && line.startsWith('RCPT')) {
          socket.write(`550 5.1.1 ${line.slice('RCPT TO:'.length)} rechazado\r\n`);
        } else if (line.startsWith('DATA')) {
          data = true;
          socket.write('354 go\r\n');
        } else if (line.startsWith('QUIT')) {
          socket.end('221 bye\r\n');
        } else if (line) {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, received };
}

const smtpTransport = (server) => createMailTransport(new ConfigService({
  NODE_ENV: 'test',
  MAIL_MODE: 'smtp',
  MAIL_FROM: 'app@example.com',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: server.address().port,
}));

/** Cambia cómo envía la API en marcha mientras dura `work`. */
async function withTransport(transport, work) {
  const service = app.get(AccountEmailService);
  const original = service.transport;
  service.transport = transport;
  try {
    return await work();
  } finally {
    service.transport = original;
  }
}

/** El trabajo que espera su reintento después del fallo número `attempt`. */
async function failedJob(attempt) {
  for (let turn = 0; turn < 400; turn += 1) {
    const [job] = await queue.getDelayed();
    if (job?.attemptsMade === attempt) return job;
    await delay(25);
  }
  throw new Error('El correo no quedó pendiente de reintento.');
}

/** El correo llega, pero se pierde la respuesta del servidor: el envío cuenta como fallido. */
async function tokenWithLostReply(request) {
  const arrived = [];
  await withTransport({
    async send({ text }) {
      arrived.push(text);
      throw new Error('sin respuesta');
    },
  }, async () => {
    await request();
    await (await failedJob(1)).remove();
  });
  return arrived[0].match(/#token=(\S+)/)[1];
}

/** Retiene la cuenta hasta que todas las peticiones esperan por ella: así compiten siempre, no por azar. */
async function compete(email, ...requests) {
  const pending = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "email" = ${email} FOR UPDATE`;
    const started = requests.map((request) => request());
    for (let turn = 0; turn < 160; turn += 1) {
      const [{ waiting }] = await prisma.$queryRaw`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (waiting === requests.length) return started;
      await delay(25);
    }
    throw new Error('Las peticiones no llegaron a competir.');
  });
  return Promise.all(pending);
}

/** Ataque repartido: llena el límite compartido por cuenta. */
async function attack(email) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await login(email, 'wrong-password-value');
  }
}

before(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  const config = app.get(ConfigService);
  webOrigin = config.getOrThrow('WEB_ORIGIN');
  configureHttpSecurity(app, 'test', webOrigin, parseTrustedProxy('127.0.0.1'));
  prisma = app.get(PrismaService);
  redis = new Redis(process.env.REDIS_URL);
  queue = new Queue('mail', { connection: redis });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

beforeEach(() => {
  ip = nextIp();
});

after(async () => {
  try {
    await prisma?.user.deleteMany({ where: { email: { endsWith: `-${runId}@example.test` } } });
  } finally {
    await queue?.close();
    redis?.disconnect();
    await app?.close();
    await rm(mailDir, { recursive: true, force: true });
  }
});

test('asking for recovery answers the same and does no account work during the request', async () => {
  const email = await register('same-answer');
  const unknown = testEmail('nobody');
  await queue.pause();
  try {
    const answers = [];
    for (const target of [email, unknown]) {
      const response = await requestReset(target);
      answers.push([response.status, await response.text()]);
    }
    assert.deepEqual(answers[0], answers[1]);
    const resetTokens = await prisma.emailToken.count({ where: { user: { email }, purpose: 'RESET_PASSWORD' } });
    assert.equal(resetTokens, 0, 'el token lo crea la cola');
    const jobs = await queue.getJobs(['waiting', 'paused', 'prioritized']);
    for (const target of [email, unknown]) {
      const job = jobs.find((item) => item.data.email === target);
      assert.ok(job, 'exista o no la cuenta se encola lo mismo');
      assert.deepEqual(Object.keys(job.data).sort(), ['email', 'kind']);
    }
  } finally {
    await queue.resume();
  }
  assert.equal((await mailsTo(email)).filter((mail) => mail.includes('restablecer-contrasena')).length, 1);
  assert.equal((await mailsTo(unknown)).length, 0);
});

test('the link uses the configured origin, keeps the token in the fragment and only its hash is stored', async () => {
  const email = await register('link');
  await requestReset(email, { headers: { 'x-forwarded-host': 'attacker.example' } });
  const link = await linkFor(email, 'restablecer-contrasena');
  assert.equal(link.origin, webOrigin);
  assert.equal(link.search, '');
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const stored = await prisma.emailToken.findMany({ where: { user: { email }, purpose: 'RESET_PASSWORD' } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].tokenHash, sha256(token));
  assert.ok(stored[0].expiresAt.getTime() - Date.now() <= 60 * 60 * 1000);
});

test('a reset token works once, even when used simultaneously', async () => {
  const email = await register('once');
  await requestReset(email);
  const token = await resetToken(email);
  const results = await Promise.all(Array.from({ length: 8 }, () => confirmReset(token)));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, ...Array(7).fill(400)]);
  assert.equal((await confirmReset(token, password)).status, 400);
  assert.equal((await login(email, nextPassword)).status, 200);
});

test('expired, replaced, foreign and wrong-purpose tokens are rejected', async () => {
  const email = await register('expired');
  const other = await register('other');
  await requestReset(email);
  const first = await resetToken(email);
  await refillBudget('reset', email);
  await requestReset(email);
  const second = await resetToken(email);
  assert.notEqual(first, second);
  assert.equal((await confirmReset(first)).status, 400, 'pedir otro anula el anterior');
  assert.equal((await confirmEmail(second, nextPassword)).status, 400, 'no sirve para otra cosa');

  await prisma.emailToken.updateMany({
    where: { user: { email } },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await confirmReset(second)).status, 400, 'caducado');

  await refillBudget('reset', email);
  await requestReset(email);
  assert.equal((await confirmReset(await resetToken(email))).status, 200);
  assert.equal((await login(other)).status, 200, 'la otra cuenta no cambia');
  assert.equal((await login(email, password)).status, 401);
  assert.equal((await confirmReset(randomBytes(32).toString('base64url'))).status, 400);
  assert.equal((await confirmReset('corto')).status, 400);
});

test('a third party cannot flood the mailbox and the owner always keeps a live link', async () => {
  const email = await register('flood');
  for (let attempt = 0; attempt < 20; attempt += 1) await requestReset(email);
  const resets = async () => (await mailsTo(email)).filter((mail) => mail.includes('restablecer-contrasena'));
  assert.equal((await resets()).length, 1, 'uno por minuto como máximo');

  const key = `mail:budget:reset:${sha256(email)}`;
  for (let round = 0; round < 6; round += 1) {
    await redis.hincrby(key, 'last', -61);
    await requestReset(email);
    await drain();
  }
  assert.equal((await resets()).length, 3, 'agotada la ráfaga, no salen más');
  assert.ok(await redis.ttl(key) <= 2 * 60 * 60);
  assert.equal((await confirmReset(await resetToken(email))).status, 200, 'el último enlace sigue valiendo');
});

test('while SMTP fails the previous link keeps working and Redis keeps no address in the reason', async () => {
  const email = await register('smtp-down');
  await requestReset(email);
  const previous = await resetToken(email);
  await refillBudget('reset', email);

  const { server, received } = await startSmtp({ reject: true });
  try {
    await withTransport(smtpTransport(server), async () => {
      await requestReset(email);
      for (const attempt of [1, 2]) {
        const job = await failedJob(attempt);
        const stored = await redis.hgetall(queue.toKey(job.id));
        delete stored.data;
        assert.equal(stored.failedReason, 'EENVELOPE');
        assert.ok(!JSON.stringify(stored).includes(email));
        await job.promote();
      }
      await drain();
    });
  } finally {
    server.close();
  }
  assert.equal(received.filter((line) => line.startsWith('RCPT')).length, 3, 'agotó los tres intentos');
  assert.equal((await confirmReset(previous)).status, 200);
});

test('of several live links only one works, even when used simultaneously', async () => {
  const email = await register('two-links');
  await requestReset(email);
  const first = await resetToken(email);
  await refillBudget('reset', email);
  const second = await tokenWithLostReply(() => requestReset(email));
  const live = () => prisma.emailToken.count({ where: { user: { email }, purpose: 'RESET_PASSWORD' } });
  assert.equal(await live(), 2);

  const otherPassword = `${nextPassword}-2`;
  const results = await compete(email, () => confirmReset(first), () => confirmReset(second, otherPassword));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 400]);
  const [kept, refused] = results[0].status === 200 ? [nextPassword, otherPassword] : [otherPassword, nextPassword];
  assert.equal((await login(email, kept)).status, 200);
  assert.equal((await login(email, refused)).status, 401);
  assert.equal(await live(), 0);

  const pending = await register('two-confirmations', { verified: false });
  const older = await verifyToken(pending);
  const newer = await tokenWithLostReply(() => (
    post('/auth/email-verification/request', { email: pending }, { clientIp: nextIp() })
  ));
  const confirmations = await compete(pending, () => confirmEmail(older), () => confirmEmail(newer));
  assert.deepEqual(confirmations.map(({ status }) => status).sort(), [200, 400]);
});

test('requests and confirmations are limited by IP, existing account or not', async () => {
  const email = await register('ip-limit');
  for (const target of [email, testEmail('nobody')]) {
    const clientIp = nextIp();
    const statuses = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push((await post('/auth/password-reset/request', { email: target }, { clientIp })).status);
    }
    assert.deepEqual(statuses, [...Array(10).fill(202), 429]);
  }
  const clientIp = nextIp();
  const statuses = [];
  for (let attempt = 0; attempt < 21; attempt += 1) {
    statuses.push((await confirmReset(randomBytes(32).toString('base64url'), nextPassword, { clientIp })).status);
  }
  assert.deepEqual(statuses, [...Array(20).fill(400), 429]);
});

test('changing the password closes every session, forgets known browsers and warns by mail', async () => {
  const email = await register('sessions');
  const first = await login(email);
  const second = await login(email);
  const device = cookieOf(first, 'device');
  await requestReset(email);
  assert.equal((await confirmReset(await resetToken(email))).status, 200);

  for (const session of [first, second]) {
    const me = await fetch(`${baseUrl}/auth/me`, { headers: { cookie: cookieOf(session, 'session') } });
    assert.equal(me.status, 401);
    const refresh = await post('/auth/refresh', {}, { cookie: cookieOf(session, 'refresh'), clientIp: nextIp() });
    assert.equal(refresh.status, 401);
  }
  assert.equal((await mailsTo(email)).filter((mail) => mail.includes('Asunto: Tu contraseña cambió')).length, 1);
  await attack(email);
  assert.equal((await login(email, nextPassword, { cookie: device })).status, 429, 'la marca antigua no vale');
});

test('the owner locked out by an ongoing attack gets back in after recovering; the attacker stays limited', async () => {
  const email = await register('locked');
  await attack(email);
  assert.equal((await login(email)).status, 429);

  await requestReset(email);
  const recovered = await confirmReset(await resetToken(email));
  assert.equal(recovered.status, 200);
  const device = cookieOf(recovered, 'device');
  assert.equal((await login(email, nextPassword, { cookie: device })).status, 200);
  assert.equal((await login(email, nextPassword)).status, 429, 'sin la marca sigue el límite');
  assert.equal((await login(email, 'wrong-password-value')).status, 429);
});

test('an unconfirmed account cannot log in until it proves the mailbox and the password', async () => {
  const email = await register('unconfirmed', { verified: false });
  assert.equal((await login(email)).status, 403);
  assert.equal((await login(email, 'wrong-password-value')).status, 401, 'sin la clave no se revela');

  const link = await linkFor(email, 'verificar-correo');
  assert.equal(link.origin, webOrigin);
  assert.equal(link.search, '');
  const token = await verifyToken(email);
  assert.equal((await confirmEmail(token, 'wrong-password-value')).status, 400);
  assert.equal((await confirmReset(token)).status, 400, 'no sirve para cambiar la clave');
  const results = await Promise.all(Array.from({ length: 5 }, () => confirmEmail(token)));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, ...Array(4).fill(400)]);
  assert.equal((await login(email)).status, 200);
});

test('asking again for confirmation answers the same and replaces the previous link', async () => {
  const email = await register('resend', { verified: false });
  const confirmed = await register('confirmed');
  const first = await verifyToken(email);
  const resend = async (target) => {
    const response = await post('/auth/email-verification/request', { email: target }, { clientIp: nextIp() });
    return [response.status, await response.text()];
  };
  const answer = await resend(email);
  assert.equal(answer[0], 202);
  assert.deepEqual(await resend(testEmail('nobody')), answer);
  const before = (await mailsTo(confirmed)).length;
  assert.deepEqual(await resend(confirmed), answer);
  assert.equal((await mailsTo(confirmed)).length, before, 'ya confirmada: no se envía');

  const second = await verifyToken(email);
  assert.notEqual(second, first);
  assert.equal((await confirmEmail(first)).status, 400);
  await prisma.emailToken.updateMany({ where: { user: { email } }, data: { expiresAt: new Date(0) } });
  assert.equal((await confirmEmail(second)).status, 400);
});

test('recovering an unconfirmed account also confirms it', async () => {
  const email = await register('squatted', { verified: false });
  await requestReset(email);
  assert.equal((await confirmReset(await resetToken(email))).status, 200);
  assert.equal((await login(email, nextPassword)).status, 200);
});

test('a disabled account receives nothing', async () => {
  const email = await register('disabled');
  await prisma.user.update({ where: { email }, data: { isActive: false, status: 'DISABLED' } });
  const before = (await mailsTo(email)).length;
  await requestReset(email);
  assert.equal((await mailsTo(email)).length, before);
});

test('production refuses to start without mail configuration and says what is missing', () => {
  const base = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'production',
    PORT: '1',
    WEB_ORIGIN: 'https://app.example.test',
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    MFA_ENCRYPTION_KEYS: process.env.MFA_ENCRYPTION_KEYS,
  };
  const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
  for (const [env, missing] of [
    [{}, /SMTP_HOST/],
    [{ SMTP_HOST: 'smtp.example.com' }, /MAIL_FROM/],
    [{ MAIL_MODE: 'local' }, /MAIL_MODE/],
  ]) {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...base, ...env }, encoding: 'utf8', timeout: 20_000,
    });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, missing);
  }
});

test('the SMTP transport delivers to a server and gives up on a silent one', async () => {
  const message = { to: 'persona@example.com', subject: 'Prueba', text: 'Hola', html: '<p>Hola</p>' };
  const { server, received } = await startSmtp();
  const silent = createServer(() => {});
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
  try {
    await smtpTransport(server).send(message);
    assert.ok(received.some((line) => line.startsWith('Content-Type: multipart/alternative')));
    assert.ok(received.includes('Hola'));
    assert.ok(received.includes('<p>Hola</p>'));
    await assert.rejects(smtpTransport(silent).send(message), { code: 'ETIMEDOUT' });
  } finally {
    server.close();
    silent.close();
  }
});
