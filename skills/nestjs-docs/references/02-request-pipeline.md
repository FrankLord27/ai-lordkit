# NestJS — Request Pipeline: Guards, Pipes, Interceptors, Filters

## Orden de ejecución

```
Incoming Request
  ↓
Middleware          (app.use / forRoutes)
  ↓
Guards              (CanActivate — auth/authz)
  ↓
Interceptors (pre)  (antes del handler)
  ↓
Pipes               (validación/transformación de args)
  ↓
Route Handler       (controller method)
  ↓
Interceptors (post) (después del handler — transforma respuesta)
  ↓
Exception Filters   (si hay error en cualquier paso)
  ↓
Response
```

---

## Guards

Determinan si una request puede acceder a la ruta (`CanActivate`, se ejecutan tras Middleware y antes de Interceptors y Pipes).

- **Auth y RBAC fail-closed (implementación probada en CI):** registra los guards globalmente con `APP_GUARD` en `AppModule` (para soportar DI y aplicar en E2E): en web, `OriginGuard` → `SessionGuard` → `ThrottlerGuard` → `RolesGuard`; en app móvil o varios servicios con JWT, `JwtAuthGuard` → `ThrottlerGuard` → `RolesGuard`. Toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta el decorador, `RolesGuard` responde `403 Forbidden`. Ver `nestjs-security-hardening/examples/api/src/common/roles.guard.ts`, `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7) y [NestJS Guards](https://docs.nestjs.com/guards).

---

## Pipes

Transforman y validan argumentos ANTES de que lleguen al handler.
**Dos usos principales: transformación y validación.**

### ZodValidationPipe (estándar del kit)

```typescript
// Configuración global recomendada en app.module.ts:
import { APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";

@Module({
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
```

### Pipes built-in

```typescript
@Get(':id')
findOne(@Param('id', ParseIntPipe) id: number) {}          // string → number

@Get(':uuid')
findOne(@Param('uuid', ParseUUIDPipe) id: string) {}       // valida UUID format

@Get()
findAll(@Query('active', ParseBoolPipe) active: boolean) {} // string → boolean

// ParseArrayPipe, ParseEnumPipe, ParseFloatPipe también disponibles
```

### Pipe personalizado

```typescript
import {
  PipeTransform,
  Injectable,
  ArgumentMetadata,
  BadRequestException,
} from "@nestjs/common";

@Injectable()
export class ParsePositiveIntPipe implements PipeTransform {
  transform(value: any, metadata: ArgumentMetadata): number {
    const val = parseInt(value, 10);
    if (isNaN(val) || val <= 0) {
      throw new BadRequestException(
        `${metadata.data} must be a positive integer`,
      );
    }
    return val;
  }
}

// Uso: @Param('id', ParsePositiveIntPipe) id: number
```

---

## Interceptors

Ejecutan lógica ANTES y DESPUÉS del route handler. Pueden transformar
tanto la request como la response. Usan RxJS Observables.

### Logging Interceptor

```typescript
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { tap } from "rxjs/operators";

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const { method, url } = req;
    const start = Date.now();

    return next.handle().pipe(
      tap(() => {
        console.log(`${method} ${url} — ${Date.now() - start}ms`);
      }),
    );
  }
}
```

### Transform Response Interceptor

```typescript
// Envuelve toda respuesta en { data: ... }
import { map } from "rxjs/operators";

@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<
  T,
  { data: T }
> {
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<{ data: T }> {
    return next.handle().pipe(map((data) => ({ data })));
  }
}
```

### Cache Interceptor

No implementes cachés con `new Map()` sin límite ni prefijo de `tenantId` (provoca fugas de memoria y mezcla entre tenants). Usa `@nestjs/cache-manager` v3 (`Keyv`) o `UserCacheService` con Redis (`skills/redis-docs/20-cache-patterns.md` y `skills/nestjs-docs/references/21-caching-redis.md`).

### Timeout Interceptor

```typescript
import { timeout } from "rxjs/operators";
import { TimeoutError } from "rxjs";
import { RequestTimeoutException } from "@nestjs/common";

@Injectable()
export class TimeoutInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      timeout(5000),
      catchError((err) => {
        if (err instanceof TimeoutError) {
          throw new RequestTimeoutException();
        }
        return throwError(() => err);
      }),
    );
  }
}
```

### Niveles de aplicación de Interceptors

```typescript
// Método:      @UseInterceptors(LoggingInterceptor)
// Controller:  @UseInterceptors(LoggingInterceptor) en la clase
// Global (módulo):
@Module({ providers: [{ provide: APP_INTERCEPTOR, useClass: LoggingInterceptor }] })
// Global (main.ts):
app.useGlobalInterceptors(new LoggingInterceptor());
```

---

## Exception Filters

Capturan excepciones no manejadas y formatean la respuesta de error.

### Filter global para todas las excepciones

```typescript
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from "@nestjs/common";

@Catch() // Sin argumento = captura TODAS las excepciones
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.getResponse()
        : "Internal server error";

    const routePath = request.route?.path
      ? `${request.baseUrl}${request.route.path}`
      : request.path;

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: routePath,
      message,
    });
  }
}
```

### Filter para Prisma 7 (errores de DB)

```typescript
import { Prisma } from "../generated/prisma/client.js";

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();

    switch (exception.code) {
      case "P2002": // Unique constraint violation
        response.status(409).json({
          statusCode: 409,
          message: "Resource already exists",
        });
        break;
      case "P2025": // Record not found
        response.status(404).json({
          statusCode: 404,
          message: "Record not found",
        });
        break;
      default:
        response
          .status(500)
          .json({ statusCode: 500, message: "Database error" });
    }
  }
}
```

---

## ExecutionContext

Disponible en Guards, Interceptors y Filters (`switchToHttp()`, `switchToWs()`, `switchToRpc()`, `getHandler()`, `getClass()`). Ver uso probado en `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` y [NestJS Execution Context](https://docs.nestjs.com/fundamentals/execution-context).
