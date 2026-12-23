---
name: nestjs-security-hardening
description: Usar al crear o revisar un backend NestJS: aplica una base de seguridad igual o superior a la de Laravel (auth, validación, CSRF, cifrado, multi-tenant, logs).
---

# NestJS Security Hardening

Objetivo: que todo backend NestJS salga con una base de seguridad **igual o superior a Laravel de fábrica**. Laravel trae casi todo incluido; en Nest hay que montarlo. Esta skill cierra esa brecha y añade capas que Laravel no impone por defecto (deny-by-default, validación fail-fast del entorno, aislamiento multi-tenant, rotación de refresh con detección de reuso, redacción de logs).

Stack asumido: NestJS 11 + Express, TypeScript strict, Prisma 7 + PostgreSQL, Redis, validación con Zod vía `nestjs-zod` (nunca class-validator en código nuevo). Si el proyecto usa otro ORM o Fastify, adapta los equivalentes sin bajar el nivel.

## Modos de uso

1. **Proyecto nuevo**: aplicar todas las secciones en orden.
2. **Módulo nuevo**: aplicar secciones 6, 7, 8, 9 y 10 al módulo.
3. **Revisión/auditoría**: recorrer el checklist final y reportar cada punto como OK / FALTA / RIESGO, con archivo y línea.

Nunca bajar un control para "que funcione". Si algo choca, explicar el riesgo y proponer la alternativa segura.

## Mapa Laravel → NestJS

| Laravel (de fábrica) | Equivalente en Nest (obligatorio) |
|---|---|
| `.env` + `APP_DEBUG=false` | `ConfigModule` + validación Zod fail-fast; filtro global que oculta errores 500 |
| CSRF middleware | Cookies `SameSite=Strict` + `OriginGuard` (sección 5) |
| Form Requests | `ZodValidationPipe` global + schemas Zod `.strict()` |
| `$fillable` / `$guarded` | DTOs estrictos + asignación explícita de campos en Prisma |
| Eloquent (queries parametrizadas) | Prisma; `$queryRawUnsafe` prohibido |
| `Hash::make` (bcrypt/argon2) | `argon2id` |
| Auth (Breeze/Sanctum) | JWT corto + refresh opaco rotado (en Redis) en cookie httpOnly |
| Gates / Policies | `JwtAuthGuard` global (deny-by-default) + `RolesGuard` + chequeo de propiedad en servicio |
| `RateLimiter` / `throttle` | `@nestjs/throttler` global + límites estrictos en auth |
| `Crypt` (APP_KEY) | `CryptoService` AES-256-GCM |
| `URL::signedRoute` | `SignedUrlService` HMAC con expiración |
| Password reset con token que expira | Token aleatorio, guardado como hash SHA-256, 60 min, un solo uso |
| Escape en Blade | API JSON + Helmet (CSP) + el frontend escapa |
| Encrypted cookies | `cookie-parser` firmado + flags `Secure`, `HttpOnly`, `SameSite` |

## Dependencias

```bash
pnpm add helmet cookie-parser @nestjs/config zod nestjs-zod @nestjs/throttler argon2 @nestjs/passport passport passport-jwt @nestjs/jwt nestjs-pino pino-http @nestjs/terminus ioredis
pnpm add -D @types/cookie-parser @types/passport-jwt pino-pretty
```

Varias instancias detrás de un balanceador: añadir `@nest-lab/throttler-storage-redis` para compartir el rate limit.

## 1. Entorno validado (fail-fast)

La app NO arranca si falta o es débil un secreto.

```ts
// src/config/env.schema.ts
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  APP_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'APP_KEY debe ser 32 bytes en base64'),
  COOKIE_SECRET: z.string().min(32),
  CORS_ORIGINS: z.string().min(1),
  REDIS_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof envSchema>;
```

```ts
// en AppModule imports
ConfigModule.forRoot({ isGlobal: true, validate: (env) => envSchema.parse(env) }),
```

