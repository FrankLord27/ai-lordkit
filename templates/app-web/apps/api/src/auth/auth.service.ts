import { randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthResult, LoginInput, LoginResult, PublicUser, RegisterInput } from '@app/contracts';
import { PrismaService } from '../prisma.service.js';
import { RedisService } from '../redis.service.js';
import { AccountEmailService } from './account-email.service.js';
import type { SessionTokens } from './cookie-settings.js';
import { MfaService, type MfaAccount } from './mfa.service.js';
import { rateLimitIp } from './rate-limit-ip.js';
import { hashValue, verifyPassword, hashPassword } from './secrets.js';
import { mfaLimits, sessionLimits } from './session-limits.js';

const attemptWindowSeconds = 15 * 60;
const accountIpAttemptLimit = 5;
const accountAttemptLimit = 50;
const deviceAttemptLimit = 5;
// Cuenta también las entradas correctas: la marca rota y su contador empieza de cero.
const knownDeviceIpLimit = 30;
const userSelect = {
  id: true,
  email: true,
  displayName: true,
  role: true,
  status: true,
  isActive: true,
  createdAt: true,
} as const;

const challengeSchema = z.object({ userId: z.string(), passwordVersion: z.string() });
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

/** Con `tokens` hay sesión; con `challenge`, solo la espera del segundo paso. */
export type LoginOutcome =
  | { result: LoginResult; tokens: SessionTokens }
  | { result: LoginResult; challenge: string };

