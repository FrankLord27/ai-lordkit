import { randomBytes, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthResult, LoginInput, PublicUser, RegisterInput } from '@app/contracts';
import { PrismaService } from '../prisma.service.js';
import { RedisService } from '../redis.service.js';
import { AccountEmailService } from './account-email.service.js';
import { rateLimitIp } from './rate-limit-ip.js';
import { hashValue, verifyPassword, hashPassword } from './secrets.js';
import { sessionLimits } from './session-limits.js';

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
  ): Promise<{
    result: AuthResult;
    accessToken: string;
    refreshToken: string;
    deviceToken: string;
  }> {
    const ipHash = hashValue(rateLimitIp(clientIp));
    const accountHash = hashValue(input.email);
    const accountIpKey = `login:account-ip:${accountHash}:${ipHash}`;
    const accountKey = `login:account:${accountHash}`;
    const deviceHash = deviceToken && /^[A-Za-z0-9_-]{43}$/.test(deviceToken)
      ? hashValue(deviceToken)
      : null;
    const deviceAccount = await this.redis.deviceAccountId(accountHash);
    const deviceAttempts = deviceHash === null
      ? 0
      : await this.redis.countDeviceAttempt(deviceHash, deviceAccount, attemptWindowSeconds);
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
    const tokens = await this.createSession(user.id);
    // Si la contraseña cambió mientras se comprobaba, esta sesión nace cerrada.
    const current = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { passwordHash: true },
    });
    if (current?.passwordHash !== user.passwordHash) {
      await this.redis.revokeAllUserSessions(user.id);
      throw new UnauthorizedException('Credenciales inválidas.');
    }
    const nextDeviceToken = randomBytes(32).toString('base64url');
    await this.redis.registerDevice(
      deviceHash,
      hashValue(nextDeviceToken),
      deviceAccount,
      sessionLimits.deviceTtlSeconds,
    );
    return {
      result: { user: toPublicUser(user) },
      ...tokens,
      deviceToken: nextDeviceToken,
    };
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

  async getActiveUser(userId: string): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: userSelect,
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(userId);
      throw new UnauthorizedException('Sesión inválida.');
    }
    return { user: toPublicUser(user) };
  }

  async getSessionIdentity(accessToken: string): Promise<{
    userId: string;
    role: 'USER' | 'ADMIN';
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
      select: { isActive: true, status: true, role: true },
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(session.userId);
      return null;
    }
    return { userId: session.userId, role: user.role };
  }

  private async createSession(
    userId: string,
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