Generar secretos: `openssl rand -base64 32`. Nunca commitear `.env`; mantener `.env.example` sin valores reales.

## 2. Bootstrap endurecido

```ts
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);

  app.useLogger(app.get(Logger));
  app.set('trust proxy', 1); // detrás de Nginx/Cloudflare: IP real para el throttler
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(cookieParser(config.getOrThrow<string>('COOKIE_SECRET')));
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '1mb' });

  app.enableCors({
    origin: config.getOrThrow<string>('CORS_ORIGINS').split(',').map((o) => o.trim()),
    credentials: true,
  });

  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  await app.listen(config.getOrThrow<number>('PORT'));
}
bootstrap();
```

La validación global va en `AppModule` (así aplica también en tests e2e):

```ts
// AppModule providers
{ provide: APP_PIPE, useClass: ZodValidationPipe }, // import { ZodValidationPipe } from 'nestjs-zod'
```

Nunca usar `origin: '*'` con `credentials: true`. Swagger (`/docs`) solo en dev/staging o detrás de auth.

## 3. Filtro global de errores (equivale a APP_DEBUG=false)

```ts
// src/common/filters/all-exceptions.filter.ts
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status >= 500) this.logger.error({ err: exception, method: req.method, path: req.url });

    const body =
      exception instanceof HttpException && status < 500
        ? exception.getResponse()
        : { statusCode: status, message: 'Error interno del servidor' };

    res.status(status).json(body);
  }
}
```

Regla: jamás devolver stack traces, mensajes de Prisma ni SQL al cliente.

## 4. Rate limiting (por IP y por usuario)

Configura dos contadores: uno por IP (frena fuerza bruta antes del login) y otro por usuario autenticado (evita bloquear un colegio/oficina tras un mismo NAT). El `JwtAuthGuard` debe registrarse **antes** que `ThrottlerGuard` para que `req.user` exista cuando se calcula la clave de usuario, y el tracker debe leer `req.user?.userId ?? req.user?.sub` (la forma que devuelve `JwtStrategy.validate`).

```ts
// AppModule imports
interface TrackedRequest {
  ip?: string;
  user?: { userId?: string; sub?: string };
}

ThrottlerModule.forRoot({
  throttlers: [
    {
      name: 'ip',
      ttl: 60_000,
      limit: 120,
      getTracker: (req: TrackedRequest) => `ip:${req.ip ?? 'unknown'}`,
    },
    {
      name: 'user',
      ttl: 60_000,
      limit: 60,
      getTracker: (req: TrackedRequest) => {
        const uid = req.user?.userId ?? req.user?.sub;
        return uid ? `user:${uid}` : `ip:${req.ip ?? 'unknown'}`;
      },
    },
  ],
  // Varias instancias: storage: new ThrottlerStorageRedisService(redis) de @nest-lab/throttler-storage-redis
}),
```

```ts
// En login, registro, reset de contraseña y verificación de OTP (usar el nombre exacto del throttler: 'ip')
@Public()
@Throttle({ ip: { limit: 5, ttl: 900_000 } }) // 5 intentos / 15 min por IP
@Post('login')
```

> Nunca uses `@Throttle({ default: ... })` si tus throttlers se llaman `ip` / `user`: `@nestjs/throttler` ignora en silencio los nombres que no coinciden.

## 5. CSRF (solo si la auth viaja en cookies)

Bearer tokens en header no son vulnerables a CSRF. Con cookies: `SameSite=Strict` + este guard.

```ts
// src/common/guards/origin.guard.ts
import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowed: Set<string>;

  constructor(config: ConfigService) {
    this.allowed = new Set(
      config.getOrThrow<string>('CORS_ORIGINS').split(',').map((o) => o.trim()),
    );
  }

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    if (req.headers.authorization?.startsWith('Bearer ')) return true;

    let origin = req.headers.origin;
    if (!origin && req.headers.referer) {
      try {
        origin = new URL(req.headers.referer).origin;
      } catch {
        origin = undefined;
      }
    }
    if (!origin || !this.allowed.has(origin)) throw new ForbiddenException('Origen no permitido');
    return true;
  }
}
```

