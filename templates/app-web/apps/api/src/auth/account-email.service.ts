import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { ResetPasswordInput, VerifyEmailInput } from '@app/contracts';
import type { Prisma } from '../generated/prisma/client.js';
import { createMailTransport, type MailTransport } from '../mail/mail.transport.js';
import { accountNotices, resetPasswordMail, verifyEmailMail, type AccountNotice } from '../mail/mail.templates.js';
import { PrismaService } from '../prisma.service.js';
import { RedisService } from '../redis.service.js';
import { rateLimitIp } from './rate-limit-ip.js';
import { hashPassword, hashValue, verifyPassword } from './secrets.js';
import { sessionLimits } from './session-limits.js';

type LinkKind = 'reset' | 'verify';
type MailJob = { kind: LinkKind; email: string } | { kind: AccountNotice; userId: string };

const queueName = 'mail';
const tokenTtlMs = 60 * 60 * 1000;
const ipWindowSeconds = 15 * 60;
const invalidLink = 'El enlace no es válido o ya venció. Pide uno nuevo.';
const links = {
  reset: { purpose: 'RESET_PASSWORD', path: '/restablecer-contrasena', mail: resetPasswordMail },
  verify: { purpose: 'VERIFY_EMAIL', path: '/verificar-correo', mail: verifyEmailMail },
} as const;

/**
 * BullMQ guarda en Redis el mensaje y la traza de cada fallo, y los del servidor de correo
 * suelen repetir la dirección: queda solo el código.
 */
function withoutPersonalData(error: unknown): Error {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return new Error(typeof code === 'string' ? code : 'sin código');
}

/**
 * Enlaces de un solo uso por correo. La petición HTTP nunca mira si la cuenta existe:
 * solo encola, y el secreto se crea al enviar, así que no pasa por la cola ni por los logs.
 */