function toPublicUser(user: {
  id: string;
  email: string;
  displayName: string;
  role: 'USER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  isActive: boolean;
  createdAt: Date;
}): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly accountEmail: AccountEmailService,
    private readonly mfa: MfaService,
  ) {}

  async register(input: RegisterInput, clientIp: string): Promise<AuthResult> {
    await this.assertAttemptAllowed(`register:ip:${hashValue(rateLimitIp(clientIp))}`, 5);
    const passwordHash = await hashPassword(input.password);

    try {
      const user = await this.prisma.user.create({
        data: {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
          role: 'USER',
          status: 'ACTIVE',
          isActive: true,
        },
        select: userSelect,
      });
      // La cuenta ya existe: si la cola falla, se puede pedir otro enlace.
      await this.accountEmail.enqueue('verify', user.email).catch(() => {
        this.logger.error('No se pudo encolar el correo de confirmación.');
      });
      return { user: toPublicUser(user) };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('No se pudo completar el registro.');
      }
      throw error;
    }
  }

  async login(
    input: LoginInput,
    clientIp: string,
    deviceToken: string | null = null,
  ): Promise<LoginOutcome> {
    const ipHash = hashValue(rateLimitIp(clientIp));
    const accountHash = hashValue(input.email);
    const accountIpKey = `login:account-ip:${accountHash}:${ipHash}`;
    const accountKey = `login:account:${accountHash}`;
    const deviceAttempts = await this.countDeviceAttempt(deviceToken, accountHash);
    const knownDevice = deviceAttempts > 0;

    // Un navegador donde la cuenta ya entró tiene sus propios límites: los fallos
    // de terceros no lo dejan fuera. El resto comparte los de IP y cuenta.
    if (knownDevice) {
      await this.assertAttemptAllowed(`login:known:${accountHash}:${ipHash}`, knownDeviceIpLimit);
      this.assertWithinLimit(deviceAttempts, deviceAttemptLimit);
    } else {
      await this.assertAttemptAllowed(`login:ip:${ipHash}`, 30);
      await this.assertAttemptAllowed(accountIpKey, accountIpAttemptLimit);
      await this.assertAttemptAllowed(accountKey, accountAttemptLimit);
    }

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        ...userSelect,
        passwordHash: true,
        emailVerifiedAt: true,
        mfaFactor: { select: { userId: true } },
      },
    });
    const validPassword = await verifyPassword(input.password, user?.passwordHash ?? null);

    if (!user || !validPassword || !user.isActive || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Credenciales inválidas.');
    }
    // Solo se dice a quien sabe la contraseña.
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException(
        'Confirma tu correo antes de entrar. Si no tienes el mensaje, pide otro en «Confirmar correo».',
      );
    }

    // Desde un navegador conocido no se reinicia el presupuesto que esté gastando un atacante.
    if (!knownDevice) {
      await this.redis.delete(accountIpKey);
      await this.redis.delete(accountKey);
    }
    // Ni sesión ni marca de navegador hasta pasar el segundo paso.
    if (user.mfaFactor) {
      const challenge = randomBytes(32).toString('base64url');
      await this.redis.createMfaChallenge(
        hashValue(challenge),
        JSON.stringify({ userId: user.id, passwordVersion: hashValue(user.passwordHash) }),
        mfaLimits.challengeTtlSeconds,
      );
      return { result: { mfaRequired: true }, challenge };
    }
    const tokens = await this.openSession(user, false, deviceToken);
    return { result: this.withMfaState(toPublicUser(user), false), tokens };
  }

  /** Segundo paso de la entrada: gasta el estado pendiente y un código, y abre una sesión nueva. */
  async completeLogin(challenge: string | null, code: string, deviceToken: string | null): Promise<{
    result: AuthResult;
    tokens: SessionTokens;
  }> {
    const expired = new UnauthorizedException('El inicio de sesión venció. Escribe otra vez tu contraseña.');
    if (!challenge || !tokenPattern.test(challenge)) throw expired;
    const challengeHash = hashValue(challenge);
    const stored = await this.redis.takeMfaChallenge(challengeHash, mfaLimits.challengeAttempts);
    if (!stored) throw expired;
    const pending = challengeSchema.parse(JSON.parse(stored));
    const user = await this.prisma.user.findUnique({
      where: { id: pending.userId },
      select: { ...userSelect, passwordHash: true, mfaFactor: { select: { userId: true } } },
    });
    if (
      !user?.mfaFactor || !user.isActive || user.status !== 'ACTIVE'
      || hashValue(user.passwordHash) !== pending.passwordVersion
    ) {
      await this.redis.consumeMfaChallenge(challengeHash);
      throw expired;
    }

    // Dos contadores por cuenta: quien solo sabe la contraseña no gasta el de los navegadores conocidos,
    // así que no deja fuera al dueño. Van por cuenta y no por marca: recuperar la contraseña da una marca
    // nueva, y quien controle el buzón tendría intentos sin fin. El código se pide igual en los dos.
    const knownDevice = await this.countDeviceAttempt(deviceToken, hashValue(user.email)) > 0;
    const attemptsKey = `mfa:${knownDevice ? 'known' : 'unknown'}:${user.id}`;
    const attempts = await this.redis.incrementWindow(attemptsKey, mfaLimits.windowSeconds);
    this.assertWithinLimit(attempts, mfaLimits.accountAttempts);

    if (!await this.mfa.consumeCode(user.id, code)) {
      if (attempts === mfaLimits.accountAttempts) await this.accountEmail.notify('mfa-attempts', user.id);
      throw new BadRequestException('El código no es correcto o ya se usó. Espera al siguiente.');
    }
    await this.redis.refundAttempt(attemptsKey);
    if (!await this.redis.consumeMfaChallenge(challengeHash)) throw expired;
    const tokens = await this.openSession(user, true, deviceToken);
    if (code.length > 6) await this.accountEmail.notify('mfa-backup-used', user.id);
    return { result: { user: toPublicUser(user) }, tokens };
  }

  /** Abre una sesión con identificadores nuevos. `mfa` solo si esta persona acaba de pasar el segundo paso. */
  async openSession(account: MfaAccount, mfa: boolean, deviceToken: string | null): Promise<SessionTokens> {
    const tokens = await this.createSession(account.id, mfa);
    // Si la contraseña cambió mientras se comprobaba, esta sesión nace cerrada.
    const current = await this.prisma.user.findUnique({
      where: { id: account.id },
      select: { passwordHash: true },
    });
    if (current?.passwordHash !== account.passwordHash) {
      await this.redis.revokeAllUserSessions(account.id);
      throw new UnauthorizedException('Credenciales inválidas.');
    }
    const nextDeviceToken = randomBytes(32).toString('base64url');
    await this.redis.registerDevice(
      deviceToken && tokenPattern.test(deviceToken) ? hashValue(deviceToken) : null,
      hashValue(nextDeviceToken),
      await this.redis.deviceAccountId(hashValue(account.email)),
      sessionLimits.deviceTtlSeconds,
    );
    return { ...tokens, deviceToken: nextDeviceToken };
  }

  async refresh(
    refreshToken: string,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
  }> {
    const nextRefreshToken = randomBytes(32).toString('base64url');
    const accessToken = randomBytes(32).toString('base64url');
    const rotated = await this.redis.rotateRefreshToken(
      hashValue(refreshToken),
      hashValue(nextRefreshToken),
      hashValue(accessToken),
      sessionLimits.idleTtlSeconds,
      sessionLimits.accessTtlSeconds,
    );
    if (!rotated) {
      throw new UnauthorizedException('Sesión inválida.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: rotated.userId },
      select: { isActive: true, status: true },
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(rotated.userId);
      throw new UnauthorizedException('Sesión inválida.');
    }

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      accessTtlSeconds: rotated.accessTtlSeconds,
      refreshTtlSeconds: rotated.refreshTtlSeconds,
    };
  }

  async assertRefreshAllowed(clientIp: string): Promise<void> {
    await this.assertAttemptAllowed(`refresh:ip:${hashValue(rateLimitIp(clientIp))}`, 30);
  }

  async logout(accessToken: string | null, refreshToken: string | null): Promise<void> {
    if (accessToken) {
      const familyId = await this.redis.revokeAccessSession(hashValue(accessToken));
      if (familyId) await this.redis.revokeRefreshFamily(familyId);
    }
    if (refreshToken) await this.redis.revokeRefreshToken(hashValue(refreshToken));
  }

  async getActiveUser(userId: string, mfaVerified: boolean): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: userSelect,
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(userId);
      throw new UnauthorizedException('Sesión inválida.');
    }
    return this.withMfaState(toPublicUser(user), mfaVerified);
  }

  async getSessionIdentity(accessToken: string): Promise<{
    userId: string;
    role: 'USER' | 'ADMIN';
    familyId: string;
    mfaVerified: boolean;
  } | null> {
    const tokenHash = hashValue(accessToken);
    const sessionValue = await this.redis.get(`session:${tokenHash}`);
    if (!sessionValue) return null;

    let session: unknown;
    try {
      session = JSON.parse(sessionValue);
    } catch {
      await this.redis.revokeAccessSession(tokenHash);
      return null;
    }
    if (
      typeof session !== 'object'
      || session === null
      || !('userId' in session)
      || typeof session.userId !== 'string'
      || !('generation' in session)
      || typeof session.generation !== 'string'
      || !('familyId' in session)
      || typeof session.familyId !== 'string'
    ) {
      await this.redis.revokeAccessSession(tokenHash);
      return null;
    }

    const currentGeneration = await this.redis.getUserGeneration(session.userId);
    if (!currentGeneration || currentGeneration !== session.generation) {
      await this.redis.revokeAllUserSessions(session.userId);
      return null;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      select: { isActive: true, status: true, role: true, mfaFactor: { select: { userId: true } } },
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(session.userId);
      return null;
    }
    const passedMfa = 'mfa' in session && session.mfa === true;
    // Abierta solo con la contraseña mientras se activaba el segundo paso: no vale.
    if (user.mfaFactor && !passedMfa) {
      await this.redis.revokeAllUserSessions(session.userId);
      return null;
    }
    return {
      userId: session.userId,
      role: user.role,
      familyId: session.familyId,
      mfaVerified: passedMfa && user.mfaFactor !== null,
    };
  }

  private withMfaState(user: PublicUser, mfaVerified: boolean): AuthResult {
    return user.role === 'ADMIN' && !mfaVerified ? { user, mfaSetupRequired: true } : { user };
  }

  /** 0 si la cuenta no entró nunca desde este navegador; si no, sus intentos en la ventana. */
  private async countDeviceAttempt(deviceToken: string | null, accountHash: string): Promise<number> {
    if (!deviceToken || !tokenPattern.test(deviceToken)) return 0;
    return this.redis.countDeviceAttempt(
      hashValue(deviceToken),
      await this.redis.deviceAccountId(accountHash),
      attemptWindowSeconds,
    );
  }

  private async createSession(
    userId: string,
    mfa: boolean,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = randomBytes(32).toString('base64url');
    const refreshToken = randomBytes(32).toString('base64url');
    const familyId = randomUUID();
    await this.redis.issueSession(
      hashValue(accessToken),
      hashValue(refreshToken),
      userId,
      familyId,
      sessionLimits.accessTtlSeconds,
      sessionLimits.idleTtlSeconds,
      randomBytes(32).toString('base64url'),
      sessionLimits.absoluteTtlSeconds,
      mfa,
    );
    return { accessToken, refreshToken };
  }

  private async assertAttemptAllowed(key: string, maximum: number): Promise<void> {
    this.assertWithinLimit(await this.redis.incrementWindow(key, attemptWindowSeconds), maximum);
  }

  private assertWithinLimit(attempts: number, maximum: number): void {
    if (attempts > maximum) {
      throw new HttpException(
        'Se alcanzó el límite de intentos. Prueba más tarde.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
