import {
  argon2,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthResult, LoginInput, PublicUser, RegisterInput } from '@app/contracts';
import { PrismaService } from '../prisma.service.js';
import { RedisService } from '../redis.service.js';

const accessTtlSeconds = 15 * 60;
const refreshTtlSeconds = 7 * 24 * 60 * 60;
const attemptWindowSeconds = 15 * 60;
const userSelect = {
  id: true,
  email: true,
  displayName: true,
  role: true,
  status: true,
  isActive: true,
  createdAt: true,
} as const;

function hashValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', {
      message: Buffer.from(password),
      nonce: salt,
      parallelism: 1,
      tagLength: 32,
      memory: 65_536,
      passes: 3,
    }, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derivePasswordKey(password, salt);
  return `argon2id$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (storedHash === null) {
    await derivePasswordKey(password, Buffer.alloc(16));
    return false;
  }

  const [algorithm, version, saltValue, keyValue] = storedHash.split('$');
  if (algorithm !== 'argon2id' || version !== '1' || !saltValue || !keyValue) {
    throw new Error('El hash de contraseña almacenado no tiene el formato esperado.');
  }

  const salt = Buffer.from(saltValue, 'base64url');
  const expected = Buffer.from(keyValue, 'base64url');
  if (salt.length !== 16 || expected.length !== 32) {
    throw new Error('El hash de contraseña almacenado tiene una longitud inválida.');
  }

  const actual = await derivePasswordKey(password, salt);
  return timingSafeEqual(actual, expected);
}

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async register(input: RegisterInput, clientIp: string): Promise<AuthResult> {
    await this.assertAttemptAllowed(`register:ip:${hashValue(clientIp)}`, 5);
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
  ): Promise<{ result: AuthResult; accessToken: string; refreshToken: string }> {
    await this.assertAttemptAllowed(`login:ip:${hashValue(clientIp)}`, 30);
    const accountAttempts = Number(
      await this.redis.get(`login:account:${hashValue(input.email)}`) ?? '0',
    );

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        ...userSelect,
        passwordHash: true,
      },
    });
    const validPassword = await verifyPassword(input.password, user?.passwordHash ?? null);

    if (!user || !validPassword || !user.isActive || user.status !== 'ACTIVE') {
      if (accountAttempts >= 5) {
        throw new HttpException(
          'Se alcanzó el límite de intentos. Prueba más tarde.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await this.assertAttemptAllowed(`login:account:${hashValue(input.email)}`, 5);
      throw new UnauthorizedException('Credenciales inválidas.');
    }

    await this.redis.delete(`login:account:${hashValue(input.email)}`);
    const tokens = await this.createSession(user.id);
    return {
      result: { user: toPublicUser(user) },
      ...tokens,
    };
  }

  async refresh(
    refreshToken: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const nextRefreshToken = randomBytes(32).toString('base64url');
    const rotated = await this.redis.rotateRefreshToken(
      hashValue(refreshToken),
      hashValue(nextRefreshToken),
      refreshTtlSeconds,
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

    const accessToken = randomBytes(32).toString('base64url');
    await this.redis.createAccessSession(
      hashValue(accessToken),
      rotated.userId,
      rotated.familyId,
      accessTtlSeconds,
    );
    return { accessToken, refreshToken: nextRefreshToken };
  }

  async logout(accessToken: string | null, refreshToken: string | null): Promise<void> {
    if (accessToken) await this.redis.revokeAccessSession(hashValue(accessToken));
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

  async getSessionUserId(accessToken: string): Promise<string | null> {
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
    ) {
      await this.redis.revokeAccessSession(tokenHash);
      return null;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      select: { isActive: true, status: true },
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      await this.redis.revokeAllUserSessions(session.userId);
      return null;
    }
    return session.userId;
  }

  private async createSession(
    userId: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = randomBytes(32).toString('base64url');
    const refreshToken = randomBytes(32).toString('base64url');
    const familyId = randomUUID();
    await this.redis.issueRefreshToken(
      hashValue(refreshToken),
      userId,
      familyId,
      refreshTtlSeconds,
    );
    await this.redis.createAccessSession(
      hashValue(accessToken),
      userId,
      familyId,
      accessTtlSeconds,
    );
    return { accessToken, refreshToken };
  }

  private async assertAttemptAllowed(key: string, maximum: number): Promise<void> {
    const attempts = await this.redis.incrementWindow(key, attemptWindowSeconds);
    if (attempts > maximum) {
      throw new HttpException(
        'Se alcanzó el límite de intentos. Prueba más tarde.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
