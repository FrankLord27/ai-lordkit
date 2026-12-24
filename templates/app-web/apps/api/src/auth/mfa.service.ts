import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MfaManageInput, MfaSetup, MfaStatus } from '@app/contracts';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { RedisService } from '../redis.service.js';
import { AccountEmailService } from './account-email.service.js';
import {
  createBackupCodes,
  createMfaSecret,
  decryptMfaSecret,
  encryptMfaSecret,
  formatBackupCode,
  hashBackupCode,
  matchTotpStep,
  type MfaKeys,
} from './mfa-crypto.js';
import { hashValue, verifyPassword } from './secrets.js';
import { mfaLimits } from './session-limits.js';

export interface MfaActor {
  userId: string;
  role: 'USER' | 'ADMIN';
  /** Lo pendiente y los intentos van por sesión: una robada no estorba a las demás del dueño. */
  familyId: string;
}

export interface MfaAccount {
  id: string;
  email: string;
  passwordHash: string;
}

const invalidManage = 'La contraseña o el código no son correctos. Si el código ya se usó, espera al siguiente.';
const alreadyEnabled = 'La verificación en dos pasos ya está activa.';
const setupKey = (familyId: string): string => `mfa:setup:${familyId}`;

@Injectable()
export class MfaService {
  private readonly keys: MfaKeys;
  private readonly issuer: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly accountEmail: AccountEmailService,
    config: ConfigService,
  ) {
    this.keys = config.getOrThrow<MfaKeys>('MFA_ENCRYPTION_KEYS');
    this.issuer = new URL(config.getOrThrow<string>('WEB_ORIGIN')).hostname;
  }

  async status({ userId, role }: Pick<MfaActor, 'userId' | 'role'>): Promise<MfaStatus> {
    const factor = await this.prisma.mfaFactor.findUnique({
      where: { userId },
      select: { _count: { select: { backupCodes: true } } },
    });
    return {
      enabled: factor !== null,
      required: role === 'ADMIN',
      backupCodesLeft: factor?._count.backupCodes ?? 0,
    };
  }

  /** Deja un secreto pendiente en Redis. Hasta confirmarlo con un código no cambia nada en la cuenta. */
  async setup({ userId, familyId }: MfaActor): Promise<MfaSetup> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, mfaFactor: { select: { userId: true } } },
    });
    if (user.mfaFactor) throw new ConflictException(alreadyEnabled);
    const secret = createMfaSecret();
    await this.redis.setWithTtl(
      setupKey(familyId),
      encryptMfaSecret(this.keys, userId, secret),
      mfaLimits.setupTtlSeconds,
    );
    const label = `${encodeURIComponent(this.issuer)}:${encodeURIComponent(user.email)}`;
    const query = new URLSearchParams({ secret, issuer: this.issuer });
    return { secret, otpauthUrl: `otpauth://totp/${label}?${query.toString()}` };
  }

  async enable(actor: MfaActor, input: MfaManageInput): Promise<{ account: MfaAccount; backupCodes: string[] }> {
    const { userId, familyId } = actor;
    const account = await this.accountFor(actor, input.password);
    const pending = await this.redis.get(setupKey(familyId));
    if (!pending) {
      if ((await this.status(actor)).enabled) throw new ConflictException(alreadyEnabled);
      throw new BadRequestException('La activación venció. Empieza de nuevo para ver otro código QR.');
    }
    const step = matchTotpStep(decryptMfaSecret(this.keys, userId, pending), input.code);
    if (step === null) throw new BadRequestException(invalidManage);

    const backupCodes = createBackupCodes();
    try {
      await this.changeAndClose(account, async (tx) => {
        // El id único decide: de dos confirmaciones a la vez, solo una activa.
        await tx.mfaFactor.create({
          data: {
            userId,
            secret: pending,
            lastUsedStep: step,
            backupCodes: {
              createMany: { data: backupCodes.map((code) => ({ codeHash: hashBackupCode(userId, code) })) },
            },
          },
          select: { userId: true },
        });
        await tx.securityEvent.create({ data: { userId, action: 'MFA_ENABLED', actor: userId } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(alreadyEnabled);
      }
      throw error;
    }
    await this.redis.delete(setupKey(familyId));
    await this.accountEmail.notify('mfa-enabled', userId);
    return { account, backupCodes: backupCodes.map(formatBackupCode) };
  }

  async disable(actor: MfaActor, input: MfaManageInput): Promise<MfaAccount> {
    if (actor.role === 'ADMIN') {
      throw new ForbiddenException('La verificación en dos pasos es obligatoria para administradores.');
    }
    const account = await this.verifyOwner(actor, input);
    await this.remove(account, 'MFA_DISABLED', account.id);
    await this.accountEmail.notify('mfa-disabled', account.id);
    return account;
  }

  async regenerate(actor: MfaActor, input: MfaManageInput): Promise<{ account: MfaAccount; backupCodes: string[] }> {
    const account = await this.verifyOwner(actor, input);
    const { userId } = actor;
    const backupCodes = createBackupCodes();
    await this.changeAndClose(account, async (tx) => {
      // Escribir la fila la bloquea: dos regeneraciones a la vez no pueden dejar 20 códigos.
      const locked = await tx.mfaFactor.updateMany({ where: { userId }, data: { lastUsedStep: { increment: 0 } } });
      if (locked.count !== 1) throw new ConflictException('La verificación en dos pasos no está activa.');
      await tx.mfaFactor.update({
        where: { userId },
        data: {
          backupCodes: {
            deleteMany: {},
            createMany: { data: backupCodes.map((code) => ({ codeHash: hashBackupCode(userId, code) })) },
          },
        },
        select: { userId: true },
      });
      await tx.securityEvent.create({ data: { userId, action: 'MFA_CODES_REGENERATED', actor: userId } });
    });
    await this.accountEmail.notify('mfa-codes', userId);
    return { account, backupCodes: backupCodes.map(formatBackupCode) };
  }

  /**
   * Gasta un código de la app o de respaldo; false si no vale, ya se usó o no hay segundo paso.
   * Quien llama ya contó el intento: aquí no hay límite.
   */
  async consumeCode(userId: string, code: string): Promise<boolean> {
    if (code.length === 6) {
      const factor = await this.prisma.mfaFactor.findUnique({
        where: { userId },
        select: { secret: true, lastUsedStep: true },
      });
      if (!factor) return false;
      const secret = decryptMfaSecret(this.keys, userId, factor.secret);
      const step = matchTotpStep(secret, code);
      if (step === null || step <= factor.lastUsedStep) return false;
      // La condición decide entre peticiones simultáneas. De paso, el secreto queda con la clave vigente.
      const claimed = await this.prisma.mfaFactor.updateMany({
        where: { userId, secret: factor.secret, lastUsedStep: { lt: step } },
        data: { lastUsedStep: step, secret: encryptMfaSecret(this.keys, userId, secret) },
      });
      return claimed.count === 1;
    }
    return this.prisma.$transaction(async (tx) => {
      const removed = await tx.mfaBackupCode.deleteMany({ where: { userId, codeHash: hashBackupCode(userId, code) } });
      if (removed.count !== 1) return false;
      await tx.securityEvent.create({ data: { userId, action: 'MFA_BACKUP_CODE_USED', actor: userId } });
      return true;
    });
  }

  /** Solo para el comando del servidor admin:mfa-reset; no lo expongas en ningún controlador. */
  async resetByOperator(email: string, operator: string, reason: string): Promise<void> {
    const account = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, passwordHash: true, mfaFactor: { select: { userId: true } } },
    });
    if (!account) throw new Error('No hay ninguna cuenta con ese correo.');
    if (!account.mfaFactor) throw new Error('Esa cuenta no tiene activa la verificación en dos pasos.');
    await this.remove(account, 'MFA_RESET', operator, reason);
    await this.accountEmail.notify('mfa-reset', account.id);
  }

  private async remove(
    account: MfaAccount,
    action: 'MFA_DISABLED' | 'MFA_RESET',
    actor: string,
    reason: string | null = null,
  ): Promise<void> {
    const userId = account.id;
    await this.changeAndClose(account, async (tx) => {
      const removed = await tx.mfaFactor.deleteMany({ where: { userId } });
      if (removed.count !== 1) throw new ConflictException('La verificación en dos pasos no está activa.');
      await tx.securityEvent.create({ data: { userId, action, actor, reason } });
    });
  }

  private async changeAndClose(
    { id, email, passwordHash }: MfaAccount,
    change: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Si la contraseña cambió tras comprobarla, quien pide esto ya no es de fiar: no toca el segundo paso.
      await this.accountEmail.lockAccount(tx, id);
      const current = await tx.user.findUnique({ where: { id }, select: { passwordHash: true } });
      if (current?.passwordHash !== passwordHash) {
        throw new UnauthorizedException('La contraseña de la cuenta acaba de cambiar. Entra de nuevo.');
      }
      await change(tx);
      // Si Redis falla aquí, se deshace todo: nunca cambia el segundo paso con las sesiones abiertas.
      await this.accountEmail.closeAccess(id, hashValue(email));
    }, { timeout: 10_000 });
    // Otra vez ya confirmado: cierra lo que se abriera entretanto.
    await this.accountEmail.closeAccess(id, hashValue(email));
  }

  private async verifyOwner(actor: MfaActor, input: MfaManageInput): Promise<MfaAccount> {
    const account = await this.accountFor(actor, input.password);
    if (!await this.consumeCode(actor.userId, input.code)) throw new BadRequestException(invalidManage);
    return account;
  }

  /** Cuenta el intento y comprueba la contraseña; con ella mala no se mira ni se gasta el código. */
  private async accountFor({ userId, familyId }: MfaActor, password: string): Promise<MfaAccount> {
    const attempts = await this.redis.incrementWindow(`mfa:manage:${familyId}`, mfaLimits.windowSeconds);
    if (attempts > mfaLimits.manageAttempts) {
      throw new HttpException('Se alcanzó el límite de intentos. Prueba más tarde.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, passwordHash: true },
    });
    if (!account) throw new UnauthorizedException('Sesión inválida.');
    if (!await verifyPassword(password, account.passwordHash)) throw new BadRequestException(invalidManage);
    return account;
  }
}