## 6. Autenticación deny-by-default

Todo endpoint exige auth salvo que se marque `@Public()` explícitamente. Laravel no impone esto; aquí sí.

```ts
// src/common/decorators/public.decorator.ts
import { SetMetadata } from '@nestjs/common';
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
```

```ts
// src/auth/guards/jwt-auth.guard.ts
import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(ctx: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(ctx);
  }
}
```

```ts
// src/auth/strategies/jwt.strategy.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';

export interface JwtPayload {
  sub: string;
  tenantId: string;
  roles: string[];
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      algorithms: ['HS256'],
      ignoreExpiration: false,
    });
  }

  validate(payload: JwtPayload) {
    return { userId: payload.sub, tenantId: payload.tenantId, roles: payload.roles };
  }
}
```

Access token: 15 minutos máximo. Firmar con `{ expiresIn: '15m' }`.

Registro global (orden importa: origen → auth → throttler → roles, para que el throttler conozca `req.user.userId` en rutas autenticadas y aplique el límite por IP en rutas `@Public()`):

```ts
// AppModule providers
{ provide: APP_GUARD, useClass: OriginGuard },
{ provide: APP_GUARD, useClass: JwtAuthGuard },
{ provide: APP_GUARD, useClass: ThrottlerGuard },
{ provide: APP_GUARD, useClass: RolesGuard },
```

## 7. Autorización (fail-closed: Gates/Policies)

Toda ruta debe declarar explícitamente `@Public()`, `@AuthenticatedOnly()` (ej. `GET /auth/me`) o `@Roles(...)`. Si se olvida el decorador, `RolesGuard` **deniega con 403** (fail-closed).

```ts
// src/common/guards/roles.guard.ts
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

export const ROLES_KEY = 'roles';
export const IS_AUTHENTICATED_ONLY_KEY = 'isAuthenticatedOnly';

export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
export const AuthenticatedOnly = () => SetMetadata(IS_AUTHENTICATED_ONLY_KEY, true);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const { user } = ctx.switchToHttp().getRequest();
    if (!user) return false;

    const isAuthOnly = this.reflector.getAllAndOverride<boolean>(IS_AUTHENTICATED_ONLY_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isAuthOnly) return true;

    const required = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required?.length) {
      throw new ForbiddenException('Ruta sin política de roles explícita');
    }

    return required.some((r) => user.roles?.includes(r));
  }
}
```

Roles no bastan. Contra IDOR, todo acceso por id filtra por dueño y tenant en el `where`:

```ts
const ticket = await this.prisma.ticket.findFirst({
  where: { id, tenantId: user.tenantId, ...(isAdmin ? {} : { ownerId: user.userId }) },
});
if (!ticket) throw new NotFoundException(); // 404, no 403: no revelar que existe
```

## 8. Contraseñas, refresh tokens y resets

```ts
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';

export const hashPassword = (pw: string) => argon2.hash(pw, { type: argon2.argon2id });
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

// Login resistente a timing: verificar siempre, exista o no el usuario
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex')); // calcular una vez al iniciar
const user = await this.prisma.user.findUnique({ where: { email } });
const ok = await argon2.verify(user?.passwordHash ?? DUMMY_HASH, password);
if (!user || !ok) throw new UnauthorizedException('Credenciales inválidas');
```

Refresh token opaco en Redis, guardado como hash SHA-256 y gestionado íntegramente con **scripts Lua atómicos** (`issue`, `rotate`, `revokeFamily`, `revokeAllForUser`) + contador de generación por usuario (`rt:user_gen:<userId>`), eliminando cualquier carrera entre `rotate` y `revokeAllForUser` y retirando el hash anterior de la familia (`SREM`) en cada rotación.

