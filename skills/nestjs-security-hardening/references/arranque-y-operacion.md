# Arranque, errores, logs y operación

Parte de la skill `nestjs-security-hardening`; los números de sección son los de su índice y las rutas `examples/` salen de la carpeta de la skill.

## Mapa Laravel → NestJS

| Laravel (de fábrica) | Equivalente en Nest (obligatorio) |
|---|---|
| `.env` + `APP_DEBUG=false` | `ConfigModule` + validación Zod fail-fast; filtro global que oculta errores 500 |
| CSRF middleware | Cookies `SameSite=Strict` + `OriginGuard` (sección 5) |
| Form Requests | `ZodValidationPipe` global + schemas Zod `.strict()` |
| `$fillable` / `$guarded` | DTOs estrictos + asignación explícita de campos en Prisma |
| Eloquent (queries parametrizadas) | Prisma; `$queryRawUnsafe` prohibido |
| `Hash::make` (bcrypt/argon2) | `argon2id` |
| Auth (Breeze/Sanctum) | Sesión guardada en servidor (Redis) con cookie `HttpOnly`, `Secure` y `SameSite` (web por defecto, ref. `templates/app-web`); JWT corto + refresh opaco rotado solo si hay app móvil o varios servicios |
| Gates / Policies | `SessionGuard` (web) o `JwtAuthGuard` (móvil/servicios) global deny-by-default + `RolesGuard` fail-closed + chequeo de propiedad en servicio |
| `RateLimiter` / `throttle` | `@nestjs/throttler` global + límites estrictos en auth |
| `Crypt` (APP_KEY) | `CryptoService` AES-256-GCM |
| `URL::signedRoute` | `SignedUrlService` HMAC con expiración |
| Password reset con token que expira | Token aleatorio, guardado como hash SHA-256, 60 min, un solo uso |
| Escape en Blade | API JSON + Helmet (CSP) + el frontend escapa |
| Encrypted cookies | `cookie-parser` firmado + flags `Secure`, `HttpOnly`, `SameSite` |

## Dependencias

```bash
pnpm add helmet cookie-parser @nestjs/config zod nestjs-zod @nestjs/throttler argon2 nestjs-pino pino-http @nestjs/terminus ioredis
pnpm add -D @types/cookie-parser pino-pretty
```

Solo si hay app móvil o varios servicios que deben validar por su cuenta (JWT):

```bash
pnpm add @nestjs/passport passport passport-jwt @nestjs/jwt
pnpm add -D @types/passport-jwt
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
  REDIS_URL: z.string().url(),
  WEB_ORIGIN: z.string().url(),
  APP_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'APP_KEY debe ser 32 bytes en base64'),
  COOKIE_SECRET: z.string().min(32),
  CORS_ORIGINS: z.string().min(1),
  // Obligatorio solo cuando hay app móvil o varios servicios que validan JWT por su cuenta
  JWT_ACCESS_SECRET: z.string().min(32).optional(),
});

export type Env = z.infer<typeof envSchema>;
```

```ts
// en AppModule imports
ConfigModule.forRoot({ isGlobal: true, validate: (env) => envSchema.parse(env) }),
```

Generar secretos: `openssl rand -base64 32`. Nunca commitear `.env`; mantener `.env.example` sin valores reales.

## 2. Bootstrap endurecido

Los ejemplos usan CommonJS (el módulo por defecto de Nest). Con `module: nodenext`, como en `templates/app-web`, los imports relativos llevan `.js`.

```ts
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';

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

    if (status >= 500) this.logger.error({ err: exception, method: req.method, path: req.route?.path ?? req.path });

    const body =
      exception instanceof HttpException && status < 500
        ? exception.getResponse()
        : { statusCode: status, message: 'Error interno del servidor' };

    res.status(status).json(body);
  }
}
```

Regla: jamás devolver stack traces, mensajes de Prisma ni SQL al cliente.

## 15. Logs y auditoría

- Configura `nestjs-pino` con `redact` explícito sobre `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.token` y `*.refreshToken`, y loguea la plantilla de ruta (`req.route?.path` o `req.path`), nunca `req.url` con query strings ([Pino Redaction](https://getpino.io/#/docs/redaction)).
- Audita acciones sensibles (login, cambio de rol, borrados, exportaciones) en una tabla `AuditLog` con usuario, tenant, acción, recurso, IP y fecha.
- Nunca loguees contraseñas, tokens completos ni datos cifrados en claro.

## 16. Operación

- `pnpm install --frozen-lockfile` en CI, `pnpm audit --prod` como paso obligatorio y Renovate/Dependabot activo.
- `@nestjs/terminus` para `/health` (público, sin datos internos).
- HTTPS obligatorio; HSTS lo pone Helmet.
- Contenedor con usuario no root y `NODE_ENV=production`.
