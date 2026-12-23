import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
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

const scryptAsync = promisify(scrypt);
const sessionTtlSeconds = 60 * 60;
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

async function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  const key = await scryptAsync(password, salt, 64);
  if (!Buffer.isBuffer(key)) {
    throw new Error('scrypt devolvió un formato de hash inesperado.');
  }
  return key;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derivePasswordKey(password, salt);
  return `scrypt$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

async function verifyPassword(password: string, storedHash: string | null): Promise<boolean> {
  if (storedHash === null) {
    await derivePasswordKey(password, Buffer.alloc(16));
    return false;
  }

  const [algorithm, version, saltValue, keyValue] = storedHash.split('$');
  if (algorithm !== 'scrypt' || version !== '1' || !saltValue || !keyValue) {
    throw new Error('El hash de contraseña almacenado no tiene el formato esperado.');
  }

  const salt = Buffer.from(saltValue, 'base64url');
  const expected = Buffer.from(keyValue, 'base64url');
  if (salt.length !== 16 || expected.length !== 64) {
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

  async login(input: LoginInput, clientIp: string): Promise<{ result: AuthResult; session: string }> {
    await this.assertAttemptAllowed(`login:ip:${hashValue(clientIp)}`, 30);
    await this.assertAttemptAllowed(`login:account:${hashValue(input.email)}`, 5);

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        ...userSelect,
        passwordHash: true,
      },
    });
    const validPassword = await verifyPassword(input.password, user?.passwordHash ?? null);

    if (!user || !validPassword || !user.isActive || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Credenciales inválidas.');
    }

    return {
      result: { user: toPublicUser(user) },
      session: await this.createSession(user.id),
    };
  }

  async getActiveUser(userId: string): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: userSelect,
    });
    if (!user || !user.isActive || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Sesión inválida.');
    }
    return { user: toPublicUser(user) };
  }

  async getSessionUserId(session: string): Promise<string | null> {
    return this.redis.get(`session:${hashValue(session)}`);
  }

  private async createSession(userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const stored = await this.redis.setIfAbsent(
      `session:${hashValue(token)}`,
      userId,
      sessionTtlSeconds,
    );
    if (!stored) {
      throw new Error('No se pudo crear una sesión única.');
    }
    return token;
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