> **Ámbito de soporte:** este patrón es válido **solo para Redis de una instancia (standalone / primary-replica)**. No lo uses en **Redis Cluster** (las claves dinámicas provocan `CROSSSLOT`); en Cluster requiere hash tags comunes `{userId}` y todas las claves explícitas en `KEYS` ([Redis EVAL](https://redis.io/docs/latest/commands/eval/)). Fuente probada contra Redis 7 real en `tests/ejemplos/api/src/auth/refresh-token.service.ts` y `refresh-token.integration.test.ts`.

```ts
// sync:tests/ejemplos/api/src/auth/refresh-token.service.ts
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';

const TTL_SECONDS = 7 * 24 * 60 * 60;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Soporte: ÚNICAMENTE Redis de una instancia (standalone / primary-replica).
 * No es apto para Redis Cluster (las claves dinámicas provocan CROSSSLOT).
 * Todas las operaciones críticas (issue, rotate, revokeFamily, revokeAllForUser)
 * se ejecutan en scripts Lua atómicos para eliminar carreras entre rotación y cierre total.
 */
const ISSUE_REFRESH_LUA = `
local gen = tonumber(redis.call('GET', KEYS[1]) or '0')
local userId = ARGV[1]
local familyId = ARGV[2]
local hash = ARGV[3]
local ttl = tonumber(ARGV[4])
local familyKey = 'rt:family:' .. familyId
local userKey = 'rt:user:' .. userId

redis.call('SET', 'rt:' .. hash, cjson.encode({ userId = userId, familyId = familyId, gen = gen }), 'EX', ttl)
redis.call('SADD', familyKey, hash)
redis.call('EXPIRE', familyKey, ttl)
redis.call('SADD', userKey, familyId)
redis.call('EXPIRE', userKey, ttl)
return gen
`;

const ROTATE_REFRESH_LUA = `
local data = redis.call('GET', KEYS[1])
if data then
  local parsed = cjson.decode(data)
  local familyId = parsed.familyId
  local userId = parsed.userId
  local tokenGen = tonumber(parsed.gen or 0)
  local currentGen = tonumber(redis.call('GET', 'rt:user_gen:' .. userId) or '0')
  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local oldHash = ARGV[1]
  local newHash = ARGV[2]
  local ttl = tonumber(ARGV[3])

  if currentGen > tokenGen then
    redis.call('DEL', KEYS[1])
    redis.call('SREM', familyKey, oldHash)
    return { 'REVOKED' }
  end

  redis.call('DEL', KEYS[1])
  redis.call('SREM', familyKey, oldHash)
  redis.call('SET', KEYS[2], familyId, 'EX', ttl)
  redis.call('SET', 'rt:' .. newHash, cjson.encode({ userId = userId, familyId = familyId, gen = tokenGen }), 'EX', ttl)
  redis.call('SADD', familyKey, newHash)
  redis.call('EXPIRE', familyKey, ttl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, ttl)
  return { 'OK', userId, familyId }
end

local reusedFamily = redis.call('GET', KEYS[2])
if reusedFamily then
  local familyKey = 'rt:family:' .. reusedFamily
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
  return { 'REUSE_REVOKED', reusedFamily }
end

return { 'INVALID' }
`;

const REVOKE_FAMILY_LUA = `
local familyKey = KEYS[1]
local members = redis.call('SMEMBERS', familyKey)
for _, h in ipairs(members) do
  redis.call('DEL', 'rt:' .. h)
end
redis.call('DEL', familyKey)
return #members
`;

const REVOKE_ALL_LUA = `
local userKey = KEYS[1]
local genKey = KEYS[2]
local nextGen = redis.call('INCR', genKey)
local families = redis.call('SMEMBERS', userKey)
for _, familyId in ipairs(families) do
  local familyKey = 'rt:family:' .. familyId
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
end
redis.call('DEL', userKey)
return nextGen
`;

@Injectable()
export class RefreshTokenService {
  constructor(private readonly redis: Redis) {}

  async issue(userId: string, familyId: string = randomUUID()): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    const hash = sha256(raw);
    await this.redis.eval(
      ISSUE_REFRESH_LUA,
      1,
      `rt:user_gen:${userId}`,
      userId,
      familyId,
      hash,
      String(TTL_SECONDS),
    );
    return raw;
  }

  async rotate(raw: string): Promise<{ userId: string; familyId: string; refreshToken: string }> {
    const oldHash = sha256(raw);
    const nextRaw = randomBytes(32).toString('base64url');
    const nextHash = sha256(nextRaw);

    const result = (await this.redis.eval(
      ROTATE_REFRESH_LUA,
      2,
      `rt:${oldHash}`,
      `rt:used:${oldHash}`,
      oldHash,
      nextHash,
      String(TTL_SECONDS),
    )) as [string, string?, string?];

    if (result[0] === 'OK' && result[1] && result[2]) {
      return { userId: result[1], familyId: result[2], refreshToken: nextRaw };
    }

    throw new UnauthorizedException('Sesión inválida');
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.redis.eval(REVOKE_FAMILY_LUA, 1, `rt:family:${familyId}`);
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.redis.eval(REVOKE_ALL_LUA, 2, `rt:user:${userId}`, `rt:user_gen:${userId}`);
  }
}
```

Redis debe correr con `requirepass` y sin exponer el puerto fuera de la red interna.

Cookie del refresh:

```ts
res.cookie('refresh_token', refreshToken, {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/auth/refresh',
  maxAge: 7 * 24 * 60 * 60 * 1000,
});
```

Reset de contraseña: `randomBytes(32)` → enviar el token por correo, guardar solo `sha256(token)`, expira en 60 min, se marca usado al consumirlo, y al cambiar la contraseña se llama a `revokeAllForUser`. La respuesta de "olvidé mi contraseña" es idéntica exista o no el correo.

## 9. Validación y mass assignment — patrón canónico de usuarios

> **Fuente única de verdad del kit.** Todas las guías que creen o editen usuarios apuntan aquí en lugar de duplicar el patrón. La implementación ejecutable con pruebas contra PostgreSQL real vive en `tests/ejemplos/api/`.

Reglas no negociables:
- Todo input entra por un schema **Zod 4** por operación (`CreateUserSchema`, `UpdateUserSchema`) en `packages/shared-types`, convertido con `createZodDto` (`nestjs-zod`) y validado por `ZodValidationPipe` global (`APP_PIPE`).
- Todo schema de entrada usa **`.strict()`**: cualquier campo no declarado (`role`, `status`, `isActive`, `tenantId`, `permissions`) responde **400 Bad Request** en vez de ignorarse en silencio.
- **Nunca** `data: dto` ni `data: { ...dto }` hacia Prisma; asignar explícitamente campo a campo.
- Campos privilegiados (`role`, `status`, `isActive`, `tenantId`, `permissions`, `ownerId`) **jamás** vienen del body: siempre los fija el servidor desde el JWT o reglas de negocio.
- Salida siempre con `select` explícito (`USER_PUBLIC_SELECT`): **nunca** devolver `passwordHash`, tokens ni secretos.

```ts
// packages/shared-types/src/users/user.schemas.ts (Zod 4)
import { z } from 'zod';

export const CreateUserSchema = z
  .object({
    email: z.email().trim().toLowerCase().max(255),
    name: z.string().trim().min(2).max(100),
    password: z.string().min(12).max(128),
  })
  .strict();

export const UpdateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
```

```ts
// apps/api/src/users/dto/user.dto.ts
import { createZodDto } from 'nestjs-zod';
import { CreateUserSchema, UpdateUserSchema } from '@repo/shared-types';

export class CreateUserDto extends createZodDto(CreateUserSchema) {}
export class UpdateUserDto extends createZodDto(UpdateUserSchema) {}
```

```ts
// apps/api/src/users/users.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { CreateUserInput, UpdateUserInput } from '@repo/shared-types';
import { PrismaService } from '../prisma/prisma.service';

export const USER_PUBLIC_SELECT = {
  id: true,
  tenantId: true,
  email: true,
  name: true,
  role: true,
  status: true,
  isActive: true,
  permissions: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, input: CreateUserInput) {
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.create({
        // Asignación explícita: el servidor fija tenantId, role, status, isActive y permissions
        data: {
          tenantId,
          email: input.email,
          name: input.name,
          passwordHash,
          role: 'MEMBER',
          status: 'ACTIVE',
          isActive: true,
          permissions: [],
        },
        select: USER_PUBLIC_SELECT,
      }),
    );
  }

  async update(tenantId: string, id: string, input: UpdateUserInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const result = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (result.count === 0) throw new NotFoundException('Usuario no encontrado');

      const user = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!user) throw new NotFoundException('Usuario no encontrado');
      return user;
    });
  }
}
```

```ts
// Prueba obligatoria de mass assignment (POST y PATCH) — ver tests/ejemplos/api/src/users.e2e.test.ts
it('rechaza con 400 role, status, isActive, tenantId y permissions y deja la BD intacta', async () => {
  const before = await countUsersInDb();
  const res = await request(app.getHttpServer())
    .post('/users')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      email: 'evil@example.com',
      name: 'Atacante',
      password: 'PasswordSegura123!',
      role: 'SUPERADMIN',
      status: 'SUSPENDED',
      isActive: false,
      tenantId: otherTenantId,
      permissions: ['*'],
    });

  expect(res.status).toBe(400);
  expect(await countUsersInDb()).toBe(before);
});
```

## 10. SQL injection

- Permitido: métodos de Prisma y `$queryRaw` con template tag (parametriza solo).
- **Prohibido**: `$queryRawUnsafe`, `$executeRawUnsafe` y concatenar strings en SQL.
- `orderBy` o columnas dinámicas: validar contra una lista blanca con `z.enum([...])`.

## 11. Multi-tenant (capa extra que Laravel no trae)

Primera capa: `tenantId` en todo `where` (sección 7) y denegar inmediatamente (fail-closed) si falta el contexto de tenant. Segunda capa en PostgreSQL con Row Level Security fail-closed (`NULLIF` evita que una cadena vacía coincida), permisos **por tabla** (nunca `GRANT ALL TABLES` ni permisos sobre `"Tenant"`) y cuenta de aplicación **sin privilegios de superusuario** (`tests/ejemplos/api/prisma/rls.sql`):

```sql
-- sync:tests/ejemplos/api/prisma/rls.sql
-- Configura rol sin privilegios de superusuario y RLS fail-closed para la prueba canónica.
-- appuser NO recibe permisos sobre "Tenant" (ni lectura ni escritura/borrado con cascada).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'appuser') THEN
    CREATE ROLE appuser LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

REVOKE ALL ON TABLE "Tenant" FROM appuser;
GRANT USAGE ON SCHEMA public TO appuser;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "User" TO appuser;

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_tenant_isolation ON "User";
CREATE POLICY user_tenant_isolation ON "User"
  FOR ALL
  TO appuser
  USING ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''));
```

```ts
// sync:tests/ejemplos/api/src/prisma/prisma.service.ts
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';

export type TenantTransactionClient = Prisma.TransactionClient;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  public readonly client: PrismaClient;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL es obligatoria');
    }
    this.pool = new Pool({ connectionString });
    const adapter = new PrismaPg(this.pool);
    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.client.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
    await this.pool.end();
  }

  /**
   * Ejecuta una transacción fijando el tenant actual para RLS.
   * Falla cerrado (401) si falta el tenantId.
   */
  async withTenant<T>(
    tenantId: string | undefined,
    fn: (tx: TenantTransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!tenantId || tenantId.trim().length === 0) {
      throw new UnauthorizedException('Contexto de tenant obligatorio');
    }

    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }
}
```

El usuario de BD de la app **no puede ser superusuario ni tener `BYPASSRLS`** (ambos saltan RLS incluso con `FORCE ROW LEVEL SECURITY`). Las migraciones corren con una cuenta separada en `.env.migrations`. Ver [PostgreSQL RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html).

## 12. Cifrado de datos sensibles (equivale a Crypt)

```ts
// src/common/crypto/crypto.service.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = Buffer.from(config.getOrThrow<string>('APP_KEY'), 'base64');
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
  }

  decrypt(payload: string): string {
    const buf = Buffer.from(payload, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  }
}
```

Usar para: cédulas, tokens de terceros, API keys de clientes, datos fiscales.

## 13. URLs firmadas (equivale a signedRoute)

```ts
import { createHmac, timingSafeEqual } from 'crypto';

sign(path: string, ttlSeconds: number): string {
  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = createHmac('sha256', this.key).update(`${path}:${expires}`).digest('base64url');
  return `${path}?expires=${expires}&signature=${sig}`;
}

verify(path: string, expires: string, signature: string): boolean {
  if (Number(expires) < Math.floor(Date.now() / 1000)) return false;
  const expected = createHmac('sha256', this.key).update(`${path}:${expires}`).digest();
  const given = Buffer.from(signature, 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

## 14. Subida de archivos

```ts
@Post('avatar')
@UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
upload(
  @UploadedFile(
    new ParseFilePipe({
      validators: [
        new MaxFileSizeValidator({ maxSize: 2 * 1024 * 1024 }),
        new FileTypeValidator({ fileType: /^image\/(png|jpeg|webp)$/ }),
      ],
    }),
  )
  file: Express.Multer.File,
) {}
```

- Nombre del archivo guardado: UUID, nunca el original.
- Guardar fuera de carpetas públicas (MinIO/S3 privado) y servir con URL firmada.
- Jamás ejecutar ni descomprimir archivos subidos sin límites.

## 15. Logs y auditoría

```ts
// AppModule imports
LoggerModule.forRoot({
  pinoHttp: {
    level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token', '*.refreshToken'],
      censor: '[REDACTED]',
    },
  },
}),
```

- Auditar acciones sensibles (login, cambio de rol, borrados, exportaciones) en una tabla `AuditLog` con usuario, tenant, acción, recurso, IP y fecha.
- Nunca loguear contraseñas, tokens completos ni datos cifrados en claro.

## 16. Operación

- `pnpm install --frozen-lockfile` en CI, `pnpm audit --prod` como paso obligatorio y Renovate/Dependabot activo.
- `@nestjs/terminus` para `/health` (público, sin datos internos).
- HTTPS obligatorio; HSTS lo pone Helmet.
- Contenedor con usuario no root y `NODE_ENV=production`.

## Checklist de revisión

Reportar cada punto como OK / FALTA / RIESGO:

1. Entorno validado con Zod; app no arranca con secretos débiles.
2. Helmet, `x-powered-by` desactivado, límite de body, `trust proxy` correcto.
3. CORS con lista blanca; nunca `*` con credenciales.
4. `ZodValidationPipe` global; schemas de entrada `.strict()`; cero DTOs nuevos con class-validator.
5. Filtro global que oculta errores 500.
6. Throttler global + límite estricto en endpoints de auth.
7. `JwtAuthGuard` global; cada `@Public()` está justificado.
8. Chequeo de dueño y tenant en todo acceso por id (sin IDOR).
9. argon2id; login resistente a timing; mensajes genéricos.
10. Access token ≤ 15 min; refresh opaco en Redis, rotado con detección de reuso, en cookie httpOnly/Secure/Strict.
11. CSRF cubierto si hay auth por cookies.
12. Sin `$queryRawUnsafe` ni SQL concatenado.
13. Sin mass assignment; respuestas con `select` explícito.
14. RLS activo en tablas multi-tenant; usuario de BD sin superusuario.
15. Datos sensibles cifrados con AES-256-GCM.
16. Archivos validados por tamaño y tipo real, nombres UUID, almacenamiento privado.
17. Logs con redacción; auditoría de acciones sensibles.
18. `pnpm audit --prod` limpio.