@Injectable()
export class AccountEmailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccountEmailService.name);
  private readonly transport: MailTransport;
  private readonly webOrigin: string;
  private readonly redisUrl: string;
  private queue?: Queue<MailJob>;
  private worker?: Worker<MailJob>;
  private connections: Redis[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.transport = createMailTransport(config);
    this.webOrigin = config.getOrThrow<string>('WEB_ORIGIN');
    this.redisUrl = config.getOrThrow<string>('REDIS_URL');
  }

  onModuleInit(): void {
    const producer = new Redis(this.redisUrl, { connectTimeout: 5_000, maxRetriesPerRequest: 1 });
    // El consumidor de BullMQ exige reintentos sin límite en sus órdenes bloqueantes.
    const consumer = new Redis(this.redisUrl, { connectTimeout: 5_000, maxRetriesPerRequest: null });
    this.connections = [producer, consumer];
    this.queue = new Queue<MailJob>(queueName, {
      connection: producer,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    this.worker = new Worker<MailJob>(
      queueName,
      (job) => this.deliver(job.data).catch((error: unknown) => { throw withoutPersonalData(error); }),
      { connection: consumer, concurrency: 5 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(
        `Falló un correo (tipo=${job?.data.kind}, intento=${job?.attemptsMade}, código=${error.message}).`,
      );
    });
    this.worker.on('error', () => this.logger.error('La cola de correo perdió la conexión con Redis.'));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
    for (const connection of this.connections) connection.disconnect();
  }

  async request(kind: LinkKind, email: string, clientIp: string): Promise<void> {
    await this.assertIpAllowed(`mail:ip:${kind}`, clientIp, 10);
    await this.enqueue(kind, email);
  }

  /** Cuenta el presupuesto exista o no la cuenta; agotado, no se envía ni se anula ningún enlace. */
  async enqueue(kind: LinkKind, email: string): Promise<void> {
    if (await this.redis.takeMailBudget(`mail:budget:${kind}:${hashValue(email)}`)) {
      await this.add({ kind, email });
    }
  }

  /** Cambia la contraseña y devuelve la marca de navegador conocido para este navegador. */
  async recoverAccount(
    input: ResetPasswordInput,
    clientIp: string,
    deviceToken: string | null,
  ): Promise<string> {
    await this.assertIpAllowed('mail:confirm:reset', clientIp, 20);
    const tokenHash = hashValue(input.token);
    const purpose = links.reset.purpose;
    // Primero la lectura barata: un enlace inventado no gasta Argon2.
    const candidate = await this.prisma.emailToken.findFirst({
      where: { tokenHash, purpose, expiresAt: { gt: new Date() } },
      select: { userId: true },
    });
    if (!candidate) throw new BadRequestException(invalidLink);
    const passwordHash = await hashPassword(input.password);
    const { userId } = candidate;
    const account = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!account) throw new BadRequestException(invalidLink);
    const accountHash = hashValue(account.email);

    const changed = await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, userId);
      // Borrar es consumir: de dos peticiones a la vez, solo una encuentra la fila.
      const claimed = await tx.emailToken.deleteMany({
        where: { tokenHash, purpose, expiresAt: { gt: new Date() } },
      });
      if (claimed.count !== 1) return false;
      const updated = await tx.user.updateMany({
        where: { id: userId, isActive: true, status: 'ACTIVE' },
        data: { passwordHash },
      });
      if (updated.count !== 1) return false;
      // El enlace llegó a su buzón: el correo queda confirmado.
      await tx.user.updateMany({
        where: { id: userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: new Date() },
      });
      await tx.emailToken.deleteMany({ where: { userId } });
      // Si Redis falla aquí, se deshace todo y el enlace sigue sirviendo.
      await this.closeAccess(userId, accountHash);
      return true;
    }, { timeout: 10_000 });
    if (!changed) throw new BadRequestException(invalidLink);

    // Otra vez ya confirmada: cierra lo que se abriera entretanto con la contraseña anterior.
    await this.closeAccess(userId, accountHash);
    // El dueño entra desde este navegador aunque un ataque tenga agotado el límite compartido.
    const nextDeviceToken = randomBytes(32).toString('base64url');
    await this.redis.registerDevice(
      deviceToken ? hashValue(deviceToken) : null,
      hashValue(nextDeviceToken),
      await this.redis.deviceAccountId(accountHash),
      sessionLimits.deviceTtlSeconds,
    );
    await this.redis.delete(`mail:budget:reset:${accountHash}`);
    await this.notify('password-changed', userId);
    return nextDeviceToken;
  }

  /** Pone en fila los cambios de una cuenta: enlaces (de dos a la vez, solo sirve el primero), contraseña y dos pasos. */
  async lockAccount(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  }

  /** Aviso de seguridad al dueño. Si la cola falla no se deshace lo que ya pasó. */
  async notify(kind: AccountNotice, userId: string): Promise<void> {
    await this.add({ kind, userId }).catch(() => {
      this.logger.error(`No se pudo encolar un aviso (tipo=${kind}).`);
    });
  }

  /** Cierra las sesiones y olvida los navegadores conocidos de la cuenta. */
  async closeAccess(userId: string, accountHash: string): Promise<void> {
    await this.redis.revokeAllUserSessions(userId);
    await this.redis.forgetKnownDevices(accountHash);
  }

  /** Pide la contraseña: quien registre una dirección ajena no consigue que su dueño se la active. */
  async verifyEmail(input: VerifyEmailInput, clientIp: string): Promise<void> {
    await this.assertIpAllowed('mail:confirm:verify', clientIp, 20);
    const where = {
      tokenHash: hashValue(input.token),
      purpose: links.verify.purpose,
      expiresAt: { gt: new Date() },
    };
    const candidate = await this.prisma.emailToken.findFirst({
      where,
      select: { userId: true, user: { select: { passwordHash: true } } },
    });
    if (!candidate) throw new BadRequestException(invalidLink);
    if (!await verifyPassword(input.password, candidate.user.passwordHash)) {
      throw new BadRequestException('La contraseña no coincide con la de esta cuenta.');
    }
    const confirmed = await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, candidate.userId);
      const claimed = await tx.emailToken.deleteMany({
        where: { tokenHash: where.tokenHash, purpose: where.purpose, expiresAt: { gt: new Date() } },
      });
      if (claimed.count !== 1) return false;
      await tx.emailToken.deleteMany({ where: { userId: candidate.userId, purpose: where.purpose } });
      await tx.user.updateMany({
        where: { id: candidate.userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: new Date() },
      });
      return true;
    });
    if (!confirmed) throw new BadRequestException(invalidLink);
  }

  private async deliver(job: MailJob): Promise<void> {
    if ('userId' in job) {
      const user = await this.prisma.user.findUnique({ where: { id: job.userId }, select: { email: true } });
      if (user) await this.transport.send(accountNotices[job.kind](this.webOrigin, user.email));
      return;
    }
    const user = await this.prisma.user.findUnique({
      where: { email: job.email },
      select: { id: true, isActive: true, status: true, emailVerifiedAt: true },
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') return;
    if (job.kind === 'verify' && user.emailVerifiedAt) return;

    const { purpose, path, mail } = links[job.kind];
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + tokenTtlMs);
    await this.prisma.emailToken.create({
      data: { userId: user.id, purpose, tokenHash: hashValue(token), expiresAt },
    });
    // El fragmento (#) no llega a ningún servidor: ni logs ni Referer.
    await this.transport.send(mail(this.webOrigin, job.email, `${this.webOrigin}${path}#token=${token}`));
    // Anula los anteriores (vencen antes) cuando este ya salió: si el envío falla, siguen valiendo.
    await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, user.id);
      await tx.emailToken.deleteMany({ where: { userId: user.id, purpose, expiresAt: { lt: expiresAt } } });
    });
  }

  private async add(job: MailJob): Promise<void> {
    if (!this.queue) throw new Error('La cola de correo no está iniciada.');
    await this.queue.add(job.kind, job);
  }

  private async assertIpAllowed(prefix: string, clientIp: string, maximum: number): Promise<void> {
    const key = `${prefix}:ip:${hashValue(rateLimitIp(clientIp))}`;
    if (await this.redis.incrementWindow(key, ipWindowSeconds) > maximum) {
      throw new HttpException(
        'Se alcanzó el límite de intentos. Prueba más tarde.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
